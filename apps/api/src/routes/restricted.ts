/**
 * Restricted document approval workflow.
 * Advocates request application-level access to restricted categories of a case they belong to; an
 * administrator reviews each category (approve / reject with reasons, optional expiry); approvals become
 * per-user, per-case, per-category permissions that can be revoked at any time (effective on the next
 * request — every access re-checks). Every step is written to restricted_document_audit_logs.
 *
 * Approval inside NyāyaMitra is not legal authority: restricted material must be lawfully obtained through
 * the police / court / statutory channels. The lawful basis is recorded with each request.
 */
import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncH, parse } from "../middleware/common.js";
import { Case, RESTRICTED_CATEGORIES, RestrictedAccessRequest, RestrictedAuditLog, RestrictedPermission, User, isValidId } from "../models/index.js";
import { getCaseForUser } from "../services/access.js";
import { audit } from "../services/audit.js";

const r = Router();
r.use(requireAuth);
const objId = z.string().refine(isValidId, "invalid id");
export const CATEGORY_LABEL: Record<string, string> = { fir: "FIR", police_investigation: "Police investigation records", charge_sheet: "Charge sheet",
  witness_statement: "Witness statements", crime_scene_photo: "Crime-scene photographs", forensic_report: "Forensic evidence and reports" };
const NOTICE = "Approval in NyāyaMitra grants application-level access only. It does not create legal authority to obtain or use restricted police or court material; that must come through lawful channels.";

const log = (req: any, action: string, extra: Record<string, unknown>) =>
  RestrictedAuditLog.create({ userId: req.user.id, role: req.user.role, action, ...extra }).catch(() => undefined);

/** Expire requests and permissions whose expiry has passed (also run periodically from server.ts). */
export async function sweepRestricted() {
  const now = new Date();
  const exp = await RestrictedAccessRequest.find({ status: { $in: ["approved", "partially_approved"] }, expiresAt: { $lte: now } }).select("_id").lean();
  if (exp.length) await RestrictedAccessRequest.updateMany({ _id: { $in: exp.map((x) => x._id) } }, { $set: { status: "expired" } });
  return exp.length;
}

const view = (x: any, users?: Map<string, any>, cases?: Map<string, any>) => ({ ...x, id: String(x._id),
  requester: users?.get(String(x.requesterId)), caseTitle: cases?.get(String(x.caseId))?.title, caseNumber: cases?.get(String(x.caseId))?.caseNumber });

r.get("/meta", (_req, res) => res.json({ categories: CATEGORY_LABEL, notice: NOTICE }));

/* ---------------- advocate: requests ---------------- */
r.post("/requests", requireRole("advocate"), asyncH(async (req, res) => {
  const b = parse(z.object({ caseId: objId, categories: z.array(z.enum(RESTRICTED_CATEGORIES)).min(1).max(6),
    reason: z.string().trim().min(10).max(2000), lawfulBasis: z.string().trim().min(5).max(1000) }), req.body);
  const c = await getCaseForUser(req.user!, b.caseId);
  const open = await RestrictedAccessRequest.findOne({ requesterId: req.user!.id, caseId: c._id, status: { $in: ["pending", "under_review"] } }).lean();
  if (open) throw new HttpError(409, "you already have an open request for this case");
  const x = await RestrictedAccessRequest.create({ requesterId: req.user!.id, requesterOrgId: req.user!.orgId, caseId: c._id, categories: [...new Set(b.categories)], reason: b.reason, lawfulBasis: b.lawfulBasis });
  await log(req, "request.create", { caseId: c._id, requestId: x._id, meta: { categories: x.categories } });
  await audit(req, { action: "restricted.request_create", resourceType: "restricted_access_request", resourceId: String(x._id) });
  res.status(201).json({ request: view(x.toObject()), notice: NOTICE });
}));

r.get("/requests", asyncH(async (req, res) => {
  await sweepRestricted();
  const q = parse(z.object({ status: z.enum(["pending", "under_review", "approved", "partially_approved", "rejected", "expired", "revoked"]).optional() }), req.query);
  const u = req.user!;
  if (u.role !== "admin" && u.role !== "advocate") throw new HttpError(403, "insufficient role");
  const f: any = u.role === "admin" ? {} : { requesterId: u.id };
  if (q.status) f.status = q.status;
  const list = await RestrictedAccessRequest.find(f).sort({ createdAt: -1 }).limit(300).lean();
  const users = new Map((await User.find({ _id: { $in: list.map((x) => x.requesterId) } }).select("name email").lean()).map((x) => [String(x._id), { name: x.name, email: x.email }]));
  const cases = new Map((await Case.find({ _id: { $in: list.map((x) => x.caseId) } }).select("title caseNumber").lean()).map((x) => [String(x._id), x]));
  res.json({ requests: list.map((x) => view(x, users, cases)), categories: CATEGORY_LABEL, notice: NOTICE });
}));

/* ---------------- admin: review ---------------- */
async function loadRequest(id: string) {
  if (!isValidId(id)) throw new HttpError(400, "invalid request id");
  const x = await RestrictedAccessRequest.findById(id);
  if (!x) throw new HttpError(404, "request not found");
  return x;
}

