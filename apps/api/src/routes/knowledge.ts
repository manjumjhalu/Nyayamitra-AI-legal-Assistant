/**
 * Advocate Knowledge Exchange + secure time-limited sharing.
 *
 * Publication rules (enforced here, not in the UI):
 *  - nothing is public by default: contributions start as drafts;
 *  - text is screened for personal information (OpenNyAI NER + identifier detection) at publication; anything
 *    detected must be anonymised or explicitly kept by the owner, who must confirm the review;
 *  - a shared document must be an APPROVED anonymisation owned by the contributor (never the original file);
 *  - case summaries must come from a concluded case (closed or disposed) the contributor acted in.
 * Access to restricted contributions: request → conflict-of-interest screening → owner approval with expiry →
 * a share record plus a signed token naming it. Every access re-validates the token signature, the share record
 * (not revoked, not expired), the grantee and the contribution status, and is logged.
 */
import crypto from "node:crypto";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config.js";
import { HttpError, requireAuth, requireRole } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Anonymization, CONTRIBUTION_KINDS, ConflictCheck, DocumentShare, KnowledgeContribution, ShareAccessLog, ShareRequest, Types, User, isValidId } from "../models/index.js";
import { getCaseForUser } from "../services/access.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { screenForContribution } from "../services/conflict.js";

const r = Router();
r.use(requireAuth, requireRole("advocate", "researcher", "admin"));
const objId = z.string().refine(isValidId, "invalid id");
const SHARE_SECRET = crypto.createHmac("sha256", config.jwtAccessSecret).update("nyayamitra:share-token:v1").digest();
const MAX_SHARE_DAYS = 90;

const publicView = (c: any, opts: { full: boolean; mine: boolean }) => {
  const { sourceCaseId, sourceParties, body, ...rest } = c; // never expose the source matter to others
  return { ...rest, id: String(c._id), body: opts.full ? body : undefined, mine: opts.mine,
    ...(opts.mine ? { sourceCaseId: sourceCaseId ? String(sourceCaseId) : undefined } : {}) };
};

async function loadOwn(req: any) {
  const id = String(req.params.id);
  if (!isValidId(id)) throw new HttpError(400, "invalid id");
  const c = await KnowledgeContribution.findOne({ _id: id, ownerId: req.user.id }).select("+sourceCaseId +sourceParties");
  if (!c) throw new HttpError(404, "contribution not found");
  return c;
}

/* ---------------- contribute ---------------- */
const contribBody = z.object({
  kind: z.enum(CONTRIBUTION_KINDS), title: z.string().trim().min(5).max(300), summary: z.string().max(4000).default(""), body: z.string().max(60000).default(""),
  legalIssues: z.array(z.string().trim().min(2).max(300)).max(20).default([]), statutes: z.array(z.string().trim().min(2).max(60)).max(40).default([]),
  citations: z.array(z.string().trim().min(2).max(300)).max(60).default([]), court: z.string().trim().max(200).optional(), caseType: z.string().trim().max(40).optional(),
  year: z.number().int().min(1950).max(2100).optional(), sourceCaseId: objId.optional(), anonymizationId: objId.optional(),
  visibility: z.enum(["open", "restricted"]).default("restricted"), synthetic: z.boolean().default(false),
});

r.post("/", requireRole("advocate"), asyncH(async (req, res) => {
  const b = parse(contribBody, req.body);
  let sourceParties;
  if (b.sourceCaseId) {
    const c = await getCaseForUser(req.user!, b.sourceCaseId);
    if (b.kind === "case_summary" && !(c.status === "closed" || c.stage === "disposed")) throw new HttpError(400, "case summaries can only be contributed from concluded (closed or disposed) cases");
    sourceParties = { client: c.client, opposingParty: c.opposingParty, firNumber: c.firNumber, caseNumber: c.caseNumber };
    b.court ??= c.court ?? undefined; b.caseType ??= c.caseType ?? undefined;
  } else if (b.kind === "case_summary") throw new HttpError(400, "choose the concluded case this summary comes from");
  if (b.kind === "document" && !b.anonymizationId) throw new HttpError(400, "attach an approved anonymised document");
  const c = await KnowledgeContribution.create({ ...b, ownerId: req.user!.id, orgId: req.user!.orgId, sourceParties, status: "draft" });
  await audit(req, { action: "knowledge.create", resourceType: "knowledge_contribution", resourceId: String(c._id), meta: { kind: b.kind } });
  res.status(201).json({ contribution: publicView(c.toObject(), { full: true, mine: true }) });
}));

