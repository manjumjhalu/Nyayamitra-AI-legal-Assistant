import { Activity, Briefcase, CalendarClock, FileText, MessagesSquare, ShieldCheck, Upload } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner, Stat, StatusPill } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { DOC_TYPE_LABEL, fmtDate, fmtDateTime } from "../lib/format";

const DataTowers = lazy(() => import("../three/DataTowers"));

export default function Dashboard() {
  const { user } = useAuth();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);

  useEffect(() => {
    const load = () => api("/dashboard").then(setD).catch(setErr);
    load();
    const t = setInterval(load, 8000); // reflect live processing activity
    return () => clearInterval(t);
  }, []);

  if (err) return <ErrorNote error={err} />;
  if (!d) return <div className="grid h-64 place-items-center"><Spinner className="h-6 w-6" /></div>;

  const statusN = (s: string) => d.docStatus.find((x: any) => x._id === s)?.n ?? 0;
  const totalDocs = d.docStatus.reduce((a: number, x: any) => a + x.n, 0);
  const towers = d.docTypes.filter((t: any) => t._id).map((t: any) => ({ label: DOC_TYPE_LABEL[t._id] ?? t._id, value: t.n }));
  const activityByDay = groupActivity(d.aiActivity);
  const hour = new Date().getHours();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}</div>
          <h1 className="mt-1 font-display text-4xl sm:text-5xl">Good {hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}, {user?.name.split(" ")[0]}</h1>
        </div>
        <div className="flex gap-2">
          <Link to="/app/documents" className="btn btn-ghost"><Upload className="h-4 w-4" /> Upload document</Link>
          <Link to="/app/cases?new=1" className="btn btn-gold"><Briefcase className="h-4 w-4" /> New case</Link>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Active cases" value={d.activeCases} icon={<Briefcase className="h-4 w-4" />} />
        <Stat label="Documents" value={totalDocs} hint={`${statusN("processed")} processed · ${statusN("queued") + statusN("processing")} in pipeline`} icon={<FileText className="h-4 w-4" />} />
        <Stat label="Research sessions" value={d.conversations} icon={<MessagesSquare className="h-4 w-4" />} />
        <Stat label="Answer groundedness" value={d.avgGroundedness == null ? "—" : `${Math.round(d.avgGroundedness * 100)}%`} hint="Average over your last 20 answers" icon={<ShieldCheck className="h-4 w-4" />} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]">
        <Panel eyebrow="Repository composition" title="Processed documents by type" bodyClass="p-0">
          <Suspense fallback={<div className="h-[300px]" />}><DataTowers data={towers} /></Suspense>
        </Panel>
        <Panel eyebrow="Last 14 days" title="Your AI & research activity">
          {activityByDay.length ? <ActivityChart days={activityByDay} /> : <Empty icon={<Activity className="h-6 w-6" />} title="No activity yet">Upload a document or ask a question to get started.</Empty>}
        </Panel>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Panel eyebrow="Pipeline" title="Recent documents" className="xl:col-span-2" actions={<Link to="/app/documents" className="text-xs text-gold hover:underline">View all</Link>} bodyClass="p-0">
          {d.recentDocuments.length === 0 ? <Empty icon={<FileText className="h-6 w-6" />} title="No documents yet">Upload an FIR, charge sheet or judgment to see NyāyaMitra process it.</Empty> : (
            <ul className="divide-y divide-white/5">
              {d.recentDocuments.map((doc: any) => (
                <li key={doc.id}>
                  <Link to={`/app/documents/${doc.id}`} className="flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-white/[0.02]">
                    <FileText className="h-4 w-4 shrink-0 text-gold/70" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm">{doc.title}</div>
                      <div className="text-xs text-dim">{DOC_TYPE_LABEL[doc.docType] ?? "Unclassified"} · {doc.pageCount ?? "?"} pages · {fmtDateTime(doc.createdAt)}{doc.status === "processing" && doc.lastStage ? ` · ${doc.lastStage}` : ""}</div>
                    </div>
                    <StatusPill status={doc.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <div className="space-y-6">
          <Panel eyebrow="Calendar" title="Upcoming hearings" bodyClass="p-0">
            {d.upcoming.length === 0 ? <p className="px-5 py-6 text-sm text-mist">No hearings scheduled. Add a next-hearing date to a case.</p> : (
              <ul className="divide-y divide-white/5">
                {d.upcoming.map((c: any) => (
                  <li key={c._id}><Link to={`/app/cases/${c._id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-white/[0.02]">
                    <CalendarClock className="h-4 w-4 text-gold" /><div className="min-w-0"><div className="truncate text-sm">{c.title}</div><div className="text-xs text-dim">{fmtDate(c.nextHearing)} · {c.court ?? "Court not set"}</div></div>
                  </Link></li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel eyebrow="Cases" title="Recently updated" bodyClass="p-0">
            {d.recentCases.length === 0 ? <p className="px-5 py-6 text-sm text-mist">No cases yet.</p> : (
              <ul className="divide-y divide-white/5">
                {d.recentCases.map((c: any) => (
                  <li key={c._id}><Link to={`/app/cases/${c._id}`} className="block px-5 py-3 hover:bg-white/[0.02]">
                    <div className="truncate text-sm">{c.title}</div><div className="text-xs capitalize text-dim">{c.stage?.replace("_", " ")} · {c.caseNumber ?? "No case no."}</div>
                  </Link></li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

function groupActivity(rows: any[]) {
  const map = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const day = r._id.d;
    const kind = r._id.a.startsWith("ai.query") ? "questions" : r._id.a.startsWith("document.upload") ? "uploads" : "analysis";
    const m = map.get(day) ?? {};
    m[kind] = (m[kind] ?? 0) + r.n;
    map.set(day, m);
  }
  return [...map.entries()].map(([day, v]) => ({ day, ...v })) as { day: string; questions?: number; uploads?: number; analysis?: number }[];
}

function ActivityChart({ days }: { days: { day: string; questions?: number; uploads?: number; analysis?: number }[] }) {
  const max = Math.max(1, ...days.map((d) => (d.questions ?? 0) + (d.uploads ?? 0) + (d.analysis ?? 0)));
  const keys = [["questions", "#d4b77c"], ["analysis", "#8fb8a8"], ["uploads", "#a39d91"]] as const;
  return (
    <div>
      <div className="flex h-48 items-end gap-2">
        {days.map((d) => (
          <div key={d.day} className="group relative flex flex-1 flex-col-reverse overflow-hidden rounded-md" title={`${d.day}: ${d.questions ?? 0} questions, ${d.analysis ?? 0} analyses, ${d.uploads ?? 0} uploads`}>
            {keys.map(([k, c]) => (d[k] ? <div key={k} style={{ height: `${((d[k] ?? 0) / max) * 180}px`, background: c }} className="opacity-80 transition-opacity group-hover:opacity-100" /> : null))}
          </div>
        ))}
      </div>
      <div className="mt-3 flex justify-between font-mono text-[0.6rem] text-dim"><span>{days[0]?.day.slice(5)}</span><span>{days.at(-1)?.day.slice(5)}</span></div>
      <div className="mt-3 flex gap-4 text-xs text-mist">{keys.map(([k, c]) => <span key={k} className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: c }} />{k}</span>)}</div>
    </div>
  );
}
