/**
 * Research extensions: multilingual research (English / Kannada / Hindi), the corpus-level citation graph and its
 * use as a ranking signal, and corpus provenance / batch expansion from Indian Kanoon (admin).
 * Mounted on /api/research next to the existing research routes.
 */
import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requirePerm, requireRole } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Citation, Doc, PrecedentRelationship, isValidId } from "../models/index.js";
import { accessiblePrivateDocIds, getDocForUser } from "../services/access.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { titleScore } from "../services/citationVerify.js";
import { importBody, importJudgment } from "./ikanoon.js";

const r = Router();
r.use(requireAuth);
const COURT_LEVEL = (c?: string | null) => (/supreme/i.test(c ?? "") ? 1 : /high court/i.test(c ?? "") ? 2 : c ? 3 : null);

/* ---------------- corpus citation graph ---------------- */
/** Edges between approved public judgments, resolved from citations found in their text (exact reporter citation,
 *  or a case name matching the cited judgment's title ≥ 75 %). Treatment comes only from the citing sentence. */
export async function corpusGraph() {
  const docs = await Doc.find({ repo: "public", approval: "approved", deletedAt: null, status: "processed" }).select("title court decisionDate year citation sourceUrl").lean();
  const ids = docs.map((d) => d._id);
  const [cites, engine] = await Promise.all([
    Citation.find({ documentId: { $in: ids }, engine: { $ne: "verification" } }).select("documentId citation caseName").lean(),
    PrecedentRelationship.find({ sourceDocumentId: { $in: ids }, source: "uploaded_judgment_text" }).select("sourceDocumentId to treatment treatmentBasis evidenceSentence").lean(),
  ]);
  const treat = new Map(engine.map((e: any) => [`${e.sourceDocumentId}|${(e.to?.citation ?? e.to?.title ?? "").toLowerCase()}`, e]));
  const edges: any[] = [];
  for (const c of cites) {
    for (const d of docs) {
      if (String(d._id) === String(c.documentId)) continue;
      const exact = d.citation && c.citation && d.citation.replace(/\s+/g, "").toLowerCase() === c.citation.replace(/\s+/g, "").toLowerCase();
      const byName = c.caseName ? titleScore(c.caseName, d.title) >= 0.75 : false;
      if (!exact && !byName) continue;
      const t: any = treat.get(`${c.documentId}|${(c.citation ?? "").toLowerCase()}`);
      edges.push({ source: String(c.documentId), target: String(d._id), citation: c.citation, matchedBy: exact ? "reporter citation" : "case name ≥ 75 %",
        treatment: t?.treatment ?? "unknown", treatmentBasis: t?.treatmentBasis ?? "run citation extraction on the citing judgment to read treatment from its text", sentence: t?.evidenceSentence });
    }
  }
  const uniq = [...new Map(edges.map((e) => [`${e.source}>${e.target}`, e])).values()];
  const indeg = new Map<string, number>();
  uniq.forEach((e) => indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1));
  const nodes = docs.map((d) => ({ id: String(d._id), title: d.title, court: d.court, courtLevel: COURT_LEVEL(d.court), date: d.decisionDate ?? d.year, citation: d.citation,
    url: d.sourceUrl, citedByInCorpus: indeg.get(String(d._id)) ?? 0 }));
  return { nodes, edges: uniq, indeg };
}

r.get("/citation-graph", asyncH(async (_req, res) => {
  const g = await corpusGraph();
  res.json({ nodes: g.nodes, edges: g.edges, note: "Built from citations found in the approved public judgments. Treatment is shown only where the citing sentence states it." });
}));

/** Adds the corpus citation signal to search results: score + 0.05 × log2(1 + times cited inside the corpus). */
async function withCitationSignal(out: any) {
  const g = await corpusGraph();
  const docs = (out.documents ?? []).map((d: any) => {
    const n = g.indeg.get(d.doc_id) ?? 0;
    const base = Number(d.best_score ?? 0);
    return { ...d, citedByInCorpus: n, courtLevel: COURT_LEVEL(d.court), rankScore: base + 0.05 * Math.log2(1 + n) };
  });
  docs.sort((a: any, b: any) => b.rankScore - a.rankScore);
  return { ...out, documents: docs, ranking: "retrieval score + 0.05 × log2(1 + citations inside the corpus) (additional signal; never overrides relevance by more than that)" };
}