r.patch("/:id", requireRole("advocate"), asyncH(async (req, res) => {
  const c = await loadOwn(req);
  const parsed = parse(contribBody.partial().omit({ sourceCaseId: true }), req.body);
  // zod applies .default() values even under .partial(): keep only the fields the client actually sent
  const b = Object.fromEntries(Object.entries(parsed).filter(([k]) => Object.prototype.hasOwnProperty.call(req.body ?? {}, k)));
  Object.assign(c, b);
  if (c.status === "published") { c.status = "draft"; c.publishedAt = undefined; } // edits require re-screening before re-publication
  await c.save();
  res.json({ contribution: publicView(c.toObject(), { full: true, mine: true }) });
}));

/** Screens the text for personal information; returns findings and an anonymised version for the owner to accept. */
r.post("/:id/screen", requireRole("advocate"), aiLimiter, asyncH(async (req, res) => {
  const c = await loadOwn(req);
  const out = await aiJson("/modules/anonymize", { page_texts: [{ page: 1, text: c.title }, { page: 2, text: c.summary }, { page: 3, text: c.body }], use_ner: true }, 10 * 60_000);
  res.json({ detected: out.entities.filter((e: any) => e.masked), anonymized: { title: out.pages[0].text, summary: out.pages[1].text, body: out.pages[2].text },
    engine: out.ner_engine, confidence: out.masking_confidence, warning: out.warning });
}));

r.post("/:id/publish", requireRole("advocate"), aiLimiter, asyncH(async (req, res) => {
  const c = await loadOwn(req);
  const { confirmation, keepValues } = parse(z.object({ confirmation: z.string().trim().min(10).max(500), keepValues: z.array(z.string().max(300)).max(200).default([]) }), req.body);
  if (c.kind === "document" || c.anonymizationId) {
    const a = await Anonymization.findOne({ _id: c.anonymizationId, ownerId: req.user!.id }).lean();
    if (!a || a.status !== "approved") throw new HttpError(409, "the attached document must be an anonymisation you approved");
  }
  const out = await aiJson("/modules/anonymize", { page_texts: [{ page: 1, text: c.title }, { page: 2, text: c.summary }, { page: 3, text: c.body }], keep_values: keepValues, use_ner: true }, 10 * 60_000);
  const flagged = out.entities.filter((e: any) => e.masked);
  if (flagged.length) {
    return res.status(409).json({ error: "personal information detected: anonymise the text (or mark values you deliberately keep) before publishing",
      detected: flagged.map((e: any) => ({ type: e.type, text: e.text, confidence: e.confidence })), anonymized: { title: out.pages[0].text, summary: out.pages[1].text, body: out.pages[2].text } });
  }
  c.status = "published"; c.publishedAt = new Date();
  c.piiCheck = { checkedAt: new Date(), detected: out.summary.detected, residual: out.residual_identifiers.length, engine: out.ner_engine };
  c.ownerConfirmation = { at: new Date(), text: confirmation };
  if (/\bSYNTHETIC\b|\bTEST FIXTURE\b|\bDEMO\b/i.test(`${c.title} ${c.summary} ${c.body}`)) c.synthetic = true;
  await c.save();
  await audit(req, { action: "knowledge.publish", resourceType: "knowledge_contribution", resourceId: String(c._id), meta: { kept: keepValues.length } });
  res.json({ contribution: publicView(c.toObject(), { full: true, mine: true }) });
}));

r.post("/:id/withdraw", requireRole("advocate"), asyncH(async (req, res) => {
  const c = await loadOwn(req);
  c.status = "withdrawn";
  await c.save();
  await DocumentShare.updateMany({ contributionId: c._id, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: req.user!.id, revokeReason: "contribution withdrawn" } });
  await audit(req, { action: "knowledge.withdraw", resourceType: "knowledge_contribution", resourceId: String(c._id) });
  res.json({ ok: true });
}));

