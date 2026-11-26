/**
 * Judge Workspace API. Every endpoint: authenticated, judge role, active case assignment (getCaseForUser),
 * restricted-category authorisation for documents (permittedCaseDocs / getDocForUser), validated input,
 * audit logging. Notes, annotations, drafts and AI analyses are private to the judge who created them —
 * no other user (including administrators) can read them through any endpoint.
 */
import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requireRole } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import {
  AuditLog, Case, CaseEvent, Citation, DRAFT_SECTIONS, Doc, DocumentAnnotation, Evidence, Hearing, JudgeAssignment, JudicialAnalysis,
  JudicialDraft, JudicialDraftVersion, JudicialNote, LegalEntity, Types, User, isValidId,
} from "../models/index.js";
import { caseFilter, getCaseForUser, getDocForUser, markLocked, permittedCaseDocs } from "../services/access.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { sendReport } from "../services/reports.js";

const r = Router();
r.use(requireAuth, requireRole("judge"));
const objId = z.string().refine(isValidId, "invalid id");
const DAY = 86400_000;
const SECTION_TITLES: Record<string, string> = { case_details: "1. Case details", background: "2. Background", procedural_history: "3. Procedural history",
  issues: "4. Issues for consideration", submissions: "5. Submissions of parties", evidence_considered: "6. Evidence and records considered",
  legal_provisions: "7. Applicable legal provisions", analysis: "8. Judicial analysis", findings: "9. Findings", conclusion: "10. Conclusion and directions" };
const EXPECTED_DOCS: Record<string, string[]> = { criminal: ["fir", "charge_sheet"], bail: ["fir", "bail_application"], writ: ["petition"], civil: ["petition"], family: ["petition"], commercial: ["petition"], other: [] };

const caseView = (c: any, extra: Record<string, unknown> = {}) => ({ ...c, id: String(c._id), judges: undefined, members: undefined, ...extra });

async function aiDocs(user: any, c: any) {
  const { usable, excluded } = await permittedCaseDocs(user, c);
  return { docs: usable.map((d: any) => ({ doc_id: String(d._id), title: d.title, doc_type: d.docType ?? null })), usable, excluded };
}
const caseMeta = (c: any) => ({ title: c.title, case_number: c.caseNumber, court: c.court, case_type: c.caseType, stage: c.stage });

/* ---------------- dashboard ---------------- */
r.get("/dashboard", asyncH(async (req, res) => {
  const u = req.user!;
  const cases = await Case.find(caseFilter(u)).select("title caseNumber cnr court caseType stage status priority nextHearing updatedAt").lean();
  const ids = cases.map((c) => c._id);
  const assignments = new Map((await JudgeAssignment.find({ judgeId: u.id, status: "active" }).lean()).map((a) => [String(a.caseId), a]));
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + DAY);
  const [today, upcoming, docs, recent, analysedDocs] = await Promise.all([
    Hearing.find({ caseId: { $in: ids }, scheduledAt: { $gte: start, $lt: end } }).sort({ scheduledAt: 1 }).lean(),
    Hearing.find({ caseId: { $in: ids }, status: "scheduled", scheduledAt: { $gte: end, $lte: new Date(start.getTime() + 15 * DAY) } }).sort({ scheduledAt: 1 }).limit(30).lean(),
    Doc.find({ caseId: { $in: ids }, repo: "private", deletedAt: null }).select("caseId title docType status createdAt restrictedCategory ownerId").lean(),
    AuditLog.aggregate([{ $match: { userId: new Types.ObjectId(u.id), action: "judge.case_view" } }, { $sort: { at: -1 } },
      { $group: { _id: "$resourceId", at: { $first: "$at" } } }, { $sort: { at: -1 } }, { $limit: 6 }]),
    JudicialAnalysis.distinct("caseId", { judgeId: u.id, kind: "case_brief" }),
  ]);
  const titles = new Map(cases.map((c) => [String(c._id), c]));
  const briefed = new Set(analysedDocs.map(String));
  // documents needing review: added after this judge's last brief of the case, or the case has never been briefed
  const lastBrief = new Map((await JudicialAnalysis.aggregate([{ $match: { judgeId: new Types.ObjectId(u.id), kind: "case_brief" } }, { $group: { _id: "$caseId", at: { $max: "$createdAt" } } }])).map((x) => [String(x._id), x.at]));
  const needingReview = cases.map((c) => {
    const lb = lastBrief.get(String(c._id));
    const newDocs = docs.filter((d) => String(d.caseId) === String(c._id) && d.status === "processed" && (!lb || d.createdAt > lb));
    return { id: String(c._id), title: c.title, newDocuments: newDocs.length, neverBriefed: !briefed.has(String(c._id)) };
  }).filter((x) => x.newDocuments > 0);
  const overdue = await Hearing.countDocuments({ caseId: { $in: ids }, status: "scheduled", scheduledAt: { $lt: start } });
  const notifications = [
    ...today.map((h) => ({ kind: "today", text: `${new Date(h.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })} — ${titles.get(String(h.caseId))?.title}: ${h.purpose}`, caseId: String(h.caseId) })),
    ...(overdue ? [{ kind: "overdue", text: `${overdue} past hearing(s) in your cases have no recorded outcome`, caseId: null }] : []),
    ...[...assignments.values()].filter((a) => a.validUntil && a.validUntil.getTime() - Date.now() < 7 * DAY).map((a) => ({ kind: "expiring", text: `Assignment for "${titles.get(String(a.caseId))?.title}" expires ${a.validUntil!.toISOString().slice(0, 10)}`, caseId: String(a.caseId) })),
    ...docs.filter((d) => d.status === "failed").slice(0, 5).map((d) => ({ kind: "document", text: `Processing failed for "${d.title}"`, caseId: String(d.caseId) })),
  ];
  res.json({
    counts: { assigned: cases.length, pending: cases.filter((c) => c.status === "active" && c.stage !== "disposed").length, todaysHearings: today.length,
      upcomingHearings: upcoming.length, needingReview: needingReview.length },
    causeList: today.map((h) => ({ ...h, id: String(h._id), caseTitle: titles.get(String(h.caseId))?.title, caseNumber: titles.get(String(h.caseId))?.caseNumber })),
    upcoming: upcoming.map((h) => ({ ...h, id: String(h._id), caseTitle: titles.get(String(h.caseId))?.title })),
    needingReview,
    recent: recent.map((x) => titles.get(String(x._id)) && { id: String(x._id), title: titles.get(String(x._id))!.title, at: x.at }).filter(Boolean),
    priority: cases.filter((c) => (assignments.get(String(c._id))?.priority ?? c.priority) !== "normal")
      .map((c) => ({ id: String(c._id), title: c.title, priority: assignments.get(String(c._id))?.priority ?? c.priority, status: c.status, stage: c.stage })),
    notifications,
  });
}));

