/**
 * Citation & Precedent Verification Engine.
 * Extraction works on an uploaded judgment the user can access; verification checks the local public
 * repository and (when authorised, because each call is paid) Indian Kanoon. Precedent relationships come
 * only from the judgment text itself or from Indian Kanoon's citation lists — never generated.
 */
import { Router } from "express";
import { z } from "zod";
import type { AuthUser } from "../middleware/auth.js";
import { HttpError, requireAuth, requirePerm } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Citation, CitationVerificationLog, Doc, PrecedentRelationship, Types, isValidId } from "../models/index.js";
import { getDocForUser } from "../services/access.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { verifyCitation } from "../services/citationVerify.js";
import { ikCall, ikEnabled, IK_PRICES_INR, plainText, usageToday } from "../services/indianKanoon.js";
import { sendReport } from "../services/reports.js";

const r = Router();
r.use(requireAuth, requirePerm("citation:verify"));
const objId = z.string().refine(isValidId, "invalid id");
const STATUS_LABEL: Record<string, string> = { UNVERIFIED: "Not yet verified", VERIFIED: "VERIFIED", PARTIALLY_VERIFIED: "PARTIALLY VERIFIED", NOT_FOUND: "NOT FOUND",
  CONFLICTING_SOURCES: "CONFLICTING SOURCES", MANUAL_REVIEW_REQUIRED: "MANUAL REVIEW REQUIRED" };

async function loadCitation(user: AuthUser, id: string) {
  if (!isValidId(id)) throw new HttpError(400, "invalid citation id");
  const c = await Citation.findOne({ _id: id, engine: "verification", orgId: user.orgId });
  if (!c) throw new HttpError(404, "citation not found");
  const d = await getDocForUser(user, String(c.documentId)); // authorisation follows the source document
  return { c, d };
}

const keyOf = (c: { citation?: string | null; case_name?: string | null; caseName?: string | null }) => (c.citation ?? `name:${c.case_name ?? c.caseName ?? ""}`).toLowerCase();

/** Extract citations from a processed judgment (re-running keeps earlier verification results). */
r.post("/extract", aiLimiter, asyncH(async (req, res) => {
  const { documentId } = parse(z.object({ documentId: objId }), req.body);
  const d = await getDocForUser(req.user!, documentId, { withSecret: "+pageTexts" });
  if (d.status !== "processed") throw new HttpError(409, "document is not processed yet");
  const out = await aiJson("/modules/citations/extract", { page_texts: d.pageTexts }, 120_000);
  const prev = await Citation.find({ documentId: d._id, engine: "verification", orgId: req.user!.orgId }).lean();
  const prevByKey = new Map(prev.map((p) => [keyOf(p), p]));
  // records are scoped to the viewer's organisation: a judge's verification work stays separate from the parties'
  const scope = { documentId: d._id, orgId: new Types.ObjectId(req.user!.orgId), repo: d.repo, engine: "verification" as const, caseId: d.caseId, createdBy: req.user!.id };
  const keep = new Set<string>();
  for (const c of out.citations as any[]) {
    const k = keyOf(c);
    keep.add(k);
    const fields = { ...scope, citation: c.citation ?? undefined, reporter: c.reporter ?? undefined, caseName: c.case_name ?? undefined, year: c.year ?? undefined,
      court: c.court ?? undefined, courtBasis: c.court_basis ?? undefined, occurrences: c.occurrences, treatment: c.treatment, count: c.count };
    const p = prevByKey.get(k);
    if (p) await Citation.updateOne({ _id: p._id }, { $set: fields });
    else await Citation.create(fields);
  }
  const stale = prev.filter((p) => !keep.has(keyOf(p))).map((p) => p._id);
  if (stale.length) { await Citation.deleteMany({ _id: { $in: stale } }); await PrecedentRelationship.deleteMany({ citationId: { $in: stale } }); }

  // relationships evidenced by the judgment text itself (this judgment → cited case, with treatment)
  const saved = await Citation.find({ documentId: d._id, engine: "verification", orgId: req.user!.orgId }).lean();
  await PrecedentRelationship.deleteMany({ orgId: scope.orgId, sourceDocumentId: d._id, source: "uploaded_judgment_text" });
  if (saved.length) await PrecedentRelationship.insertMany(saved.map((c: any) => ({
    orgId: scope.orgId, caseId: d.caseId, sourceDocumentId: d._id, citationId: c._id, relation: "cites",
    from: { title: d.title, court: d.court ?? out.judgment.court ?? undefined, date: d.decisionDate?.toISOString().slice(0, 10) ?? out.judgment.date?.date, documentId: d._id },
    to: { title: c.verification?.matchedTitle ?? c.caseName ?? c.citation, court: c.verification?.matchedCourt ?? c.court, date: c.verification?.matchedDate, citation: c.citation, ikTid: c.verification?.ikTid, url: c.verification?.sourceUrl },
    treatment: c.treatment?.treatment ?? "unknown", treatmentBasis: c.treatment?.basis, evidenceSentence: c.treatment?.sentence?.slice(0, 1500),
    source: "uploaded_judgment_text", verified: c.verification?.status === "VERIFIED", needsReview: !!c.treatment?.needs_review,
  })));
  await Doc.updateOne({ _id: d._id }, { $set: { "analyses.citation_engine": { judgment: out.judgment, statutes: out.statutes, method: out.method, at: new Date() } } });
  await audit(req, { action: "citation.extract", resourceType: "document", resourceId: String(d._id), meta: { citations: saved.length } });
  res.json({ citations: saved.length, judgment: out.judgment, statutes: out.statutes.length });
}));

