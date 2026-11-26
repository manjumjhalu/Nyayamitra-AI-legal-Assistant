/**
 * Evidence Management.
 *  - Upload (multi-file), magic-byte validation, SHA-256, AES-GCM encrypted storage, versioning (originals
 *    are never overwritten or deleted — there is intentionally no delete endpoint).
 *  - Every metadata view, file access and change is written to evidence_access_logs; custody-relevant
 *    events go to the append-only, hash-chained chain_of_custody.
 *  - AI analysis (text/OCR/description/transcription/frames/entities) runs in a background queue.
 * These are management and integrity-tracking tools; they do not authenticate evidence or decide admissibility.
 */
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import type { AuthUser } from "../middleware/auth.js";
import { HttpError, requireAuth, requirePerm } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Case, ChainOfCustody, Doc, EVIDENCE_CATEGORIES, RESTRICTED_CATEGORIES, Evidence, EvidenceAccessLog, EvidenceVersion, Types, User, isValidId } from "../models/index.js";
import { assertRestrictedAccess, caseFilter, getCaseForUser, markLocked } from "../services/access.js";
import { aiJson, aiMultipart } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { appendCustody, checkVersion, loadVersion, logAccess, nextEvidenceId, sniffEvidence, storeVersion, verifyChain } from "../services/evidenceStore.js";
import { sendReport } from "../services/reports.js";
import { sha256 } from "../services/storage.js";

const r = Router();
r.use(requireAuth);
const MAX_MB = Number(process.env.EVIDENCE_MAX_MB ?? 200);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MB * 1024 * 1024, files: 10 } });
const objId = z.string().refine(isValidId, "invalid id");
const bool = z.enum(["true", "false"]).transform((v) => v === "true");

/* ---------------- background analysis worker ---------------- */
let running = false;
export function kickEvidence() {
  if (!running) void loop();
}
export function startEvidenceWorker() {
  void Evidence.updateMany({ status: "processing" }, { $set: { status: "queued" } }).then(kickEvidence);
}
async function loop() {
  running = true;
  try {
    for (;;) {
      const ev = await Evidence.findOneAndUpdate({ status: "queued", attempts: { $lt: 3 } }, { $set: { status: "processing" }, $inc: { attempts: 1 } }, { sort: { createdAt: 1 }, returnDocument: "after" });
      if (!ev) break;
      try {
        const v = await EvidenceVersion.findOne({ evidenceRef: ev._id, version: ev.currentVersion }).select("+storagePath");
        if (!v) throw new Error("current version file record missing");
        const buf = await loadVersion(v.storagePath);
        const o = ev.analysisOptions ?? {};
        const out = await aiMultipart("/modules/evidence/analyze", {
          mime: ev.mimeType, evidence_id: String(ev._id), org_id: String(ev.orgId), case_id: String(ev.caseId),
          ocr_lang: o.ocrLang ?? "auto", describe: o.describe ?? true, transcribe: o.transcribe ?? true, analyze_frames: o.analyzeFrames ?? false,
        }, buf, v.originalName ?? ev.originalName, ev.mimeType);
        const { text, pages, ...rest } = out;
        await Evidence.updateOne({ _id: ev._id }, { $set: { status: "analyzed", processingError: null, extractedText: String(text ?? "").slice(0, 2_000_000),
          analysis: { ...rest, pageCount: pages?.length ?? 0, textChars: String(text ?? "").length, version: ev.currentVersion, at: new Date() } } });
        await appendCustody(String(ev._id), String(ev.orgId), { action: "analyzed", actorId: String(ev.uploadedBy), actorName: "system (AI analysis)",
          details: { version: ev.currentVersion, steps: (rest.steps ?? []).map((s: any) => `${s.step}:${s.ok ? "ok" : "failed"}`) } });
      } catch (e) {
        const msg = (e as Error).message.slice(0, 500);
        const giveUp = (ev.attempts ?? 1) >= 3 || /unsupported/i.test(msg);
        await Evidence.updateOne({ _id: ev._id }, { $set: { status: giveUp ? "failed" : "queued", processingError: msg } });
        await audit(null, { action: "evidence.analysis_failed", resourceType: "evidence", resourceId: String(ev._id), status: "error", meta: { error: msg } });
        if (!giveUp) await new Promise((res) => setTimeout(res, 3000));
      }
    }
  } finally {
    running = false;
  }
}