/* ---------------- assigned cases ---------------- */
r.get("/cases", asyncH(async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(200).optional(), court: z.string().max(200).optional(), year: z.coerce.number().int().min(1950).max(2100).optional(),
    caseType: z.string().max(30).optional(), status: z.string().max(30).optional(), priority: z.enum(["normal", "high", "urgent"]).optional(),
    hearingFrom: z.coerce.date().optional(), hearingTo: z.coerce.date().optional() }), req.query);
  const u = req.user!;
  const f: any = caseFilter(u);
  if (q.q) {
    const rx = { $regex: q.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    f.$or = [{ caseNumber: rx }, { cnr: rx }, { title: rx }, { client: rx }, { opposingParty: rx }, { firNumber: rx }];
  }
  if (q.court) f.court = q.court;
  if (q.caseType) f.caseType = q.caseType;
  if (q.status) f.status = q.status;
  if (q.year) f.$expr = { $or: [{ $regexMatch: { input: { $ifNull: ["$caseNumber", ""] }, regex: String(q.year) } }, { $eq: [{ $year: "$createdAt" }, q.year] }] };
  if (q.hearingFrom || q.hearingTo) f.nextHearing = { ...(q.hearingFrom ? { $gte: q.hearingFrom } : {}), ...(q.hearingTo ? { $lte: q.hearingTo } : {}) };
  let cases = await Case.find(f).sort({ nextHearing: 1, updatedAt: -1 }).limit(300).lean();
  const assignments = new Map((await JudgeAssignment.find({ judgeId: u.id, status: "active" }).lean()).map((a) => [String(a.caseId), a]));
  if (q.priority) cases = cases.filter((c) => (assignments.get(String(c._id))?.priority ?? c.priority) === q.priority);
  const counts = new Map((await Doc.aggregate([{ $match: { caseId: { $in: cases.map((c) => c._id) }, deletedAt: null } }, { $group: { _id: "$caseId", n: { $sum: 1 } } }])).map((x) => [String(x._id), x.n]));
  const courts = (await Case.distinct("court", caseFilter(u))).filter(Boolean).sort();
  res.json({ courts, cases: cases.map((c) => caseView(c, { documentCount: counts.get(String(c._id)) ?? 0, priority: assignments.get(String(c._id))?.priority ?? c.priority,
    assignment: assignments.get(String(c._id)) && { role: assignments.get(String(c._id))!.role, court: assignments.get(String(c._id))!.court, authorizationRef: assignments.get(String(c._id))!.authorizationRef, validUntil: assignments.get(String(c._id))!.validUntil } })) });
}));

