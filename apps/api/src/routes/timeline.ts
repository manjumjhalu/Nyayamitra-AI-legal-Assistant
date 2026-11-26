/**
 * Case Timeline & Hearing Management.
 * Every endpoint resolves the case through getCaseForUser (org + membership), so one advocate can never read
 * or modify another organisation's (or a non-member's) case data. AI-extracted events are stored as
 * "proposed" and only reach the timeline once an advocate verifies them.
 */
import { Router } from "express";
import { z } from "zod";
import type { AuthUser } from "../middleware/auth.js";
import { HttpError, requireAuth, requirePerm } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Case, CaseEvent, CaseReminder, Doc, EVENT_TYPES, Hearing, isValidId, Types } from "../models/index.js";
import { caseFilter, getCaseForUser } from "../services/access.js";
import { aiJson } from "../services/aiClient.js";
import { audit } from "../services/audit.js";
import { sendReport } from "../services/reports.js";

const r = Router();
r.use(requireAuth);

const objId = z.string().refine(isValidId, "invalid id");
const eventBody = z.object({
  date: z.coerce.date(),
  type: z.enum(EVENT_TYPES),
  title: z.string().trim().min(2).max(200),
  description: z.string().max(4000).optional(),
  dateText: z.string().max(80).optional(),
});
const hearingBody = z.object({
  court: z.string().trim().min(2).max(200),
  courtHall: z.string().trim().max(60).optional(),
  judge: z.string().trim().max(200).optional(),
  caseNumber: z.string().trim().max(120).optional(),
  scheduledAt: z.coerce.date(),
  purpose: z.string().trim().min(2).max(300),
  notes: z.string().max(4000).optional(),
  remindBeforeHours: z.number().int().min(0).max(24 * 30).default(24),
});
const DAY = 86400_000;

async function accessibleCaseIds(user: AuthUser) {
  return (await Case.find(caseFilter(user)).select("_id").lean()).map((c) => c._id);
}

async function syncNextHearing(caseId: any) {
  const next = await Hearing.findOne({ caseId, status: "scheduled", scheduledAt: { $gte: new Date() } }).sort({ scheduledAt: 1 }).lean();
  await Case.updateOne({ _id: caseId }, { $set: { nextHearing: next?.scheduledAt ?? null } });
}

async function ensureHearingReminder(h: any, userId: string, hoursBefore: number) {
  const remindAt = new Date(Math.max(Date.now(), h.scheduledAt.getTime() - hoursBefore * 3600_000));
  await CaseReminder.updateOne(
    { hearingId: h._id, userId, kind: "hearing", status: "open" },
    { $set: { orgId: h.orgId, caseId: h.caseId, title: `Hearing: ${h.purpose}`.slice(0, 200), dueAt: h.scheduledAt, remindAt } },
    { upsert: true },
  );
}