/* ---------------- helpers ---------------- */
async function loadEvidence(user: AuthUser, id: string, write = false, select = "") {
  const f: any = isValidId(id) ? { _id: id } : /^EV-\d{4}-\d{6}$/.test(id) ? { evidenceId: id } : null;
  if (!f) throw new HttpError(400, "invalid evidence id");
  // judges are authorised per assigned case (any tenant); everyone else within their organisation
  const ev = await Evidence.findOne({ ...f, ...(user.role === "judge" ? {} : { orgId: user.orgId }) }).select(select);
  if (!ev) throw new HttpError(404, "evidence not found"); // other orgs: indistinguishable from not existing
  await getCaseForUser(user, String(ev.caseId), write);
  await assertRestrictedAccess(user, ev, "evidence");
  return ev;
}
const view = (e: any) => ({ ...e, id: String(e._id) });

async function accessibleCaseIds(user: AuthUser) {
  return (await Case.find(caseFilter(user)).select("_id").lean()).map((c) => c._id);
}

/* ---------------- list / search ---------------- */
r.get("/", requirePerm("evidence:read"), asyncH(async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(200).optional(), caseId: objId.optional(), category: z.enum(EVIDENCE_CATEGORIES).optional(),
    from: z.coerce.date().optional(), to: z.coerce.date().optional(), status: z.string().max(20).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }), req.query);
  const u = req.user!;
  const f: any = u.role === "judge" ? {} : { orgId: u.orgId };
  if (q.caseId) { await getCaseForUser(u, q.caseId); f.caseId = q.caseId; } else f.caseId = { $in: await accessibleCaseIds(u) };
  if (q.category) f.category = q.category;
  if (q.status) f.status = q.status;
  if (q.from || q.to) f.createdAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.q) {
    const rx = { $regex: q.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    f.$or = [{ evidenceId: rx }, { title: rx }, { originalName: rx }, { description: rx }, { tags: rx }];
  }
  const list = await Evidence.find(f).select("-analysis.dates -analysis.entities -analysis.transcript.segments").sort({ createdAt: -1 }).limit(q.limit).lean();
  const titles = new Map((await Case.find({ _id: { $in: list.map((e) => e.caseId) } }).select("title").lean()).map((c) => [String(c._id), c.title]));
  res.json({ evidence: (await markLocked(u, list as any[])).map((e) => ({ ...view(e), caseTitle: titles.get(String(e.caseId)) })), maxUploadMb: MAX_MB });
}));

r.post("/search/semantic", requirePerm("evidence:read"), aiLimiter, asyncH(async (req, res) => {
  const b = parse(z.object({ query: z.string().trim().min(2).max(1000), caseId: objId.optional() }), req.body);
  const u = req.user!;
  const ids = b.caseId ? [String((await getCaseForUser(u, b.caseId))._id)] : (await accessibleCaseIds(u)).map(String);
  if (!ids.length) return res.json({ hits: [] });
  // the vector index is tenant-scoped: query each tenant that owns one of the permitted cases
  const orgOf = new Map((await Case.find({ _id: { $in: ids } }).select("orgId").lean()).map((c) => [String(c._id), String(c.orgId)]));
  const byOrg = new Map<string, string[]>();
  for (const id of ids) { const o = orgOf.get(id)!; if (u.role === "judge" || o === u.orgId) byOrg.set(o, [...(byOrg.get(o) ?? []), id]); }
  const out = { hits: [] as any[] };
  for (const [org, cids] of byOrg) out.hits.push(...(await aiJson<{ hits: any[] }>("/modules/evidence/search", { query: b.query, org_id: org, case_ids: cids, k: 30 })).hits);
  out.hits.sort((x, y) => y.score - x.score);
  const evsAll = await Evidence.find({ _id: { $in: out.hits.map((h) => h.evidence_id).filter(isValidId) }, caseId: { $in: ids } })
    .select("evidenceId title category caseId mimeType createdAt restrictedCategory uploadedBy").lean();
  const evs = (await markLocked(u, evsAll as any[])).filter((e) => !e.locked); // locked restricted items never surface their text
  const byId = new Map(evs.map((e) => [String(e._id), e]));
  const seen = new Set<string>();
  const hits = out.hits.filter((h) => byId.has(h.evidence_id) && !seen.has(h.evidence_id) && seen.add(h.evidence_id))
    .map((h) => ({ ...h, evidence: view(byId.get(h.evidence_id)) }));
  await audit(req, { action: "evidence.semantic_search", meta: { results: hits.length, caseId: b.caseId } });
  res.json({ hits });
}));

