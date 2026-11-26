import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requirePerm } from "../middleware/auth.js";
import { asyncH, parse } from "../middleware/common.js";
import { Case, Conversation, Doc, User, isValidId } from "../models/index.js";
import { caseFilter, getCaseForUser, markLocked } from "../services/access.js";
import { audit } from "../services/audit.js";

const r = Router();
r.use(requireAuth);

const caseBody = z.object({
  title: z.string().trim().min(3).max(300),
  caseNumber: z.string().trim().max(120).optional(),
  court: z.string().trim().max(200).optional(),
  caseType: z.enum(["criminal", "civil", "writ", "bail", "family", "commercial", "other"]).optional(),
  stage: z.enum(["pre_filing", "filed", "investigation", "trial", "arguments", "reserved", "disposed", "appeal"]).optional(),
  status: z.enum(["active", "closed", "archived"]).optional(),
  client: z.string().trim().max(200).optional(),
  opposingParty: z.string().trim().max(200).optional(),
  firNumber: z.string().trim().max(60).optional(),
  policeStation: z.string().trim().max(120).optional(),
  sections: z.array(z.string().trim().max(40)).max(50).optional(),
  nextHearing: z.coerce.date().optional().nullable(),
  outcome: z.enum(["pending", "allowed", "dismissed", "partly_allowed", "acquitted", "convicted", "settled", "withdrawn", "bail_granted", "bail_rejected"]).optional(),
  notes: z.string().max(20000).optional(),
});

r.get("/", requirePerm("case:read"), asyncH(async (req, res) => {
  const q = parse(z.object({ status: z.string().optional(), search: z.string().max(100).optional() }), req.query);
  const f: any = caseFilter(req.user!);
  if (q.status) f.status = q.status;
  if (q.search) f.title = { $regex: q.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  const cases = await Case.find(f).sort({ updatedAt: -1 }).limit(200).lean();
  const counts = await Doc.aggregate([
    { $match: { caseId: { $in: cases.map((c) => c._id) }, deletedAt: null } },
    { $group: { _id: "$caseId", n: { $sum: 1 } } },
  ]);
  const cmap = new Map(counts.map((c) => [String(c._id), c.n]));
  res.json({ cases: cases.map((c) => ({ ...c, id: String(c._id), documentCount: cmap.get(String(c._id)) ?? 0 })) });
}));

r.post("/", requirePerm("case:write"), asyncH(async (req, res) => {
  const body = parse(caseBody, req.body);
  const c = await Case.create({ ...body, orgId: req.user!.orgId, ownerId: req.user!.id, members: [req.user!.id] });
  await audit(req, { action: "case.create", resourceType: "case", resourceId: String(c._id) });
  res.status(201).json({ case: { ...c.toObject(), id: String(c._id) } });
}));

r.get("/:id", requirePerm("case:read"), asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.id));
  const docs = await Doc.find({ caseId: c._id, deletedAt: null }).select("-pages -processingLogs").sort({ createdAt: -1 }).lean();
  const conversations = await Conversation.find({ caseId: c._id, userId: req.user!.id }).sort({ updatedAt: -1 }).limit(20).lean();
  res.json({ case: { ...c.toObject(), id: String(c._id) }, documents: (await markLocked(req.user!, docs as any[])).map((d) => ({ ...d, id: String(d._id) })), conversations });
}));

r.patch("/:id", requirePerm("case:write"), asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.id), true);
  const body = parse(caseBody.partial(), req.body);
  Object.assign(c, body);
  await c.save();
  await audit(req, { action: "case.update", resourceType: "case", resourceId: String(c._id), meta: { fields: Object.keys(body) } });
  res.json({ case: { ...c.toObject(), id: String(c._id) } });
}));

r.post("/:id/members", requirePerm("case:write"), asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.id), true);
  const { email } = parse(z.object({ email: z.email() }), req.body);
  const u = await User.findOne({ email, orgId: req.user!.orgId });
  if (!u) throw new HttpError(404, "no user with that email in your organization");
  if (!c.members.some((m) => String(m) === String(u._id))) c.members.push(u._id);
  await c.save();
  await audit(req, { action: "case.add_member", resourceType: "case", resourceId: String(c._id), meta: { member: String(u._id) } });
  res.json({ ok: true });
}));

r.delete("/:id", requirePerm("case:write"), asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.id), true);
  c.status = "archived";
  await c.save();
  await audit(req, { action: "case.archive", resourceType: "case", resourceId: String(c._id) });
  res.json({ ok: true });
}));

export default r;
export const _isValidId = isValidId;
