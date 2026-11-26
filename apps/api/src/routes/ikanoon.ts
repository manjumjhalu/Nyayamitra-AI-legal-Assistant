/**
 * Indian Kanoon integration: search judgments, preview them, and import a case file into NyāyaMitra
 * (into an advocate's case, or, for admins, into the public repository pending approval).
 * Imported files then go through the normal pipeline (NER, PII, sections, embeddings, RAG).
 */
import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requirePerm } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Doc, SavedRef } from "../models/index.js";
import { getCaseForUser } from "../services/access.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { createDocument, DuplicateDocError } from "../services/documentCreate.js";
import { IK_CATEGORIES, IK_COURTS, IK_PRICES_INR, buildQuery, ikCall, ikEnabled, plainText, safeHeadline, usageToday } from "../services/indianKanoon.js";

const r = Router();
r.use(requireAuth, requirePerm("ai:query"));

export const IK_ATTRIBUTION = {
  text: "Powered by IndianKanoon",
  url: "https://indiankanoon.org",
  terms: "https://api.indiankanoon.org/terms/",
  note: "Indian Kanoon's API terms require clear attribution wherever its documents are shown or used for answers.",
};
const docUrl = (tid: string) => `https://indiankanoon.org/doc/${tid}/`;
const LICENSE = "Indian Kanoon API terms (https://api.indiankanoon.org/terms/): attribution required";

r.get("/status", asyncH(async (_req, res) => {
  res.json({ enabled: ikEnabled(), usage: ikEnabled() ? await usageToday() : null, prices: IK_PRICES_INR, courts: IK_COURTS,
    categories: Object.fromEntries(Object.entries(IK_CATEGORIES).map(([k, v]) => [k, v.label])), attribution: IK_ATTRIBUTION });
}));

r.post("/search", aiLimiter, asyncH(async (req, res) => {
  const b = parse(z.object({
    query: z.string().trim().max(500).default(""),
    category: z.enum(Object.keys(IK_CATEGORIES) as [string, ...string[]]).optional(),
    year: z.number().int().min(1900).max(2100).optional(),
    title: z.string().trim().max(120).regex(/^[\p{L}\p{N} .&'-]*$/u, "case name may contain letters, digits, spaces and . & ' -").optional(),
    court: z.string().regex(/^[a-z_,]+$/).optional(),
    fromDate: z.string().regex(/^(\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}-\d{4})$/).optional(),
    toDate: z.string().regex(/^(\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}-\d{4})$/).optional(),
    page: z.number().int().min(0).max(99).default(0),
  }).refine((x) => x.query.length >= 2 || !!x.category || (x.title ?? "").length >= 2, { message: "type at least 2 characters, a case name, or choose a case category" }), req.body);
  const formInput = buildQuery(b);
  const out = await ikCall<any>("search", "/search/", { formInput, pagenum: b.page });
  const tids = (out.data.docs ?? []).map((d: any) => String(d.tid));
  // mark results already in NyāyaMitra (public repo, or this org's private files)
  const existing = await Doc.find({ deletedAt: null, sourceUrl: { $in: tids.map(docUrl) },
    $or: [{ repo: "public" }, { repo: "private", orgId: req.user!.orgId }] }).select("sourceUrl repo caseId status approval").lean();
  const byUrl = new Map(existing.map((d) => [d.sourceUrl, d]));
  if (!out.cached) await audit(req, { action: "ikanoon.search", meta: { formInput, page: b.page, costInr: out.costInr } });
  res.json({
    formInput, found: out.data.found ?? null, page: b.page, cached: out.cached, costInr: out.costInr, usage: await usageToday(),
    attribution: IK_ATTRIBUTION,
    docs: (out.data.docs ?? []).map((d: any) => {
      const ex = byUrl.get(docUrl(String(d.tid)));
      return {
        tid: String(d.tid), title: plainText(d.title), court: plainText(d.docsource), date: d.publishdate, author: d.author || undefined,
        headline: safeHeadline(d.headline ?? ""), numcites: Number(d.numcites ?? 0), numcitedby: Number(d.numcitedby ?? 0),
        docsize: Number(d.docsize ?? 0), url: docUrl(String(d.tid)),
        imported: ex ? { id: String(ex._id), repo: ex.repo, caseId: ex.caseId ? String(ex.caseId) : undefined, status: ex.status, approval: ex.approval } : undefined,
      };
    }),
  });
}));