r.get("/cases/:id", asyncH(async (req, res) => {
  const u = req.user!;
  const c = await getCaseForUser(u, String(req.params.id));
  const [docs, hearings, events, evidence, assignment] = await Promise.all([
    Doc.find({ caseId: c._id, orgId: c.orgId, deletedAt: null }).select("title docType status pageCount createdAt restrictedCategory ownerId caseId language ocrPages mimeType").sort({ createdAt: 1 }).lean(),
    Hearing.find({ caseId: c._id }).sort({ scheduledAt: 1 }).lean(),
    CaseEvent.find({ caseId: c._id, status: "verified" }).sort({ date: 1 }).lean(),
    Evidence.find({ caseId: c._id }).select("evidenceId title category restrictedCategory uploadedBy caseId createdAt status").lean(),
    JudgeAssignment.findOne({ judgeId: u.id, caseId: c._id, status: "active" }).lean(),
  ]);
  // connected proceedings: other assigned cases sharing the FIR number or a case number found in this case's documents
  const nums = new Set<string>([...(await Doc.distinct("caseNumbers", { caseId: c._id, deletedAt: null })).map(String)]);
  const or: any[] = [];
  if (c.firNumber) or.push({ firNumber: c.firNumber });
  if (nums.size) or.push({ caseNumber: { $in: [...nums] } });
  const connected = or.length ? await Case.find({ ...caseFilter(u), _id: { $ne: c._id }, $or: or }).select("title caseNumber court stage").lean() : [];
  await audit(req, { action: "judge.case_view", resourceType: "case", resourceId: String(c._id) });
  res.json({
    case: caseView(c.toObject()), assignment,
    documents: (await markLocked(u, docs as any[])).map((d) => ({ ...d, id: String(d._id) })),
    hearings: hearings.map((h) => ({ ...h, id: String(h._id) })), events: events.map((e) => ({ ...e, id: String(e._id) })),
    evidence: (await markLocked(u, evidence as any[])).map((e) => ({ ...e, id: String(e._id) })),
    connected: connected.map((x) => ({ ...x, id: String(x._id) })),
  });
}));

/* ---------------- AI case intelligence (RAG over authorised documents of one case) ---------------- */
async function runAnalysis(req: any, kind: "case_brief" | "arguments") {
  const c = await getCaseForUser(req.user, String(req.params.id));
  const { docs, usable, excluded } = await aiDocs(req.user, c);
  if (!docs.length) throw new HttpError(409, "no processed, authorised documents in this case: nothing to analyse");
  const out = await aiJson(kind === "case_brief" ? "/modules/judge/brief" : "/modules/judge/arguments", { org_id: String(c.orgId), docs, case: caseMeta(c) }, 20 * 60_000);
  const present = new Set(usable.map((d: any) => d.docType));
  const missing = (EXPECTED_DOCS[c.caseType ?? "other"] ?? []).filter((t) => !present.has(t));
  const result = { ...out, ...(kind === "case_brief" ? { missing_documents: { expected_for: c.caseType, missing, basis: "document types normally on record for this case type (rule-based)", excluded } } : { excluded }) };
  const a = await JudicialAnalysis.create({ judgeId: req.user.id, caseId: c._id, kind, documentsUsed: usable.map((d: any) => ({ documentId: d._id, title: d.title, docType: d.docType })), result, llm: out.llm });
  const llm = Array.isArray(out.llm) ? out.llm.find((m: any) => m.model) : out.llm;
  await audit(req, { action: `judge.ai_${kind}`, resourceType: "case", resourceId: String(c._id), meta: { documents: docs.length, excluded: excluded.length },
    ai: llm ? { model: llm.model, promptTokens: llm.prompt_tokens, completionTokens: llm.completion_tokens, latencyMs: llm.latency_ms } : undefined });
  return { id: String(a._id), createdAt: a.get("createdAt"), documentsUsed: a.documentsUsed, result };
}
async function latest(req: any, kind: "case_brief" | "arguments") {
  const c = await getCaseForUser(req.user, String(req.params.id));
  const a = await JudicialAnalysis.findOne({ judgeId: req.user.id, caseId: c._id, kind }).sort({ createdAt: -1 }).lean();
  return a ? { id: String(a._id), createdAt: (a as any).createdAt, documentsUsed: a.documentsUsed, result: a.result } : null;
}
r.post("/cases/:id/intelligence", aiLimiter, asyncH(async (req, res) => res.json(await runAnalysis(req, "case_brief"))));
r.get("/cases/:id/intelligence", asyncH(async (req, res) => res.json({ analysis: await latest(req, "case_brief") })));
r.post("/cases/:id/arguments", aiLimiter, asyncH(async (req, res) => res.json(await runAnalysis(req, "arguments"))));
r.get("/cases/:id/arguments", asyncH(async (req, res) => res.json({ analysis: await latest(req, "arguments") })));