/* ---------------- upload ---------------- */
r.post("/", requirePerm("evidence:write"), upload.array("files", 10), asyncH(async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) throw new HttpError(400, "attach at least one file (multipart field 'files')");
  const m = parse(z.object({
    caseId: objId, category: z.enum(EVIDENCE_CATEGORIES).optional(), title: z.string().trim().max(300).optional(),
    description: z.string().max(4000).optional(), sourceInfo: z.string().max(1000).optional(), tags: z.string().max(400).optional(),
    restrictedCategory: z.enum(RESTRICTED_CATEGORIES).optional(),
    describe: bool.default(true), transcribe: bool.default(true), analyzeFrames: bool.default(false), ocrLang: z.enum(["auto", "en", "kn"]).default("auto"),
    analyze: bool.default(true),
  }), req.body);
  const u = req.user!;
  const c = await getCaseForUser(u, m.caseId, true);
  const results: any[] = [];
  for (const f of files) {
    try {
      const spec = sniffEvidence(f.buffer);
      const hash = sha256(f.buffer);
      const dup = await Evidence.findOne({ caseId: c._id, sha256: hash }).select("evidenceId").lean();
      if (dup) { results.push({ file: f.originalname, error: `identical file already registered as ${dup.evidenceId}`, duplicateOf: dup.evidenceId }); continue; }
      const _id = new Types.ObjectId();
      const storagePath = await storeVersion(u.orgId, String(_id), 1, spec.ext, f.buffer);
      const evidenceId = await nextEvidenceId();
      const ev = await Evidence.create({
        _id, evidenceId, orgId: u.orgId, caseId: c._id, uploadedBy: u.id, custodianId: u.id, category: (m.category ?? spec.category) as (typeof EVIDENCE_CATEGORIES)[number],
        restrictedCategory: m.restrictedCategory,
        title: (files.length === 1 && m.title) ? m.title : f.originalname.replace(/\.[^.]+$/, "").slice(0, 300), description: m.description, sourceInfo: m.sourceInfo,
        originalName: f.originalname.slice(0, 300), mimeType: spec.mime, format: spec.ext.slice(1).toUpperCase(), sizeBytes: f.size, sha256: hash,
        tags: (m.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean).slice(0, 20),
        status: m.analyze ? "queued" : "stored", analysisOptions: { describe: m.describe, transcribe: m.transcribe, analyzeFrames: m.analyzeFrames, ocrLang: m.ocrLang },
      });
      await EvidenceVersion.create({ evidenceRef: _id, orgId: u.orgId, version: 1, sha256: hash, sizeBytes: f.size, mimeType: spec.mime, originalName: f.originalname.slice(0, 300), storagePath, uploadedBy: u.id, reason: "original upload" });
      await appendCustody(String(_id), u.orgId, { action: "uploaded", actorId: u.id, actorName: u.name, toCustodianId: u.id,
        details: { version: 1, sha256: hash, sizeBytes: f.size, mime: spec.mime, originalName: f.originalname.slice(0, 300), sourceInfo: m.sourceInfo ?? null } });
      await logAccess(req, ev, "upload", 1);
      await audit(req, { action: "evidence.upload", resourceType: "evidence", resourceId: String(_id), meta: { evidenceId, caseId: m.caseId, sha256: hash, mime: spec.mime, sizeBytes: f.size } });
      results.push({ file: f.originalname, evidence: { id: String(_id), evidenceId, category: ev.category, status: ev.status, sha256: hash } });
    } catch (e) {
      results.push({ file: f.originalname, error: (e as Error).message });
    }
  }
  kickEvidence();
  const ok = results.filter((x) => x.evidence).length;
  res.status(ok ? 201 : 422).json({ results, stored: ok, rejected: results.length - ok });
}));