r.get("/doc/:tid", aiLimiter, asyncH(async (req, res) => {
  const tid = String(req.params.tid);
  if (!/^\d{1,12}$/.test(tid)) throw new HttpError(400, "invalid Indian Kanoon document id");
  const out = await ikCall<any>("doc", `/doc/${tid}/`);
  const { text } = await aiJson<{ text: string }>("/render/html", { html: out.data.doc ?? "", as_text: true });
  if (!out.cached) await audit(req, { action: "ikanoon.doc", resourceId: tid, meta: { costInr: out.costInr } });
  res.json({
    tid, title: plainText(out.data.title), court: plainText(out.data.docsource), date: out.data.publishdate, numcites: Number(out.data.numcites ?? 0),
    numcitedby: Number(out.data.numcitedby ?? 0), courtCopyAvailable: !!out.data.courtcopy, url: docUrl(tid),
    text: text.slice(0, 60_000), truncated: text.length > 60_000, cached: out.cached, costInr: out.costInr, usage: await usageToday(),
    attribution: IK_ATTRIBUTION,
  });
}));

export const importBody = z.object({
  tid: z.string().regex(/^\d{1,12}$/, "invalid Indian Kanoon document id"),
  target: z.enum(["case", "public"]),
  caseId: z.string().optional(),
  preferCourtCopy: z.boolean().default(true),
}).refine((x) => x.target !== "case" || !!x.caseId, { message: "choose a case to add the judgment to" });

r.post("/import", aiLimiter, asyncH(async (req, res) => {
  const out = await importJudgment(req, parse(importBody, req.body));
  res.status(out.status).json(out.body);
}));

