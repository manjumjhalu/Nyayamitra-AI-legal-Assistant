/**
 * Server-side authorization for private material. Every route that touches a case, document or
 * conversation resolves it through these helpers. Client-side filtering is never trusted.
 */
import type { AuthUser } from "../middleware/auth.js";
import { HttpError } from "../middleware/auth.js";
import { Case, Doc, isValidId } from "../models/index.js";

export async function getCaseForUser(user: AuthUser, caseId: string, write = false) {
  if (!isValidId(caseId)) throw new HttpError(400, "invalid case id");
  const c = await Case.findOne({ _id: caseId, orgId: user.orgId });
  if (!c) throw new HttpError(404, "case not found");
  const isMember = String(c.ownerId) === user.id || c.members.some((m) => String(m) === user.id);
  if (user.role !== "admin" && !isMember && (write || user.role === "advocate")) throw new HttpError(403, "not a member of this case");
  return c;
}

/** Mongo filter for cases visible to this user (always org-scoped). */
export function caseFilter(user: AuthUser) {
  const base = { orgId: user.orgId };
  if (user.role === "admin" || user.role === "judge" || user.role === "researcher") return base;
  return { ...base, $or: [{ ownerId: user.id }, { members: user.id }] };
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
  if (String(d.orgId) !== user.orgId) throw new HttpError(404, "document not found"); // don't leak existence across orgs
  if (user.role === "admin" || String(d.ownerId) === user.id) return d;
  if (d.caseId) {
    await getCaseForUser(user, String(d.caseId));
    return d;
  }
  throw new HttpError(403, "no access to this document");
}

/** Private doc ids the user may search within an org (used to bound RAG scope for non-admins). */
export async function accessiblePrivateDocIds(user: AuthUser): Promise<string[] | null> {
  if (user.role === "admin" || user.role === "judge" || user.role === "researcher") return null; // whole org
  const cases = await Case.find(caseFilter(user)).select("_id").lean();
  const docs = await Doc.find({
    repo: "private", orgId: user.orgId, deletedAt: null, status: "processed",
    $or: [{ ownerId: user.id }, { caseId: { $in: cases.map((c) => c._id) } }],
  }).select("_id").lean();
  return docs.map((d) => String(d._id));
}