r.get("/documents/:documentId", asyncH(async (req, res) => {
  const d = await getDocForUser(req.user!, String(req.params.documentId));
  const cites = await Citation.find({ documentId: d._id, engine: "verification", orgId: req.user!.orgId }).sort({ "occurrences.0.page": 1 }).lean();
  res.json({
    document: { id: String(d._id), title: d.title, court: d.court, decisionDate: d.decisionDate, docType: d.docType, caseId: d.caseId },
    meta: (d.analyses as any)?.citation_engine ?? null,
    citations: cites.map((c) => ({ ...c, id: String(c._id) })),
    ik: { enabled: ikEnabled(), searchCostInr: IK_PRICES_INR.search, docCostInr: IK_PRICES_INR.doc, usage: ikEnabled() ? await usageToday() : null },
  });
}));

async function runVerify(req: any, c: any, allowPaid: boolean) {
  let outcome;
  try {
    outcome = await verifyCitation({ caseName: c.caseName, citation: c.citation, court: c.court, year: c.year }, { allowPaid });
  } catch (e) {
    await CitationVerificationLog.create({ orgId: req.user.orgId, citationId: c._id, userId: req.user.id, result: "ERROR", error: (e as Error).message.slice(0, 300) });
    throw e;
  }
  const b = outcome.best;
  c.verification = {
    status: outcome.status, checkedAt: new Date(), checkedBy: req.user.id, source: b?.source, sourceUrl: b?.url, matchedTitle: b?.title, matchedCourt: b?.court,
    matchedDate: b?.date, ikTid: b?.tid, scores: b?.scores, supportingPassage: b?.headline?.slice(0, 1500), reasons: outcome.reasons, limitations: outcome.limitations,
  };
  await c.save();
  await PrecedentRelationship.updateMany({ citationId: c._id, source: "uploaded_judgment_text" }, { $set: {
    "to.title": b?.title ?? c.caseName ?? c.citation, "to.court": b?.court ?? c.court, "to.date": b?.date, "to.ikTid": b?.tid, "to.url": b?.url, verified: outcome.status === "VERIFIED" } });
  await CitationVerificationLog.create({ orgId: req.user.orgId, citationId: c._id, userId: req.user.id, query: outcome.query, sourcesChecked: outcome.sourcesChecked,
    candidates: outcome.candidates.slice(0, 10).map((x) => ({ source: x.source, title: x.title, court: x.court, date: x.date, tid: x.tid, scores: x.scores })),
    result: outcome.status, scores: b?.scores, costInr: outcome.costInr });
  await audit(req, { action: "citation.verify", resourceType: "citation", resourceId: String(c._id), meta: { status: outcome.status, costInr: outcome.costInr, sources: outcome.sourcesChecked } });
  return outcome;
}