/** Imports one Indian Kanoon judgment with full provenance (shared by single and batch corpus import). */
export async function importJudgment(req: any, b: z.infer<typeof importBody>): Promise<{ status: number; body: any }> {
  const user = req.user!;
  if (b.target === "public" && user.role !== "admin") throw new HttpError(403, "only administrators can add to the public repository");
  if (b.target === "case") await getCaseForUser(user, b.caseId!, true);

  const url = docUrl(b.tid);
  const existing = await Doc.findOne({ deletedAt: null, sourceUrl: url,
    ...(b.target === "public" ? { repo: "public" } : { repo: "private", orgId: user.orgId, caseId: b.caseId }) }).select("_id status approval").lean();
  if (existing) return { status: 200, body: { document: { id: String(existing._id), status: existing.status, approval: existing.approval }, alreadyImported: true, costInr: 0 } };

  let cost = 0;
  const meta = await ikCall<any>("docmeta", `/docmeta/${b.tid}/`); cost += meta.costInr;
  const doc = await ikCall<any>("doc", `/doc/${b.tid}/`); cost += doc.costInr;
  const title: string = plainText(doc.data.title ?? meta.data.title ?? `Indian Kanoon ${b.tid}`).slice(0, 300);
  const court: string | undefined = plainText(doc.data.docsource ?? meta.data.doctype) || undefined;
  const publish = String(doc.data.publishdate ?? meta.data.publishdate ?? "");
  const year = Number(publish.slice(0, 4)) || undefined;
  const decisionDate = /^\d{4}-\d{2}-\d{2}$/.test(publish) ? new Date(publish + "T00:00:00Z") : undefined;
  const caseNumber = typeof meta.data.caseno === "string" && meta.data.caseno.trim() ? meta.data.caseno.trim().slice(0, 300) : undefined;

  // Prefer the court's own copy when it's a real PDF: then page citations match the official pagination.
  let pdf: Buffer | undefined;
  let basis = "Indian Kanoon text rendering";
  if (b.preferCourtCopy && doc.data.courtcopy) {
    const orig = await ikCall<any>("origdoc", `/origdoc/${b.tid}/`); cost += orig.costInr;
    const ct = String(orig.data["Content-Type"] ?? "");
    const raw = Buffer.from(String(orig.data.doc ?? ""), "base64");
    if (ct.includes("pdf") && raw.subarray(0, 5).toString("latin1") === "%PDF-") {
      pdf = raw;
      basis = "original court copy (PDF) via Indian Kanoon";
    } else if (ct.includes("html") && raw.length > 200) {
      const r2 = await aiJson<{ pdf_base64: string; rendered_chars: number }>("/render/html", { html: raw.toString("utf8"),
        header: `Original court copy (HTML) via Indian Kanoon · ${url}`, footer_note: "Rendering of the court's HTML copy; page numbers refer to this rendering" });
      // Safety net: a court copy whose rendering lost most of the judgment text must not replace it.
      const ikText = await aiJson<{ text: string }>("/render/html", { html: doc.data.doc ?? "", as_text: true });
      if (r2.rendered_chars >= 0.5 * ikText.text.length) {
        pdf = Buffer.from(r2.pdf_base64, "base64");
        basis = "original court copy (HTML), rendered";
      } else {
        basis = `Indian Kanoon text rendering (court copy rejected: only ${r2.rendered_chars} of ~${ikText.text.length} characters survived)`;
      }
    }
  }
  if (!pdf) {
    const r2 = await aiJson<{ pdf_base64: string }>("/render/html", { html: doc.data.doc ?? "",
      header: `Source: Indian Kanoon · ${url} · ${court ?? ""}`, footer_note: "Indian Kanoon text rendering; page numbers refer to this rendering, not the court copy" });
    pdf = Buffer.from(r2.pdf_base64, "base64");
  }

  try {
    const created = await createDocument(req, pdf, `ikanoon-${b.tid}.pdf`, {
      repo: b.target === "public" ? "public" : "private", caseId: b.target === "case" ? b.caseId : undefined,
      title, court, year, decisionDate, caseNumber, source: `Indian Kanoon API (${basis})`, sourceUrl: url, license: LICENSE,
    }, "ikanoon.import");
    await audit(req, { action: "ikanoon.import_cost", resourceType: "document", resourceId: String(created._id), meta: { tid: b.tid, costInr: Math.round(cost * 100) / 100, basis, caseno: meta.data.caseno } });
    return { status: 201, body: { document: { id: String(created._id), title: created.title, status: created.status, approval: created.approval },
      basis, costInr: Math.round(cost * 100) / 100, usage: await usageToday() } };
  } catch (e) {
    if (e instanceof DuplicateDocError) return { status: 200, body: { document: { id: e.duplicateOf.id, status: e.duplicateOf.status }, alreadyImported: true, costInr: cost } };
    throw e;
  }
}

/* saved references: metadata-only bookmarks of verifiable Indian Kanoon judgments */
r.get("/saved", asyncH(async (req, res) => {
  res.json({ saved: await SavedRef.find({ userId: req.user!.id }).sort({ createdAt: -1 }).limit(500).lean() });
}));
r.post("/saved", asyncH(async (req, res) => {
  const b = parse(z.object({ tid: z.string().regex(/^\d{1,12}$/), title: z.string().max(400), court: z.string().max(200).optional(),
    date: z.string().max(20).optional(), note: z.string().max(1000).optional() }), req.body);
  const ref = await SavedRef.findOneAndUpdate({ userId: req.user!.id, tid: b.tid },
    { $set: { ...b, orgId: req.user!.orgId, url: docUrl(b.tid) } }, { upsert: true, returnDocument: "after" });
  res.status(201).json({ saved: ref });
}));
r.delete("/saved/:tid", asyncH(async (req, res) => {
  await SavedRef.deleteOne({ userId: req.user!.id, tid: String(req.params.tid) });
  res.json({ ok: true });
}));

export default r;