/** Question answering over the authorised documents of this case only (existing grounded RAG pipeline). */
r.post("/cases/:id/ask", aiLimiter, asyncH(async (req, res) => {
  const { question } = parse(z.object({ question: z.string().trim().min(3).max(2000) }), req.body);
  const c = await getCaseForUser(req.user!, String(req.params.id));
  const { docs, excluded } = await aiDocs(req.user!, c);
  if (!docs.length) throw new HttpError(409, "no processed, authorised documents in this case");
  const out = await aiJson("/query", { question, scope: { include_public: false, include_private: true, org_id: String(c.orgId), case_id: String(c._id),
    private_doc_ids: docs.map((d) => d.doc_id) } }, 10 * 60_000);
  await audit(req, { action: "judge.case_question", resourceType: "case", resourceId: String(c._id), ai: { model: out.llm?.model, latencyMs: out.llm?.latency_ms } });
  res.json({ ...out, excluded });
}));

/* ---------------- document review ---------------- */
r.post("/documents/:id/page-summary", aiLimiter, asyncH(async (req, res) => {
  const { page } = parse(z.object({ page: z.number().int().min(1) }), req.body);
  const d = await getDocForUser(req.user!, String(req.params.id), { withSecret: "+pageTexts" });
  if (d.repo !== "private" || !d.caseId) throw new HttpError(400, "page summaries are for case documents");
  const pt = (d.pageTexts as any[] ?? []).find((p) => p.page === page);
  if (!pt) throw new HttpError(404, "page not found or document not processed");
  const out = await aiJson("/modules/judge/page-summary", { text: pt.text, page, title: d.title }, 5 * 60_000);
  await JudicialAnalysis.create({ judgeId: req.user!.id, caseId: d.caseId, kind: "page_summary", documentId: d._id, page, result: out, llm: out.llm });
  res.json(out);
}));

r.get("/documents/:id/search", asyncH(async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().min(2).max(200) }), req.query);
  const d = await getDocForUser(req.user!, String(req.params.id), { withSecret: "+pageTexts" });
  const needle = q.toLowerCase();
  const hits: { page: number; snippet: string }[] = [];
  for (const p of (d.pageTexts as any[] ?? [])) {
    const t = String(p.text ?? ""); const low = t.toLowerCase();
    let i = low.indexOf(needle);
    while (i !== -1 && hits.length < 200) { hits.push({ page: p.page, snippet: t.slice(Math.max(0, i - 80), i + needle.length + 80).replace(/\s+/g, " ") }); i = low.indexOf(needle, i + needle.length); }
  }
  res.json({ hits, pages: [...new Set(hits.map((h) => h.page))] });
}));

const annBody = z.object({ documentId: objId, kind: z.enum(["highlight", "note", "bookmark"]), page: z.number().int().min(1),
  quote: z.string().max(2000).optional(), note: z.string().max(4000).optional(), color: z.enum(["gold", "sage", "rose", "violet"]).optional() });
r.get("/annotations", asyncH(async (req, res) => {
  const { documentId } = parse(z.object({ documentId: objId }), req.query);
  await getDocForUser(req.user!, documentId);
  const list = await DocumentAnnotation.find({ judgeId: req.user!.id, documentId }).sort({ page: 1, createdAt: 1 }).lean();
  res.json({ annotations: list.map((a) => ({ ...a, id: String(a._id) })) });
}));
r.post("/annotations", asyncH(async (req, res) => {
  const b = parse(annBody, req.body);
  const d = await getDocForUser(req.user!, b.documentId);
  if (!d.caseId) throw new HttpError(400, "annotations are for case documents");
  const a = await DocumentAnnotation.create({ ...b, judgeId: req.user!.id, caseId: d.caseId });
  res.status(201).json({ annotation: { ...a.toObject(), id: String(a._id) } });
}));
r.patch("/annotations/:id", asyncH(async (req, res) => {
  const b = parse(annBody.pick({ note: true, color: true }).partial(), req.body);
  const a = await DocumentAnnotation.findOneAndUpdate({ _id: String(req.params.id), judgeId: req.user!.id }, { $set: b }, { returnDocument: "after" });
  if (!a) throw new HttpError(404, "annotation not found");
  res.json({ annotation: { ...a.toObject(), id: String(a._id) } });
}));
r.delete("/annotations/:id", asyncH(async (req, res) => {
  const a = await DocumentAnnotation.findOneAndDelete({ _id: String(req.params.id), judgeId: req.user!.id });
  if (!a) throw new HttpError(404, "annotation not found");
  res.json({ ok: true });
}));

