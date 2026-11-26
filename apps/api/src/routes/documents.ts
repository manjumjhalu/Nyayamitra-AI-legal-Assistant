import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { config } from "../config.js";
import { HttpError, requireAuth, requirePerm } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Case, Citation, Doc, LegalEntity, RESTRICTED_CATEGORIES, RestrictedAuditLog } from "../models/index.js";
import { caseFilter, getCaseForUser, getDocForUser, markLocked } from "../services/access.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { kick } from "../services/ingestWorker.js";
import { createDocument, DuplicateDocError } from "../services/documentCreate.js";
import { load, remove } from "../services/storage.js";

const r = Router();
r.use(requireAuth);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });

const uploadMeta = z.object({
  repo: z.enum(["private", "public"]).default("private"),
  caseId: z.string().optional(),
  title: z.string().trim().min(1).max(300).optional(),
  court: z.string().trim().max(200).optional(),
  year: z.coerce.number().int().min(1850).max(2100).optional(),
  source: z.string().trim().max(300).optional(),
  sourceUrl: z.url().max(1000).optional(),
  license: z.string().trim().max(300).optional(),
  maskNames: z.enum(["true", "false"]).optional(),
  ocrLang: z.enum(["auto", "en", "kn"]).optional(),
  forceOcr: z.enum(["true", "false"]).optional(),
});

const listView = "-pages -processingLogs -pii.findings";

r.post("/", aiLimiter, upload.single("file"), asyncH(async (req, res) => {
  if (!req.file) throw new HttpError(400, "file is required (multipart field 'file')");
  const meta = parse(uploadMeta, req.body);
  try {
    const doc = await createDocument(req, req.file.buffer, req.file.originalname, {
      ...meta, maskNames: meta.maskNames === "true", forceOcr: meta.forceOcr === "true",
    });
    res.status(201).json({ document: { id: String(doc._id), title: doc.title, status: doc.status, repo: doc.repo, version: doc.version, approval: doc.approval } });
  } catch (e) {
    if (e instanceof DuplicateDocError) return res.status(409).json({ error: "duplicate document", duplicateOf: e.duplicateOf });
    throw e;
  }
}));