/* ---------------- overview / progress tracking ---------------- */
r.get("/overview", requirePerm("case:read"), asyncH(async (req, res) => {
  const u = req.user!;
  const cf: any = caseFilter(u);
  const ids = await accessibleCaseIds(u);
  const now = new Date();
  const in14 = new Date(now.getTime() + 14 * DAY);
  const [cases, upcoming, overdueOutcome, adjournCounts, reminders] = await Promise.all([
    Case.find(cf).select("title status stage outcome court caseNumber nextHearing updatedAt").lean(),
    Hearing.find({ caseId: { $in: ids }, status: "scheduled", scheduledAt: { $gte: now, $lte: in14 } }).sort({ scheduledAt: 1 }).limit(50).lean(),
    Hearing.find({ caseId: { $in: ids }, status: "scheduled", scheduledAt: { $lt: now } }).sort({ scheduledAt: 1 }).limit(100).lean(),
    Hearing.aggregate([{ $match: { caseId: { $in: ids }, status: "adjourned" } }, { $group: { _id: "$caseId", n: { $sum: 1 } } }]),
    CaseReminder.find({ userId: u.id, status: "open" }).sort({ remindAt: 1 }).limit(100).lean(),
  ]);
  const scheduledCaseIds = new Set((await Hearing.distinct("caseId", { caseId: { $in: ids }, status: "scheduled", scheduledAt: { $gte: now } })).map(String));
  const activeCases = cases.filter((c) => c.status === "active" && c.stage !== "disposed");
  const completed = cases.filter((c) => c.status === "closed" || c.stage === "disposed");
  const withHearing = activeCases.filter((c) => scheduledCaseIds.has(String(c._id)));
  const pending = activeCases.filter((c) => !scheduledCaseIds.has(String(c._id)));
  const adj = new Map(adjournCounts.map((a) => [String(a._id), a.n]));
  const titles = new Map(cases.map((c) => [String(c._id), c.title]));
  const delayed = [
    ...overdueOutcome.map((h) => ({ caseId: String(h.caseId), caseTitle: titles.get(String(h.caseId)), reason: `Hearing on ${h.scheduledAt.toISOString().slice(0, 10)} has passed but no outcome was recorded`, hearingId: String(h._id) })),
    ...[...adj.entries()].filter(([, n]) => n >= 3).map(([cid, n]) => ({ caseId: cid, caseTitle: titles.get(cid), reason: `Adjourned ${n} times` })),
    ...activeCases.filter((c) => !scheduledCaseIds.has(String(c._id)) && now.getTime() - new Date(c.updatedAt as any).getTime() > 90 * DAY)
      .map((c) => ({ caseId: String(c._id), caseTitle: c.title, reason: "No hearing scheduled and no update for over 90 days" })),
  ];
  res.json({
    counts: { pending: pending.length, active: withHearing.length, completed: completed.length, upcomingHearings: upcoming.length, delayed: delayed.length, totalCases: cases.length },
    definitions: {
      pending: "Active cases with no future hearing scheduled",
      active: "Active cases with at least one future hearing scheduled",
      completed: "Cases marked closed or at the disposed stage",
      upcomingHearings: "Scheduled hearings in the next 14 days",
      delayed: "Hearings past their date without a recorded outcome, cases adjourned 3+ times, or active cases idle for 90+ days",
    },
    upcoming: upcoming.map((h) => ({ ...h, id: String(h._id), caseTitle: titles.get(String(h.caseId)) })),
    delayed,
    reminders: reminders.map((x) => ({ ...x, id: String(x._id), caseTitle: titles.get(String(x.caseId)), overdue: x.dueAt < now, due: x.remindAt <= now })),
    lists: {
      pending: pending.map((c) => ({ id: String(c._id), title: c.title, court: c.court })),
      active: withHearing.map((c) => ({ id: String(c._id), title: c.title, court: c.court, nextHearing: c.nextHearing })),
      completed: completed.map((c) => ({ id: String(c._id), title: c.title, outcome: c.outcome })),
    },
  });
}));

/* ---------------- timeline events ---------------- */
r.get("/cases/:caseId/events", requirePerm("case:read"), asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.caseId));
  const q = parse(z.object({ includeProposed: z.enum(["true", "false"]).default("true") }), req.query);
  const statuses: ("verified" | "proposed")[] = q.includeProposed === "true" ? ["verified", "proposed"] : ["verified"];
  const [events, hearings] = await Promise.all([
    CaseEvent.find({ caseId: c._id, status: { $in: statuses } }).sort({ date: 1 }).lean(),
    Hearing.find({ caseId: c._id }).sort({ scheduledAt: 1 }).lean(),
  ]);
  res.json({
    case: { id: String(c._id), title: c.title, court: c.court, caseNumber: c.caseNumber },
    events: events.map((e) => ({ ...e, id: String(e._id) })),
    hearings: hearings.map((h) => ({ ...h, id: String(h._id) })),
  });
}));

r.post("/cases/:caseId/events", requirePerm("timeline:write"), asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.caseId), true);
  const b = parse(eventBody, req.body);
  const e = await CaseEvent.create({ ...b, orgId: c.orgId, caseId: c._id, createdBy: req.user!.id, origin: "manual", status: "verified", verifiedBy: req.user!.id, verifiedAt: new Date() });
  await audit(req, { action: "timeline.event_create", resourceType: "case_event", resourceId: String(e._id), meta: { caseId: String(c._id), type: b.type } });
  res.status(201).json({ event: { ...e.toObject(), id: String(e._id) } });
}));