/* ---------------- read ---------------- */
r.get("/graph", requirePerm("evidence:read"), asyncH(async (req, res) => {
  const { caseId } = parse(z.object({ caseId: objId }), req.query);
  const c = await getCaseForUser(req.user!, caseId);
  const [docs, evs] = await Promise.all([
    Doc.find({ caseId: c._id, deletedAt: null }).select("title docType createdAt").lean(),
    Evidence.find({ caseId: c._id, orgId: c.orgId }).select("evidenceId title category links restrictedCategory").lean(),
  ]);
  res.json({
    case: { id: String(c._id), title: c.title },
    documents: docs.map((d) => ({ id: String(d._id), title: d.title, docType: d.docType })),
    evidence: evs.map((e) => ({ id: String(e._id), evidenceId: e.evidenceId, title: e.title, category: e.category })),
    links: evs.flatMap((e) => (e.links ?? []).map((l) => ({ evidence: String(e._id), document: String(l.documentId), type: l.type, note: l.note }))),
  });
}));

r.get("/:id", requirePerm("evidence:read"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id));
  const [versions, custodian, uploader, linkedDocs, caseDoc] = await Promise.all([
    EvidenceVersion.find({ evidenceRef: ev._id }).sort({ version: 1 }).lean(),
    User.findById(ev.custodianId).select("name email").lean(),
    User.findById(ev.uploadedBy).select("name email").lean(),
    Doc.find({ _id: { $in: (ev.links ?? []).map((l) => l.documentId) } }).select("title docType").lean(),
    Case.findById(ev.caseId).select("title caseNumber").lean(),
  ]);
  await logAccess(req, ev, "view_metadata");
  const titles = new Map(linkedDocs.map((d) => [String(d._id), d]));
  res.json({
    evidence: { ...view(ev.toObject()), caseTitle: caseDoc?.title, custodian: custodian ? { id: String(custodian._id), name: custodian.name, email: custodian.email } : null,
      uploader: uploader ? { id: String(uploader._id), name: uploader.name } : null,
      links: (ev.links ?? []).map((l: any) => ({ id: String(l._id), type: l.type, documentId: String(l.documentId), note: l.note, at: l.at, title: titles.get(String(l.documentId))?.title, docType: titles.get(String(l.documentId))?.docType })) },
    versions: versions.map((v) => ({ ...v, id: String(v._id) })),
  });
}));

r.get("/:id/text", requirePerm("evidence:read"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id), false, "+extractedText");
  await logAccess(req, ev, "view_extracted_text");
  res.json({ text: ev.extractedText ?? "" });
}));

r.get("/:id/file", requirePerm("evidence:read"), asyncH(async (req, res) => {
  const q = parse(z.object({ version: z.coerce.number().int().min(1).optional(), download: z.enum(["1", "0"]).default("0") }), req.query);
  const ev = await loadEvidence(req.user!, String(req.params.id));
  const version = q.version ?? ev.currentVersion;
  const v = await EvidenceVersion.findOne({ evidenceRef: ev._id, version }).select("+storagePath");
  if (!v) throw new HttpError(404, "version not found");
  const buf = await loadVersion(v.storagePath);
  const ok = sha256(buf) === v.sha256;
  const dl = q.download === "1";
  await logAccess(req, ev, dl ? "download" : "preview", version, { integrityOk: ok });
  await appendCustody(String(ev._id), String(ev.orgId), { action: dl ? "downloaded" : "accessed", actorId: req.user!.id, actorName: req.user!.name, details: { version, integrityOk: ok } });
  if (!ok) throw new HttpError(409, "integrity check failed for this version: stored content does not match its recorded SHA-256");
  res.setHeader("content-type", v.mimeType ?? ev.mimeType);
  res.setHeader("content-disposition", `${dl ? "attachment" : "inline"}; filename="${encodeURIComponent(v.originalName ?? ev.originalName)}"`);
  res.setHeader("cache-control", "private, no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-evidence-sha256", v.sha256);
  res.send(buf);
}));

r.get("/:id/custody", requirePerm("evidence:read"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id));
  const [entries, chain] = await Promise.all([ChainOfCustody.find({ evidenceRef: ev._id }).sort({ seq: 1 }).lean(), verifyChain(String(ev._id))]);
  const users = new Map((await User.find({ _id: { $in: [...new Set(entries.flatMap((e) => [e.fromCustodianId, e.toCustodianId].filter(Boolean)).map(String))] } }).select("name").lean()).map((x) => [String(x._id), x.name]));
  await logAccess(req, ev, "view_custody");
  res.json({ chain, entries: entries.map((e) => ({ ...e, id: String(e._id), fromName: e.fromCustodianId ? users.get(String(e.fromCustodianId)) : undefined, toName: e.toCustodianId ? users.get(String(e.toCustodianId)) : undefined })) });
}));

