/**
 * Conflict-of-interest checks: an advocate's self-check against their own active matters, the history of
 * checks made for share requests, and the authorised review/correction process for wrong matches.
 * Reviews are decided by administrators; a dismissed match unblocks the request (the owner still decides).
 */
import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncH, parse } from "../middleware/common.js";
import { Case, ConflictCheck, ShareRequest, Types, User } from "../models/index.js";
import { audit } from "../services/audit.js";
import { nameMatch, screen } from "../services/conflict.js";

const r = Router();
r.use(requireAuth);

/** Self-check: which of MY matters relate to these parties / numbers, and do any put me on the adverse side? */
r.post("/check", requireRole("advocate"), asyncH(async (req, res) => {
  const b = parse(z.object({ client: z.string().trim().max(200).optional(), opposingParty: z.string().trim().max(200).optional(),
    firNumber: z.string().trim().max(60).optional(), caseNumber: z.string().trim().max(120).optional() })
    .refine((x) => x.client || x.opposingParty || x.firNumber || x.caseNumber, { message: "enter at least one party name or number" }), req.body);
  const s = await screen(req.user!.id, b);
  // related matters: my cases mentioning any of the names on either side (not only adverse)
  const mine = await Case.find({ $or: [{ ownerId: req.user!.id }, { members: req.user!.id }] }).select("title client opposingParty caseNumber firNumber status").lean();
  const related = mine.map((c) => {
    const hits = [[b.client, c.client, "client ↔ your client"], [b.client, c.opposingParty, "client ↔ your opponent"], [b.opposingParty, c.client, "opponent ↔ your client"],
      [b.opposingParty, c.opposingParty, "opponent ↔ your opponent"]].map(([x, y, label]) => ({ label, m: nameMatch(x, y) })).filter((h) => h.m.kind !== "none");
    return { id: String(c._id), title: c.title, status: c.status, caseNumber: c.caseNumber, hits: hits.map((h) => `${h.label} (${h.m.kind})`) };
  }).filter((x) => x.hits.length);
  const check = await ConflictCheck.create({ requesterId: req.user!.id, purpose: "self_check", input: b, result: s.result, matches: s.matches });
  await audit(req, { action: "conflict.self_check", resourceType: "conflict_check", resourceId: String(check._id), meta: { result: s.result } });
  res.json({ id: String(check._id), result: s.result, matches: s.matches, related, mattersScreened: s.mattersScreened,
    note: "Automated name matching. A match is a prompt for professional judgement, not a determination that a legal conflict exists." });
}));

r.get("/mine", asyncH(async (req, res) => {
  const list = await ConflictCheck.find({ requesterId: req.user!.id }).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ checks: list.map((c) => ({ ...c, id: String(c._id) })) });
}));

/** The requester asks for an authorised review of a match they believe is wrong. */
r.post("/:id/request-review", requireRole("advocate"), asyncH(async (req, res) => {
  const { note } = parse(z.object({ note: z.string().trim().min(10).max(2000) }), req.body);
  const c = await ConflictCheck.findOne({ _id: String(req.params.id), requesterId: req.user!.id });
  if (!c) throw new HttpError(404, "check not found");
  if (c.result === "clear") throw new HttpError(400, "nothing to review");
  if (c.review?.status === "requested") throw new HttpError(409, "review already requested");
  c.review = { status: "requested", requestedNote: note } as any;
  await c.save();
  await audit(req, { action: "conflict.review_requested", resourceType: "conflict_check", resourceId: String(c._id) });
  res.json({ ok: true });
}));

r.get("/reviews", requireRole("admin"), asyncH(async (req, res) => {
  const q = parse(z.object({ status: z.enum(["requested", "confirmed", "dismissed"]).default("requested") }), req.query);
  const list = await ConflictCheck.find({ "review.status": q.status }).sort({ updatedAt: -1 }).limit(200).lean();
  const users = new Map((await User.find({ _id: { $in: list.map((c) => c.requesterId) } }).select("name email").lean()).map((u) => [String(u._id), u]));
  res.json({ checks: list.map((c) => ({ ...c, id: String(c._id), requester: users.get(String(c.requesterId)) })) });
}));

r.post("/:id/review", requireRole("admin"), asyncH(async (req, res) => {
  const b = parse(z.object({ decision: z.enum(["confirmed", "dismissed"]), note: z.string().trim().min(5).max(2000) }), req.body);
  const c = await ConflictCheck.findById(String(req.params.id));
  if (!c) throw new HttpError(404, "check not found");
  c.review = { ...(c.review as any)?.toObject?.() ?? {}, status: b.decision, reviewerId: new Types.ObjectId(req.user!.id), note: b.note, at: new Date() } as any;
  await c.save();
  if (c.contributionId) {
    const next = b.decision === "dismissed" ? "pending" : "blocked_conflict";
    await ShareRequest.updateMany({ conflictCheckId: c._id, status: { $in: ["blocked_conflict", "needs_conflict_review"] } }, { $set: { status: next } });
  }
  await audit(req, { action: `conflict.review_${b.decision}`, resourceType: "conflict_check", resourceId: String(c._id) });
  res.json({ ok: true });
}));

export default r;