async function loadEvent(req: any, write: boolean) {
  const id = String(req.params.id);
  if (!isValidId(id)) throw new HttpError(400, "invalid event id");
  const e = await CaseEvent.findOne({ _id: id, orgId: req.user.orgId });
  if (!e) throw new HttpError(404, "event not found");
  await getCaseForUser(req.user, String(e.caseId), write);
  return e;
}

r.patch("/events/:id", requirePerm("timeline:write"), asyncH(async (req, res) => {
  const e = await loadEvent(req, true);
  const b = parse(eventBody.partial(), req.body);
  Object.assign(e, b);
  await e.save();
  await audit(req, { action: "timeline.event_update", resourceType: "case_event", resourceId: String(e._id), meta: { fields: Object.keys(b) } });
  res.json({ event: { ...e.toObject(), id: String(e._id) } });
}));

/** Advocate verification of an AI-proposed event: accept (optionally with corrections) or reject. */
r.post("/events/:id/verify", requirePerm("timeline:write"), asyncH(async (req, res) => {
  const e = await loadEvent(req, true);
  const b = parse(z.object({ action: z.enum(["accept", "reject"]), edits: eventBody.partial().optional() }), req.body);
  if (e.status !== "proposed") throw new HttpError(409, `event is already ${e.status}`);
  if (b.edits) Object.assign(e, b.edits);
  e.status = b.action === "accept" ? "verified" : "rejected";
  e.verifiedBy = new Types.ObjectId(req.user!.id);
  e.verifiedAt = new Date();
  await e.save();
  await audit(req, { action: `timeline.event_${b.action}`, resourceType: "case_event", resourceId: String(e._id), meta: { edited: !!b.edits } });
  res.json({ event: { ...e.toObject(), id: String(e._id) } });
}));

r.delete("/events/:id", requirePerm("timeline:write"), asyncH(async (req, res) => {
  const e = await loadEvent(req, true);
  if (String(e.createdBy) !== req.user!.id && req.user!.role !== "admin") throw new HttpError(403, "only the creator or an admin can delete an event");
  await e.deleteOne();
  await audit(req, { action: "timeline.event_delete", resourceType: "case_event", resourceId: String(e._id) });
  res.json({ ok: true });
}));

/** AI extraction from an uploaded, processed case document → proposed events (never auto-verified). */
r.post("/cases/:caseId/extract", requirePerm("timeline:write"), aiLimiter, asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.caseId), true);
  const b = parse(z.object({ documentId: objId, useLlm: z.boolean().default(true) }), req.body);
  const d = await Doc.findOne({ _id: b.documentId, caseId: c._id, orgId: req.user!.orgId, deletedAt: null }).select("+pageTexts title docType status");
  if (!d) throw new HttpError(404, "document not found in this case");
  if (d.status !== "processed") throw new HttpError(409, "document is not processed yet");
  const out = await aiJson("/modules/timeline/extract", { page_texts: d.pageTexts, title: d.title, doc_type: d.docType ?? "", use_llm: b.useLlm }, 15 * 60_000);
  const existing = await CaseEvent.find({ caseId: c._id, "source.documentId": d._id }).select("date source.excerpt").lean();
  const seen = new Set(existing.map((e) => `${e.date.toISOString().slice(0, 10)}|${(e.source?.excerpt ?? "").slice(0, 80)}`));
  const docs = (out.events as any[]).filter((e) => !seen.has(`${e.date}|${String(e.excerpt).slice(0, 80)}`)).map((e) => ({
    orgId: c.orgId, caseId: c._id, createdBy: req.user!.id, date: new Date(`${e.date}T00:00:00Z`), dateText: String(e.date_text).slice(0, 80),
    type: EVENT_TYPES.includes(e.type) ? e.type : "other", title: String(e.title).slice(0, 200), origin: "ai", status: "proposed",
    source: { documentId: d._id, documentTitle: d.title, page: e.page, excerpt: String(e.excerpt).slice(0, 1000) },
    ai: { confidence: e.confidence, method: e.method, reasons: e.reasons, candidateId: e.candidate_id, needsVerification: e.needs_verification },
  }));
  const created = docs.length ? await CaseEvent.insertMany(docs) : [];
  const llm = (out.llm as any[]).find((m) => m.model);
  await audit(req, { action: "ai.timeline_extract", resourceType: "document", resourceId: String(d._id),
    meta: { caseId: String(c._id), proposed: created.length, skippedDuplicates: out.events.length - docs.length, candidates: out.candidates_found },
    ai: llm ? { model: llm.model, promptTokens: llm.prompt_tokens, completionTokens: llm.completion_tokens, latencyMs: llm.latency_ms } : undefined });
  res.json({ proposed: created.length, skippedDuplicates: out.events.length - docs.length, candidatesFound: out.candidates_found,
    droppedAsNotEvent: out.dropped_as_not_event, method: out.method, llmErrors: (out.llm as any[]).filter((m) => m.error).map((m) => m.error), note: out.note });
}));

