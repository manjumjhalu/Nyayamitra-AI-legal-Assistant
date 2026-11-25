import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncH, parse } from "../middleware/common.js";
import { AuditLog, BridgeOverride, Doc, EvalDataset, Evaluation, Message, ModelVersion, TrainingJob, User, Case, Conversation } from "../models/index.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { kick } from "../services/ingestWorker.js";
import { publicUser } from "./auth.js";

const r = Router();
r.use(requireAuth, requireRole("admin"));

/* ---------- users ---------- */
r.get("/users", asyncH(async (req, res) => {
  const q = parse(z.object({ status: z.string().optional(), role: z.string().optional() }), req.query);
  const f: any = {};
  if (q.status) f.status = q.status;
  if (q.role) f.role = q.role;
  const users = await User.find(f).sort({ createdAt: -1 }).limit(500);
  res.json({ users: users.map(publicUser) });
}));

r.patch("/users/:id", asyncH(async (req, res) => {
  const body = parse(z.object({ status: z.enum(["active", "pending", "disabled"]).optional(), role: z.enum(["advocate", "judge", "researcher", "admin"]).optional() }), req.body);
  if (String(req.params.id) === req.user!.id && (body.role && body.role !== "admin" || body.status === "disabled")) throw new HttpError(400, "you cannot demote or disable yourself");
  const u = await User.findByIdAndUpdate(String(req.params.id), { $set: { ...body, ...(body.status === "disabled" ? { refreshTokenHashes: [] } : {}) } }, { returnDocument: "after" });
  if (!u) throw new HttpError(404, "user not found");
  await audit(req, { action: "admin.user_update", resourceType: "user", resourceId: String(u._id), meta: body });
  res.json({ user: publicUser(u) });
}));

/* ---------- public repository approval ---------- */
r.get("/documents/pending", asyncH(async (_req, res) => {
  const docs = await Doc.find({ repo: "public", approval: "pending", deletedAt: null }).select("-pages -processingLogs").sort({ createdAt: 1 }).lean();
  res.json({ documents: docs.map((d) => ({ ...d, id: String(d._id) })) });
}));

const approvalBody = z.object({ decision: z.enum(["approved", "rejected"]), reason: z.string().max(1000).optional(),
  court: z.string().max(200).optional(), year: z.number().int().min(1850).max(2100).optional(), title: z.string().max(300).optional() });

/** Single source of truth for approving/rejecting a public document (also keeps the vector index in sync). */
async function decide(req: any, id: string, body: z.infer<typeof approvalBody>) {
  const d = await Doc.findOne({ _id: id, repo: "public", deletedAt: null });
  if (!d) throw new HttpError(404, "public document not found");
  if (d.status !== "processed" && body.decision === "approved") throw new HttpError(409, "document must finish processing before approval");
  d.approval = body.decision;
  d.approvedBy = req.user!.id as any;
  d.approvedAt = new Date();
  d.rejectionReason = body.reason;
  if (body.court) d.court = body.court;
  if (body.year) d.year = body.year;
  if (body.title) d.title = body.title;
  await d.save();
  await aiJson("/documents/meta", { doc_id: String(d._id), repo: "public", patch: { approved: body.decision === "approved", court: d.court, year: d.year, title: d.title } });
  await audit(req, { action: `admin.document_${body.decision}`, resourceType: "document", resourceId: String(d._id), meta: { reason: body.reason, court: d.court, year: d.year } });
  return d;
}

r.post("/documents/:id/approval", asyncH(async (req, res) => {
  const d = await decide(req, String(req.params.id), parse(approvalBody, req.body));
  res.json({ ok: true, approval: d.approval });
}));

/** Batch approval: each item is decided independently; one failure doesn't stop the rest. */
r.post("/documents/approval-batch", asyncH(async (req, res) => {
  const { items } = parse(z.object({ items: z.array(approvalBody.extend({ id: z.string() })).min(1).max(200) }), req.body);
  const results = [];
  for (const { id, ...body } of items) {
    try {
      const d = await decide(req, id, body);
      results.push({ id, ok: true, approval: d.approval });
    } catch (e) {
      results.push({ id, ok: false, error: (e as Error).message });
    }
  }
  res.json({ results, approved: results.filter((r) => r.ok && r.approval === "approved").length, failed: results.filter((r) => !r.ok).length });
}));

r.get("/documents", asyncH(async (req, res) => {
  const q = parse(z.object({ repo: z.enum(["public", "private"]).optional(), status: z.string().optional() }), req.query);
  const f: any = { deletedAt: null };
  if (q.repo) f.repo = q.repo;
  if (q.status) f.status = q.status;
  // admins see private-document metadata only (no text) for repository management
  const docs = await Doc.find(f).select("title repo status approval docType pageCount ocrPages sizeBytes createdAt orgId processingError attempts vectorCount").sort({ createdAt: -1 }).limit(300).lean();
  res.json({ documents: docs.map((d) => ({ ...d, id: String(d._id) })) });
}));