r.post("/:id/verify", aiLimiter, asyncH(async (req, res) => {
  const { c } = await loadCitation(req.user!, String(req.params.id));
  const { allowPaid } = parse(z.object({ allowPaid: z.boolean().default(false) }), req.body ?? {});
  const outcome = await runVerify(req, c, allowPaid);
  res.json({ citation: { ...c.toObject(), id: String(c._id) }, candidates: outcome.candidates, costInr: outcome.costInr, usage: ikEnabled() ? await usageToday() : null });
}));

/** Verify several citations of one document. The caller states the maximum number of paid lookups. */
r.post("/verify-batch", aiLimiter, asyncH(async (req, res) => {
  const b = parse(z.object({ documentId: objId, ids: z.array(objId).max(100).optional(), allowPaid: z.boolean().default(false),
    maxPaidCalls: z.number().int().min(0).max(50).default(10), onlyUnverified: z.boolean().default(true) }), req.body);
  const d = await getDocForUser(req.user!, b.documentId);
  const f: any = { documentId: d._id, engine: "verification", orgId: req.user!.orgId };
  if (b.ids) f._id = { $in: b.ids };
  if (b.onlyUnverified) f["verification.status"] = { $in: [null, "UNVERIFIED"] };
  const list = await Citation.find(f).limit(100);
  let paid = 0;
  const results = [];
  for (const c of list) {
    const allow = b.allowPaid && paid < b.maxPaidCalls;
    try {
      const o = await runVerify(req, c, allow);
      if (o.costInr > 0) paid++;
      results.push({ id: String(c._id), status: o.status });
    } catch (e) {
      results.push({ id: String(c._id), error: (e as Error).message.slice(0, 200) });
      if ((e as { status?: number }).status === 429) break; // daily cap reached: stop, report what was done
    }
  }
  res.json({ processed: results.length, paidCalls: paid, results, usage: ikEnabled() ? await usageToday() : null });
}));

/** Manual review outcome recorded by an advocate (logged; the automated reasons are kept). */
r.post("/:id/manual", asyncH(async (req, res) => {
  const { c } = await loadCitation(req.user!, String(req.params.id));
  const b = parse(z.object({ status: z.enum(["VERIFIED", "PARTIALLY_VERIFIED", "NOT_FOUND", "CONFLICTING_SOURCES", "MANUAL_REVIEW_REQUIRED"]),
    note: z.string().trim().min(3).max(2000), sourceUrl: z.url().max(1000).optional() }), req.body);
  c.verification = { ...(c.verification as any)?.toObject?.() ?? c.verification ?? {}, status: b.status, manualNote: `${req.user!.name}: ${b.note}`, source: "manual",
    sourceUrl: b.sourceUrl ?? c.verification?.sourceUrl, checkedAt: new Date(), checkedBy: new Types.ObjectId(req.user!.id) } as any;
  await c.save();
  await CitationVerificationLog.create({ orgId: req.user!.orgId, citationId: c._id, userId: req.user!.id, sourcesChecked: ["manual"], result: b.status });
  await audit(req, { action: "citation.manual_review", resourceType: "citation", resourceId: String(c._id), meta: { status: b.status } });
  res.json({ citation: { ...c.toObject(), id: String(c._id) } });
}));

r.get("/:id/logs", asyncH(async (req, res) => {
  const { c } = await loadCitation(req.user!, String(req.params.id));
  const logs = await CitationVerificationLog.find({ citationId: c._id }).sort({ at: -1 }).limit(50).lean();
  res.json({ logs });
}));