/* ---------------- private research notes ---------------- */
const noteBody = z.object({ caseId: objId.nullable().optional(), hearingId: objId.nullable().optional(),
  kind: z.enum(["note", "observation", "draft_argument", "bookmark", "hearing_note"]).default("note"),
  title: z.string().trim().min(1).max(300), body: z.string().max(50000).default(""), tags: z.array(z.string().trim().max(40)).max(20).default([]),
  link: z.object({ url: z.url().max(1000).optional(), documentId: objId.optional(), page: z.number().int().min(1).optional() }).optional(), pinned: z.boolean().optional() });
async function checkNoteRefs(req: any, b: any) {
  if (b.caseId) await getCaseForUser(req.user, b.caseId);
  if (b.link?.documentId) await getDocForUser(req.user, b.link.documentId);
  if (b.hearingId) { const h = await Hearing.findById(b.hearingId).lean(); if (!h) throw new HttpError(404, "hearing not found"); await getCaseForUser(req.user, String(h.caseId)); }
}
r.get("/notes", asyncH(async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(200).optional(), caseId: objId.optional(), kind: z.string().max(30).optional(), tag: z.string().max(40).optional() }), req.query);
  const f: any = { judgeId: req.user!.id };
  if (q.caseId) f.caseId = q.caseId;
  if (q.kind) f.kind = q.kind;
  if (q.tag) f.tags = q.tag;
  if (q.q) f.$text = { $search: q.q };
  const notes = await JudicialNote.find(f).sort({ pinned: -1, updatedAt: -1 }).limit(500).lean();
  const titles = new Map((await Case.find({ _id: { $in: notes.map((n) => n.caseId).filter(Boolean) } }).select("title").lean()).map((c) => [String(c._id), c.title]));
  res.json({ notes: notes.map((n) => ({ ...n, id: String(n._id), caseTitle: n.caseId ? titles.get(String(n.caseId)) : undefined })),
    tags: (await JudicialNote.distinct("tags", { judgeId: req.user!.id })).sort() });
}));
r.post("/notes", asyncH(async (req, res) => {
  const b = parse(noteBody, req.body);
  await checkNoteRefs(req, b);
  const n = await JudicialNote.create({ ...b, judgeId: req.user!.id });
  res.status(201).json({ note: { ...n.toObject(), id: String(n._id) } });
}));
r.patch("/notes/:id", asyncH(async (req, res) => {
  const b = parse(noteBody.partial(), req.body);
  await checkNoteRefs(req, b);
  const n = await JudicialNote.findOneAndUpdate({ _id: String(req.params.id), judgeId: req.user!.id }, { $set: b }, { returnDocument: "after" });
  if (!n) throw new HttpError(404, "note not found");
  res.json({ note: { ...n.toObject(), id: String(n._id) } });
}));
r.delete("/notes/:id", asyncH(async (req, res) => {
  const n = await JudicialNote.findOneAndDelete({ _id: String(req.params.id), judgeId: req.user!.id });
  if (!n) throw new HttpError(404, "note not found");
  res.json({ ok: true });
}));

/* ---------------- hearings (cause list; records come from the hearings collection) ---------------- */
r.get("/hearings", asyncH(async (req, res) => {
  const q = parse(z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional(), caseId: objId.optional() }), req.query);
  const ids = q.caseId ? [(await getCaseForUser(req.user!, q.caseId))._id] : (await Case.find(caseFilter(req.user!)).select("_id").lean()).map((c) => c._id);
  const f: any = { caseId: { $in: ids } };
  if (q.from || q.to) f.scheduledAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  const hs = await Hearing.find(f).sort({ scheduledAt: 1 }).limit(1000).lean();
  const titles = new Map((await Case.find({ _id: { $in: ids } }).select("title caseNumber").lean()).map((c) => [String(c._id), c]));
  const notes = await JudicialNote.find({ judgeId: req.user!.id, hearingId: { $in: hs.map((h) => h._id) } }).select("hearingId title body updatedAt").lean();
  const nmap = new Map<string, any[]>();
  notes.forEach((n) => nmap.set(String(n.hearingId), [...(nmap.get(String(n.hearingId)) ?? []), { ...n, id: String(n._id) }]));
  res.json({ hearings: hs.map((h) => ({ ...h, id: String(h._id), caseTitle: titles.get(String(h.caseId))?.title, caseNumber: titles.get(String(h.caseId))?.caseNumber, notes: nmap.get(String(h._id)) ?? [] })) });
}));