r.post("/requests/:id/start-review", requireRole("admin"), asyncH(async (req, res) => {
  const x = await loadRequest(String(req.params.id));
  if (x.status !== "pending") throw new HttpError(409, `request is ${x.status}`);
  x.status = "under_review"; x.reviewerId = req.user!.id as any;
  await x.save();
  await log(req, "request.under_review", { caseId: x.caseId, requestId: x._id });
  res.json({ request: view(x.toObject()) });
}));

r.post("/requests/:id/review", requireRole("admin"), asyncH(async (req, res) => {
  const x = await loadRequest(String(req.params.id));
  if (!["pending", "under_review"].includes(x.status)) throw new HttpError(409, `request is already ${x.status}`);
  const b = parse(z.object({
    decisions: z.array(z.object({ category: z.enum(RESTRICTED_CATEGORIES), decision: z.enum(["approved", "rejected"]), reason: z.string().trim().min(3).max(1000) })).min(1),
    expiresAt: z.coerce.date().optional(), note: z.string().max(2000).optional(),
  }), req.body);
  const requested = new Set(x.categories);
  if (b.decisions.some((d) => !requested.has(d.category))) throw new HttpError(400, "decisions may only cover requested categories");
  if (new Set(b.decisions.map((d) => d.category)).size !== requested.size) throw new HttpError(400, "decide every requested category");
  if (b.expiresAt && b.expiresAt <= new Date()) throw new HttpError(400, "expiry must be in the future");
  const approved = b.decisions.filter((d) => d.decision === "approved");
  x.decisions = b.decisions as any;
  x.status = approved.length === 0 ? "rejected" : approved.length === b.decisions.length ? "approved" : "partially_approved";
  x.reviewerId = req.user!.id as any; x.reviewedAt = new Date(); x.reviewNote = b.note; x.expiresAt = b.expiresAt;
  await x.save();
  for (const d of approved) {
    await RestrictedPermission.create({ userId: x.requesterId, caseId: x.caseId, category: d.category, requestId: x._id, grantedBy: req.user!.id, expiresAt: b.expiresAt });
  }
  await log(req, "request.review", { caseId: x.caseId, requestId: x._id, meta: { status: x.status, decisions: b.decisions, expiresAt: b.expiresAt } });
  await audit(req, { action: "restricted.request_review", resourceType: "restricted_access_request", resourceId: String(x._id), meta: { status: x.status } });
  res.json({ request: view(x.toObject()), notice: NOTICE });
}));

/* ---------------- permissions ---------------- */
r.get("/permissions", asyncH(async (req, res) => {
  const u = req.user!;
  if (u.role !== "admin" && u.role !== "advocate") throw new HttpError(403, "insufficient role");
  const q = parse(z.object({ caseId: objId.optional() }), req.query);
  const f: any = u.role === "admin" ? {} : { userId: u.id };
  if (q.caseId) f.caseId = q.caseId;
  const now = new Date();
  const list = await RestrictedPermission.find(f).sort({ createdAt: -1 }).limit(500).lean();
  const users = new Map((await User.find({ _id: { $in: list.map((x) => x.userId) } }).select("name email").lean()).map((x) => [String(x._id), x]));
  const cases = new Map((await Case.find({ _id: { $in: list.map((x) => x.caseId) } }).select("title").lean()).map((x) => [String(x._id), x.title]));
  res.json({ permissions: list.map((p) => ({ ...p, id: String(p._id), user: users.get(String(p.userId))?.name, userEmail: users.get(String(p.userId))?.email, caseTitle: cases.get(String(p.caseId)),
    state: p.revokedAt ? "revoked" : p.expiresAt && p.expiresAt <= now ? "expired" : "active" })) });
}));

r.post("/permissions/:id/revoke", requireRole("admin"), asyncH(async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(1000) }), req.body);
  const id = String(req.params.id);
  if (!isValidId(id)) throw new HttpError(400, "invalid permission id");
  const p = await RestrictedPermission.findById(id);
  if (!p) throw new HttpError(404, "permission not found");
  if (p.revokedAt) throw new HttpError(409, "already revoked");
  p.revokedAt = new Date(); p.revokedBy = req.user!.id as any; p.revokeReason = reason;
  await p.save();
  const remaining = await RestrictedPermission.countDocuments({ requestId: p.requestId, revokedAt: null });
  if (!remaining) await RestrictedAccessRequest.updateOne({ _id: p.requestId }, { $set: { status: "revoked" } });
  await log(req, "permission.revoke", { caseId: p.caseId, category: p.category, requestId: p.requestId, resourceType: "permission", resourceId: id, meta: { reason } });
  await audit(req, { action: "restricted.permission_revoke", resourceType: "restricted_permission", resourceId: id });
  res.json({ ok: true });
}));

r.get("/audit", requireRole("admin"), asyncH(async (req, res) => {
  const q = parse(z.object({ caseId: objId.optional(), action: z.string().max(40).optional() }), req.query);
  const f: any = {};
  if (q.caseId) f.caseId = q.caseId;
  if (q.action) f.action = q.action;
  const logs = await RestrictedAuditLog.find(f).sort({ at: -1 }).limit(500).lean();
  const users = new Map((await User.find({ _id: { $in: logs.map((l) => l.userId) } }).select("name role").lean()).map((x) => [String(x._id), x]));
  res.json({ logs: logs.map((l) => ({ ...l, id: String(l._id), userName: users.get(String(l.userId))?.name })) });
}));

export default r;
