/**
 * Administration of judge assignments (court authorisation of a judge for a case). Platform administrators
 * see case METADATA only here (title, number, court) — never documents, notes or drafts.
 * Case.judges mirrors active assignments so every module's case filter applies instantly; revocation and
 * expiry remove the judge from Case.judges immediately.
 */
import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncH, parse } from "../middleware/common.js";
import { Case, JudgeAssignment, RESTRICTED_CATEGORIES, Types, User, isValidId } from "../models/index.js";
import { audit } from "../services/audit.js";

const r = Router();
r.use(requireAuth, requireRole("admin"));
const objId = z.string().refine(isValidId, "invalid id");

/** Revoke expired assignments (also run periodically from server.ts). */
export async function sweepAssignments() {
  const exp = await JudgeAssignment.find({ status: "active", validUntil: { $lte: new Date() } }).lean();
  for (const a of exp) {
    await JudgeAssignment.updateOne({ _id: a._id }, { $set: { status: "revoked", revokedAt: new Date(), revokeReason: "authorisation expired" } });
    await Case.updateOne({ _id: a.caseId }, { $pull: { judges: a.judgeId } });
  }
  return exp.length;
}

r.get("/", asyncH(async (_req, res) => {
  await sweepAssignments();
  const judges = await User.find({ role: "judge" }).select("name email court status orgId").sort({ name: 1 }).lean();
  const list = await JudgeAssignment.find().sort({ createdAt: -1 }).limit(500).lean();
  const cases = new Map((await Case.find({ _id: { $in: list.map((a) => a.caseId) } }).select("title caseNumber court").lean()).map((c) => [String(c._id), c]));
  const names = new Map(judges.map((j) => [String(j._id), j.name]));
  res.json({
    judges: judges.map((j) => ({ id: String(j._id), name: j.name, email: j.email, court: j.court, status: j.status })),
    assignments: list.map((a) => ({ ...a, id: String(a._id), judgeName: names.get(String(a.judgeId)), caseTitle: cases.get(String(a.caseId))?.title, caseNumber: cases.get(String(a.caseId))?.caseNumber })),
    categories: RESTRICTED_CATEGORIES,
  });
}));

/** Case picker for assignments: metadata only, across tenants. */
r.get("/cases", asyncH(async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().max(100).optional() }), req.query);
  const f: any = { status: { $ne: "archived" } };
  if (q) { const rx = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" }; f.$or = [{ title: rx }, { caseNumber: rx }, { cnr: rx }, { court: rx }]; }
  const cases = await Case.find(f).select("title caseNumber cnr court caseType stage judges").sort({ updatedAt: -1 }).limit(100).lean();
  res.json({ cases: cases.map((c) => ({ id: String(c._id), title: c.title, caseNumber: c.caseNumber, cnr: c.cnr, court: c.court, caseType: c.caseType, stage: c.stage, judges: (c.judges ?? []).length })) });
}));

r.post("/assignments", asyncH(async (req, res) => {
  const b = parse(z.object({
    judgeId: objId, caseId: objId, role: z.enum(["presiding", "bench_member"]).default("presiding"),
    court: z.string().trim().max(200).optional(), authorizationRef: z.string().trim().min(3).max(300),
    authorizedCategories: z.array(z.enum(RESTRICTED_CATEGORIES)).default([...RESTRICTED_CATEGORIES]),
    priority: z.enum(["normal", "high", "urgent"]).default("normal"), validUntil: z.coerce.date().optional(),
  }), req.body);
  const judge = await User.findOne({ _id: b.judgeId, role: "judge" });
  if (!judge) throw new HttpError(404, "judge not found");
  if (judge.status !== "active") throw new HttpError(409, "verify (activate) the judge's account before assigning cases");
  const c = await Case.findById(b.caseId);
  if (!c) throw new HttpError(404, "case not found");
  if (b.validUntil && b.validUntil <= new Date()) throw new HttpError(400, "validity must end in the future");
  if (await JudgeAssignment.findOne({ judgeId: judge._id, caseId: c._id, status: "active" })) throw new HttpError(409, "this judge is already assigned to the case");
  const a = await JudgeAssignment.create({ ...b, court: b.court ?? c.court, caseOrgId: c.orgId, assignedBy: req.user!.id });
  await Case.updateOne({ _id: c._id }, { $addToSet: { judges: judge._id } });
  await audit(req, { action: "judge.assign", resourceType: "judge_assignment", resourceId: String(a._id), meta: { judgeId: b.judgeId, caseId: b.caseId, categories: b.authorizedCategories } });
  res.status(201).json({ assignment: { ...a.toObject(), id: String(a._id) } });
}));

r.patch("/assignments/:id", asyncH(async (req, res) => {
  const a = await JudgeAssignment.findById(String(req.params.id));
  if (!a || a.status !== "active") throw new HttpError(404, "active assignment not found");
  const b = parse(z.object({ authorizedCategories: z.array(z.enum(RESTRICTED_CATEGORIES)).optional(), priority: z.enum(["normal", "high", "urgent"]).optional(),
    validUntil: z.coerce.date().nullable().optional() }), req.body);
  Object.assign(a, b);
  await a.save();
  await audit(req, { action: "judge.assignment_update", resourceType: "judge_assignment", resourceId: String(a._id), meta: b });
  res.json({ assignment: { ...a.toObject(), id: String(a._id) } });
}));

r.post("/assignments/:id/revoke", asyncH(async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(500) }), req.body);
  const a = await JudgeAssignment.findById(String(req.params.id));
  if (!a || a.status !== "active") throw new HttpError(404, "active assignment not found");
  a.status = "revoked"; a.revokedAt = new Date(); a.revokedBy = new Types.ObjectId(req.user!.id); a.revokeReason = reason;
  await a.save();
  const still = await JudgeAssignment.countDocuments({ judgeId: a.judgeId, caseId: a.caseId, status: "active" });
  if (!still) await Case.updateOne({ _id: a.caseId }, { $pull: { judges: a.judgeId } });
  await audit(req, { action: "judge.assignment_revoke", resourceType: "judge_assignment", resourceId: String(a._id), meta: { reason } });
  res.json({ ok: true });
}));

export default r;