/* ---------------- verified citations for drafting ---------------- */
r.get("/cases/:id/citations", asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.id));
  const docIds = (await permittedCaseDocs(req.user!, c)).usable.map((d: any) => d._id);
  const cites = await Citation.find({ documentId: { $in: docIds }, engine: "verification", orgId: req.user!.orgId }).lean();
  res.json({ citations: cites.map((x: any) => ({ id: String(x._id), citation: x.citation, caseName: x.caseName, status: x.verification?.status ?? "UNVERIFIED",
    court: x.verification?.matchedCourt ?? x.court, date: x.verification?.matchedDate ?? x.year, url: x.verification?.sourceUrl, documentId: String(x.documentId) })) });
}));

/* ---------------- drafting (never signed or issued by the system) ---------------- */
async function loadDraft(req: any) {
  const id = String(req.params.id);
  if (!isValidId(id)) throw new HttpError(400, "invalid draft id");
  const d = await JudicialDraft.findOne({ _id: id, judgeId: req.user.id });
  if (!d) throw new HttpError(404, "draft not found");
  await getCaseForUser(req.user, String(d.caseId)); // losing the assignment hides the draft
  return d;
}
const versionView = (v: any) => v && ({ ...v, id: String(v._id), sections: v.sections instanceof Map ? Object.fromEntries(v.sections) : v.sections });