r.get("/cases/:caseId/export", requirePerm("case:read"), asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.caseId));
  const { format } = parse(z.object({ format: z.enum(["pdf", "docx"]).default("pdf") }), req.query);
  const [events, hearings] = await Promise.all([CaseEvent.find({ caseId: c._id, status: "verified" }).sort({ date: 1 }).lean(), Hearing.find({ caseId: c._id }).sort({ scheduledAt: 1 }).lean()]);
  const rows = [
    ...events.map((e) => [e.date.toISOString().slice(0, 10), e.type.replace(/_/g, " "), e.title, e.origin === "ai" ? `AI-extracted, verified · ${e.source?.documentTitle ?? ""} p.${e.source?.page ?? "?"}` : "Entered manually"]),
    ...hearings.map((h) => [h.scheduledAt.toISOString().slice(0, 10), "hearing", `${h.purpose} (${h.status})${h.outcome ? ` — ${h.outcome}` : ""}`, h.court]),
  ].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  await audit(req, { action: "timeline.export", resourceType: "case", resourceId: String(c._id), meta: { format } });
  await sendReport(res, format, `timeline-${c.caseNumber ?? c._id}`, {
    title: `Case timeline — ${c.title}`, subtitle: `${c.court ?? ""} ${c.caseNumber ? `· ${c.caseNumber}` : ""} · verified events and hearings only`,
    sections: [{ heading: "Chronology", table: { columns: ["Date", "Type", "Event", "Source"], rows, widths: [1.2, 1.2, 4, 2.6] } },
      { heading: "Note", paragraphs: ["Only events verified by an advocate are included. AI-extracted events show their source document and page."] }],
  });
}));

/* ---------------- hearings ---------------- */
r.get("/hearings", requirePerm("case:read"), asyncH(async (req, res) => {
  const q = parse(z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional(), caseId: objId.optional(), court: z.string().max(200).optional(),
    status: z.enum(["scheduled", "held", "adjourned", "cancelled"]).optional() }), req.query);
  const ids = q.caseId ? [(await getCaseForUser(req.user!, q.caseId))._id] : await accessibleCaseIds(req.user!);
  const f: any = { caseId: { $in: ids } };
  if (q.from || q.to) f.scheduledAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.court) f.court = q.court;
  if (q.status) f.status = q.status;
  const hs = await Hearing.find(f).sort({ scheduledAt: 1 }).limit(1000).lean();
  const titles = new Map((await Case.find({ _id: { $in: hs.map((h) => h.caseId) } }).select("title").lean()).map((c) => [String(c._id), c.title]));
  res.json({ hearings: hs.map((h) => ({ ...h, id: String(h._id), caseTitle: titles.get(String(h.caseId)) })) });
}));

r.post("/cases/:caseId/hearings", requirePerm("timeline:write"), asyncH(async (req, res) => {
  const c = await getCaseForUser(req.user!, String(req.params.caseId), true);
  const { remindBeforeHours, ...b } = parse(hearingBody, req.body);
  const prev = await Hearing.findOne({ caseId: c._id, scheduledAt: { $lt: b.scheduledAt } }).sort({ scheduledAt: -1 });
  const h = await Hearing.create({ ...b, caseNumber: b.caseNumber ?? c.caseNumber, orgId: c.orgId, caseId: c._id, createdBy: req.user!.id, previousHearingId: prev?._id });
  if (prev && !prev.nextHearingId) { prev.nextHearingId = h._id; await prev.save(); }
  if (b.scheduledAt > new Date()) await ensureHearingReminder(h, req.user!.id, remindBeforeHours);
  await syncNextHearing(c._id);
  await audit(req, { action: "hearing.create", resourceType: "hearing", resourceId: String(h._id), meta: { caseId: String(c._id) } });
  res.status(201).json({ hearing: { ...h.toObject(), id: String(h._id) } });
}));