r.get("/", asyncH(async (req, res) => {
  const q = parse(z.object({ caseId: z.string().optional(), repo: z.enum(["private", "public"]).optional(), status: z.string().optional(),
    docType: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
  const u = req.user!;
  let f: any;
  if (q.repo === "public") f = { repo: "public", deletedAt: null, ...(u.role === "admin" ? {} : { approval: "approved" }) };
  else {
    f = { repo: "private", orgId: u.orgId, deletedAt: null };
    if (u.role === "judge") delete f.orgId; // judges: limited to assigned cases below (any tenant)
    if (q.caseId) { await getCaseForUser(u, q.caseId); f.caseId = q.caseId; }
    else if (u.role === "judge") f.caseId = { $in: (await Case.find(caseFilter(u)).select("_id").lean()).map((c) => c._id) };
    else if (u.role === "advocate") {
      const ids = (await Case.find(caseFilter(u)).select("_id").lean()).map((c) => c._id);
      f.$or = [{ ownerId: u.id }, { caseId: { $in: ids } }];
    }
  }
  if (q.status) f.status = q.status;
  if (q.docType) f.docType = q.docType;
  const docs = await Doc.find(f).select(listView).sort({ createdAt: -1 }).limit(q.limit).lean();
  res.json({ documents: (await markLocked(u, docs as any[])).map((d) => ({ ...d, id: String(d._id) })) });
}));

r.get("/:id", asyncH(async (req, res) => {
  const d = await getDocForUser(req.user!, String(req.params.id));
  const [entities, citations] = await Promise.all([
    LegalEntity.find({ documentId: d._id }).sort({ count: -1 }).limit(300).lean(),
    Citation.find({ documentId: d._id, engine: { $ne: "verification" } }).lean(),
  ]);
  await audit(req, { action: "document.view", resourceType: "document", resourceId: String(d._id) });
  res.json({ document: { ...d.toObject(), id: String(d._id) }, entities, citations });
}));

r.get("/:id/status", asyncH(async (req, res) => {
  const d = await getDocForUser(req.user!, String(req.params.id));
  res.json({ id: String(d._id), status: d.status, processingLogs: d.processingLogs, processingError: d.processingError, attempts: d.attempts });
}));

r.get("/:id/text", asyncH(async (req, res) => {
  const q = parse(z.object({ masked: z.enum(["true", "false"]).default("true") }), req.query);
  const d = await getDocForUser(req.user!, String(req.params.id), { withSecret: "+pageTexts +extractedText" });
  // original (unmasked) text only for the private owner org; public docs always masked
  const wantOriginal = q.masked === "false" && d.repo === "private";
  await audit(req, { action: wantOriginal ? "document.view_original_text" : "document.view_text", resourceType: "document", resourceId: String(d._id) });
  res.json({ pageTexts: wantOriginal ? null : d.pageTexts, text: wantOriginal ? d.extractedText : undefined });
}));

r.get("/:id/file", asyncH(async (req, res) => {
  const d = await getDocForUser(req.user!, String(req.params.id), { withSecret: "+storagePath" });
  const buf = await load(d.storagePath);
  await audit(req, { action: "document.download", resourceType: "document", resourceId: String(d._id) });
  res.setHeader("content-type", d.mimeType);
  res.setHeader("content-disposition", `inline; filename="${encodeURIComponent(d.originalName)}"`);
  res.setHeader("cache-control", "private, no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.send(buf);
}));

r.post("/:id/analyze", aiLimiter, asyncH(async (req, res) => {
  const { kind } = parse(z.object({ kind: z.enum(["summary", "fir", "charge_sheet", "judgment"]).default("summary") }), req.body);
  const d = await getDocForUser(req.user!, String(req.params.id));
  if (d.status !== "processed") throw new HttpError(409, "document is not processed yet");
  const out = await aiJson("/analyze", { doc_id: String(d._id), repo: d.repo, org_id: d.orgId ? String(d.orgId) : null, kind });
  await Doc.updateOne({ _id: d._id }, { $set: { [`analyses.${kind}`]: { ...out, at: new Date() } } });
  await audit(req, { action: `ai.analyze.${kind}`, resourceType: "document", resourceId: String(d._id),
    ai: { model: out.llm?.model, promptTokens: out.llm?.prompt_tokens, completionTokens: out.llm?.completion_tokens, latencyMs: out.llm?.latency_ms } });
  res.json(out);
}));

r.post("/:id/timeline", asyncH(async (req, res) => {
  const d = await getDocForUser(req.user!, String(req.params.id), { withSecret: "+pageTexts" });
  if (d.status !== "processed") throw new HttpError(409, "document is not processed yet");
  const out = await aiJson("/timeline", { page_texts: d.pageTexts });
  await Doc.updateOne({ _id: d._id }, { $set: { timeline: out.events } });
  res.json(out);
}));

r.post("/:id/similar", aiLimiter, asyncH(async (req, res) => {
  const d = await getDocForUser(req.user!, String(req.params.id));
  const body = parse(z.object({ includePublic: z.boolean().default(true), includePrivate: z.boolean().default(false), topK: z.number().int().min(1).max(30).default(10) }), req.body ?? {});
  const out = await aiJson("/similar", {
    doc: { doc_id: String(d._id), repo: d.repo, org_id: d.orgId ? String(d.orgId) : null },
    target_scope: { include_public: body.includePublic, include_private: body.includePrivate, org_id: req.user!.orgId },
    top_k: body.topK,
  });
  res.json(out);
}));

/** Restricted category (FIR, investigation records, charge sheet, witness statements, crime-scene photos, forensic reports). Uploader or admin only. */
r.patch("/:id/restricted", asyncH(async (req, res) => {
  const { category } = parse(z.object({ category: z.enum(RESTRICTED_CATEGORIES).nullable() }), req.body);
  const d = await getDocForUser(req.user!, String(req.params.id));
  if (d.repo !== "private") throw new HttpError(400, "only case documents can be restricted");
  if (String(d.ownerId) !== req.user!.id && req.user!.role !== "admin") throw new HttpError(403, "only the uploader or an administrator can change the restricted category");
  await Doc.updateOne({ _id: d._id }, { $set: { restrictedCategory: category ?? null } });
  await RestrictedAuditLog.create({ userId: req.user!.id, role: req.user!.role, action: "category.set", caseId: d.caseId, category: category ?? "none", resourceType: "document", resourceId: String(d._id) });
  await audit(req, { action: "document.restricted_category", resourceType: "document", resourceId: String(d._id), meta: { category } });
  res.json({ ok: true, restrictedCategory: category });
}));

r.post("/:id/reprocess", asyncH(async (req, res) => {
  const d = await getDocForUser(req.user!, String(req.params.id));
  if (String(d.ownerId) !== req.user!.id && req.user!.role !== "admin") throw new HttpError(403, "only the uploader or an admin can reprocess");
  await Doc.updateOne({ _id: d._id }, { $set: { status: "queued", attempts: 0, processingError: null } });
  await audit(req, { action: "document.reprocess", resourceType: "document", resourceId: String(d._id) });
  kick();
  res.json({ ok: true });
}));

r.delete("/:id", asyncH(async (req, res) => {
  const d = await getDocForUser(req.user!, String(req.params.id), { withSecret: "+storagePath" });
  if (String(d.ownerId) !== req.user!.id && req.user!.role !== "admin") throw new HttpError(403, "only the uploader or an admin can delete");
  await aiJson("/documents/delete", { doc_id: String(d._id), repo: d.repo, org_id: d.orgId ? String(d.orgId) : null }).catch(() => null);
  await remove(d.storagePath);
  await Doc.updateOne({ _id: d._id }, { $set: { deletedAt: new Date(), extractedText: null, maskedText: null, pageTexts: [] } });
  await Promise.all([LegalEntity.deleteMany({ documentId: d._id }), Citation.deleteMany({ documentId: d._id })]);
  await audit(req, { action: "document.delete", resourceType: "document", resourceId: String(d._id) });
  res.json({ ok: true });
}));

export default r;
export const _perm = requirePerm;