r.get("/drafts", asyncH(async (req, res) => {
  const q = parse(z.object({ caseId: objId.optional() }), req.query);
  const f: any = { judgeId: req.user!.id };
  if (q.caseId) { await getCaseForUser(req.user!, q.caseId); f.caseId = q.caseId; }
  const list = await JudicialDraft.find(f).sort({ updatedAt: -1 }).limit(200).lean();
  const titles = new Map((await Case.find({ _id: { $in: list.map((d) => d.caseId) } }).select("title").lean()).map((c) => [String(c._id), c.title]));
  res.json({ drafts: list.map((d) => ({ ...d, id: String(d._id), caseTitle: titles.get(String(d.caseId)) })), sections: DRAFT_SECTIONS, sectionTitles: SECTION_TITLES });
}));
r.post("/drafts", asyncH(async (req, res) => {
  const b = parse(z.object({ caseId: objId, kind: z.enum(["order", "judgment", "procedural_directions"]), title: z.string().trim().min(3).max(300) }), req.body);
  const c = await getCaseForUser(req.user!, b.caseId);
  const d = await JudicialDraft.create({ ...b, judgeId: req.user!.id, currentVersion: 1 });
  const caseDetails = [`${c.title}`, c.caseNumber ? `Case No.: ${c.caseNumber}` : "", c.cnr ? `CNR: ${c.cnr}` : "", c.court ? `Court: ${c.court}` : "",
    c.client || c.opposingParty ? `Parties: ${c.client ?? "[PARTY]"} v. ${c.opposingParty ?? "[PARTY]"}` : ""].filter(Boolean).join("\n");
  await JudicialDraftVersion.create({ draftId: d._id, judgeId: req.user!.id, version: 1, sections: { case_details: caseDetails }, note: "created" });
  await audit(req, { action: "judge.draft_create", resourceType: "judicial_draft", resourceId: String(d._id), meta: { kind: b.kind } });
  res.status(201).json({ draft: { ...d.toObject(), id: String(d._id) } });
}));
r.get("/drafts/:id", asyncH(async (req, res) => {
  const d = await loadDraft(req);
  const versions = await JudicialDraftVersion.find({ draftId: d._id }).select("version note createdAt aiAssisted").sort({ version: -1 }).lean();
  const cur = await JudicialDraftVersion.findOne({ draftId: d._id, version: d.currentVersion }).lean();
  res.json({ draft: { ...d.toObject(), id: String(d._id) }, current: versionView(cur), versions: versions.map((v) => ({ ...v, id: String(v._id) })), sectionTitles: SECTION_TITLES });
}));
r.get("/drafts/:id/versions/:v", asyncH(async (req, res) => {
  const d = await loadDraft(req);
  const v = await JudicialDraftVersion.findOne({ draftId: d._id, version: Number(req.params.v) }).lean();
  if (!v) throw new HttpError(404, "version not found");
  res.json({ version: versionView(v) });
}));
/** Saving always creates a new version (earlier versions are kept for comparison). */
r.put("/drafts/:id", asyncH(async (req, res) => {
  const d = await loadDraft(req);
  const b = parse(z.object({ sections: z.partialRecord(z.enum(DRAFT_SECTIONS), z.string().max(60000)), note: z.string().max(500).optional(),
    aiAssisted: z.array(z.enum(DRAFT_SECTIONS)).optional(), title: z.string().trim().min(3).max(300).optional() }), req.body);
  const v = d.currentVersion + 1;
  await JudicialDraftVersion.create({ draftId: d._id, judgeId: req.user!.id, version: v, sections: b.sections, note: b.note, aiAssisted: b.aiAssisted ?? [] });
  d.currentVersion = v;
  if (b.title) d.title = b.title;
  if (d.status === "reviewed_by_judge") d.status = "draft"; // any edit after review needs a fresh review
  await d.save();
  res.json({ draft: { ...d.toObject(), id: String(d._id) }, version: v });
}));
r.post("/drafts/:id/status", asyncH(async (req, res) => {
  const d = await loadDraft(req);
  const { status } = parse(z.object({ status: z.enum(["draft", "ready_for_review", "reviewed_by_judge"]) }), req.body);
  d.status = status;
  d.reviewedAt = status === "reviewed_by_judge" ? new Date() : undefined;
  await d.save();
  await audit(req, { action: "judge.draft_status", resourceType: "judicial_draft", resourceId: String(d._id), meta: { status } });
  res.json({ draft: { ...d.toObject(), id: String(d._id) }, note: "NyāyaMitra never signs, issues or publishes orders. Signing and publication follow the court's authorised process." });
}));
r.post("/drafts/:id/assist", aiLimiter, asyncH(async (req, res) => {
  const d = await loadDraft(req);
  const b = parse(z.object({ section: z.enum(DRAFT_SECTIONS), instructions: z.string().max(2000).default("") }), req.body);
  const c = await getCaseForUser(req.user!, String(d.caseId));
  const { docs } = await aiDocs(req.user!, c);
  if (!docs.length) throw new HttpError(409, "no processed, authorised documents in this case to draft from");
  const docIds = docs.map((x) => new Types.ObjectId(x.doc_id));
  const verified = (await Citation.find({ documentId: { $in: docIds }, engine: "verification", orgId: req.user!.orgId, "verification.status": "VERIFIED" }).lean())
    .map((x: any) => ({ caseName: x.verification?.matchedTitle ?? x.caseName, citation: x.citation, court: x.verification?.matchedCourt, date: x.verification?.matchedDate }));
  const out = await aiJson("/modules/judge/draft-section", { org_id: String(c.orgId), docs, case: caseMeta(c), section: b.section, kind: d.kind, instructions: b.instructions, verified_citations: verified }, 10 * 60_000);
  await audit(req, { action: "judge.draft_assist", resourceType: "judicial_draft", resourceId: String(d._id), meta: { section: b.section }, ai: { model: out.llm?.model, latencyMs: out.llm?.latency_ms } });
  res.json(out);
}));
r.get("/drafts/:id/export", asyncH(async (req, res) => {
  const d = await loadDraft(req);
  const { format, version } = parse(z.object({ format: z.enum(["pdf", "docx"]).default("pdf"), version: z.coerce.number().int().min(1).optional() }), req.query);
  const v = await JudicialDraftVersion.findOne({ draftId: d._id, version: version ?? d.currentVersion }).lean();
  if (!v) throw new HttpError(404, "version not found");
  const secs = versionView(v).sections as Record<string, string>;
  await audit(req, { action: "judge.draft_export", resourceType: "judicial_draft", resourceId: String(d._id), meta: { format, version: v.version } });
  await sendReport(res, format, `draft-${d.kind}-v${v.version}`, {
    title: `DRAFT ${d.kind.replace("_", " ").toUpperCase()} — ${d.title}`,
    subtitle: `Version ${v.version} · status: ${d.status.replace(/_/g, " ")} · UNSIGNED DRAFT — not an order of the court`,
    sections: DRAFT_SECTIONS.filter((k) => (secs[k] ?? "").trim()).map((k) => ({ heading: SECTION_TITLES[k], paragraphs: secs[k].split(/\n{2,}/) })),
  });
}));

