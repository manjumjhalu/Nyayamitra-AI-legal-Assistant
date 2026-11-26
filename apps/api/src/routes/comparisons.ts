/**
 * Legal Document Comparison. Both documents are authorised with getDocForUser before anything is read;
 * comparisons run in a durable background queue (Mongo status field, resumed after restarts).
 */
import { Router } from "express";
import { z } from "zod";
import type { AuthUser } from "../middleware/auth.js";
import { HttpError, requireAuth, requirePerm } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Case, ComparisonResult, Doc, DocumentComparison, isValidId, Types } from "../models/index.js";
import { caseFilter, getCaseForUser, getDocForUser } from "../services/access.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { sendReport } from "../services/reports.js";

const r = Router();
r.use(requireAuth);
const objId = z.string().refine(isValidId, "invalid id");

/* ---------------- background worker ---------------- */
let running = false;
export function kickComparisons() {
  if (!running) void loop();
}
export function startComparisonWorker() {
  void DocumentComparison.updateMany({ status: "processing" }, { $set: { status: "queued" } }).then(kickComparisons);
}
async function loop() {
  running = true;
  try {
    for (;;) {
      const c = await DocumentComparison.findOneAndUpdate({ status: "queued" }, { $set: { status: "processing", startedAt: new Date() } }, { sort: { createdAt: 1 }, returnDocument: "after" });
      if (!c) break;
      try {
        const docs = await Doc.find({ _id: { $in: c.documents.map((d) => d.documentId) }, deletedAt: null }).select("+pageTexts title");
        const byId = new Map(docs.map((d) => [String(d._id), d]));
        const [a, b] = c.documents.map((d) => byId.get(String(d.documentId)));
        if (!a || !b) throw new Error("a document was deleted before the comparison ran");
        const out = await aiJson("/modules/compare", {
          a: { title: a.title, page_texts: a.pageTexts }, b: { title: b.title, page_texts: b.pageTexts },
          use_ner: c.options?.useNer ?? true, use_llm: c.options?.useLlm ?? true,
        }, 30 * 60_000);
        const res = await ComparisonResult.findOneAndUpdate({ comparisonId: c._id }, { $set: { orgId: c.orgId, result: out } }, { upsert: true, returnDocument: "after" });
        await DocumentComparison.updateOne({ _id: c._id }, { $set: { status: "done", stats: out.stats, resultId: res!._id, finishedAt: new Date(), error: null } });
        await audit(null, { action: "compare.done", resourceType: "document_comparison", resourceId: String(c._id), meta: { stats: out.stats, ms: out.timings?.total_ms } });
      } catch (e) {
        const msg = (e as Error).message?.slice(0, 500);
        await DocumentComparison.updateOne({ _id: c._id }, { $set: { status: "failed", error: msg, finishedAt: new Date() } });
        await audit(null, { action: "compare.failed", resourceType: "document_comparison", resourceId: String(c._id), status: "error", meta: { error: msg } });
      }
    }
  } finally {
    running = false;
  }
}

async function loadComparison(user: AuthUser, id: string) {
  if (!isValidId(id)) throw new HttpError(400, "invalid comparison id");
  const c = await DocumentComparison.findOne({ _id: id, orgId: user.orgId });
  if (!c) throw new HttpError(404, "comparison not found");
  // re-authorise against the documents: losing access to either document hides the comparison
  for (const d of c.documents) await getDocForUser(user, String(d.documentId));
  return c;
}

/* ---------------- routes ---------------- */
r.post("/", requirePerm("compare:run"), aiLimiter, asyncH(async (req, res) => {
  const b = parse(z.object({
    documentIds: z.array(objId).length(2, "select exactly two documents"),
    caseId: objId.optional(), title: z.string().trim().max(300).optional(),
    useNer: z.boolean().default(true), useLlm: z.boolean().default(true),
  }).refine((x) => x.documentIds[0] !== x.documentIds[1], { message: "choose two different documents" }), req.body);
  const u = req.user!;
  if (b.caseId) await getCaseForUser(u, b.caseId, true);
  const docs = [];
  for (const id of b.documentIds) {
    const d = await getDocForUser(u, id);
    if (d.status !== "processed") throw new HttpError(409, `"${d.title}" is not processed yet`);
    docs.push(d);
  }
  const c = await DocumentComparison.create({
    orgId: u.orgId, createdBy: u.id, caseId: b.caseId, title: b.title ?? `${docs[0].title} ⇄ ${docs[1].title}`.slice(0, 300),
    documents: docs.map((d) => ({ documentId: d._id, title: d.title, docType: d.docType, pageCount: d.pageCount, sha256: d.sha256 })),
    options: { useNer: b.useNer, useLlm: b.useLlm }, status: "queued",
  });
  await audit(req, { action: "compare.create", resourceType: "document_comparison", resourceId: String(c._id), meta: { documents: b.documentIds, caseId: b.caseId } });
  kickComparisons();
  res.status(202).json({ comparison: { ...c.toObject(), id: String(c._id) } });
}));