r.get("/:id/access-logs", requirePerm("evidence:read"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id));
  const logs = await EvidenceAccessLog.find({ evidenceRef: ev._id }).sort({ at: -1 }).limit(300).lean();
  const users = new Map((await User.find({ _id: { $in: [...new Set(logs.map((l) => String(l.userId)))] } }).select("name role").lean()).map((x) => [String(x._id), x]));
  res.json({ logs: logs.map((l) => ({ ...l, id: String(l._id), userName: users.get(String(l.userId))?.name, userRole: users.get(String(l.userId))?.role })) });
}));

r.get("/:id/related-documents", requirePerm("evidence:read"), aiLimiter, asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id), false, "+extractedText");
  const docs = (await Doc.find({ caseId: ev.caseId, orgId: ev.orgId, deletedAt: null, status: "processed" }).select("title docType restrictedCategory ownerId caseId").lean() as any[]);
  const permitted = (await markLocked(req.user!, docs)).filter((d) => !d.locked);
  const text = [ev.extractedText ?? "", (ev.analysis as any)?.description?.text ?? "", ...((ev.analysis as any)?.frames ?? []).map((f: any) => f.description ?? "")].join("\n").trim();
  if (!text) return res.json({ suggestions: [], note: "This evidence has no extracted text or description to compare with case documents yet." });
  const out = await aiJson<{ documents: any[] }>("/modules/evidence/related", { text, org_id: String(ev.orgId), doc_ids: permitted.map((d) => String(d._id)) });
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  res.json({ suggestions: out.documents.map((x) => ({ ...x, title: byId.get(x.document_id)?.title, docType: byId.get(x.document_id)?.docType })),
    note: "Suggestions are ranked by InLegal-SBERT similarity. Confirm a link only after checking the document." });
}));

/* ---------------- write ---------------- */
r.patch("/:id", requirePerm("evidence:write"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id), true);
  const b = parse(z.object({ title: z.string().trim().min(1).max(300).optional(), description: z.string().max(4000).optional(), sourceInfo: z.string().max(1000).optional(),
    category: z.enum(EVIDENCE_CATEGORIES).optional(), tags: z.array(z.string().trim().max(40)).max(20).optional(),
    restrictedCategory: z.enum(RESTRICTED_CATEGORIES).nullable().optional() }), req.body);
  if (b.restrictedCategory !== undefined && String(ev.uploadedBy) !== req.user!.id && req.user!.role !== "admin")
    throw new HttpError(403, "only the uploader or an administrator can change the restricted category");
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, v] of Object.entries(b)) { const old = (ev as any)[k]; if (JSON.stringify(old) !== JSON.stringify(v)) changes[k] = { from: Array.isArray(old) ? [...old] : old ?? null, to: v }; }
  if (!Object.keys(changes).length) return res.json({ evidence: view(ev.toObject()), changed: [] });
  Object.assign(ev, b);
  await ev.save();
  await appendCustody(String(ev._id), String(ev.orgId), { action: "metadata_updated", actorId: req.user!.id, actorName: req.user!.name, details: { changes } });
  await logAccess(req, ev, "update_metadata", undefined, { fields: Object.keys(changes) });
  res.json({ evidence: view(ev.toObject()), changed: Object.keys(changes) });
}));

