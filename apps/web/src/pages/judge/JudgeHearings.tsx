import { CalendarClock, ChevronLeft, ChevronRight, NotebookPen, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner, Tabs } from "../../components/ui";
import { api } from "../../lib/api";
import { cx, fmtDate, fmtDateTime } from "../../lib/format";
import { JudgeHeader, useJudgeCases } from "../../lib/judge";

type T = "causelist" | "upcoming" | "history" | "calendar";
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export default function JudgeHearings() {
  const { cases } = useJudgeCases();
  const [tab, setTab] = useState<T>("causelist");
  const [caseId, setCaseId] = useState("");
  const [day, setDay] = useState(() => new Date());
  const [month, setMonth] = useState(() => new Date());
  const [hs, setHs] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [noteText, setNoteText] = useState("");

  const load = useCallback(() => api(`/judge/hearings${caseId ? `?caseId=${caseId}` : ""}`).then((r) => setHs(r.hearings)).catch(setErr), [caseId]);
  useEffect(() => { setHs(null); void load(); }, [load]);
  const now = Date.now();
  const dayList = (hs ?? []).filter((h) => isoDay(new Date(h.scheduledAt)) === isoDay(day));
  const upcoming = (hs ?? []).filter((h) => +new Date(h.scheduledAt) >= now && h.status === "scheduled");
  const history = (hs ?? []).filter((h) => +new Date(h.scheduledAt) < now || h.status !== "scheduled").reverse();
  const byDay = useMemo(() => { const m = new Map<string, any[]>(); for (const h of hs ?? []) { const k = isoDay(new Date(h.scheduledAt)); m.set(k, [...(m.get(k) ?? []), h]); } return m; }, [hs]);

  async function saveNote(h: any) {
    try { await api("/judge/notes", { json: { caseId: h.caseId, hearingId: h.id, kind: "hearing_note", title: `Hearing ${fmtDate(h.scheduledAt)} — ${h.purpose}`.slice(0, 300), body: noteText } }); setNoteFor(null); setNoteText(""); await load(); }
    catch (e) { setErr(e); }
  }
  const Row = ({ h }: { h: any }) => (
    <li className="rounded-xl border hairline p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs"><span className="font-mono text-gold">{fmtDateTime(h.scheduledAt)}</span>
        <span className={cx("chip capitalize", h.status === "held" && "border-verdict/40 text-verdict", h.status === "adjourned" && "border-caution/40 text-caution")}>{h.status}</span>
        {h.status === "scheduled" && +new Date(h.scheduledAt) < now && <span className="chip border-alarm/40 text-alarm">outcome not recorded</span>}
        {h.caseNumber && <span className="text-dim">{h.caseNumber}</span>}</div>
      <Link to={`/app/judge/assigned-cases?case=${h.caseId}`} className="text-ivory hover:text-gold-soft">{h.caseTitle}</Link>
      <div className="text-xs text-mist">{h.purpose} · {h.court}{h.courtHall ? ` · Hall ${h.courtHall}` : ""}{h.outcome ? ` — ${h.outcome}` : ""}</div>
      {h.notes.map((n: any) => <p key={n.id} className="mt-1.5 rounded-lg bg-gold/5 px-2 py-1 text-xs text-ivory"><NotebookPen className="mr-1 inline h-3 w-3 text-gold" />{n.body || n.title}</p>)}
      {noteFor === h.id ? (
        <div className="mt-2 flex gap-2"><input className="field" autoFocus placeholder="Private hearing note" value={noteText} onChange={(e) => setNoteText(e.target.value)} />
          <button className="btn btn-gold shrink-0 !px-3" disabled={!noteText.trim()} onClick={() => saveNote(h)}>Save</button><button className="btn btn-ghost shrink-0 !px-3" onClick={() => setNoteFor(null)}>Cancel</button></div>
      ) : <button className="mt-1.5 text-xs text-gold-soft hover:underline" onClick={() => { setNoteFor(h.id); setNoteText(""); }}><Plus className="mr-0.5 inline h-3 w-3" />Private note</button>}
    </li>
  );

  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const startCell = new Date(first); startCell.setDate(1 - ((first.getDay() + 6) % 7));
  const cells = Array.from({ length: 42 }, (_, i) => new Date(startCell.getFullYear(), startCell.getMonth(), startCell.getDate() + i));

  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow="Cause list & proceedings" title="Hearings">
        <select className="field max-w-sm" value={caseId} onChange={(e) => setCaseId(e.target.value)} aria-label="Case"><option value="">All assigned cases</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>
      </JudgeHeader>
      <p className="text-xs text-dim">Hearing dates come only from the case's hearing records (entered by the case's advocates or court staff). Your hearing notes are private to you. Next-hearing reminders are created with each scheduled hearing.</p>
      <ErrorNote error={err} />
      <Tabs<T> value={tab} onChange={setTab} tabs={[{ id: "causelist", label: "Cause list" }, { id: "upcoming", label: "Upcoming", count: upcoming.length }, { id: "history", label: "Proceedings history", count: history.length }, { id: "calendar", label: "Calendar" }]} />
      {!hs ? <Spinner /> : (
        <>
          {tab === "causelist" && (
            <Panel eyebrow="Cause list" title={day.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })} actions={
              <div className="flex gap-1"><button className="btn btn-ghost !p-2" aria-label="Previous day" onClick={() => setDay(new Date(day.getTime() - 86400_000))}><ChevronLeft className="h-4 w-4" /></button>
                <button className="btn btn-ghost !px-3 !py-2 text-xs" onClick={() => setDay(new Date())}>Today</button>
                <button className="btn btn-ghost !p-2" aria-label="Next day" onClick={() => setDay(new Date(day.getTime() + 86400_000))}><ChevronRight className="h-4 w-4" /></button></div>}>
              {!dayList.length ? <Empty icon={<CalendarClock className="h-6 w-6" />} title="No matters listed">No hearing records for this date in your assigned cases.</Empty> : <ol className="space-y-2">{dayList.map((h) => <Row key={h.id} h={h} />)}</ol>}
            </Panel>
          )}
          {tab === "upcoming" && <Panel title="Upcoming hearings">{!upcoming.length ? <p className="text-sm text-mist">None scheduled.</p> : <ul className="space-y-2">{upcoming.map((h) => <Row key={h.id} h={h} />)}</ul>}</Panel>}
          {tab === "history" && <Panel title="Previous hearings">{!history.length ? <p className="text-sm text-mist">No hearing history.</p> : <ul className="space-y-2">{history.map((h) => <Row key={h.id} h={h} />)}</ul>}</Panel>}
          {tab === "calendar" && (
            <Panel eyebrow="Case-wise hearing calendar" title={month.toLocaleDateString("en-IN", { month: "long", year: "numeric" })} actions={
              <div className="flex gap-1"><button className="btn btn-ghost !p-2" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft className="h-4 w-4" /></button>
                <button className="btn btn-ghost !p-2" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight className="h-4 w-4" /></button></div>}>
              <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border hairline bg-white/5 text-xs">
                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="bg-graphite px-2 py-1.5 text-center text-dim">{d}</div>)}
                {cells.map((d) => { const its = byDay.get(isoDay(d)) ?? []; return (
                  <button key={isoDay(d)} onClick={() => { setDay(d); setTab("causelist"); }} className={cx("min-h-20 bg-graphite/80 p-1.5 text-left hover:bg-slate", d.getMonth() !== month.getMonth() && "opacity-40")}>
                    <div className={cx("mb-1 font-mono", isoDay(d) === isoDay(new Date()) ? "text-gold" : "text-mist")}>{d.getDate()}</div>
                    {its.slice(0, 3).map((h) => <div key={h.id} className="truncate rounded bg-[#8fb8a8]/15 px-1 text-[#8fb8a8]">{h.caseTitle}</div>)}
                    {its.length > 3 && <div className="text-dim">+{its.length - 3}</div>}
                  </button>); })}
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
