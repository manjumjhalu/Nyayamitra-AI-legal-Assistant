import { motion } from "framer-motion";
import { AlarmClock, Bell, CalendarDays, Check, ChevronLeft, ChevronRight, Clock, Download, FileSearch, Gavel, Hourglass, Pencil, Plus, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Modal, Panel, Spinner, Stat, Tabs } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { cx, fmtDate, fmtDateTime } from "../lib/format";
import { download, EVENT_COLOR, EVENT_TYPE_LABEL, useCases, useDocuments } from "../lib/modules";

type Tab = "timeline" | "hearings" | "calendar" | "reminders";
const TYPES = Object.keys(EVENT_TYPE_LABEL);
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function CaseTimeline() {
  const { user } = useAuth();
  const canWrite = user?.role === "advocate" || user?.role === "admin";
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || "timeline";
  const caseId = params.get("case") ?? "";
  const { cases, loading } = useCases();
  const [overview, setOverview] = useState<any>(null);
  const [listModal, setListModal] = useState<null | "pending" | "active" | "completed" | "delayed" | "upcoming">(null);
  const [err, setErr] = useState<unknown>(null);

  const loadOverview = useCallback(() => api("/timeline/overview").then(setOverview).catch(setErr), []);
  useEffect(() => { void loadOverview(); }, [loadOverview]);
  useEffect(() => { if (!caseId && cases.length && tab !== "calendar" && tab !== "reminders") set({ case: cases[0].id }); }, [cases]); // eslint-disable-line react-hooks/exhaustive-deps

  function set(p: Record<string, string>) {
    const n = new URLSearchParams(params);
    Object.entries(p).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k)));
    setParams(n, { replace: true });
  }
  const dueCount = overview?.reminders?.filter((r: any) => r.due).length ?? 0;
  const c = overview?.counts;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">Proceedings</div>
          <h1 className="mt-1 font-display text-4xl sm:text-5xl">Case timeline & hearings</h1>
          <p className="mt-1 max-w-2xl text-sm text-mist">Chronology of each case, hearing schedule and outcomes, reminders and a court calendar. AI-extracted events are proposals until you verify them.</p>
        </div>
      </div>
      <ErrorNote error={err} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[["pending", "Pending", Hourglass], ["active", "Active", Gavel], ["completed", "Completed", Check], ["upcoming", "Upcoming hearings", CalendarDays], ["delayed", "Delayed", AlarmClock]].map(([k, label, Icon]: any) => (
          <button key={k} onClick={() => setListModal(k)} className="text-left" aria-label={`Show ${label} list`}>
            <Stat label={label} value={c ? (k === "upcoming" ? c.upcomingHearings : c[k]) : "…"} hint={overview?.definitions?.[k === "upcoming" ? "upcomingHearings" : k]} icon={<Icon className="h-4 w-4" />} />
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs<Tab> value={tab} onChange={(t) => set({ tab: t })} tabs={[
          { id: "timeline", label: "Timeline" }, { id: "hearings", label: "Hearings" }, { id: "calendar", label: "Calendar" },
          { id: "reminders", label: "Reminders", count: dueCount || undefined },
        ]} />
        {(tab === "timeline" || tab === "hearings") && (
          <select className="field max-w-sm" value={caseId} onChange={(e) => set({ case: e.target.value })} aria-label="Case">
            {loading && <option>Loading cases…</option>}
            {!loading && !cases.length && <option value="">No cases yet</option>}
            {cases.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
          </select>
        )}
      </div>

      {(tab === "timeline" || tab === "hearings") && !loading && !cases.length && (
        <Panel><Empty icon={<CalendarDays className="h-6 w-6" />} title="No cases yet"><Link className="text-gold" to="/app/cases?new=1">Create a case</Link> to build its timeline.</Empty></Panel>
      )}
      {tab === "timeline" && caseId && <TimelineTab caseId={caseId} canWrite={canWrite} onChange={loadOverview} />}
      {tab === "hearings" && caseId && <HearingsTab caseId={caseId} canWrite={canWrite} onChange={loadOverview} />}
      {tab === "calendar" && <CalendarTab cases={cases} />}
      {tab === "reminders" && <RemindersTab cases={cases} onChange={loadOverview} />}

      <Modal open={!!listModal} onClose={() => setListModal(null)} title={listModal ? listModal[0].toUpperCase() + listModal.slice(1) : ""} wide>
        <p className="mb-3 text-xs text-dim">{overview?.definitions?.[listModal === "upcoming" ? "upcomingHearings" : listModal ?? ""]}</p>
        <ul className="space-y-2 text-sm">
          {listModal === "upcoming" && overview?.upcoming.map((h: any) => <li key={h.id} className="glass rounded-lg px-3 py-2"><b>{fmtDateTime(h.scheduledAt)}</b> · {h.caseTitle} · {h.purpose} <span className="text-mist">({h.court})</span></li>)}
          {listModal === "delayed" && overview?.delayed.map((d: any, i: number) => <li key={i} className="glass rounded-lg px-3 py-2"><Link className="text-gold-soft" to={`/app/case-timeline?tab=hearings&case=${d.caseId}`} onClick={() => setListModal(null)}>{d.caseTitle}</Link> — {d.reason}</li>)}
          {listModal && ["pending", "active", "completed"].includes(listModal) && overview?.lists[listModal].map((x: any) => (
            <li key={x.id} className="glass rounded-lg px-3 py-2"><Link className="text-gold-soft" to={`/app/case-timeline?case=${x.id}`} onClick={() => setListModal(null)}>{x.title}</Link>
              {x.nextHearing && <span className="text-mist"> · next {fmtDate(x.nextHearing)}</span>}{x.outcome && <span className="text-mist"> · {x.outcome.replace(/_/g, " ")}</span>}</li>
          ))}
          {listModal && ((listModal === "upcoming" ? overview?.upcoming : listModal === "delayed" ? overview?.delayed : overview?.lists[listModal]) ?? []).length === 0 && <li className="text-mist">Nothing here.</li>}
        </ul>
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------------- timeline */
function TimelineTab({ caseId, canWrite, onChange }: { caseId: string; canWrite: boolean; onChange: () => void }) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [extractDoc, setExtractDoc] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [extractInfo, setExtractInfo] = useState<any>(null);
  const { docs } = useDocuments({ caseId });

  const load = useCallback(() => api(`/timeline/cases/${caseId}/events`).then(setData).catch(setErr), [caseId]);
  useEffect(() => { setData(null); setExtractInfo(null); void load(); }, [load]);

  async function extract() {
    setExtracting(true); setErr(null); setExtractInfo(null);
    try { setExtractInfo(await api(`/timeline/cases/${caseId}/extract`, { json: { documentId: extractDoc, useLlm: true } })); await load(); } catch (e) { setErr(e); } finally { setExtracting(false); }
  }
  async function verify(id: string, action: "accept" | "reject", edits?: any) {
    try { await api(`/timeline/events/${id}/verify`, { json: { action, edits } }); await load(); onChange(); } catch (e) { setErr(e); }
  }

  const items = useMemo(() => {
    if (!data) return [];
    const ev = data.events.filter((e: any) => e.status === "verified").map((e: any) => ({ kind: "event", at: e.date, ...e }));
    const hs = data.hearings.map((h: any) => ({ kind: "hearing", at: h.scheduledAt, type: "hearing", title: h.purpose, ...h }));
    return [...ev, ...hs].sort((a, b) => +new Date(a.at) - +new Date(b.at));
  }, [data]);
  const proposed = data?.events.filter((e: any) => e.status === "proposed") ?? [];

  if (!data) return <div className="grid h-40 place-items-center">{err ? <ErrorNote error={err} /> : <Spinner className="h-6 w-6" />}</div>;
  return (
    <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
      <Panel eyebrow={data.case.caseNumber ?? data.case.court ?? "Chronology"} title={data.case.title} actions={
        <div className="flex gap-2">
          <button className="btn btn-ghost !px-3" onClick={() => download(`/timeline/cases/${caseId}/export?format=pdf`, "timeline.pdf").catch(setErr)}><Download className="h-4 w-4" /> PDF</button>
          <button className="btn btn-ghost !px-3" onClick={() => download(`/timeline/cases/${caseId}/export?format=docx`, "timeline.docx").catch(setErr)}><Download className="h-4 w-4" /> DOCX</button>
          {canWrite && <button className="btn btn-gold !px-3" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Event</button>}
        </div>}>
        <ErrorNote error={err} />
        {!items.length ? <Empty icon={<Clock className="h-6 w-6" />} title="No verified events yet">Add events manually, schedule a hearing, or extract dates from an uploaded FIR, charge sheet or judgment.</Empty> : (
          <ol className="relative ml-3 border-l border-gold/25 pl-6">
            {items.map((it: any, i: number) => (
              <motion.li key={`${it.kind}-${it.id}`} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i * 0.03, 0.4) }} className="relative mb-5">
                <span className="absolute -left-[31px] top-1.5 h-3 w-3 rounded-full ring-4 ring-obsidian" style={{ background: EVENT_COLOR[it.type] ?? "#a39d91" }} />
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-mono text-xs text-gold">{it.kind === "hearing" ? fmtDateTime(it.at) : fmtDate(it.at)}</span>
                  <span className="chip" style={{ borderColor: `${EVENT_COLOR[it.type]}66`, color: EVENT_COLOR[it.type] }}>{EVENT_TYPE_LABEL[it.type] ?? it.type}</span>
                  {it.kind === "hearing" && <span className="chip capitalize">{it.status}</span>}
                  {it.origin === "ai" && <span className="chip chip-gold" title="Extracted by AI and verified by an advocate">AI · verified</span>}
                </div>
                <div className="mt-1 text-ivory">{it.title}</div>
                {it.kind === "hearing" && <div className="text-xs text-mist">{it.court}{it.outcome ? ` — ${it.outcome}` : ""}</div>}
                {it.description && <div className="mt-0.5 text-sm text-mist">{it.description}</div>}
                {it.source?.documentId && (
                  <Link to={`/app/documents/${it.source.documentId}?page=${it.source.page}`} className="mt-1 inline-flex items-center gap-1 text-xs text-gold-soft hover:underline">
                    <FileSearch className="h-3.5 w-3.5" /> {it.source.documentTitle} · p.{it.source.page}
                  </Link>
                )}
                {canWrite && it.kind === "event" && <button className="ml-3 text-xs text-dim hover:text-ivory" onClick={() => setEditing(it)}><Pencil className="inline h-3 w-3" /> edit</button>}
              </motion.li>
            ))}
          </ol>
        )}
      </Panel>

      <div className="space-y-6">
        {canWrite && (
          <Panel eyebrow="AI timeline generation" title="Extract from a document">
            <p className="mb-3 text-xs text-mist">Dates are read from the document text; the local LLM only labels each event. Every proposal shows its page and must be verified.</p>
            <div className="flex gap-2">
              <select className="field" value={extractDoc} onChange={(e) => setExtractDoc(e.target.value)} aria-label="Document to extract from">
                <option value="">Choose a processed case document…</option>
                {docs.map((d) => <option key={d.id} value={d.id}>{d.title} {d.docType ? `(${d.docType})` : ""}</option>)}
              </select>
              <button className="btn btn-gold shrink-0" disabled={!extractDoc || extracting} onClick={extract}>{extracting ? <Spinner /> : <Sparkles className="h-4 w-4" />} Extract</button>
            </div>
            {!docs.length && <p className="mt-2 text-xs text-dim">No processed documents in this case. Upload one under Cases or Document Intelligence.</p>}
            {extracting && <p className="mt-2 text-xs text-mist">Reading dates and asking the local model to label them… this can take a minute.</p>}
            {extractInfo && (
              <div className="mt-3 rounded-lg border hairline p-3 text-xs text-mist">
                {extractInfo.proposed} new proposals from {extractInfo.candidatesFound} dates found ({extractInfo.droppedAsNotEvent} not events, {extractInfo.skippedDuplicates} already proposed). Method: {extractInfo.method}.
                {extractInfo.llmErrors?.length > 0 && <div className="mt-1 text-caution">LLM step reported: {extractInfo.llmErrors.join("; ")} — keyword labels were used.</div>}
              </div>
            )}
          </Panel>
        )}
        <Panel eyebrow={`${proposed.length} awaiting verification`} title="Proposed events">
          {!proposed.length ? <p className="text-sm text-mist">No proposals pending.</p> : (
            <ul className="space-y-3">
              {proposed.map((e: any) => (
                <li key={e.id} className="rounded-xl border hairline p-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono text-gold">{fmtDate(e.date)}</span>
                    <span className="text-dim">“{e.dateText}”</span>
                    <span className="chip" style={{ color: EVENT_COLOR[e.type] }}>{EVENT_TYPE_LABEL[e.type]}</span>
                    <span className={cx("chip", e.ai?.confidence === "high" ? "border-verdict/40 text-verdict" : "border-caution/40 text-caution")}>{e.ai?.confidence ?? "?"} confidence</span>
                  </div>
                  <div className="mt-1 text-sm text-ivory">{e.title}</div>
                  <blockquote className="mt-1 border-l-2 border-gold/30 pl-2 text-xs text-mist">{e.source?.excerpt}</blockquote>
                  <Link to={`/app/documents/${e.source?.documentId}?page=${e.source?.page}`} className="text-xs text-gold-soft hover:underline">{e.source?.documentTitle} · p.{e.source?.page}</Link>
                  {e.ai?.reasons?.length > 0 && <ul className="mt-1 list-disc pl-4 text-[0.7rem] text-caution">{e.ai.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>}
                  {canWrite && (
                    <div className="mt-2 flex gap-2">
                      <button className="btn btn-gold !px-3 !py-1.5 text-xs" onClick={() => verify(e.id, "accept")}><Check className="h-3.5 w-3.5" /> Accept</button>
                      <button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setEditing({ ...e, verifying: true })}><Pencil className="h-3.5 w-3.5" /> Correct & accept</button>
                      <button className="btn btn-ghost !px-3 !py-1.5 text-xs text-alarm" onClick={() => verify(e.id, "reject")}><X className="h-3.5 w-3.5" /> Reject</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Modal open={adding} onClose={() => setAdding(false)} title="Add event">
        <EventForm onSubmit={async (body) => { await api(`/timeline/cases/${caseId}/events`, { json: body }); setAdding(false); await load(); onChange(); }} />
      </Modal>
      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.verifying ? "Correct and accept" : "Edit event"}>
        {editing && <EventForm initial={editing} submitLabel={editing.verifying ? "Accept with corrections" : "Save"} onSubmit={async (body) => {
          if (editing.verifying) await api(`/timeline/events/${editing.id}/verify`, { json: { action: "accept", edits: body } });
          else await api(`/timeline/events/${editing.id}`, { method: "PATCH", json: body });
          setEditing(null); await load();
        }} onDelete={!editing.verifying ? async () => { await api(`/timeline/events/${editing.id}`, { method: "DELETE" }); setEditing(null); await load(); } : undefined} />}
      </Modal>
    </div>
  );
}

function EventForm({ initial, onSubmit, submitLabel = "Add event", onDelete }: { initial?: any; onSubmit: (b: any) => Promise<void>; submitLabel?: string; onDelete?: () => Promise<void> }) {
  const [f, setF] = useState({ date: initial?.date?.slice(0, 10) ?? "", type: initial?.type ?? "other", title: initial?.title ?? "", description: initial?.description ?? "" });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await onSubmit({ ...f, description: f.description || undefined }); } catch (x) { setErr(x); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
      <div><label className="label">Date *</label><input type="date" required className="field" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></div>
      <div><label className="label">Type *</label><select className="field" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{TYPES.map((t) => <option key={t} value={t}>{EVENT_TYPE_LABEL[t]}</option>)}</select></div>
      <div className="sm:col-span-2"><label className="label">Title *</label><input required minLength={2} className="field" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
      <div className="sm:col-span-2"><label className="label">Description</label><textarea className="field min-h-20" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
      {initial?.source?.excerpt && <blockquote className="sm:col-span-2 border-l-2 border-gold/30 pl-2 text-xs text-mist">Source (p.{initial.source.page}): {initial.source.excerpt}</blockquote>}
      <div className="sm:col-span-2"><ErrorNote error={err} /></div>
      <div className="flex justify-between sm:col-span-2">
        {onDelete ? <button type="button" className="btn btn-ghost text-alarm" onClick={() => onDelete().catch(setErr)}>Delete</button> : <span />}
        <button className="btn btn-gold" disabled={busy}>{busy ? <Spinner /> : submitLabel}</button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- hearings */
function HearingsTab({ caseId, canWrite, onChange }: { caseId: string; canWrite: boolean; onChange: () => void }) {
  const [hs, setHs] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);
  const [recording, setRecording] = useState<any>(null);
  const caseInfo = useCases().cases.find((c) => c.id === caseId);
  const load = useCallback(() => api(`/timeline/hearings?caseId=${caseId}`).then((r) => setHs(r.hearings)).catch(setErr), [caseId]);
  useEffect(() => { setHs(null); void load(); }, [load]);
  const now = Date.now();
  const upcoming = (hs ?? []).filter((h) => h.status === "scheduled" && +new Date(h.scheduledAt) >= now);
  const history = (hs ?? []).filter((h) => !(h.status === "scheduled" && +new Date(h.scheduledAt) >= now)).reverse();

  const Row = ({ h }: { h: any }) => {
    const overdue = h.status === "scheduled" && +new Date(h.scheduledAt) < now;
    return (
      <li className="flex flex-wrap items-start justify-between gap-3 rounded-xl border hairline p-3">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs"><span className="font-mono text-gold">{fmtDateTime(h.scheduledAt)}</span>
            <span className={cx("chip capitalize", h.status === "held" && "border-verdict/40 text-verdict", h.status === "adjourned" && "border-caution/40 text-caution", h.status === "cancelled" && "text-dim")}>{h.status}</span>
            {overdue && <span className="chip border-alarm/40 text-alarm">outcome not recorded</span>}</div>
          <div className="mt-1 text-ivory">{h.purpose}</div>
          <div className="text-xs text-mist">{h.court}{h.courtHall ? ` · Hall ${h.courtHall}` : ""}{h.judge ? ` · ${h.judge}` : ""}{h.caseNumber ? ` · ${h.caseNumber}` : ""}</div>
          {h.outcome && <div className="mt-1 text-sm text-mist">Outcome: {h.outcome}</div>}
        </div>
        {canWrite && h.status === "scheduled" && <button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setRecording(h)}>Record outcome</button>}
      </li>
    );
  };

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Panel eyebrow="Schedule" title="Upcoming hearings" actions={canWrite && <button className="btn btn-gold !px-3" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Hearing</button>}>
        <ErrorNote error={err} />
        {!hs ? <Spinner /> : !upcoming.length ? <p className="text-sm text-mist">No upcoming hearing scheduled.</p> : <ul className="space-y-2">{upcoming.map((h) => <Row key={h.id} h={h} />)}</ul>}
      </Panel>
      <Panel eyebrow="History" title="Previous hearings">
        {!hs ? <Spinner /> : !history.length ? <p className="text-sm text-mist">No hearing history.</p> : <ul className="space-y-2">{history.map((h) => <Row key={h.id} h={h} />)}</ul>}
      </Panel>
      <Modal open={creating} onClose={() => setCreating(false)} title="Schedule hearing">
        <HearingForm defaults={{ court: caseInfo?.court ?? "", caseNumber: caseInfo?.caseNumber ?? "" }} onSubmit={async (b) => { await api(`/timeline/cases/${caseId}/hearings`, { json: b }); setCreating(false); await load(); onChange(); }} />
      </Modal>
      <Modal open={!!recording} onClose={() => setRecording(null)} title="Record hearing outcome">
        {recording && <OutcomeForm hearing={recording} onSubmit={async (b) => { await api(`/timeline/hearings/${recording.id}`, { method: "PATCH", json: b }); setRecording(null); await load(); onChange(); }} />}
      </Modal>
    </div>
  );
}

function HearingForm({ defaults, onSubmit }: { defaults: { court: string; caseNumber: string }; onSubmit: (b: any) => Promise<void> }) {
  const [f, setF] = useState({ court: defaults.court, caseNumber: defaults.caseNumber, courtHall: "", judge: "", scheduledAt: "", purpose: "", notes: "", remindBeforeHours: 24 });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const s = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(null);
      try { const body: any = { ...f, scheduledAt: new Date(f.scheduledAt).toISOString(), remindBeforeHours: Number(f.remindBeforeHours) }; for (const k of Object.keys(body)) if (body[k] === "") delete body[k]; await onSubmit(body); } catch (x) { setErr(x); } finally { setBusy(false); } }}>
      <div className="sm:col-span-2"><label className="label">Court *</label><input required className="field" value={f.court} onChange={s("court")} /></div>
      <div><label className="label">Case number</label><input className="field" value={f.caseNumber} onChange={s("caseNumber")} /></div>
      <div><label className="label">Court hall</label><input className="field" value={f.courtHall} onChange={s("courtHall")} /></div>
      <div><label className="label">Date & time *</label><input required type="datetime-local" className="field" value={f.scheduledAt} onChange={s("scheduledAt")} /></div>
      <div><label className="label">Remind me (hours before)</label><input type="number" min={0} max={720} className="field" value={f.remindBeforeHours} onChange={s("remindBeforeHours")} /></div>
      <div className="sm:col-span-2"><label className="label">Purpose *</label><input required minLength={2} className="field" value={f.purpose} onChange={s("purpose")} placeholder="Framing of charges / Arguments on bail / Evidence of PW-3" /></div>
      <div className="sm:col-span-2"><label className="label">Bench / judge</label><input className="field" value={f.judge} onChange={s("judge")} /></div>
      <div className="sm:col-span-2"><ErrorNote error={err} /></div>
      <div className="flex justify-end sm:col-span-2"><button className="btn btn-gold" disabled={busy}>{busy ? <Spinner /> : "Schedule"}</button></div>
    </form>
  );
}