async function loadHearing(req: any, write: boolean) {
  const id = String(req.params.id);
  if (!isValidId(id)) throw new HttpError(400, "invalid hearing id");
  const h = await Hearing.findOne({ _id: id, orgId: req.user.orgId });
  if (!h) throw new HttpError(404, "hearing not found");
  await getCaseForUser(req.user, String(h.caseId), write);
  return h;
}

/** Update / record outcome. When a hearing is adjourned or held with a next date, the next hearing is created and linked. */
r.patch("/hearings/:id", requirePerm("timeline:write"), asyncH(async (req, res) => {
  const h = await loadHearing(req, true);
  const b = parse(hearingBody.omit({ remindBeforeHours: true }).partial().extend({
    status: z.enum(["scheduled", "held", "adjourned", "cancelled"]).optional(),
    outcome: z.string().max(4000).optional(),
    nextDate: z.coerce.date().optional(),
    nextPurpose: z.string().trim().min(2).max(300).optional(),
  }), req.body);
  const { nextDate, nextPurpose, ...fields } = b;
  if ((fields.status === "held" || fields.status === "adjourned") && !fields.outcome && !h.outcome) throw new HttpError(400, "record the outcome when marking a hearing held or adjourned");
  Object.assign(h, fields);
  let next = null;
  if (nextDate) {
    if (h.nextHearingId) throw new HttpError(409, "a next hearing is already linked to this one");
    if (nextDate <= h.scheduledAt) throw new HttpError(400, "next hearing date must be after this hearing");
    next = await Hearing.create({ orgId: h.orgId, caseId: h.caseId, createdBy: req.user!.id, court: h.court, courtHall: h.courtHall, judge: h.judge,
      caseNumber: h.caseNumber, scheduledAt: nextDate, purpose: nextPurpose ?? h.purpose, previousHearingId: h._id });
    h.nextHearingId = next._id;
    if (nextDate > new Date()) await ensureHearingReminder(next, req.user!.id, 24);
  }
  await h.save();
  if (h.status !== "scheduled") await CaseReminder.updateMany({ hearingId: h._id, status: "open" }, { $set: { status: "done", completedAt: new Date() } });
  await syncNextHearing(h.caseId);
  await audit(req, { action: "hearing.update", resourceType: "hearing", resourceId: String(h._id), meta: { fields: Object.keys(fields), next: next ? String(next._id) : undefined } });
  res.json({ hearing: { ...h.toObject(), id: String(h._id) }, next: next ? { ...next.toObject(), id: String(next._id) } : null });
}));

/* ---------------- reminders & calendar ---------------- */
r.get("/reminders", requirePerm("case:read"), asyncH(async (req, res) => {
  const q = parse(z.object({ status: z.enum(["open", "done", "dismissed"]).default("open") }), req.query);
  const ids = new Set((await accessibleCaseIds(req.user!)).map(String));
  const rs = (await CaseReminder.find({ userId: req.user!.id, status: q.status }).sort({ remindAt: 1 }).limit(500).lean()).filter((x) => ids.has(String(x.caseId)));
  const titles = new Map((await Case.find({ _id: { $in: rs.map((x) => x.caseId) } }).select("title").lean()).map((c) => [String(c._id), c.title]));
  const now = new Date();
  res.json({ reminders: rs.map((x) => ({ ...x, id: String(x._id), caseTitle: titles.get(String(x.caseId)), due: x.remindAt <= now, overdue: x.dueAt < now })) });
}));