/* ---------------- discover ---------------- */
r.get("/", asyncH(async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(200).optional(), issue: z.string().max(200).optional(), statute: z.string().max(60).optional(), court: z.string().max(200).optional(),
    caseType: z.string().max(40).optional(), kind: z.enum(CONTRIBUTION_KINDS).optional(), mine: z.enum(["true", "false"]).default("false") }), req.query);
  const f: any = q.mine === "true" ? { ownerId: req.user!.id } : { status: "published" };
  if (q.q) f.$text = { $search: q.q };
  const rx = (s: string) => ({ $regex: s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" });
  if (q.issue) f.legalIssues = rx(q.issue);
  if (q.statute) f.statutes = rx(q.statute);
  if (q.court) f.court = rx(q.court);
  if (q.caseType) f.caseType = q.caseType;
  if (q.kind) f.kind = q.kind;
  const list = await KnowledgeContribution.find(f, q.q ? { score: { $meta: "textScore" } } : {}).sort(q.q ? { score: { $meta: "textScore" } } : { publishedAt: -1, updatedAt: -1 }).limit(100).lean();
  const owners = new Map((await User.find({ _id: { $in: list.map((c) => c.ownerId) } }).select("name").lean()).map((u) => [String(u._id), u.name]));
  const myShares = new Set((await DocumentShare.find({ granteeId: req.user!.id, revokedAt: null, expiresAt: { $gt: new Date() } }).select("contributionId").lean()).map((s) => String(s.contributionId)));
  res.json({ contributions: list.map((c) => {
    const mine = String(c.ownerId) === req.user!.id;
    return { ...publicView(c, { full: mine || c.visibility === "open", mine }), contributor: owners.get(String(c.ownerId)), hasAccess: mine || c.visibility === "open" || myShares.has(String(c._id)) };
  }) });
}));

async function canRead(req: any, c: any) {
  if (String(c.ownerId) === req.user.id) return { ok: true, basis: "owner" };
  if (c.status !== "published") return { ok: false, basis: "not published" };
  if (c.visibility === "open") return { ok: true, basis: "open contribution" };
  return { ok: false, basis: "restricted: request access" };
}

r.get("/:id", asyncH(async (req, res) => {
  const id = String(req.params.id);
  if (!isValidId(id)) throw new HttpError(400, "invalid id");
  const c = await KnowledgeContribution.findById(id).lean();
  if (!c || (c.status !== "published" && String(c.ownerId) !== req.user!.id)) throw new HttpError(404, "contribution not found");
  const access = await canRead(req, c);
  const mine = String(c.ownerId) === req.user!.id;
  let attachment = null;
  if (access.ok && c.anonymizationId) {
    const a = await Anonymization.findById(c.anonymizationId).select("+anonymizedPages documentTitle status").lean();
    if (a?.status === "approved") attachment = { pages: a.anonymizedPages, title: a.documentTitle };
  }
  if (access.ok && !mine) await KnowledgeContribution.updateOne({ _id: c._id }, { $inc: { views: 1 } });
  const myRequest = mine ? null : await ShareRequest.findOne({ contributionId: c._id, requesterId: req.user!.id }).sort({ createdAt: -1 }).lean();
  res.json({ contribution: publicView(c, { full: access.ok, mine }), access, attachment, myRequest });
}));

/** Related materials: overlap of statutes and legal issues, then same case type / court. */
r.get("/:id/related", asyncH(async (req, res) => {
  const c = await KnowledgeContribution.findById(String(req.params.id)).lean();
  if (!c || (c.status !== "published" && String(c.ownerId) !== req.user!.id)) throw new HttpError(404, "contribution not found");
  const cands = await KnowledgeContribution.find({ _id: { $ne: c._id }, status: "published", $or: [{ statutes: { $in: c.statutes } }, { legalIssues: { $in: c.legalIssues } }, { caseType: c.caseType }] }).limit(200).lean();
  const score = (x: any) => (x.statutes ?? []).filter((s: string) => c.statutes.includes(s)).length * 3 + (x.legalIssues ?? []).filter((s: string) => c.legalIssues.includes(s)).length * 3
    + (x.caseType && x.caseType === c.caseType ? 1 : 0) + (x.court && x.court === c.court ? 1 : 0);
  res.json({ related: cands.map((x) => ({ id: String(x._id), title: x.title, kind: x.kind, statutes: x.statutes, caseType: x.caseType, court: x.court, synthetic: x.synthetic, score: score(x) }))
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 10), basis: "shared statutes and legal issues (3 points each), same case type / court (1 point)" });
}));