function OutcomeForm({ hearing, onSubmit }: { hearing: any; onSubmit: (b: any) => Promise<void> }) {
  const [f, setF] = useState({ status: "held", outcome: "", nextDate: "", nextPurpose: "" });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form className="grid gap-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(null);
      try { await onSubmit({ status: f.status, outcome: f.outcome || undefined, ...(f.nextDate ? { nextDate: new Date(f.nextDate).toISOString(), nextPurpose: f.nextPurpose || undefined } : {}) }); } catch (x) { setErr(x); } finally { setBusy(false); } }}>
      <p className="text-xs text-mist">{fmtDateTime(hearing.scheduledAt)} · {hearing.purpose}</p>
      <div><label className="label">Status</label><select className="field" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{["held", "adjourned", "cancelled"].map((x) => <option key={x}>{x}</option>)}</select></div>
      <div><label className="label">Outcome {f.status !== "cancelled" && "*"}</label><textarea required={f.status !== "cancelled"} className="field min-h-20" value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })} placeholder="What happened / order passed" /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label">Next hearing</label><input type="datetime-local" className="field" value={f.nextDate} min={localInput(new Date(hearing.scheduledAt))} onChange={(e) => setF({ ...f, nextDate: e.target.value })} /></div>
        <div><label className="label">Next purpose</label><input className="field" value={f.nextPurpose} onChange={(e) => setF({ ...f, nextPurpose: e.target.value })} /></div>
      </div>
      <ErrorNote error={err} />
      <div className="flex justify-end"><button className="btn btn-gold" disabled={busy}>{busy ? <Spinner /> : "Save outcome"}</button></div>
    </form>
  );
}

