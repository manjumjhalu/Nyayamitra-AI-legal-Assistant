/**
 * Document anonymisation. Works on a copy of the original text extracted from the stored (encrypted) file; the
 * original file, its text and its search index are never modified. Every run, correction and approval is
 * recorded in the anonymisation's history and the audit log. Only the person who created it (or an admin) can
 * see or change an anonymisation; approval is required before it can be attached to a knowledge contribution.
 */
import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requireRole } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Anonymization, Doc, Types, isValidId } from "../models/index.js";
import { getDocForUser } from "../services/access.js";
import { aiJson, aiMultipart } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { load } from "../services/storage.js";

const r = Router();
r.use(requireAuth, requireRole("advocate", "admin"));
const objId = z.string().refine(isValidId, "invalid id");
const MASKABLE = ["PERSON", "WITNESS", "PETITIONER", "RESPONDENT", "LAWYER", "JUDGE", "ORG", "GPE", "ADDRESS", "PHONE", "EMAIL", "AADHAAR", "PAN",
  "UPI", "IFSC", "BANK_ACCOUNT", "PASSPORT", "VEHICLE", "CUSTOM"] as const;

async function loadAnon(req: any, withPages = false) {
  const id = String(req.params.id);
  if (!isValidId(id)) throw new HttpError(400, "invalid id");
  const q = Anonymization.findOne({ _id: id, ...(req.user.role === "admin" ? {} : { ownerId: req.user.id }) });
  if (withPages) q.select("+originalPages +anonymizedPages");
  const a = await q;
  if (!a) throw new HttpError(404, "anonymisation not found");
  return a;
}

async function run(a: any, original: any[]) {
  return aiJson("/modules/anonymize", { page_texts: original, mask_types: a.config?.maskTypes?.length ? a.config.maskTypes : undefined,
    custom_terms: a.config?.customTerms ?? [], keep_values: a.keepValues ?? [], extra_values: a.extraValues ?? [], use_ner: true }, 15 * 60_000);
}
const view = (a: any, pages?: boolean) => {
  const o = a.toObject ? a.toObject() : a;
  if (!pages) { delete o.originalPages; delete o.anonymizedPages; }
  return { ...o, id: String(o._id) };
};

r.get("/", asyncH(async (req, res) => {
  const list = await Anonymization.find(req.user!.role === "admin" ? {} : { ownerId: req.user!.id }).sort({ updatedAt: -1 }).limit(200).lean();
  res.json({ anonymizations: list.map((a) => ({ ...a, id: String(a._id), result: { summary: (a.result as any)?.summary, masking_confidence: (a.result as any)?.masking_confidence } })), maskable: MASKABLE });
}));

r.post("/", aiLimiter, asyncH(async (req, res) => {
  const b = parse(z.object({ documentId: objId, maskTypes: z.array(z.enum(MASKABLE)).optional(), customTerms: z.array(z.string().trim().min(2).max(200)).max(200).default([]) }), req.body);
  const d = await getDocForUser(req.user!, b.documentId, { withSecret: "+storagePath" }); // includes restricted-category checks
  if (d.repo !== "private") throw new HttpError(400, "public judgments are already published; anonymisation is for case documents");
  if (d.status !== "processed") throw new HttpError(409, "document is not processed yet");
  const buf = await load(d.storagePath);
  const ext = await aiMultipart<{ pages: any[] }>("/modules/extract-pages", { mime: d.mimeType, ocr_lang: d.ocrLang ?? "auto" }, buf, d.originalName, d.mimeType, 30 * 60_000);
  const original = ext.pages.map((p) => ({ page: p.page, text: p.text }));
  const a = new Anonymization({ orgId: d.orgId, ownerId: req.user!.id, documentId: d._id, caseId: d.caseId, documentTitle: d.title, sourceSha256: d.sha256,
    config: { maskTypes: b.maskTypes ?? [], customTerms: b.customTerms }, keepValues: [], extraValues: [], originalPages: original });
  const out = await run(a, original);
  a.anonymizedPages = out.pages;
  a.result = { ...out, pages: undefined };
  a.history.push({ at: new Date(), userId: new Types.ObjectId(req.user!.id), action: "created", detail: { detected: out.summary.detected, masked: out.summary.masked, engine: out.ner_engine } });
  await a.save();
  await audit(req, { action: "anonymization.create", resourceType: "anonymization", resourceId: String(a._id), meta: { documentId: b.documentId, masked: out.summary.masked } });
  res.status(201).json({ anonymization: view(a) });
}));

