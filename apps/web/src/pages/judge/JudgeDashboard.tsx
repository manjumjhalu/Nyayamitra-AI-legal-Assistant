import { motion } from "framer-motion";
import { Bell, BookOpenCheck, Briefcase, CalendarClock, FileWarning, Gavel, History } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner, Stat } from "../../components/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { cx, fmtDate, fmtDateTime } from "../../lib/format";
import { JudgeHeader } from "../../lib/judge";

const PRIORITY_STYLE: Record<string, string> = { urgent: "border-alarm/40 text-alarm bg-alarm/10", high: "border-caution/40 text-caution bg-caution/10", normal: "" };

export default function JudgeDashboard() {
  const { user } = useAuth();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { api("/judge/dashboard").then(setD).catch(setErr); }, []);
  if (err) return <ErrorNote error={err} />;
  if (!d) return <div className="grid h-64 place-items-center"><Spinner className="h-6 w-6" /></div>;
  const c = d.counts;
  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow={new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })} title={`Chambers of ${user?.name ?? ""}`}>
        <div className="flex gap-2">
          <Link to="/app/judge/assigned-cases" className="btn btn-ghost"><Briefcase className="h-4 w-4" /> Assigned cases</Link>
          <Link to="/app/judge/drafting" className="btn btn-gold"><Gavel className="h-4 w-4" /> Drafting</Link>
        </div>
      </JudgeHeader>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Stat label="Assigned cases" value={c.assigned} hint="Active court assignments" icon={<Briefcase className="h-4 w-4" />} />
        <Stat label="Pending" value={c.pending} hint="Active and not disposed" icon={<History className="h-4 w-4" />} />
        <Stat label="Today's hearings" value={c.todaysHearings} icon={<CalendarClock className="h-4 w-4" />} />
        <Stat label="Upcoming (15 days)" value={c.upcomingHearings} icon={<CalendarClock className="h-4 w-4" />} />
        <Stat label="Need document review" value={c.needingReview} hint="New documents since your last case brief" icon={<FileWarning className="h-4 w-4" />} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]">
        <Panel eyebrow={new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long" })} title="Today's cause list">
          {!d.causeList.length ? <Empty icon={<CalendarClock className="h-6 w-6" />} title="No matters listed today">Hearings appear here from the hearing records of your assigned cases.</Empty> : (
            <ol className="space-y-2">
              {d.causeList.map((h: any, i: number) => (
                <motion.li key={h.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }} className="flex items-start gap-3 rounded-xl border hairline p-3">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gold/10 font-mono text-xs text-gold">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs"><span className="font-mono text-gold">{new Date(h.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</span><span className="chip capitalize">{h.status}</span>{h.caseNumber && <span className="text-dim">{h.caseNumber}</span>}</div>
                    <Link to={`/app/judge/assigned-cases?case=${h.caseId}`} className="text-ivory hover:text-gold-soft">{h.caseTitle}</Link>
                    <div className="text-xs text-mist">{h.purpose}{h.courtHall ? ` · Hall ${h.courtHall}` : ""}</div>
                  </div>
                </motion.li>
              ))}
            </ol>
          )}
        </Panel>
        <Panel eyebrow="Attention" title="Notifications">
          {!d.notifications.length ? <p className="text-sm text-mist">Nothing needs your attention.</p> : (
            <ul className="space-y-2 text-sm">{d.notifications.map((n: any, i: number) => (
              <li key={i} className={cx("flex gap-2 rounded-lg border p-2.5", n.kind === "overdue" || n.kind === "document" ? "border-alarm/25 bg-alarm/5" : n.kind === "expiring" ? "border-caution/25 bg-caution/5" : "hairline")}>
                <Bell className="mt-0.5 h-4 w-4 shrink-0 text-gold" /><span className="text-mist">{n.caseId ? <Link className="hover:text-ivory" to={`/app/judge/assigned-cases?case=${n.caseId}`}>{n.text}</Link> : n.text}</span>
              </li>))}</ul>
          )}
        </Panel>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Panel eyebrow="Next 15 days" title="Upcoming hearings">
          {!d.upcoming.length ? <p className="text-sm text-mist">None scheduled.</p> : <ul className="space-y-2 text-sm">{d.upcoming.map((h: any) => <li key={h.id}><span className="font-mono text-xs text-gold">{fmtDateTime(h.scheduledAt)}</span><div className="truncate text-ivory">{h.caseTitle}</div><div className="text-xs text-mist">{h.purpose}</div></li>)}</ul>}
        </Panel>
        <Panel eyebrow="Documents" title="Requiring review">
          {!d.needingReview.length ? <p className="text-sm text-mist">No new documents since your last case briefs.</p> : <ul className="space-y-2 text-sm">{d.needingReview.map((x: any) => (
            <li key={x.id} className="flex items-center justify-between gap-2"><Link className="truncate text-ivory hover:text-gold-soft" to={`/app/judge/case-intelligence?case=${x.id}`}>{x.title}</Link><span className="chip shrink-0">{x.newDocuments} new{x.neverBriefed ? " · not briefed" : ""}</span></li>))}</ul>}
        </Panel>
        <Panel eyebrow="Quick access" title="Recent & priority">
          <ul className="space-y-2 text-sm">
            {d.priority.map((p: any) => <li key={`p${p.id}`} className="flex items-center justify-between gap-2"><Link className="truncate text-ivory hover:text-gold-soft" to={`/app/judge/assigned-cases?case=${p.id}`}>{p.title}</Link><span className={cx("chip shrink-0 capitalize", PRIORITY_STYLE[p.priority])}>{p.priority}</span></li>)}
            {d.recent.map((x: any) => <li key={`r${x.id}`} className="flex items-center justify-between gap-2"><Link className="truncate text-mist hover:text-ivory" to={`/app/judge/assigned-cases?case=${x.id}`}><BookOpenCheck className="mr-1 inline h-3.5 w-3.5" />{x.title}</Link><span className="shrink-0 text-xs text-dim">{fmtDate(x.at)}</span></li>)}
            {!d.priority.length && !d.recent.length && <li className="text-mist">Open a case to see it here.</li>}
          </ul>
        </Panel>
      </div>
    </div>
  );
}