/* ---------------- access requests (with conflict screening) ---------------- */
r.post("/:id/request-access", requireRole("advocate"), asyncH(async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(10).max(2000) }), req.body);
  const c = await KnowledgeContribution.findById(String(req.params.id)).select("+sourceParties +sourceCaseId").lean();
  if (!c || c.status !== "published") throw new HttpError(404, "contribution not found");
  if (String(c.ownerId) === req.user!.id) throw new HttpError(400, "this is your own contribution");
  if (c.visibility === "open") throw new HttpError(400, "this contribution is open; no request is needed");
  if (await ShareRequest.findOne({ contributionId: c._id, requesterId: req.user!.id, status: { $in: ["pending", "needs_conflict_review", "blocked_conflict"] } }))
    throw new HttpError(409, "you already have an open request for this contribution");
  const s = await screenForContribution(req.user!.id, String(c._id), { ...(c.sourceParties as any ?? {}), caseId: c.sourceCaseId });
  const status = s.result === "conflict" ? "blocked_conflict" : s.result === "possible" ? "needs_conflict_review" : "pending";
  const x = await ShareRequest.create({ contributionId: c._id, requesterId: req.user!.id, ownerId: c.ownerId, reason, status, conflictCheckId: (s as any).checkId });
  await audit(req, { action: "knowledge.request_access", resourceType: "share_request", resourceId: String(x._id), meta: { conflict: s.result } });
  res.status(201).json({ request: { ...x.toObject(), id: String(x._id) }, conflict: { result: s.result, matches: s.matches, priorReview: (s as any).priorReview },
    note: s.result === "conflict" ? "Access blocked automatically: a conflict rule matched one of your active matters. You can ask for an authorised review if the match is wrong." : undefined });
}));

r.get("/requests/incoming", requireRole("advocate"), asyncH(async (req, res) => {
  const list = await ShareRequest.find({ ownerId: req.user!.id }).sort({ createdAt: -1 }).limit(200).lean();
  const users = new Map((await User.find({ _id: { $in: list.map((x) => x.requesterId) } }).select("name email").lean()).map((u) => [String(u._id), u]));
  const contribs = new Map((await KnowledgeContribution.find({ _id: { $in: list.map((x) => x.contributionId) } }).select("title").lean()).map((c) => [String(c._id), c.title]));
  const checks = new Map((await ConflictCheck.find({ _id: { $in: list.map((x) => x.conflictCheckId).filter(Boolean) } }).lean()).map((k) => [String(k._id), k]));
  res.json({ requests: list.map((x) => {
    const k: any = x.conflictCheckId ? checks.get(String(x.conflictCheckId)) : null;
    // owner sees the outcome and the rule, not the requester's matter details
    return { ...x, id: String(x._id), requester: users.get(String(x.requesterId)), contributionTitle: contribs.get(String(x.contributionId)),
      conflict: k ? { result: k.result, review: k.review?.status, rules: [...new Set((k.matches ?? []).map((m: any) => m.reason))] } : null };
  }) });
}));

r.get("/requests/outgoing", asyncH(async (req, res) => {
  const list = await ShareRequest.find({ requesterId: req.user!.id }).sort({ createdAt: -1 }).limit(200).lean();
  const contribs = new Map((await KnowledgeContribution.find({ _id: { $in: list.map((x) => x.contributionId) } }).select("title").lean()).map((c) => [String(c._id), c.title]));
  const shares = new Map((await DocumentShare.find({ _id: { $in: list.map((x) => x.shareId).filter(Boolean) } }).lean()).map((s) => [String(s._id), s]));
  res.json({ requests: list.map((x) => {
    const s: any = x.shareId ? shares.get(String(x.shareId)) : null;
    return { ...x, id: String(x._id), contributionTitle: contribs.get(String(x.contributionId)),
      share: s ? { id: String(s._id), expiresAt: s.expiresAt, allowDownload: s.allowDownload, revoked: !!s.revokedAt, active: !s.revokedAt && s.expiresAt > new Date() } : null };
  }) });
}));