r.get("/", requirePerm("compare:run"), asyncH(async (req, res) => {
  const q = parse(z.object({ caseId: objId.optional() }), req.query);
  const u = req.user!;
  const f: any = { orgId: u.orgId };
  if (q.caseId) { await getCaseForUser(u, q.caseId); f.caseId = q.caseId; }
  else if (u.role === "advocate") {
    const ids = (await Case.find(caseFilter(u)).select("_id").lean()).map((c) => c._id);
    f.$or = [{ createdBy: u.id }, { caseId: { $in: ids } }];
  }
  const list = await DocumentComparison.find(f).select("-observations").sort({ createdAt: -1 }).limit(100).lean();
  res.json({ comparisons: list.map((c) => ({ ...c, id: String(c._id) })) });
}));

r.get("/:id", requirePerm("compare:run"), asyncH(async (req, res) => {
  const c = await loadComparison(req.user!, String(req.params.id));
  const result = c.resultId ? await ComparisonResult.findById(c.resultId).lean() : null;
  await audit(req, { action: "compare.view", resourceType: "document_comparison", resourceId: String(c._id) });
  res.json({ comparison: { ...c.toObject(), id: String(c._id) }, result: result?.result ?? null });
}));

r.patch("/:id", requirePerm("compare:run"), asyncH(async (req, res) => {
  const c = await loadComparison(req.user!, String(req.params.id));
  const b = parse(z.object({ caseId: objId.nullable().optional(), title: z.string().trim().min(1).max(300).optional() }), req.body);
  if (b.caseId) {
    const cs = await getCaseForUser(req.user!, b.caseId, true);
    c.caseId = cs._id;
  } else if (b.caseId === null) c.caseId = undefined;
  if (b.title) c.title = b.title;
  await c.save();
  await audit(req, { action: "compare.save_to_case", resourceType: "document_comparison", resourceId: String(c._id), meta: { caseId: b.caseId } });
  res.json({ comparison: { ...c.toObject(), id: String(c._id) } });
}));

r.post("/:id/observations", requirePerm("compare:run"), asyncH(async (req, res) => {
  const c = await loadComparison(req.user!, String(req.params.id));
  const b = parse(z.object({ text: z.string().trim().min(1).max(4000), ref: z.string().max(60).optional() }), req.body);
  c.observations.push({ userId: new Types.ObjectId(req.user!.id), userName: req.user!.name, text: b.text, ref: b.ref, at: new Date() });
  await c.save();
  res.status(201).json({ observations: c.observations });
}));

r.post("/:id/retry", requirePerm("compare:run"), asyncH(async (req, res) => {
  const c = await loadComparison(req.user!, String(req.params.id));
  if (c.status !== "failed") throw new HttpError(409, "only failed comparisons can be retried");
  c.status = "queued";
  c.error = undefined;
  await c.save();
  kickComparisons();
  res.json({ ok: true });
}));

r.delete("/:id", requirePerm("compare:run"), asyncH(async (req, res) => {
  const c = await loadComparison(req.user!, String(req.params.id));
  if (String(c.createdBy) !== req.user!.id && req.user!.role !== "admin") throw new HttpError(403, "only the creator or an admin can delete a comparison");
  await ComparisonResult.deleteOne({ comparisonId: c._id });
  await c.deleteOne();
  await audit(req, { action: "compare.delete", resourceType: "document_comparison", resourceId: String(c._id) });
  res.json({ ok: true });
}));

const short = (s: unknown, n = 400) => { const t = String(s ?? ""); return t.length > n ? `${t.slice(0, n)}…` : t; };

