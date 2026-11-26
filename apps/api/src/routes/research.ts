import { Router } from "express";
import { z } from "zod";
import { requireAuth, requirePerm } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { BridgeOverride, Case, Citation, Doc, Judgment, LegalEntity, Types } from "../models/index.js";
import { accessiblePrivateDocIds, caseFilter, getCaseForUser } from "../services/access.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";

const r = Router();
r.use(requireAuth);

const scopeIn = z.object({
  includePublic: z.boolean().default(true),
  includePrivate: z.boolean().default(false),
  caseId: z.string().optional(),
  court: z.string().max(200).optional(),
  docType: z.string().max(40).optional(),
  yearFrom: z.number().int().optional(),
  yearTo: z.number().int().optional(),
});

async function toAiScope(user: any, s: z.infer<typeof scopeIn>) {
  const out: Record<string, unknown> = {
    include_public: s.includePublic, include_private: s.includePrivate, org_id: user.orgId,
    court: s.court, doc_type: s.docType, year_from: s.yearFrom, year_to: s.yearTo,
  };
  if (s.includePrivate) {
    if (s.caseId) { await getCaseForUser(user, s.caseId); out.case_id = s.caseId; }
    const ids = await accessiblePrivateDocIds(user);
    if (ids !== null) { if (ids.length) out.private_doc_ids = ids; else out.include_private = false; }
  }
  return out;
}

const bridgeOverrides = async () =>
  (await BridgeOverride.find().lean()).map((o) => ({ old: o.old, new: o.new, subject: o.subject, verified: o.verified }));

r.post("/search", requirePerm("ai:query"), aiLimiter, asyncH(async (req, res) => {
  const body = parse(z.object({ query: z.string().trim().min(2).max(1000), scope: scopeIn.default({ includePublic: true, includePrivate: false }),
    topK: z.number().int().min(1).max(50).default(20) }), req.body);
  const out = await aiJson("/search", { query: body.query, scope: await toAiScope(req.user, body.scope), top_k: body.topK, group_by_doc: true });
  await audit(req, { action: "research.search", meta: { results: out.documents?.length } });
  res.json(out);
}));

r.post("/recommend-sections", requirePerm("ai:query"), aiLimiter, asyncH(async (req, res) => {
  const body = parse(z.object({ facts: z.string().trim().min(20).max(8000), scope: scopeIn.default({ includePublic: true, includePrivate: true }) }), req.body);
  const out = await aiJson("/recommend/sections", { facts: body.facts, scope: await toAiScope(req.user, body.scope) });
  await audit(req, { action: "research.recommend_sections", meta: { n: out.recommendations?.length } });
  res.json(out);
}));

r.post("/bridge", asyncH(async (req, res) => {
  const { ref } = parse(z.object({ ref: z.string().trim().max(60).optional() }), req.body ?? {});
  res.json(await aiJson("/bridge", { ref, overrides: await bridgeOverrides() }));
}));

r.post("/extract-refs", asyncH(async (req, res) => {
  const { text } = parse(z.object({ text: z.string().min(1).max(200000) }), req.body);
  res.json(await aiJson("/extract/legal-refs", { text }));
}));

r.post("/draft", requirePerm("ai:draft"), aiLimiter, asyncH(async (req, res) => {
  const body = parse(z.object({ kind: z.string().trim().min(3).max(100), instructions: z.string().trim().min(10).max(6000), caseId: z.string().optional() }), req.body);
  let scope: Record<string, unknown> | undefined;
  if (body.caseId) {
    await getCaseForUser(req.user!, body.caseId);
    scope = { include_public: false, include_private: true, org_id: req.user!.orgId, case_id: body.caseId };
  }
  const out = await aiJson("/draft", { kind: body.kind, instructions: body.instructions, scope });
  await audit(req, { action: "ai.draft", resourceType: "case", resourceId: body.caseId,
    ai: { model: out.llm?.model, promptTokens: out.llm?.prompt_tokens, completionTokens: out.llm?.completion_tokens, latencyMs: out.llm?.latency_ms } });
  res.json(out);
}));

