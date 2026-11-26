/**
 * Server-side authorization for private material. Every route that touches a case, document or
 * conversation resolves it through these helpers. Client-side filtering is never trusted.
 *
 * Judges: access is by court assignment only (judge_assignments, mirrored in Case.judges), across
 * tenants, never organisation-wide. Restricted categories (FIR, police investigation records, charge
 * sheet, witness statements, crime-scene photographs, forensic reports) additionally require: being the
 * uploader, an active judge assignment authorising that category, or an approved, unexpired, unrevoked
 * restricted-document permission. Every restricted decision is written to restricted_document_audit_logs.
 */
import type { AuthUser } from "../middleware/auth.js";
import { HttpError } from "../middleware/auth.js";
import { Case, Doc, JudgeAssignment, RestrictedAuditLog, RestrictedPermission, isValidId, Types } from "../models/index.js";

export async function activeAssignment(user: AuthUser, caseId: any) {
  const a = await JudgeAssignment.findOne({ judgeId: user.id, caseId, status: "active" }).lean();
  if (!a) return null;
  if (a.validUntil && a.validUntil < new Date()) {
    // expired: take effect immediately and keep the mirror consistent
    await JudgeAssignment.updateOne({ _id: a._id }, { $set: { status: "revoked", revokedAt: new Date(), revokeReason: "authorisation expired" } });
    await Case.updateOne({ _id: caseId }, { $pull: { judges: new Types.ObjectId(user.id) } });
    return null;
  }
  return a;
}

export async function getCaseForUser(user: AuthUser, caseId: string, write = false) {
  if (!isValidId(caseId)) throw new HttpError(400, "invalid case id");
  if (user.role === "judge") {
    const c = await Case.findOne({ _id: caseId, judges: user.id });
    if (!c || !(await activeAssignment(user, c._id))) throw new HttpError(404, "case not found");
    if (write) throw new HttpError(403, "judges have read access to case records; use the Judge Workspace for notes and drafts");
    return c;
  }
  const c = await Case.findOne({ _id: caseId, orgId: user.orgId });
  if (!c) throw new HttpError(404, "case not found");
  const isMember = String(c.ownerId) === user.id || c.members.some((m) => String(m) === user.id);
  if (user.role !== "admin" && !isMember && (write || user.role === "advocate")) throw new HttpError(403, "not a member of this case");
  return c;
}

/** Mongo filter for cases visible to this user. Judges: assigned cases only (any tenant). */
export function caseFilter(user: AuthUser) {
  if (user.role === "judge") return { judges: new Types.ObjectId(user.id) };
  const base = { orgId: user.orgId };
  if (user.role === "admin" || user.role === "researcher") return base;
  return { ...base, $or: [{ ownerId: user.id }, { members: user.id }] };
}

/* ---------------- restricted categories ---------------- */
interface RestrictedItem { restrictedCategory?: string | null; caseId?: any; ownerId?: any; uploadedBy?: any; _id?: any }

/** Decides (without throwing) whether the user may open a restricted item; returns the basis. */
export async function restrictedDecision(user: AuthUser, item: RestrictedItem): Promise<{ allowed: boolean; basis: string }> {
  const cat = item.restrictedCategory;
  if (!cat) return { allowed: true, basis: "not restricted" };
  if (String(item.ownerId ?? item.uploadedBy ?? "") === user.id) return { allowed: true, basis: "uploader" };
  if (user.role === "admin") return { allowed: true, basis: "administrator" };
  if (!item.caseId) return { allowed: false, basis: "restricted item not linked to a case" };
  if (user.role === "judge") {
    const a = await activeAssignment(user, item.caseId);
    return a && (a.authorizedCategories ?? []).includes(cat as any)
      ? { allowed: true, basis: `judge assignment ${a._id}` } : { allowed: false, basis: "category not authorised in the judge's assignment" };
  }
  const now = new Date();
  const p = await RestrictedPermission.findOne({ userId: user.id, caseId: item.caseId, category: cat as any, revokedAt: null,
    $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }).lean();
  return p ? { allowed: true, basis: `permission ${p._id}` } : { allowed: false, basis: "no approved permission for this category" };
}