/** Precedent research for a verified citation: judgments it cites and later judgments citing it, from Indian Kanoon's citation index. */
r.post("/:id/precedents", aiLimiter, asyncH(async (req, res) => {
  const { c, d } = await loadCitation(req.user!, String(req.params.id));
  const tid = c.verification?.ikTid;
  if (!tid) throw new HttpError(409, "verify this citation against Indian Kanoon first (no Indian Kanoon document id yet)");
  const out = await ikCall<any>("doc", `/doc/${tid}/`, { maxcites: 25, maxcitedby: 25 });
  // Indian Kanoon returns "cites" / "citedby" lists of {tid, title}; statute sections are mixed in with judgments.
  const isStatute = (x: any) => /^(section|article|order|rule|schedule)s+S+s+ins+/i.test(String(x?.title ?? "")) || / Act,? d{4}$/.test(String(x?.title ?? ""));
  const allCites = ((out.data.cites ?? out.data.citeList ?? []) as any[]).filter((x) => x?.tid);
  const cites = allCites.filter((x) => !isStatute(x));
  const statutesCited = allCites.filter(isStatute).map((x) => plainText(x.title));
  const citedBy = ((out.data.citedby ?? out.data.citedbyList ?? []) as any[]).filter((x) => x?.tid && !isStatute(x));
  const MONTHS: Record<string, string> = { january: "01", february: "02", march: "03", april: "04", may: "05", june: "06", july: "07", august: "08", september: "09", october: "10", november: "11", december: "12" };
  const dateOf = (t: string) => { const m = / on (d{1,2}) (w+),? (d{4})$/.exec(t); return m && MONTHS[m[2].toLowerCase()] ? `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}` : undefined; };
  const node = (x: any) => { const title = plainText(x.title); return { title, court: plainText(x.docsource) || undefined, date: x.publishdate ?? dateOf(title), ikTid: String(x.tid), url: `https://indiankanoon.org/doc/${x.tid}/` }; };
  const center = { title: c.verification?.matchedTitle ?? c.caseName ?? c.citation ?? undefined, court: c.verification?.matchedCourt ?? undefined, date: c.verification?.matchedDate ?? undefined, citation: c.citation ?? undefined, ikTid: tid, url: `https://indiankanoon.org/doc/${tid}/` };
  await PrecedentRelationship.deleteMany({ orgId: req.user!.orgId, citationId: c._id, source: { $in: ["indian_kanoon_citelist", "indian_kanoon_citedbylist"] } });
  const rels = [
    ...cites.filter((x) => x?.tid).map((x) => ({ relation: "cites", from: center, to: node(x), source: "indian_kanoon_citelist" })),
    ...citedBy.filter((x) => x?.tid).map((x) => ({ relation: "cited_by", from: node(x), to: center, source: "indian_kanoon_citedbylist" })),
  ].map((x) => ({ ...x, orgId: req.user!.orgId, caseId: d.caseId, citationId: c._id, treatment: "unknown", verified: true,
    treatmentBasis: "Indian Kanoon citation index lists the link but not how the judgment was treated" }));
  if (rels.length) await PrecedentRelationship.insertMany(rels);
  if (!out.cached) await audit(req, { action: "ikanoon.doc", resourceId: tid, meta: { costInr: out.costInr, purpose: "precedent_research" } });
  res.json({ cites: cites.length, citedBy: citedBy.length, statutesCited, numcites: out.data.numcites, numcitedby: out.data.numcitedby, cached: out.cached, costInr: out.costInr,
    note: cites.length + citedBy.length === 0 ? "Indian Kanoon returned no citation lists for this judgment." : `Indian Kanoon lists up to 25 of each; this judgment has ${out.data.numcitedby ?? "?"} citing documents in total.`, usage: await usageToday() });
}));

/** Similar judgments from the local repositories (InLegal-SBERT over ChromaDB, scoped by the existing service). */
r.post("/similar", aiLimiter, asyncH(async (req, res) => {
  const { documentId } = parse(z.object({ documentId: objId }), req.body);
  const d = await getDocForUser(req.user!, documentId);
  const out = await aiJson("/similar", { doc: { doc_id: String(d._id), repo: d.repo, org_id: d.orgId ? String(d.orgId) : null },
    target_scope: { include_public: true, include_private: false, org_id: req.user!.orgId }, top_k: 10 });
  res.json(out);
}));

