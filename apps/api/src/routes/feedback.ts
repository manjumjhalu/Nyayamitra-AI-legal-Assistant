/**
 * User study & feedback. Stores ratings, timings and comments with a pointer to where the feedback was given.
 * Feedback is used to improve retrieval and usability through aggregated metrics; it is never used to train
 * models on confidential case documents (no document text is stored here).
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { asyncH, parse } from "../middleware/common.js";
import { FEEDBACK_AREAS, Feedback, User } from "../models/index.js";

const r = Router();
r.use(requireAuth);

r.post("/", asyncH(async (req, res) => {
  const b = parse(z.object({
    area: z.enum(FEEDBACK_AREAS), rating: z.number().int().min(1).max(5).optional(), foundRelevant: z.boolean().optional(),
    minutesSpent: z.number().min(0).max(1440).optional(), citationsCorrect: z.enum(["all", "some", "none", "not_checked"]).optional(),
    comment: z.string().trim().max(4000).optional(),
    context: z.object({ path: z.string().max(300).optional(), resourceType: z.string().max(60).optional(), resourceId: z.string().max(60).optional() }).default({}),
  }).refine((x) => x.rating || x.comment || x.foundRelevant !== undefined || x.citationsCorrect, { message: "give a rating, an answer or a comment" }), req.body);
  const f = await Feedback.create({ ...b, userId: req.user!.id, role: req.user!.role });
  res.status(201).json({ id: String(f._id), note: "Thank you. Feedback improves search and usability; it is not used to train models on case documents." });
}));

r.get("/mine", asyncH(async (req, res) => {
  res.json({ feedback: (await Feedback.find({ userId: req.user!.id }).sort({ createdAt: -1 }).limit(100).lean()).map((f) => ({ ...f, id: String(f._id) })) });
}));

/** Aggregated study results for administrators (per area, per role). */
r.get("/summary", requireRole("admin"), asyncH(async (_req, res) => {
  const [byArea, byRole, recent, total] = await Promise.all([
    Feedback.aggregate([{ $group: { _id: "$area", n: { $sum: 1 }, avgRating: { $avg: "$rating" }, avgMinutes: { $avg: "$minutesSpent" },
      found: { $sum: { $cond: [{ $eq: ["$foundRelevant", true] }, 1, 0] } }, foundAnswered: { $sum: { $cond: [{ $ne: ["$foundRelevant", null] }, 1, 0] } },
      citeAll: { $sum: { $cond: [{ $eq: ["$citationsCorrect", "all"] }, 1, 0] } }, citeAnswered: { $sum: { $cond: [{ $in: ["$citationsCorrect", ["all", "some", "none"]] }, 1, 0] } } } }]),
    Feedback.aggregate([{ $group: { _id: "$role", n: { $sum: 1 }, avgRating: { $avg: "$rating" } } }]),
    Feedback.find().sort({ createdAt: -1 }).limit(50).lean(),
    Feedback.countDocuments(),
  ]);
  const users = new Map((await User.find({ _id: { $in: recent.map((f) => f.userId) } }).select("name").lean()).map((u) => [String(u._id), u.name]));
  res.json({ total, byRole,
    byArea: byArea.map((a) => ({ area: a._id, n: a.n, avgRating: a.avgRating, avgMinutes: a.avgMinutes,
      relevantFoundRate: a.foundAnswered ? a.found / a.foundAnswered : null, citationsAllCorrectRate: a.citeAnswered ? a.citeAll / a.citeAnswered : null })),
    recent: recent.map((f) => ({ ...f, id: String(f._id), userName: users.get(String(f.userId)) })),
    note: "Rates are shown only where respondents answered the question; empty means NOT EVALUATED." });
}));

r.patch("/:id", requireRole("admin"), asyncH(async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(["new", "triaged", "resolved"]) }), req.body);
  await Feedback.updateOne({ _id: String(req.params.id) }, { $set: { status } });
  res.json({ ok: true });
}));

export default r;