/* ---------------- multilingual research ---------------- */
r.post("/multilingual-search", requirePerm("ai:query"), aiLimiter, asyncH(async (req, res) => {
  const b = parse(z.object({ query: z.string().trim().min(2).max(1000), english: z.string().trim().min(2).max(1000).optional(),
    includePrivate: z.boolean().default(false), useCitationSignal: z.boolean().default(true) }), req.body);
  const tr = b.english ? { language: "user", english: b.english, translated: false, warnings: [], editedByUser: true }
    : await aiJson("/modules/multilingual/translate-query", { text: b.query }, 5 * 60_000);
  if (!tr.english) return res.status(422).json({ error: "the query could not be translated", translation: tr });
  const priv = b.includePrivate ? await accessiblePrivateDocIds(req.user!) : [];
  const scope: any = { include_public: true, include_private: b.includePrivate && req.user!.role !== "judge", org_id: req.user!.orgId };
  if (Array.isArray(priv)) scope.private_doc_ids = priv;
  let out = await aiJson("/search", { query: tr.english, scope, top_k: 20, group_by_doc: true });
  if (b.useCitationSignal) out = await withCitationSignal(out);
  await audit(req, { action: "research.multilingual_search", meta: { language: (tr as any).language, translated: (tr as any).translated, results: out.documents?.length } });
  res.json({ translation: tr, ...out, note: "Results come from the English legal retrieval model. Source passages are shown in their original language." });
}));

r.post("/multilingual-summary", requirePerm("ai:query"), aiLimiter, asyncH(async (req, res) => {
  const b = parse(z.object({ documentId: z.string().refine(isValidId, "invalid id"), language: z.enum(["en", "kn", "hi"]) }), req.body);
  const d = await getDocForUser(req.user!, b.documentId, { withSecret: "+pageTexts" });
  if (d.status !== "processed") throw new HttpError(409, "document is not processed yet");
  const out = await aiJson("/modules/multilingual/summary", { page_texts: d.pageTexts, language: b.language, title: d.title }, 10 * 60_000);
  await audit(req, { action: "research.multilingual_summary", resourceType: "document", resourceId: String(d._id), meta: { language: b.language } });
  res.json({ ...out, document: { id: String(d._id), title: d.title, language: d.language } });
}));

/* ---------------- corpus provenance & expansion ---------------- */
r.get("/corpus/stats", asyncH(async (_req, res) => {
  const match: any = { repo: "public", deletedAt: null };
  const [byCourt, byYear, bySource, byApproval, total, post2020, postBns] = await Promise.all([
    Doc.aggregate([{ $match: match }, { $group: { _id: "$court", n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    Doc.aggregate([{ $match: match }, { $group: { _id: "$year", n: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    Doc.aggregate([{ $match: match }, { $group: { _id: { $arrayElemAt: [{ $split: ["$source", " ("] }, 0] }, n: { $sum: 1 } } }]),
    Doc.aggregate([{ $match: match }, { $group: { _id: "$approval", n: { $sum: 1 } } }]),
    Doc.countDocuments(match),
    Doc.countDocuments({ ...match, decisionDate: { $gte: new Date("2021-01-01") } }),
    Doc.countDocuments({ ...match, decisionDate: { $gte: new Date("2024-07-01") } }),
  ]);
  const docs = await Doc.find(match).select("title court decisionDate year citation caseNumber source sourceUrl version retrievedAt createdAt approval status").sort({ decisionDate: -1 }).limit(500).lean();
  res.json({ total, post2020, postBnsCommencement: postBns, byCourt, byYear, bySource, byApproval,
    documents: docs.map((d) => ({ ...d, id: String(d._id), retrievedAt: d.retrievedAt ?? d.createdAt, retrievedAtBasis: d.retrievedAt ? "recorded at import" : "upload time (retrieval time not recorded for older imports)" })),
    vectorStore: "ChromaDB public_legal, InLegal-SBERT 768-d (the authoritative configuration in this codebase)" });
}));

/** Admin: import several Indian Kanoon judgments into the public repository (each pending approval, full provenance). */
r.post("/corpus/import-batch", requireRole("admin"), aiLimiter, asyncH(async (req, res) => {
  const b = parse(z.object({ tids: z.array(z.string().regex(/^\d{1,12}$/)).min(1).max(20), preferCourtCopy: z.boolean().default(true) }), req.body);
  const results = [];
  let cost = 0;
  for (const tid of b.tids) {
    try {
      const out = await importJudgment(req, importBody.parse({ tid, target: "public", preferCourtCopy: b.preferCourtCopy }));
      cost += out.body.costInr ?? 0;
      results.push({ tid, status: out.body.alreadyImported ? "already imported" : "imported (pending approval)", document: out.body.document, basis: out.body.basis });
    } catch (e) {
      results.push({ tid, status: "failed", error: (e as Error).message.slice(0, 200) });
      if ((e as { status?: number }).status === 429) break; // daily cap reached
    }
  }
  await audit(req, { action: "corpus.import_batch", meta: { count: b.tids.length, costInr: Math.round(cost * 100) / 100 } });
  res.json({ results, costInr: Math.round(cost * 100) / 100 });
}));

export default r;