/** Knowledge graph: documents ↔ statutes ↔ citations ↔ courts, built from extracted metadata. */
r.get("/graph", asyncH(async (req, res) => {
  const q = parse(z.object({ caseId: z.string().optional(), includePublic: z.enum(["true", "false"]).default("true"), limit: z.coerce.number().int().min(5).max(150).default(60),
    shared: z.enum(["true", "false"]).default("true") }), req.query);
  const u = req.user!;
  const or: any[] = [];
  if (q.includePublic === "true") or.push({ repo: "public", approval: "approved" });
  const priv: any = { repo: "private", orgId: new Types.ObjectId(u.orgId) };
  if (q.caseId) { await getCaseForUser(u, q.caseId); priv.caseId = new Types.ObjectId(q.caseId); }
  else {
    const ids = await accessiblePrivateDocIds(u);
    if (ids !== null) priv._id = { $in: ids.map((i) => new Types.ObjectId(i)) };
  }
  or.push(priv);
  const docs = await Doc.find({ $or: or, status: "processed", deletedAt: null }).select("title repo docType court year sections caseId").sort({ updatedAt: -1 }).limit(q.limit).lean();
  const cites = await Citation.find({ documentId: { $in: docs.map((d) => d._id) }, engine: { $ne: "verification" } }).lean();
  const nodes = new Map<string, any>();
  const links: any[] = [];
  for (const d of docs) {
    nodes.set(`d:${d._id}`, { id: `d:${d._id}`, type: "document", label: d.title, repo: d.repo, docType: d.docType, year: d.year });
    for (const s of (d.sections ?? []).slice(0, 40) as any[]) {
      const sid = `s:${s.statute} ${s.section}`;
      if (!nodes.has(sid)) nodes.set(sid, { id: sid, type: "statute", label: `${s.statute} ${s.section}`, weight: 0 });
      nodes.get(sid).weight += 1;
      links.push({ source: `d:${d._id}`, target: sid, kind: "invokes", weight: s.count });
    }
    if (d.court) {
      const cid = `c:${d.court}`;
      if (!nodes.has(cid)) nodes.set(cid, { id: cid, type: "court", label: d.court });
      links.push({ source: `d:${d._id}`, target: cid, kind: "court" });
    }
  }
  for (const c of cites) {
    const cid = `j:${c.citation}`;
    if (!nodes.has(cid)) nodes.set(cid, { id: cid, type: "precedent", label: c.caseName ? `${c.caseName}, ${c.citation}` : c.citation, weight: 0 });
    nodes.get(cid).weight += 1;
    links.push({ source: `d:${c.documentId}`, target: c.linkedDocumentId ? `d:${c.linkedDocumentId}` : cid, kind: "cites" });
  }
  // weight = number of distinct documents using a provision / precedent
  const docsPer = new Map<string, Set<string>>();
  for (const l of links) if (l.kind !== "court") {
    const set = docsPer.get(l.target) ?? new Set<string>();
    set.add(l.source);
    docsPer.set(l.target, set);
  }
  for (const n of nodes.values()) if (n.type === "statute" || n.type === "precedent") n.weight = docsPer.get(n.id)?.size ?? 0;
  const total = nodes.size;
  // Default view keeps only what connects 2+ documents; single-use items bury the useful structure.
  const keep = (n: any) => q.shared === "false" || n.type === "document" || n.type === "court" || (n.weight ?? 0) >= 2;
  const kept = new Map([...nodes].filter(([, n]) => keep(n)));
  const keptLinks = links.filter((l) => kept.has(l.source) && kept.has(l.target));
  const top = [...kept.values()].filter((n) => n.type === "statute" || n.type === "precedent")
    .sort((a, b) => b.weight - a.weight).slice(0, 15)
    .map((n) => ({ id: n.id, type: n.type, label: n.label, documents: [...(docsPer.get(n.id) ?? [])].map((d) => ({ id: d.slice(2), title: nodes.get(d)?.label })) }));
  res.json({ nodes: [...kept.values()], links: keptLinks, top, hidden: total - kept.size, documents: docs.length });
}));

/** Case outcome analytics over the org's cases (+ public judgment statute frequencies). */
r.get("/analytics", asyncH(async (req, res) => {
  const u = req.user!;
  const cf: any = caseFilter(u);
  cf.orgId = new Types.ObjectId(u.orgId);
  if (cf.$or) cf.$or = [{ ownerId: new Types.ObjectId(u.id) }, { members: new Types.ObjectId(u.id) }];
  const [byOutcome, byStage, byType, bySection, topStatutesPublic, docTypes, entityLabels] = await Promise.all([
    Case.aggregate([{ $match: cf }, { $group: { _id: "$outcome", n: { $sum: 1 } } }]),
    Case.aggregate([{ $match: cf }, { $group: { _id: "$stage", n: { $sum: 1 } } }]),
    Case.aggregate([{ $match: cf }, { $group: { _id: "$caseType", n: { $sum: 1 } } }]),
    Case.aggregate([{ $match: cf }, { $unwind: "$sections" }, { $group: { _id: { s: "$sections", o: "$outcome" }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 40 }]),
    Judgment.aggregate([{ $unwind: "$statutes" }, { $group: { _id: "$statutes", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 15 }]),
    Doc.aggregate([{ $match: { orgId: new Types.ObjectId(u.orgId), deletedAt: null, status: "processed" } }, { $group: { _id: "$docType", n: { $sum: 1 } } }]),
    LegalEntity.aggregate([{ $match: { orgId: new Types.ObjectId(u.orgId) } }, { $group: { _id: "$label", n: { $sum: "$count" } } }, { $sort: { n: -1 } }]),
  ]);
  const decided = byOutcome.filter((o) => o._id !== "pending").reduce((a, o) => a + o.n, 0);
  res.json({
    byOutcome, byStage, byType, bySectionOutcome: bySection, topStatutesPublic, docTypes, entityLabels,
    note: decided < 10 ? "Fewer than 10 decided cases: outcome rates are descriptive only and not statistically meaningful." : undefined,
  });
}));

export default r;