/* ---------------------------------------------------------------- calendar */
function CalendarTab({ cases }: { cases: any[] }) {
  const [view, setView] = useState<"month" | "week" | "day">("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const [caseId, setCaseId] = useState("");
  const [court, setCourt] = useState("");
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);

  const range = useMemo(() => {
    const a = new Date(anchor); a.setHours(0, 0, 0, 0);
    if (view === "day") return { from: a, to: new Date(a.getTime() + 86400_000 - 1), days: [a] };
    if (view === "week") { const s = new Date(a); s.setDate(a.getDate() - ((a.getDay() + 6) % 7)); return { from: s, to: new Date(s.getTime() + 7 * 86400_000 - 1), days: Array.from({ length: 7 }, (_, i) => new Date(s.getTime() + i * 86400_000)) }; }
    const first = new Date(a.getFullYear(), a.getMonth(), 1); const s = new Date(first); s.setDate(1 - ((first.getDay() + 6) % 7));
    return { from: s, to: new Date(s.getTime() + 42 * 86400_000 - 1), days: Array.from({ length: 42 }, (_, i) => new Date(s.getFullYear(), s.getMonth(), s.getDate() + i)) };
  }, [anchor, view]);

  useEffect(() => {
    const q = new URLSearchParams({ from: range.from.toISOString(), to: range.to.toISOString(), ...(caseId ? { caseId } : {}), ...(court ? { court } : {}) });
    api(`/timeline/calendar?${q}`).then(setData).catch(setErr);
  }, [range, caseId, court]);

  const byDay = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const it of data?.items ?? []) { const k = isoDay(new Date(it.at)); m.set(k, [...(m.get(k) ?? []), it]); }
    return m;
  }, [data]);
  const step = (dir: number) => { const d = new Date(anchor); if (view === "month") d.setMonth(d.getMonth() + dir); else d.setDate(d.getDate() + dir * (view === "week" ? 7 : 1)); setAnchor(d); };
  const kindColor = (it: any) => it.kind === "hearing" ? "#8fb8a8" : it.kind === "reminder" ? "#d9a35a" : EVENT_COLOR[it.eventType] ?? "#d4b77c";
  const title = view === "month" ? anchor.toLocaleDateString("en-IN", { month: "long", year: "numeric" }) : view === "week" ? `Week of ${range.from.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : anchor.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const today = isoDay(new Date());

  return (
    <Panel eyebrow="Court calendar" title={title} actions={
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl border hairline p-0.5 text-xs">{(["month", "week", "day"] as const).map((v) => <button key={v} onClick={() => setView(v)} className={cx("rounded-lg px-3 py-1.5 capitalize", view === v ? "bg-gold/15 text-gold-soft" : "text-mist")}>{v}</button>)}</div>
        <button className="btn btn-ghost !p-2" onClick={() => step(-1)} aria-label="Previous"><ChevronLeft className="h-4 w-4" /></button>
        <button className="btn btn-ghost !px-3 !py-2 text-xs" onClick={() => setAnchor(new Date())}>Today</button>
        <button className="btn btn-ghost !p-2" onClick={() => step(1)} aria-label="Next"><ChevronRight className="h-4 w-4" /></button>
      </div>}>
      <div className="mb-4 flex flex-wrap gap-2">
        <select className="field max-w-xs" value={caseId} onChange={(e) => setCaseId(e.target.value)} aria-label="Filter by case"><option value="">All cases</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>
        <select className="field max-w-xs" value={court} onChange={(e) => setCourt(e.target.value)} aria-label="Filter by court"><option value="">All courts</option>{(data?.courts ?? []).map((c: string) => <option key={c}>{c}</option>)}</select>
        <div className="ml-auto flex items-center gap-3 text-xs text-mist">{[["Hearing", "#8fb8a8"], ["Reminder", "#d9a35a"], ["Case event", "#d4b77c"]].map(([l, col]) => <span key={l} className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: col }} />{l}</span>)}</div>
      </div>
      <ErrorNote error={err} />
      {view === "day" ? (
        <ul className="space-y-2">
          {(byDay.get(isoDay(anchor)) ?? []).map((it) => (
            <li key={`${it.kind}${it.id}`} className="flex gap-3 rounded-xl border hairline p-3" style={{ borderLeft: `3px solid ${kindColor(it)}` }}>
              <span className="w-16 shrink-0 font-mono text-xs text-gold">{it.kind === "event" ? "—" : new Date(it.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</span>
              <div><div className="text-ivory">{it.title}</div><div className="text-xs text-mist">{it.kind}{it.court ? ` · ${it.court}` : ""} · <Link className="text-gold-soft" to={`/app/case-timeline?case=${it.caseId}`}>{it.caseTitle}</Link></div></div>
            </li>
          ))}
          {!(byDay.get(isoDay(anchor)) ?? []).length && <li className="text-sm text-mist">Nothing scheduled for this day.</li>}
        </ul>
      ) : (
        <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border hairline bg-white/5 text-xs">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="bg-graphite px-2 py-1.5 text-center text-dim">{d}</div>)}
          {range.days.map((d) => {
            const k = isoDay(d); const its = byDay.get(k) ?? []; const out = view === "month" && d.getMonth() !== anchor.getMonth();
            return (
              <button key={k} onClick={() => { setAnchor(d); setView("day"); }} className={cx("min-h-24 bg-graphite/80 p-1.5 text-left align-top transition-colors hover:bg-slate", out && "opacity-40", view === "week" && "min-h-56")} aria-label={`${d.toDateString()}, ${its.length} items`}>
                <div className={cx("mb-1 inline-grid h-6 w-6 place-items-center rounded-full font-mono", k === today ? "bg-gold text-obsidian" : "text-mist")}>{d.getDate()}</div>
                <div className="space-y-0.5">
                  {its.slice(0, view === "week" ? 8 : 3).map((it) => <div key={`${it.kind}${it.id}`} className="truncate rounded px-1 py-0.5" style={{ background: `${kindColor(it)}22`, color: kindColor(it) }} title={`${it.title} — ${it.caseTitle}`}>{it.title}</div>)}
                  {its.length > (view === "week" ? 8 : 3) && <div className="text-dim">+{its.length - (view === "week" ? 8 : 3)} more</div>}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------- reminders */
function RemindersTab({ cases, onChange }: { cases: any[]; onChange: () => void }) {
  const [rs, setRs] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [f, setF] = useState({ caseId: "", kind: "deadline", title: "", dueAt: "", remindBeforeHours: 24 });
  const load = useCallback(() => api("/timeline/reminders").then((r) => setRs(r.reminders)).catch(setErr), []);
  useEffect(() => { void load(); }, [load]);
  async function setStatus(id: string, status: string) { try { await api(`/timeline/reminders/${id}`, { method: "PATCH", json: { status } }); await load(); onChange(); } catch (e) { setErr(e); } }
  const due = (rs ?? []).filter((r) => r.due), later = (rs ?? []).filter((r) => !r.due);
  const Item = ({ r }: { r: any }) => (
    <li className={cx("flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3", r.overdue ? "border-alarm/30 bg-alarm/5" : r.due ? "border-gold/30 bg-gold/5" : "hairline")}>
      <div>
        <div className="flex items-center gap-2 text-xs"><span className="chip capitalize">{r.kind}</span><span className="font-mono text-gold">due {fmtDateTime(r.dueAt)}</span>{r.overdue && <span className="text-alarm">overdue</span>}</div>
        <div className="mt-1 text-ivory">{r.title}</div>
        <div className="text-xs text-mist">{r.caseTitle}</div>
      </div>
      <div className="flex gap-2"><button className="btn btn-gold !px-3 !py-1.5 text-xs" onClick={() => setStatus(r.id, "done")}><Check className="h-3.5 w-3.5" /> Done</button><button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setStatus(r.id, "dismissed")}>Dismiss</button></div>
    </li>
  );
  return (
    <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
      <Panel eyebrow="Notifications" title="Reminders">
        <ErrorNote error={err} />
        {!rs ? <Spinner /> : !rs.length ? <Empty icon={<Bell className="h-6 w-6" />} title="No open reminders">Hearing reminders are created automatically when you schedule a hearing.</Empty> : (
          <div className="space-y-5">
            {due.length > 0 && <div><div className="eyebrow mb-2 !text-caution">Due now ({due.length})</div><ul className="space-y-2">{due.map((r) => <Item key={r.id} r={r} />)}</ul></div>}
            {later.length > 0 && <div><div className="eyebrow mb-2">Upcoming ({later.length})</div><ul className="space-y-2">{later.map((r) => <Item key={r.id} r={r} />)}</ul></div>}
          </div>
        )}
      </Panel>
      <Panel eyebrow="New" title="Deadline or filing reminder">
        <form className="grid gap-3" onSubmit={async (e) => { e.preventDefault(); setErr(null);
          try { await api("/timeline/reminders", { json: { ...f, dueAt: new Date(f.dueAt).toISOString(), remindBeforeHours: Number(f.remindBeforeHours) } }); setF({ ...f, title: "", dueAt: "" }); await load(); onChange(); } catch (x) { setErr(x); } }}>
          <div><label className="label">Case *</label><select required className="field" value={f.caseId} onChange={(e) => setF({ ...f, caseId: e.target.value })}><option value="">Choose…</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></div>
          <div><label className="label">Kind</label><select className="field" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{["deadline", "filing", "custom"].map((k) => <option key={k}>{k}</option>)}</select></div>
          <div><label className="label">Title *</label><input required minLength={2} className="field" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="File objections to bail application" /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label">Due *</label><input required type="datetime-local" className="field" value={f.dueAt} onChange={(e) => setF({ ...f, dueAt: e.target.value })} /></div>
            <div><label className="label">Remind (hours before)</label><input type="number" min={0} className="field" value={f.remindBeforeHours} onChange={(e) => setF({ ...f, remindBeforeHours: Number(e.target.value) })} /></div>
          </div>
          <div className="flex justify-end"><button className="btn btn-gold"><Plus className="h-4 w-4" /> Add reminder</button></div>
        </form>
      </Panel>
    </div>
  );
}