r.get("/:id", asyncH(async (req, res) => {
  const a = await loadAnon(req, true);
  res.json({ anonymization: view(a, true) });
}));

/** Manual correction: keep a detected value, add values to mask, change types/terms. Re-runs and returns to draft. */
r.patch("/:id", aiLimiter, asyncH(async (req, res) => {
  const a = await loadAnon(req, true);
  const b = parse(z.object({ keepValues: z.array(z.string().max(300)).max(2000).optional(), extraValues: z.array(z.object({ text: z.string().trim().min(2).max(300), type: z.enum(MASKABLE).default("CUSTOM") })).max(500).optional(),
    maskTypes: z.array(z.enum(MASKABLE)).optional(), customTerms: z.array(z.string().trim().min(2).max(200)).max(200).optional() }), req.body);
  const before = { keep: a.keepValues?.length ?? 0, extra: a.extraValues?.length ?? 0 };
  if (b.keepValues) a.keepValues = b.keepValues;
  if (b.extraValues) a.extraValues = b.extraValues as any;
  if (b.maskTypes) a.config!.maskTypes = b.maskTypes;
  if (b.customTerms) a.config!.customTerms = b.customTerms;
  const out = await run(a, a.originalPages as any[]);
  a.anonymizedPages = out.pages;
  a.result = { ...out, pages: undefined };
  const wasApproved = a.status === "approved";
  a.status = "draft";
  a.approvedAt = undefined; a.approvedBy = undefined;
  a.history.push({ at: new Date(), userId: new Types.ObjectId(req.user!.id), action: "corrected", detail: { ...b, before, wasApproved, masked: out.summary.masked } });
  await a.save();
  await audit(req, { action: "anonymization.correct", resourceType: "anonymization", resourceId: String(a._id) });
  res.json({ anonymization: view(a, true) });
}));

r.post("/:id/approve", asyncH(async (req, res) => {
  const a = await loadAnon(req);
  const { confirm } = parse(z.object({ confirm: z.literal(true, "confirm that you reviewed the anonymised text") }), req.body);
  const residual = (a.result as any)?.residual_identifiers?.length ?? 0;
  if (residual) throw new HttpError(409, `${residual} structured identifier(s) are still present in the anonymised text; correct them before approving`);
  const src = await Doc.findById(a.documentId).select("sha256").lean();
  if (src && src.sha256 !== a.sourceSha256) throw new HttpError(409, "the source document changed since this anonymisation was made; create a new one");
  a.status = "approved"; a.approvedBy = new Types.ObjectId(req.user!.id); a.approvedAt = new Date();
  a.history.push({ at: new Date(), userId: new Types.ObjectId(req.user!.id), action: "approved", detail: { confirm } });
  await a.save();
  await audit(req, { action: "anonymization.approve", resourceType: "anonymization", resourceId: String(a._id) });
  res.json({ anonymization: view(a), note: "Approved by you after review. Automated detection can miss personal information; you remain responsible for what you share." });
}));

r.get("/:id/export", asyncH(async (req, res) => {
  const a = await loadAnon(req, true);
  const pages = (a.anonymizedPages as any[]) ?? [];
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = pages.map((p) => `<h3>Page ${p.page}</h3>${String(p.text).split(/\n{2,}/).map((x) => `<p>${esc(x)}</p>`).join("")}`).join("");
  const out = await aiJson<{ pdf_base64: string }>("/render/html", { html, header: `Anonymised copy (${a.status}) · ${a.documentTitle ?? ""}`, footer_note: "Anonymised by NyāyaMitra; original preserved separately" });
  a.history.push({ at: new Date(), userId: new Types.ObjectId(req.user!.id), action: "exported", detail: {} });
  await a.save();
  res.setHeader("content-type", "application/pdf");
  res.setHeader("content-disposition", `attachment; filename="anonymised-${a._id}.pdf"`);
  res.setHeader("cache-control", "private, no-store");
  res.send(Buffer.from(out.pdf_base64, "base64"));
}));

export default r;