r.post("/reminders", requirePerm("case:read"), asyncH(async (req, res) => {
  const b = parse(z.object({ caseId: objId, kind: z.enum(["deadline", "filing", "custom", "hearing"]), title: z.string().trim().min(2).max(200),
    notes: z.string().max(2000).optional(), dueAt: z.coerce.date(), remindBeforeHours: z.number().int().min(0).max(24 * 60).default(24) }), req.body);
  const c = await getCaseForUser(req.user!, b.caseId);
  const x = await CaseReminder.create({ orgId: c.orgId, caseId: c._id, userId: req.user!.id, kind: b.kind, title: b.title, notes: b.notes, dueAt: b.dueAt,
    remindAt: new Date(Math.max(Date.now(), b.dueAt.getTime() - b.remindBeforeHours * 3600_000)) });
  await audit(req, { action: "reminder.create", resourceType: "case_reminder", resourceId: String(x._id) });
  res.status(201).json({ reminder: { ...x.toObject(), id: String(x._id) } });
}));

r.patch("/reminders/:id", requirePerm("case:read"), asyncH(async (req, res) => {
  const id = String(req.params.id);
  if (!isValidId(id)) throw new HttpError(400, "invalid reminder id");
  const x = await CaseReminder.findOne({ _id: id, userId: req.user!.id }); // reminders are personal
  if (!x) throw new HttpError(404, "reminder not found");
  const b = parse(z.object({ status: z.enum(["open", "done", "dismissed"]).optional(), title: z.string().trim().min(2).max(200).optional(),
    dueAt: z.coerce.date().optional(), notes: z.string().max(2000).optional() }), req.body);
  Object.assign(x, b);
  if (b.status && b.status !== "open") x.completedAt = new Date();
  if (b.dueAt) x.remindAt = new Date(Math.max(Date.now(), b.dueAt.getTime() - DAY));
  await x.save();
  res.json({ reminder: { ...x.toObject(), id: String(x._id) } });
}));

r.get("/calendar", requirePerm("case:read"), asyncH(async (req, res) => {
  const q = parse(z.object({ from: z.coerce.date(), to: z.coerce.date(), caseId: objId.optional(), court: z.string().max(200).optional() }), req.query);
  if (q.to.getTime() - q.from.getTime() > 120 * DAY) throw new HttpError(400, "calendar range is limited to 120 days");
  const ids = q.caseId ? [(await getCaseForUser(req.user!, q.caseId))._id] : await accessibleCaseIds(req.user!);
  const hf: any = { caseId: { $in: ids }, scheduledAt: { $gte: q.from, $lte: q.to } };
  if (q.court) hf.court = q.court;
  const [hearings, reminders, events, courts] = await Promise.all([
    Hearing.find(hf).sort({ scheduledAt: 1 }).lean(),
    q.court ? Promise.resolve([]) : CaseReminder.find({ userId: req.user!.id, caseId: { $in: ids }, status: "open", dueAt: { $gte: q.from, $lte: q.to } }).lean(),
    q.court ? Promise.resolve([]) : CaseEvent.find({ caseId: { $in: ids }, status: "verified", date: { $gte: q.from, $lte: q.to } }).lean(),
    Hearing.distinct("court", { caseId: { $in: await accessibleCaseIds(req.user!) } }),
  ]);
  const titles = new Map((await Case.find({ _id: { $in: ids } }).select("title").lean()).map((c) => [String(c._id), c.title]));
  res.json({
    courts: (courts as string[]).sort(),
    items: [
      ...hearings.map((h) => ({ kind: "hearing", id: String(h._id), at: h.scheduledAt, title: h.purpose, status: h.status, court: h.court, caseId: String(h.caseId), caseTitle: titles.get(String(h.caseId)) })),
      ...(reminders as any[]).map((x) => ({ kind: "reminder", id: String(x._id), at: x.dueAt, title: x.title, status: x.status, reminderKind: x.kind, caseId: String(x.caseId), caseTitle: titles.get(String(x.caseId)) })),
      ...(events as any[]).map((e) => ({ kind: "event", id: String(e._id), at: e.date, title: e.title, eventType: e.type, caseId: String(e.caseId), caseTitle: titles.get(String(e.caseId)) })),
    ].sort((a, b) => +new Date(a.at) - +new Date(b.at)),
  });
}));

export default r;