r.get("/graph", asyncH(async (req, res) => {
  const { documentId } = parse(z.object({ documentId: objId }), req.query);
  const d = await getDocForUser(req.user!, documentId);
  const cites = await Citation.find({ documentId: d._id, engine: "verification", orgId: req.user!.orgId }).select("_id").lean();
  const rels = await PrecedentRelationship.find({ orgId: req.user!.orgId, $or: [{ sourceDocumentId: d._id }, { citationId: { $in: cites.map((c) => c._id) } }] }).lean();
  const nodes = new Map<string, any>();
  const key = (n: any) => n.ikTid ? `ik:${n.ikTid}` : n.documentId ? `doc:${n.documentId}` : `t:${(n.citation ?? n.title ?? "").toLowerCase()}`;
  const add = (n: any, kind: string) => { const k = key(n); if (!nodes.has(k)) nodes.set(k, { id: k, label: n.title ?? n.citation ?? "untitled", court: n.court, date: n.date, citation: n.citation, url: n.url, ikTid: n.ikTid, kind }); return k; };
  add({ title: d.title, court: d.court, date: d.decisionDate?.toISOString().slice(0, 10), documentId: d._id }, "document");
  const links = rels.map((x: any) => ({ source: add(x.from, x.from.documentId ? "document" : "precedent"), target: add(x.to, x.to.documentId ? "document" : "precedent"),
    relation: x.relation, treatment: x.treatment, basis: x.treatmentBasis, sentence: x.evidenceSentence, source_kind: x.source, verified: x.verified }));
  res.json({ nodes: [...nodes.values()], links });
}));

r.get("/documents/:documentId/report", asyncH(async (req, res) => {
  const d = await getDocForUser(req.user!, String(req.params.documentId));
  const { format } = parse(z.object({ format: z.enum(["pdf", "docx"]).default("pdf") }), req.query);
  const cites = await Citation.find({ documentId: d._id, engine: "verification", orgId: req.user!.orgId }).lean();
  if (!cites.length) throw new HttpError(409, "extract citations first");
  const meta = (d.analyses as any)?.citation_engine;
  const rows = cites.map((c: any) => [c.citation ?? "—", c.caseName ?? "—", STATUS_LABEL[c.verification?.status ?? "UNVERIFIED"], c.verification?.sourceUrl ?? "—",
    c.verification?.matchedCourt ?? c.court ?? "—", c.verification?.matchedDate ?? c.year ?? "—", `${c.treatment?.treatment ?? "—"} (p.${c.treatment?.page ?? "?"})`]);
  const detail = cites.map((c: any) => `${c.citation ?? c.caseName}: ${STATUS_LABEL[c.verification?.status ?? "UNVERIFIED"]}. ${(c.verification?.reasons ?? []).join("; ")}`
    + `${c.verification?.supportingPassage ? ` Supporting passage (source search snippet): “${c.verification.supportingPassage.slice(0, 400)}”` : ""}`
    + `${c.verification?.manualNote ? ` Manual review: ${c.verification.manualNote}` : ""} Treatment basis: ${c.treatment?.basis ?? "—"}.`);
  await audit(req, { action: "citation.report", resourceType: "document", resourceId: String(d._id), meta: { format } });
  await sendReport(res, format, `citation-report-${d._id}`, {
    title: `Citation verification report — ${d.title}`,
    subtitle: `${meta?.judgment?.court ?? d.court ?? ""}${meta?.judgment?.date ? ` · judgment dated ${meta.judgment.date.date}` : ""} · ${cites.length} citations`,
    sections: [
      { heading: "Citations", table: { columns: ["Citation", "Case name (as extracted)", "Result", "Source URL", "Court", "Date", "Treatment in this judgment"], rows, widths: [1.6, 2.4, 1.3, 2, 1.4, 0.9, 1.5] } },
      { heading: "Details, supporting passages and reasons", bullets: detail },
      { heading: "Confidence and limitations", bullets: [
        "VERIFIED: party names match and the court and/or year match a source record, with no contradicting source. PARTIALLY VERIFIED: title matches but court or year differs or could not be compared.",
        "Treatment is taken only from explicit words in the sentence where this judgment mentions the case; reliance by counsel is not treated as the court following the case. Negative treatment always needs manual review.",
        "Reporter pagination and quoted passages are not verified automatically. Indian Kanoon data is used under its API terms (Powered by IndianKanoon).",
      ] },
    ],
  });
}));

export default r;
