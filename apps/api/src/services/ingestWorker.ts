/**
 * Durable ingestion queue backed by the `documents` collection. One document is processed at a time
 * (laptop-friendly). Failed jobs retry with exponential backoff up to MAX_ATTEMPTS. On API restart,
 * documents left in queued/processing are picked up again, so nothing is lost.
 */
import { Citation, Doc, Judgment, LegalEntity } from "../models/index.js";
import { aiIngest, aiJson } from "./aiClient.js";
import { audit } from "./audit.js";
import { load } from "./storage.js";

const MAX_ATTEMPTS = 3;
const POLL_MS = 1500;
let running = false;
let timer: NodeJS.Timeout | null = null;

export function kick() {
  if (!running) void loop();
}

export function startIngestWorker() {
  // re-queue anything interrupted by a restart
  void Doc.updateMany({ status: "processing" }, { $set: { status: "queued" } }).then(() => kick());
  timer = setInterval(kick, 10_000);
}
export function stopIngestWorker() {
  if (timer) clearInterval(timer);
}

async function loop() {
  running = true;
  try {
    for (;;) {
      const doc = await Doc.findOneAndUpdate(
        { status: "queued", deletedAt: null, attempts: { $lt: MAX_ATTEMPTS } },
        { $set: { status: "processing" }, $inc: { attempts: 1 } },
        { sort: { updatedAt: 1 }, returnDocument: "after" },
      ).select("+storagePath");
      if (!doc) break;
      await processOne(doc);
    }
  } finally {
    running = false;
  }
}

async function processOne(doc: any) {
  const id = String(doc._id);
  try {
    const buf = await load(doc.storagePath);
    const { job_id } = await aiIngest(
      {
        doc_id: id,
        repo: doc.repo,
        title: doc.title,
        org_id: doc.orgId ? String(doc.orgId) : undefined,
        owner_id: String(doc.ownerId),
        case_id: doc.caseId ? String(doc.caseId) : undefined,
        source: doc.source,
        court: doc.court,
        year: doc.year,
        mask_names: doc.maskNames,
        ocr_lang: doc.ocrLang ?? "auto",
        source_url: doc.sourceUrl,
        decision_date: doc.decisionDate ? new Date(doc.decisionDate).toISOString().slice(0, 10) : undefined,
        case_number: doc.caseNumber,
        force_ocr: doc.forceOcr ?? false,
        approved: doc.repo === "public" ? doc.approval === "approved" : false,
      },
      buf,
      doc.originalName,
      doc.mimeType,
    );
    await Doc.updateOne({ _id: id }, { $set: { aiJobId: job_id } });
    let job: any;
    let pollFailures = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      try {
        job = await aiJson(`/jobs/${job_id}?include_result=false`);
        pollFailures = 0;
      } catch (e) {
        // A status check failing doesn't mean the job failed: OCR keeps running in the AI service.
        // Only give up (and re-queue, which repeats OCR) after a sustained outage (~1 minute).
        if (++pollFailures < 40 && (e as { status?: number }).status === 503) continue;
        throw e;
      }
      await Doc.updateOne({ _id: id }, { $set: { processingLogs: job.logs.map((l: any) => ({ ...l, at: new Date(l.at * 1000) })) } });
      if (job.status === "done" || job.status === "failed") break;
    }
    if (job.status === "failed") throw new Error(job.error ?? "AI ingest failed");
    const full = await aiJson(`/jobs/${job_id}`);
    await persistResult(id, doc, full.result, full.logs);
    await audit(null, { action: "document.processed", resourceType: "document", resourceId: id,
      meta: { pages: full.result.page_count, ocrPages: full.result.ocr_pages, vectors: full.result.vector_count, docType: full.result.classification.label } });
  } catch (e) {
    const msg = (e as Error).message?.slice(0, 500) ?? "unknown error";
    const attempts = doc.attempts ?? 1;
    const giveUp = attempts >= MAX_ATTEMPTS || /unsupported|no extractable text|password protected/i.test(msg);
    await Doc.updateOne({ _id: id }, { $set: { status: giveUp ? "failed" : "queued", processingError: msg } });
    await audit(null, { action: "document.processing_failed", resourceType: "document", resourceId: id, status: "error", meta: { attempts, error: msg } });
    if (!giveUp) await new Promise((r) => setTimeout(r, 2000 * 2 ** attempts));
  }
}

async function persistResult(id: string, doc: any, r: any, logs: any[]) {
  const grouped: Record<string, { text: string; count: number }[]> = r.ner.grouped ?? {};
  const entitySummary = Object.fromEntries(Object.entries(grouped).map(([k, v]) => [k, v.slice(0, 25)]));
  await Doc.updateOne(
    { _id: id },
    {
      $set: {
        status: "processed",
        processingError: null,
        pageCount: r.page_count,
        ocrPages: r.ocr_pages,
        pages: r.pages,
        language: r.language,
        extractedText: r.text,
        maskedText: r.masked_text,
        pageTexts: r.page_texts,
        pii: r.pii,
        sections: r.sections,
        caseNumbers: r.case_numbers,
        entitySummary,
        nerEngine: r.ner.engine,
        docType: r.classification.label,
        classification: r.classification,
        suggestedMeta: r.suggested_metadata,
        vectorCount: r.vector_count,
        processingLogs: logs.map((l: any) => ({ ...l, at: new Date(l.at * 1000) })),
      },
    },
  );
  // restricted categories: FIRs and charge sheets detected by the classifier are tagged unless the uploader already chose a category
  const autoRestricted: Record<string, string> = { fir: "fir", charge_sheet: "charge_sheet" };
  if (doc.repo === "private" && autoRestricted[r.classification.label])
    await Doc.updateOne({ _id: id, restrictedCategory: null } as any, { $set: { restrictedCategory: autoRestricted[r.classification.label] } } as any);
  const scope = { documentId: id, orgId: doc.orgId, repo: doc.repo };
  await Promise.all([LegalEntity.deleteMany({ documentId: id }), Citation.deleteMany({ documentId: id, engine: { $ne: "verification" } })]);
  const ents = Object.entries(grouped).flatMap(([label, list]) => list.slice(0, 200).map((e) => ({ ...scope, label, text: e.text.slice(0, 300), count: e.count })));
  if (ents.length) await LegalEntity.insertMany(ents);
  if (r.citations?.length) {
    // link citations to judgments already in the approved public repository (exact citation string match)
    const known = await Citation.find({ citation: { $in: r.citations.map((c: any) => c.citation) }, repo: "public", linkedDocumentId: { $ne: null }, engine: { $ne: "verification" } }).lean();
    const linkMap = new Map(known.map((k) => [k.citation, k.linkedDocumentId]));
    await Citation.insertMany(r.citations.map((c: any) => ({ ...scope, citation: c.citation, reporter: c.reporter, caseName: c.case_name, count: c.count, linkedDocumentId: linkMap.get(c.citation) })));
  }
  if (r.classification.label === "judgment") {
    const courtEnt = grouped.COURT?.[0]?.text;
    const judges = (grouped.JUDGE ?? []).slice(0, 5).map((j) => j.text);
    await Judgment.updateOne(
      { documentId: id },
      { $set: { title: doc.title, court: doc.court ?? courtEnt, year: doc.year, bench: judges, caseNumber: r.case_numbers?.[0],
                statutes: r.sections.slice(0, 20).map((s: any) => `${s.statute} ${s.section}`) } },
      { upsert: true },
    );
  }
}