/** New version: stored alongside the original (never replacing it); reason is mandatory. */
r.post("/:id/versions", requirePerm("evidence:write"), upload.single("file"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id), true);
  if (!req.file) throw new HttpError(400, "file is required");
  const { reason, analyze } = parse(z.object({ reason: z.string().trim().min(5).max(1000), analyze: bool.default(true) }), req.body);
  const spec = sniffEvidence(req.file.buffer);
  const hash = sha256(req.file.buffer);
  const existing = await EvidenceVersion.findOne({ evidenceRef: ev._id, sha256: hash }).lean();
  if (existing) throw new HttpError(409, `this exact file is already version ${existing.version}`);
  const version = ev.currentVersion + 1;
  const storagePath = await storeVersion(String(ev.orgId), String(ev._id), version, spec.ext, req.file.buffer);
  await EvidenceVersion.create({ evidenceRef: ev._id, orgId: ev.orgId, version, sha256: hash, sizeBytes: req.file.size, mimeType: spec.mime, originalName: req.file.originalname.slice(0, 300), storagePath, uploadedBy: req.user!.id, reason });
  ev.currentVersion = version;
  if (analyze) { ev.status = "queued"; ev.attempts = 0; }
  await ev.save();
  await appendCustody(String(ev._id), String(ev.orgId), { action: "version_added", actorId: req.user!.id, actorName: req.user!.name, details: { version, sha256: hash, reason, mime: spec.mime, originalPreserved: true } });
  await logAccess(req, ev, "new_version", version);
  await audit(req, { action: "evidence.version_added", resourceType: "evidence", resourceId: String(ev._id), meta: { version, sha256: hash } });
  kickEvidence();
  res.status(201).json({ version, sha256: hash });
}));

r.post("/:id/verify-integrity", requirePerm("evidence:read"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id));
  const versions = await EvidenceVersion.find({ evidenceRef: ev._id }).select("+storagePath").sort({ version: 1 });
  const results = [];
  for (const v of versions) results.push({ version: v.version, expected: v.sha256, ...(await checkVersion(v.storagePath, v.sha256)) });
  const originalMatches = versions[0]?.sha256 === ev.sha256;
  const chain = await verifyChain(String(ev._id));
  const ok = results.every((x) => x.ok) && originalMatches && chain.ok;
  ev.lastIntegrityCheck = { at: new Date(), ok, by: new Types.ObjectId(req.user!.id) };
  await ev.save();
  await appendCustody(String(ev._id), String(ev.orgId), { action: "integrity_verified", actorId: req.user!.id, actorName: req.user!.name,
    integrity: { ok, expected: ev.sha256, actual: results[0]?.actual, version: 1 }, details: { versions: results.map((x) => ({ v: x.version, ok: x.ok })), custodyChainOk: chain.ok } });
  await logAccess(req, ev, "verify_integrity", undefined, { ok });
  res.json({ ok, versions: results, originalHashMatchesRecord: originalMatches, custodyChain: chain,
    note: "Checks that each stored file still matches the SHA-256 recorded at upload and that the custody chain is unbroken. This is not forensic authentication." });
}));

r.post("/:id/transfer", requirePerm("evidence:write"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id), true);
  const b = parse(z.object({ toEmail: z.email(), reason: z.string().trim().min(5).max(1000) }), req.body);
  const to = await User.findOne({ email: b.toEmail.toLowerCase(), orgId: req.user!.orgId, status: "active" });
  if (!to) throw new HttpError(404, "no active user with that email in your organization");
  await getCaseForUser({ id: String(to._id), orgId: req.user!.orgId, role: to.role as any, name: to.name, email: to.email }, String(ev.caseId), true)
    .catch(() => { throw new HttpError(400, "the recipient is not a member of this case; add them to the case first"); });
  if (String(ev.custodianId) === String(to._id)) throw new HttpError(409, "that user is already the custodian");
  const from = String(ev.custodianId);
  ev.custodianId = to._id;
  await ev.save();
  await appendCustody(String(ev._id), String(ev.orgId), { action: "transferred", actorId: req.user!.id, actorName: req.user!.name, fromCustodianId: from, toCustodianId: String(to._id), details: { reason: b.reason } });
  await logAccess(req, ev, "transfer", undefined, { to: String(to._id) });
  await audit(req, { action: "evidence.transfer", resourceType: "evidence", resourceId: String(ev._id), meta: { from, to: String(to._id) } });
  res.json({ ok: true, custodian: { id: String(to._id), name: to.name } });
}));