export async function assertRestrictedAccess(user: AuthUser, item: RestrictedItem, resourceType: string) {
  if (!item.restrictedCategory) return;
  const d = await restrictedDecision(user, item);
  await RestrictedAuditLog.create({ userId: user.id, role: user.role, action: d.allowed ? "access.granted" : "access.denied", caseId: item.caseId,
    category: item.restrictedCategory, resourceType, resourceId: String(item._id ?? ""), basis: d.basis }).catch(() => undefined);
  if (!d.allowed) throw new HttpError(403, `restricted ${String(item.restrictedCategory).replace(/_/g, " ")}: access requires approval (request it under Restricted access)`);
}

/** Marks items the user cannot open (lists still show that they exist, so access can be requested). */
export async function markLocked<T extends RestrictedItem>(user: AuthUser, items: T[]): Promise<(T & { locked?: boolean })[]> {
  const out = [];
  for (const it of items) out.push(it.restrictedCategory ? { ...it, locked: !(await restrictedDecision(user, it)).allowed } : it);
  return out;
}

export async function getDocForUser(user: AuthUser, docId: string, opts: { withSecret?: string } = {}) {
  if (!isValidId(docId)) throw new HttpError(400, "invalid document id");
  const q = Doc.findOne({ _id: docId, deletedAt: null });
  if (opts.withSecret) q.select(opts.withSecret);
  const d = await q;
  if (!d) throw new HttpError(404, "document not found");
  if (d.repo === "public") {
    if (d.approval !== "approved" && user.role !== "admin" && String(d.ownerId) !== user.id) throw new HttpError(404, "document not found");
    return d;
  }
  if (user.role === "judge") {
    if (!d.caseId) throw new HttpError(404, "document not found");
    await getCaseForUser(user, String(d.caseId)); // assignment check (404 if not assigned)
    await assertRestrictedAccess(user, d, "document");
    return d;
  }
  if (String(d.orgId) !== user.orgId) throw new HttpError(404, "document not found"); // don't leak existence across orgs
  if (user.role === "admin" || String(d.ownerId) === user.id) return d;
  if (d.caseId) {
    await getCaseForUser(user, String(d.caseId));
    await assertRestrictedAccess(user, d, "document");
    return d;
  }
  throw new HttpError(403, "no access to this document");
}

/** Private doc ids the user may search (bounds RAG scope). null = whole org (admin/researcher). */
export async function accessiblePrivateDocIds(user: AuthUser): Promise<string[] | null> {
  if (user.role === "admin" || user.role === "researcher") return null;
  const cases = await Case.find(caseFilter(user)).select("_id").lean();
  const f: any = { repo: "private", deletedAt: null, status: "processed", caseId: { $in: cases.map((c) => c._id) } };
  if (user.role !== "judge") { f.orgId = user.orgId; delete f.caseId; f.$or = [{ ownerId: user.id }, { caseId: { $in: cases.map((c) => c._id) } }]; }
  const docs = await Doc.find(f).select("_id restrictedCategory caseId ownerId").lean();
  const allowed = [];
  for (const d of docs) if (!d.restrictedCategory || (await restrictedDecision(user, d)).allowed) allowed.push(String(d._id));
  return allowed;
}

/** Documents of one case that this user may use for AI (judge workspace RAG). Never crosses cases or tenants. */
export async function permittedCaseDocs(user: AuthUser, caseDoc: { _id: any; orgId: any }) {
  const docs = await Doc.find({ caseId: caseDoc._id, orgId: caseDoc.orgId, repo: "private", deletedAt: null }).select("title docType status restrictedCategory ownerId caseId pageCount").lean();
  const usable = [], excluded = [];
  for (const d of docs) {
    const dec = await restrictedDecision(user, d);
    if (!dec.allowed) excluded.push({ id: String(d._id), title: d.title, reason: dec.basis });
    else if (d.status !== "processed") excluded.push({ id: String(d._id), title: d.title, reason: `not processed (${d.status})` });
    else usable.push(d);
  }
  return { usable, excluded };
}
