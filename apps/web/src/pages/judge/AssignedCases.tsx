import { Brain, FileText, Fingerprint, Gavel, Lock, Network, Scale, Search, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner, StatusPill } from "../../components/ui";
import { api } from "../../lib/api";
import { cx, DOC_TYPE_LABEL, fmtDate, fmtDateTime } from "../../lib/format";
import { JudgeHeader } from "../../lib/judge";
import { EVENT_TYPE_LABEL } from "../../lib/modules";

const TYPES = ["criminal", "civil", "writ", "bail", "family", "commercial", "other"];
const PRIORITY_STYLE: Record<string, string> = { urgent: "border-alarm/40 text-alarm", high: "border-caution/40 text-caution", normal: "text-dim" };

export default function AssignedCases() {
  const [params, setParams] = useSearchParams();
  const sel = params.get("case");
  const [f, setF] = useState({ q: "", court: "", year: "", caseType: "", status: "", priority: "", hearingFrom: "", hearingTo: "" });
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
    api(`/judge/cases?${q}`).then(setData).catch(setErr);
  }, [f]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  const s = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });

  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow="Court assignments" title="Assigned cases" />
      <ErrorNote error={err} />
      <Panel bodyClass="p-4">
        <div className="grid gap-2 md:grid-cols-4 xl:grid-cols-8">
          <div className="relative md:col-span-2"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" />
            <input className="field !pl-9" placeholder="Case number, CNR, party name, FIR…" value={f.q} onChange={s("q")} aria-label="Search cases" /></div>
          <select className="field" value={f.court} onChange={s("court")} aria-label="Court"><option value="">All courts</option>{(data?.courts ?? []).map((c: string) => <option key={c}>{c}</option>)}</select>
          <input className="field" type="number" placeholder="Year" value={f.year} onChange={s("year")} aria-label="Year" />
          <select className="field capitalize" value={f.caseType} onChange={s("caseType")} aria-label="Case type"><option value="">All types</option>{TYPES.map((t) => <option key={t}>{t}</option>)}</select>
          <select className="field" value={f.status} onChange={s("status")} aria-label="Status"><option value="">Any status</option><option value="active">Active</option><option value="closed">Closed</option></select>
          <select className="field" value={f.priority} onChange={s("priority")} aria-label="Priority"><option value="">Any priority</option><option value="urgent">Urgent</option><option value="high">High</option><option value="normal">Normal</option></select>
          <div className="flex gap-1"><input type="date" className="field !px-2" value={f.hearingFrom} onChange={s("hearingFrom")} aria-label="Next hearing from" /><input type="date" className="field !px-2" value={f.hearingTo} onChange={s("hearingTo")} aria-label="Next hearing to" /></div>
        </div>
      </Panel>

      <div className={cx("grid gap-6", sel && "xl:grid-cols-[1fr_1.3fr]")}>
        <Panel eyebrow={data ? `${data.cases.length} cases` : "Cases"} title="Your docket" bodyClass="p-0">
          {!data ? <div className="p-6"><Spinner /></div> : !data.cases.length ? <div className="p-5"><Empty icon={<Scale className="h-6 w-6" />} title="No assigned cases">Cases appear here once the court administration assigns them to you.</Empty></div> : (
            <ul className="divide-y divide-white/5">
              {data.cases.map((c: any) => (
                <li key={c.id}>
                  <button onClick={() => setParams({ case: c.id })} className={cx("w-full px-4 py-3 text-left transition-colors hover:bg-white/[0.03]", sel === c.id && "bg-gold/[0.06]")}>
                    <div className="flex flex-wrap items-center gap-2 text-xs">{c.caseNumber && <span className="font-mono text-gold">{c.caseNumber}</span>}{c.cnr && <span className="font-mono text-dim">CNR {c.cnr}</span>}
                      <span className="chip capitalize">{c.caseType}</span><span className={cx("chip capitalize", PRIORITY_STYLE[c.priority])}>{c.priority}</span><StatusPill status={c.status} /></div>
                    <div className="mt-0.5 text-ivory">{c.title}</div>
                    <div className="text-xs text-mist">{c.court ?? "—"} · {c.stage?.replace("_", " ")} · {c.documentCount} documents{c.nextHearing ? ` · next hearing ${fmtDate(c.nextHearing)}` : ""}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        {sel && <CaseDetail id={sel} onClose={() => setParams({})} />}
      </div>
    </div>
  );
}

function CaseDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { setD(null); api(`/judge/cases/${id}`).then(setD).catch(setErr); }, [id]);
  if (!d) return <Panel>{err ? <ErrorNote error={err} /> : <Spinner />}</Panel>;
  const c = d.case;
  const history = [...d.events.map((e: any) => ({ at: e.date, label: EVENT_TYPE_LABEL[e.type] ?? e.type, text: e.title })),
    ...d.hearings.map((h: any) => ({ at: h.scheduledAt, label: `Hearing (${h.status})`, text: `${h.purpose}${h.outcome ? ` — ${h.outcome}` : ""}` }))].sort((a, b) => +new Date(a.at) - +new Date(b.at));
  const links = [["Case intelligence", "case-intelligence", Brain], ["Documents", "document-review", FileText], ["Evidence", "evidence-review", Fingerprint],
    ["Arguments", "argument-analysis", Scale], ["Drafting", "drafting", Gavel], ["Knowledge graph", "knowledge-graph", Network]] as const;
  return (
    <Panel eyebrow={c.caseNumber ?? "Case"} title={c.title} actions={<button className="rounded-lg p-1.5 text-mist hover:bg-white/5" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>}>
      <div className="space-y-5">
        <div className="flex flex-wrap gap-2">{links.map(([label, path, Icon]) => <Link key={path} to={`/app/judge/${path}?case=${c.id}`} className="btn btn-ghost !px-3 !py-1.5 text-xs"><Icon className="h-3.5 w-3.5" /> {label}</Link>)}</div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {[["Court", c.court], ["Case number", c.caseNumber], ["CNR", c.cnr], ["Type / stage", `${c.caseType} · ${c.stage?.replace("_", " ")}`], ["Parties", c.client || c.opposingParty ? `${c.client ?? "—"} v. ${c.opposingParty ?? "—"}` : null],
            ["FIR", c.firNumber ? `${c.firNumber}${c.policeStation ? `, ${c.policeStation}` : ""}` : null], ["Sections", (c.sections ?? []).join(", ")], ["Next hearing", c.nextHearing ? fmtDateTime(c.nextHearing) : null],
            ["Assignment", d.assignment ? `${d.assignment.role.replace("_", " ")} · ${d.assignment.authorizationRef ?? ""}${d.assignment.validUntil ? ` · until ${fmtDate(d.assignment.validUntil)}` : ""}` : null]]
            .map(([k, v]) => <Fragment key={String(k)}><dt className="text-dim">{k}</dt><dd className="text-ivory">{v || "—"}</dd></Fragment>)}
        </dl>
        <div><div className="eyebrow mb-2">Documents ({d.documents.length})</div>
          <ul className="space-y-1 text-sm">{d.documents.map((x: any) => (
            <li key={x.id} className="flex items-center justify-between gap-2">
              {x.locked ? <span className="flex items-center gap-1.5 text-dim"><Lock className="h-3.5 w-3.5" /> {x.title} <span className="text-xs">(restricted: {x.restrictedCategory?.replace(/_/g, " ")} not authorised)</span></span>
                : <Link className="truncate text-ivory hover:text-gold-soft" to={`/app/judge/document-review?doc=${x.id}`}>{x.title}</Link>}
              <span className="shrink-0 text-xs text-mist">{DOC_TYPE_LABEL[x.docType] ?? x.docType ?? x.status} · {x.pageCount ?? "?"}p</span>
            </li>))}{!d.documents.length && <li className="text-mist">No documents.</li>}</ul></div>
        <div><div className="eyebrow mb-2">Case history</div>
          {!history.length ? <p className="text-sm text-mist">No verified events or hearings recorded.</p> : (
            <ol className="relative ml-2 border-l border-gold/25 pl-4 text-sm">{history.map((h, i) => <li key={i} className="mb-2"><span className="font-mono text-xs text-gold">{fmtDate(h.at)}</span> <span className="chip !py-0 text-[0.65rem]">{h.label}</span><div className="text-mist">{h.text}</div></li>)}</ol>)}</div>
        <div><div className="eyebrow mb-2">Connected proceedings</div>
          {!d.connected.length ? <p className="text-sm text-mist">None found among your assigned cases (matched on FIR number and case numbers in the documents).</p>
            : <ul className="text-sm">{d.connected.map((x: any) => <li key={x.id}><Link className="text-gold-soft hover:underline" to={`/app/judge/assigned-cases?case=${x.id}`}>{x.caseNumber ?? ""} {x.title}</Link></li>)}</ul>}</div>
        <div className="text-xs text-dim">Evidence items: {d.evidence.length} ({d.evidence.filter((e: any) => e.locked).length} restricted beyond your authorisation).</div>
      </div>
    </Panel>
  );
}