r.post("/documents/retry-failed", asyncH(async (req, res) => {
  const out = await Doc.updateMany({ status: "failed", deletedAt: null }, { $set: { status: "queued", attempts: 0 } });
  await audit(req, { action: "admin.retry_failed", meta: { n: out.modifiedCount } });
  kick();
  res.json({ requeued: out.modifiedCount });
}));

/* ---------- monitoring ---------- */
r.get("/stats", asyncH(async (_req, res) => {
  const since = new Date(Date.now() - 7 * 86400_000);
  const [users, cases, docsByStatus, docsByRepo, queries, aiByAction, aiDaily, feedback, health] = await Promise.all([
    User.aggregate([{ $group: { _id: { role: "$role", status: "$status" }, n: { $sum: 1 } } }]),
    Case.countDocuments(),
    Doc.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    Doc.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: "$repo", n: { $sum: 1 }, pages: { $sum: "$pageCount" }, ocr: { $sum: "$ocrPages" } } }]),
    Conversation.countDocuments(),
    AuditLog.aggregate([{ $match: { action: /^ai\./, at: { $gte: since } } }, { $group: { _id: "$action", n: { $sum: 1 },
      avgLatency: { $avg: "$ai.latencyMs" }, promptTokens: { $sum: "$ai.promptTokens" }, completionTokens: { $sum: "$ai.completionTokens" } } }]),
    AuditLog.aggregate([{ $match: { action: /^ai\./, at: { $gte: since } } }, { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$at" } }, n: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    Message.aggregate([{ $match: { role: "assistant" } }, { $group: { _id: "$feedback", n: { $sum: 1 }, groundedness: { $avg: "$verification.groundedness" } } }]),
    aiJson("/health").catch((e) => ({ ok: false, error: (e as Error).message })),
  ]);
  res.json({ users, cases, docsByStatus, docsByRepo, conversations: queries, aiByAction, aiDaily, feedback, aiHealth: health });
}));

r.get("/audit", asyncH(async (req, res) => {
  const q = parse(z.object({ action: z.string().max(80).optional(), userId: z.string().optional(), status: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100), before: z.coerce.date().optional() }), req.query);
  const f: any = {};
  if (q.action) f.action = { $regex: `^${q.action.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` };
  if (q.userId) f.userId = q.userId;
  if (q.status) f.status = q.status;
  if (q.before) f.at = { $lt: q.before };
  const logs = await AuditLog.find(f).sort({ at: -1 }).limit(q.limit).populate("userId", "name email role").lean();
  res.json({ logs });
}));

/* ---------- models & training registry ---------- */
r.get("/models", asyncH(async (_req, res) => {
  res.json({ models: await ModelVersion.find().sort({ createdAt: -1 }).lean(), trainingJobs: await TrainingJob.find().sort({ createdAt: -1 }).limit(50).lean() });
}));
r.post("/models", asyncH(async (req, res) => {
  const body = parse(z.object({ name: z.string().max(200), kind: z.enum(["llm", "embedding", "ner", "reranker", "classifier", "lora_adapter"]),
    baseModel: z.string().max(200).optional(), version: z.string().max(60).optional(), path: z.string().max(500).optional(),
    metrics: z.record(z.string(), z.any()).optional(), active: z.boolean().optional(), notes: z.string().max(2000).optional() }), req.body);
  const m = await ModelVersion.create(body);
  await audit(req, { action: "admin.model_register", resourceType: "model_version", resourceId: String(m._id) });
  res.status(201).json({ model: m });
}));

/* ---------- evaluation ---------- */
r.get("/evaluations/datasets", asyncH(async (_req, res) => res.json(await aiJson("/eval/datasets"))));

/* custom labelled datasets authored in the UI (for real documents) */
const evalItems = z.array(z.object({ q: z.string().trim().min(3).max(1000), pages: z.array(z.number().int().min(1).max(5000)).max(50).default([]),
  answerable: z.boolean().default(true) }).refine((i) => !i.answerable || i.pages.length > 0, { message: "answerable questions need at least one expected page" })).min(1).max(200);
const datasetBody = z.object({ name: z.string().regex(/^[a-z0-9_]{3,60}$/, "use 3-60 lowercase letters, digits or _"), description: z.string().max(1000).optional(),
  documentId: z.string(), items: evalItems });

async function evalDoc(req: any, documentId: string) {
  const d = await Doc.findOne({ _id: documentId, deletedAt: null, status: "processed" });
  if (!d) throw new HttpError(404, "processed document not found");
  // evaluation output contains document text: never across organisation boundaries
  if (d.repo === "private" && String(d.orgId) !== req.user!.orgId) throw new HttpError(403, "evaluate public documents or your own organisation's documents only");
  return d;
}