r.post("/:id/links", requirePerm("evidence:write"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id), true);
  const b = parse(z.object({ documentId: objId, type: z.enum(["fir", "charge_sheet", "statement", "judgment", "document"]), note: z.string().max(500).optional() }), req.body);
  const d = await Doc.findOne({ _id: b.documentId, caseId: ev.caseId, orgId: req.user!.orgId, deletedAt: null }).select("title").lean();
  if (!d) throw new HttpError(404, "document not found in this evidence's case");
  if ((ev.links ?? []).some((l) => String(l.documentId) === b.documentId && l.type === b.type)) throw new HttpError(409, "link already exists");
  ev.links.push({ type: b.type, documentId: new Types.ObjectId(b.documentId), note: b.note, linkedBy: new Types.ObjectId(req.user!.id), at: new Date() });
  await ev.save();
  await appendCustody(String(ev._id), String(ev.orgId), { action: "linked", actorId: req.user!.id, actorName: req.user!.name, details: { documentId: b.documentId, documentTitle: d.title, type: b.type } });
  await logAccess(req, ev, "link_document", undefined, { documentId: b.documentId, type: b.type });
  res.status(201).json({ links: ev.links });
}));

r.delete("/:id/links/:linkId", requirePerm("evidence:write"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id), true);
  const link = (ev.links ?? []).find((l: any) => String(l._id) === String(req.params.linkId));
  if (!link) throw new HttpError(404, "link not found");
  ev.links.pull(link._id);
  await ev.save();
  await appendCustody(String(ev._id), String(ev.orgId), { action: "linked", actorId: req.user!.id, actorName: req.user!.name, details: { removed: true, documentId: String(link.documentId), type: link.type } });
  await logAccess(req, ev, "unlink_document", undefined, { documentId: String(link.documentId) });
  res.json({ ok: true });
}));

r.post("/:id/reanalyze", requirePerm("evidence:write"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id), true);
  const b = parse(z.object({ describe: z.boolean().optional(), transcribe: z.boolean().optional(), analyzeFrames: z.boolean().optional(), ocrLang: z.enum(["auto", "en", "kn"]).optional() }), req.body ?? {});
  if (ev.status === "processing" || ev.status === "queued") throw new HttpError(409, "analysis is already queued or running");
  ev.analysisOptions = { ...(ev.analysisOptions as any)?.toObject?.() ?? ev.analysisOptions ?? {}, ...b } as any;
  ev.status = "queued";
  ev.attempts = 0;
  await ev.save();
  await logAccess(req, ev, "request_analysis", undefined, b);
  kickEvidence();
  res.json({ ok: true });
}));

r.get("/:id/custody/export", requirePerm("evidence:read"), asyncH(async (req, res) => {
  const ev = await loadEvidence(req.user!, String(req.params.id));
  const { format } = parse(z.object({ format: z.enum(["pdf", "docx"]).default("pdf") }), req.query);
  const [entries, chain, versions] = await Promise.all([ChainOfCustody.find({ evidenceRef: ev._id }).sort({ seq: 1 }).lean(), verifyChain(String(ev._id)), EvidenceVersion.find({ evidenceRef: ev._id }).sort({ version: 1 }).lean()]);
  await logAccess(req, ev, "export_custody", undefined, { format });
  await sendReport(res, format, `custody-${ev.evidenceId}`, {
    title: `Chain of custody — ${ev.evidenceId}`, subtitle: `${ev.title} · ${ev.category} · original SHA-256 ${ev.sha256}`,
    sections: [
      { heading: "Versions", table: { columns: ["Version", "SHA-256", "Size", "Uploaded", "Reason"], rows: versions.map((v) => [v.version, v.sha256, v.sizeBytes, (v as any).createdAt?.toISOString(), v.reason]), widths: [0.7, 4.2, 0.9, 1.8, 2] } },
      { heading: "Custody record (append-only, hash-chained)", table: { columns: ["#", "When (UTC)", "Action", "By", "Details", "Entry hash"],
        rows: entries.map((e) => [e.seq, e.at.toISOString(), e.action, e.actorName ?? String(e.actorId), JSON.stringify(e.details ?? e.integrity ?? {}).slice(0, 300), e.hash.slice(0, 16) + "…"]), widths: [0.4, 1.7, 1.2, 1.3, 3.6, 1.4] } },
      { heading: "Chain verification", paragraphs: [chain.ok ? `All ${chain.entries} entries link correctly; head hash ${chain.head}.` : `PROBLEMS FOUND: ${chain.problems.join("; ")}`] },
      { heading: "Important", paragraphs: ["This record documents handling within NyāyaMitra and the integrity of the stored file. It does not authenticate the evidence or establish admissibility; those require appropriate human and expert (forensic) review."] },
    ],
  });
}));

export default r;