/* ---------------- knowledge graph (verified database relationships only) ---------------- */
r.get("/cases/:id/graph", asyncH(async (req, res) => {
  const u = req.user!;
  const c = await getCaseForUser(u, String(req.params.id));
  const { usable } = await permittedCaseDocs(u, c);
  const docIds = usable.map((d: any) => d._id);
  const [owner, members, judges, entities, cites, evidence, brief] = await Promise.all([
    User.findById(c.ownerId).select("name role").lean(),
    User.find({ _id: { $in: c.members } }).select("name role").lean(),
    JudgeAssignment.find({ caseId: c._id, status: "active" }).lean().then(async (as) => User.find({ _id: { $in: as.map((a) => a.judgeId) } }).select("name").lean()),
    LegalEntity.find({ documentId: { $in: docIds }, label: { $in: ["PETITIONER", "RESPONDENT", "LAWYER", "JUDGE", "WITNESS", "STATUTE", "PROVISION", "PRECEDENT"] } }).sort({ count: -1 }).limit(150).lean(),
    Citation.find({ documentId: { $in: docIds }, engine: "verification", orgId: u.orgId }).lean(),
    Evidence.find({ caseId: c._id }).select("evidenceId title category links restrictedCategory uploadedBy caseId").lean(),
    JudicialAnalysis.findOne({ judgeId: u.id, caseId: c._id, kind: "case_brief" }).sort({ createdAt: -1 }).lean(),
  ]);
  const nodes = new Map<string, any>(); const links: any[] = [];
  const add = (id: string, type: string, label: string, extra: Record<string, unknown> = {}) => { if (!nodes.has(id)) nodes.set(id, { id, type, label, ...extra }); return id; };
  const caseNode = add(`case:${c._id}`, "case", c.title, { caseId: String(c._id), source: "case record" });
  for (const d of usable) links.push({ source: caseNode, target: add(`doc:${d._id}`, "document", d.title, { documentId: String(d._id), docType: d.docType }), kind: "has document", basis: "case record" });
  if (c.client) links.push({ source: caseNode, target: add(`party:${c.client}`, "party", c.client), kind: "party", basis: "case record" });
  if (c.opposingParty) links.push({ source: caseNode, target: add(`party:${c.opposingParty}`, "party", c.opposingParty), kind: "party", basis: "case record" });
  for (const a of [owner, ...members].filter(Boolean) as any[]) if (a.role === "advocate") links.push({ source: caseNode, target: add(`user:${a._id}`, "advocate", a.name), kind: "advocate on record", basis: "case membership" });
  for (const j of judges) links.push({ source: caseNode, target: add(`judge:${j._id}`, "judge", j.name), kind: "assigned judge", basis: "judge assignment" });
  const labelType: Record<string, string> = { PETITIONER: "party", RESPONDENT: "party", WITNESS: "party", LAWYER: "advocate", JUDGE: "judge", STATUTE: "statute", PROVISION: "provision", PRECEDENT: "precedent" };
  for (const e of entities) {
    const t = labelType[e.label]; const id = `${t}:${e.text.toLowerCase().slice(0, 120)}`;
    links.push({ source: `doc:${e.documentId}`, target: add(id, t, e.text.slice(0, 120), { mentions: e.count }), kind: `mentions (${e.label.toLowerCase()})`, basis: "legal NER on the document" });
  }
  for (const x of cites as any[]) {
    const id = x.verification?.ikTid ? `ik:${x.verification.ikTid}` : `cite:${(x.citation ?? x.caseName ?? "").toLowerCase()}`;
    links.push({ source: `doc:${x.documentId}`, target: add(id, "precedent", x.verification?.matchedTitle ?? x.caseName ?? x.citation, { url: x.verification?.sourceUrl, status: x.verification?.status ?? "UNVERIFIED" }),
      kind: `cites (${x.treatment?.treatment ?? "referred"})`, basis: `citation in the judgment text; verification: ${x.verification?.status ?? "UNVERIFIED"}` });
  }
  for (const ev of (await markLocked(u, evidence as any[])) as any[]) {
    const id = add(`ev:${ev._id}`, "evidence", `${ev.evidenceId} · ${ev.title}`, { evidenceId: String(ev._id), locked: !!ev.locked });
    links.push({ source: caseNode, target: id, kind: "evidence", basis: "evidence register" });
    for (const l of ev.locked ? [] : ev.links ?? []) if (nodes.has(`doc:${l.documentId}`)) links.push({ source: id, target: `doc:${l.documentId}`, kind: `linked to ${l.type}`, basis: "evidence link" });
  }
  for (const [i, it] of ((brief?.result as any)?.sections?.legal_issues ?? []).entries()) if (it.support !== "unsupported")
    links.push({ source: caseNode, target: add(`issue:${i}`, "issue", String(it.text).slice(0, 140), { aiGenerated: true }), kind: "legal issue (AI-identified)", basis: "your latest AI case brief" });
  const connected = c.firNumber ? await Case.find({ ...caseFilter(u), _id: { $ne: c._id }, firNumber: c.firNumber }).select("title").lean() : [];
  for (const x of connected) links.push({ source: caseNode, target: add(`case:${x._id}`, "case", x.title, { caseId: String(x._id) }), kind: "connected proceeding (same FIR)", basis: "case records" });
  res.json({ nodes: [...nodes.values()], links: links.filter((l) => nodes.has(l.source) && nodes.has(l.target)) });
}));

export default r;