r.post("/requests/:id/decide", requireRole("advocate"), asyncH(async (req, res) => {
  const b = parse(z.object({ decision: z.enum(["approve", "reject"]), expiresAt: z.coerce.date().optional(), allowDownload: z.boolean().default(false),
    note: z.string().max(2000).optional(), acknowledgeConflictReview: z.boolean().default(false) }), req.body);
  const x = await ShareRequest.findOne({ _id: String(req.params.id), ownerId: req.user!.id });
  if (!x) throw new HttpError(404, "request not found");
  if (!["pending", "needs_conflict_review"].includes(x.status)) throw new HttpError(409, `request is ${x.status.replace(/_/g, " ")}`);
  if (b.decision === "approve") {
    if (x.status === "needs_conflict_review" && !b.acknowledgeConflictReview) throw new HttpError(409, "a possible conflict was found: review it and confirm before approving");
    if (!b.expiresAt) throw new HttpError(400, "set an expiry date for the access");
    const days = (b.expiresAt.getTime() - Date.now()) / 86400_000;
    if (days <= 0 || days > MAX_SHARE_DAYS) throw new HttpError(400, `expiry must be within the next ${MAX_SHARE_DAYS} days`);
    const s = await DocumentShare.create({ contributionId: x.contributionId, ownerId: req.user!.id, granteeId: x.requesterId, requestId: x._id,
      jti: crypto.randomUUID(), expiresAt: b.expiresAt, allowDownload: b.allowDownload });
    x.shareId = s._id;
    x.status = "approved";
  } else x.status = "rejected";
  x.decisionNote = b.note; x.decidedAt = new Date();
  await x.save();
  await audit(req, { action: `knowledge.request_${b.decision}`, resourceType: "share_request", resourceId: String(x._id), meta: { expiresAt: b.expiresAt, allowDownload: b.allowDownload } });
  res.json({ request: { ...x.toObject(), id: String(x._id) } });
}));

/* ---------------- shares (signed, scoped, time-limited; validated server-side on every use) ---------------- */
r.get("/shares/mine", asyncH(async (req, res) => {
  const list = await DocumentShare.find({ $or: [{ ownerId: req.user!.id }, { granteeId: req.user!.id }] }).sort({ createdAt: -1 }).limit(300).lean();
  const users = new Map((await User.find({ _id: { $in: list.flatMap((s) => [s.ownerId, s.granteeId]) } }).select("name").lean()).map((u) => [String(u._id), u.name]));
  const titles = new Map((await KnowledgeContribution.find({ _id: { $in: list.map((s) => s.contributionId) } }).select("title").lean()).map((c) => [String(c._id), c.title]));
  const now = new Date();
  res.json({ shares: list.map((s) => ({ id: String(s._id), contributionId: String(s.contributionId), contributionTitle: titles.get(String(s.contributionId)),
    role: String(s.ownerId) === req.user!.id ? "granted" : "received", owner: users.get(String(s.ownerId)), grantee: users.get(String(s.granteeId)),
    expiresAt: s.expiresAt, allowDownload: s.allowDownload, state: s.revokedAt ? "revoked" : s.expiresAt <= now ? "expired" : "active", revokeReason: s.revokeReason })) });
}));

/** Issues a short-lived signed token for the grantee (never longer than the share itself). */
r.post("/shares/:id/token", asyncH(async (req, res) => {
  const s = await DocumentShare.findOne({ _id: String(req.params.id), granteeId: req.user!.id }).lean();
  if (!s) throw new HttpError(404, "share not found");
  if (s.revokedAt || s.expiresAt <= new Date()) throw new HttpError(410, "this share has been revoked or has expired");
  const exp = Math.floor(Math.min(s.expiresAt.getTime(), Date.now() + 3600_000) / 1000); // token lasts ≤ 1 h, re-issued as needed
  const token = jwt.sign({ sub: req.user!.id, sid: String(s._id), cid: String(s.contributionId), scope: s.allowDownload ? "view download" : "view", exp },
    SHARE_SECRET, { jwtid: s.jti, audience: "nyayamitra-share", issuer: "nyayamitra" });
  res.json({ token, expiresAt: new Date(exp * 1000) });
}));