r.get("/:id/export", requirePerm("compare:run"), asyncH(async (req, res) => {
  const c = await loadComparison(req.user!, String(req.params.id));
  const { format } = parse(z.object({ format: z.enum(["pdf", "docx"]).default("pdf") }), req.query);
  const rr = c.resultId ? (await ComparisonResult.findById(c.resultId).lean())?.result as any : null;
  if (!rr) throw new HttpError(409, "comparison has no result yet");
  const [A, B] = c.documents;
  const ent = (k: string) => [...rr.entity_diffs[k].only_in_a.map((v: any) => [k.replace("_", " "), v.value, "Document A only", v.pages.join(", ")]),
    ...rr.entity_diffs[k].only_in_b.map((v: any) => [k.replace("_", " "), v.value, "Document B only", v.pages.join(", ")])];
  const sections: any[] = [
    { heading: "Documents", table: { columns: ["", "Title", "Type", "Pages", "SHA-256"], rows: [["A", A.title, A.docType, A.pageCount, A.sha256?.slice(0, 16) + "…"], ["B", B.title, B.docType, B.pageCount, B.sha256?.slice(0, 16) + "…"]], widths: [0.4, 4, 1.4, 0.8, 2] } },
    { heading: "Summary (textual, deterministic)", table: { columns: ["Unchanged", "Modified", "Reworded/similar", "Added (B only)", "Removed (A only)", "Repeated"], rows: [[rr.stats.unchanged, rr.stats.modified, rr.stats.similar, rr.stats.added, rr.stats.removed, rr.stats.repeated]] } },
    { heading: "Differences in dates, sections, case numbers and names", table: { columns: ["Category", "Value", "Where", "Pages"], rows: [...ent("dates"), ...ent("sections"), ...ent("case_numbers"), ...ent("names")], widths: [1.2, 3, 1.6, 1.2] } },
    { heading: "Modified passages", table: { columns: ["A page", "B page", "Changes (from → to)"], rows: rr.modified.slice(0, 80).map((m: any) => [m.a.page, m.b.page, m.changes.slice(0, 8).map((x: any) => `“${x.from}” → “${x.to}”`).join("; ")]), widths: [0.7, 0.7, 7] } },
    { heading: "Paragraphs only in Document A (removed)", table: { columns: ["Page", "Text"], rows: rr.removed.slice(0, 60).map((x: any) => [x.page, short(x.text)]), widths: [0.6, 8] } },
    { heading: "Paragraphs only in Document B (added)", table: { columns: ["Page", "Text"], rows: rr.added.slice(0, 60).map((x: any) => [x.page, short(x.text)]), widths: [0.6, 8] } },
  ];
  if (rr.contradictions?.length) sections.push({ heading: "Potential contradictions — AI-INFERRED, verify manually", table: { columns: ["A (page)", "B (page)", "AI assessment"],
    rows: rr.contradictions.map((x: any) => [`p.${x.a.page}: ${short(x.a.text, 250)}`, `p.${x.b.page}: ${short(x.b.text, 250)}`, `${x.relation} (${x.aspect}): ${x.explanation}`]) } });
  if (rr.explanation?.points?.length) sections.push({ heading: "Why the differences may matter — AI-GENERATED explanation", paragraphs: [rr.explanation.overall],
    bullets: rr.explanation.points.map((p: any) => `[${p.ids.join(", ")}] ${p.difference} — ${p.why_it_matters}`) });
  if (c.observations.length) sections.push({ heading: "Advocate observations", bullets: c.observations.map((o) => `${o.userName ?? ""} (${o.at?.toISOString().slice(0, 10)})${o.ref ? ` [${o.ref}]` : ""}: ${o.text}`) });
  sections.push({ heading: "Method and limitations", paragraphs: [
    "Textual and entity differences are computed deterministically from the extracted text of both documents (paragraph alignment with InLegal-SBERT similarity and lexical ratio). Contradictions and explanations are produced by the local LLM from those computed differences only and are labelled as AI output.",
    "Text comes from the processed copy of each document; where PII masking was applied, masked values (e.g. phone numbers) are compared as placeholders. Scanned pages depend on OCR quality.",
  ] });
  await audit(req, { action: "compare.export", resourceType: "document_comparison", resourceId: String(c._id), meta: { format } });
  await sendReport(res, format, `comparison-${c._id}`, { title: `Document comparison — ${c.title ?? ""}`, subtitle: `A: ${A.title} · B: ${B.title}`, sections });
}));

export default r;