r.get("/evaluations/custom-datasets", asyncH(async (_req, res) => {
  res.json({ datasets: await EvalDataset.find().sort({ updatedAt: -1 }).populate("documentId", "title repo pageCount").lean() });
}));
r.post("/evaluations/custom-datasets", asyncH(async (req, res) => {
  const body = parse(datasetBody, req.body);
  const d = await evalDoc(req, body.documentId);
  const tooHigh = body.items.flatMap((i) => i.pages).filter((p) => d.pageCount && p > d.pageCount);
  if (tooHigh.length) throw new HttpError(400, `expected pages beyond the document's ${d.pageCount} pages: ${[...new Set(tooHigh)].join(", ")}`);
  const ds = await EvalDataset.findOneAndUpdate({ name: body.name }, { $set: { ...body, createdBy: req.user!.id } }, { upsert: true, returnDocument: "after" });
  await audit(req, { action: "admin.eval_dataset_save", resourceType: "eval_dataset", resourceId: String(ds._id), meta: { name: body.name, items: body.items.length } });
  res.status(201).json({ dataset: ds });
}));
r.delete("/evaluations/custom-datasets/:id", asyncH(async (req, res) => {
  await EvalDataset.deleteOne({ _id: String(req.params.id) });
  res.json({ ok: true });
}));

r.get("/evaluations", asyncH(async (_req, res) => {
  res.json({ evaluations: await Evaluation.find().select("-rows").sort({ createdAt: -1 }).limit(50).lean() });
}));
r.get("/evaluations/:id", asyncH(async (req, res) => {
  const e = await Evaluation.findById(String(req.params.id)).lean();
  if (!e) throw new HttpError(404, "evaluation not found");
  res.json({ evaluation: e });
}));

/** Runs a labelled evaluation against one processed document. Retrieval runs over the document's whole
 * repository scope (its org's private files, or the public repo), so other documents act as distractors. */
r.post("/evaluations", asyncH(async (req, res) => {
  const body = parse(z.object({ dataset: z.string().regex(/^[a-z0-9_]+$/).optional(), datasetId: z.string().optional(), documentId: z.string().optional(),
    mode: z.enum(["retrieval", "rag"]).default("retrieval"), rerank: z.boolean().default(true) })
    .refine((b) => b.dataset || b.datasetId, { message: "dataset or datasetId required" }), req.body);
  let items: unknown[] | undefined;
  let datasetName = body.dataset;
  let documentId = body.documentId;
  if (body.datasetId) {
    const ds = await EvalDataset.findById(body.datasetId).lean();
    if (!ds) throw new HttpError(404, "dataset not found");
    items = ds.items;
    datasetName = ds.name;
    documentId = String(ds.documentId);
  }
  if (!documentId) throw new HttpError(400, "documentId required");
  const d = await evalDoc(req, documentId);
  // admin-only: benchmarks may target public documents that are not (or no longer) approved, e.g. test fixtures
  const scope = d.repo === "public" ? { include_public: true, include_private: false, include_unapproved_public: true } : { include_public: false, include_private: true, org_id: String(d.orgId) };
  const out = await aiJson("/eval/run", { dataset: items ? undefined : body.dataset, items, doc_id: String(d._id), scope, mode: body.mode, rerank: body.rerank }, 1_800_000);
  const e = await Evaluation.create({ mode: body.mode, dataset: datasetName, documentId: d._id, documentTitle: d.title, summary: out.summary,
    rows: out.rows, config: { rerank: body.rerank, scope: d.repo }, createdBy: req.user!.id });
  await audit(req, { action: `admin.evaluation_${body.mode}`, resourceType: "evaluation", resourceId: String(e._id), meta: { dataset: datasetName, summary: out.summary } });
  res.status(201).json({ evaluation: e });
}));

/* ---------- BNS–IPC bridge overrides ---------- */
r.get("/bridge", asyncH(async (_req, res) => res.json({ overrides: await BridgeOverride.find().sort({ old: 1 }).lean() })));
r.post("/bridge", asyncH(async (req, res) => {
  const body = parse(z.object({ old: z.string().max(40), new: z.string().max(40).nullable(), subject: z.string().max(300), note: z.string().max(1000).optional() }), req.body);
  const o = await BridgeOverride.findOneAndUpdate({ old: body.old }, { $set: { ...body, verified: true, verifiedBy: req.user!.id } }, { upsert: true, returnDocument: "after" });
  await audit(req, { action: "admin.bridge_upsert", resourceType: "bridge", resourceId: String(o._id), meta: body });
  res.json({ override: o });
}));

export default r;