async function validateShare(req: any, token: string, need: "view" | "download") {
  const log = (shareId: any, cid: any, action: string, reason?: string) => ShareAccessLog.create({ shareId, contributionId: cid, userId: req.user.id, action, reason, ip: req.ip }).catch(() => undefined);
  let p: any;
  try { p = jwt.verify(token, SHARE_SECRET, { audience: "nyayamitra-share", issuer: "nyayamitra" }); }
  catch (e) { await log(undefined, undefined, "denied", `invalid token: ${(e as Error).message}`); throw new HttpError(401, "invalid or expired share token"); }
  const s = await DocumentShare.findOne({ _id: p.sid, jti: p.jti }).lean();
  const deny = async (msg: string, code = 403) => { await log(p.sid, p.cid, "denied", msg); throw new HttpError(code, msg); };
  if (!s) return deny("share not found", 404);
  if (String(s.granteeId) !== req.user.id || p.sub !== req.user.id) return deny("this share belongs to another user");
  if (s.revokedAt) return deny("access revoked", 410);
  if (s.expiresAt <= new Date()) return deny("access expired", 410);
  if (need === "download" && !s.allowDownload) return deny("download is not permitted for this share");
  const c = await KnowledgeContribution.findById(s.contributionId).lean();
  if (!c || c.status !== "published") return deny("the contribution is no longer published", 410);
  await log(s._id, c._id, need);
  return { s, c };
}

r.get("/shares/open", asyncH(async (req, res) => {
  const { token } = parse(z.object({ token: z.string().min(20).max(4000) }), req.query);
  const { s, c } = await validateShare(req, token, "view");
  let attachment = null;
  if (c.anonymizationId) {
    const a = await Anonymization.findById(c.anonymizationId).select("+anonymizedPages documentTitle status").lean();
    if (a?.status === "approved") attachment = { pages: a.anonymizedPages, title: a.documentTitle };
  }
  res.setHeader("cache-control", "private, no-store");
  res.json({ contribution: publicView(c, { full: true, mine: false }), attachment, share: { expiresAt: s.expiresAt, allowDownload: s.allowDownload } });
}));

r.get("/shares/download", asyncH(async (req, res) => {
  const { token } = parse(z.object({ token: z.string().min(20).max(4000) }), req.query);
  const { c } = await validateShare(req, token, "download");
  const a = c.anonymizationId ? await Anonymization.findById(c.anonymizationId).select("+anonymizedPages documentTitle status").lean() : null;
  const esc = (t: string) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<h2>${esc(c.title)}</h2><p>${esc(c.summary)}</p>${String(c.body ?? "").split(/\n{2,}/).map((x) => `<p>${esc(x)}</p>`).join("")}`
    + (a?.status === "approved" ? (a.anonymizedPages as any[]).map((p) => `<h3>Page ${p.page}</h3><p>${esc(p.text)}</p>`).join("") : "");
  const out = await aiJson<{ pdf_base64: string }>("/render/html", { html, header: `Shared via NyāyaMitra Knowledge Exchange · licensed to ${req.user!.name}`, footer_note: "Anonymised material; do not redistribute" });
  res.setHeader("content-type", "application/pdf");
  res.setHeader("content-disposition", `attachment; filename="shared-${c._id}.pdf"`);
  res.setHeader("cache-control", "private, no-store");
  res.send(Buffer.from(out.pdf_base64, "base64"));
}));

r.post("/shares/:id/revoke", asyncH(async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(500) }), req.body);
  const s = await DocumentShare.findOne({ _id: String(req.params.id), ...(req.user!.role === "admin" ? {} : { ownerId: req.user!.id }) });
  if (!s) throw new HttpError(404, "share not found");
  if (s.revokedAt) throw new HttpError(409, "already revoked");
  s.revokedAt = new Date(); s.revokedBy = new Types.ObjectId(req.user!.id); s.revokeReason = reason;
  await s.save();
  await audit(req, { action: "knowledge.share_revoke", resourceType: "document_share", resourceId: String(s._id) });
  res.json({ ok: true });
}));

r.get("/shares/:id/logs", asyncH(async (req, res) => {
  const s = await DocumentShare.findOne({ _id: String(req.params.id), ...(req.user!.role === "admin" ? {} : { $or: [{ ownerId: req.user!.id }, { granteeId: req.user!.id }] }) }).lean();
  if (!s) throw new HttpError(404, "share not found");
  const logs = await ShareAccessLog.find({ shareId: s._id }).sort({ at: -1 }).limit(500).lean();
  res.json({ logs: logs.map((l) => ({ ...l, id: String(l._id) })) });
}));

export default r;
export const _forTests = { SHARE_SECRET };
