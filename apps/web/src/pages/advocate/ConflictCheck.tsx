import { Scale, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ErrorNote, Panel, Spinner } from "../../components/ui";
import { api } from "../../lib/api";
import { cx, fmtDateTime } from "../../lib/format";
import { ConflictResult } from "./KnowledgeExchange";

export default function ConflictCheck() {
  const [f, setF] = useState({ client: "", opposingParty: "", firNumber: "", caseNumber: "" });
  const [res, setRes] = useState<any>(null);
  const [hist, setHist] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const loadHist = useCallback(() => api("/conflicts/mine").then((r) => setHist(r.checks)).catch(setErr), []);
  useEffect(() => { loadHist(); }, [loadHist]);
  const s = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="space-y-6">
      <div>
        <div className="eyebrow">Professional responsibility</div>
        <h1 className="mt-1 font-display text-4xl sm:text-5xl">Conflict check</h1>
        <p className="mt-1 max-w-3xl text-sm text-mist">Screen a prospective brief, or see why a shared-material request was flagged. The check compares party names, FIR and case numbers against your own active matters and representation history. It never reveals other advocates' matters. Matches are prompts for your professional judgement, not legal determinations; ambiguous matches go to human review, and wrong matches can be corrected through an authorised review.</p>
      </div>
      <ErrorNote error={err} />
      <div className="grid gap-6 xl:grid-cols-[1fr_1.2fr]">
        <Panel eyebrow="Self-check" title="Parties and numbers">
          <form className="grid gap-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(null); try { setRes(await api("/conflicts/check", { json: Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim())) })); loadHist(); } catch (x) { setErr(x); } finally { setBusy(false); } }}>
            <div><label className="label">Prospective client</label><input className="field" value={f.client} onChange={s("client")} /></div>
            <div><label className="label">Opposing party</label><input className="field" value={f.opposingParty} onChange={s("opposingParty")} /></div>
            <div className="grid gap-3 sm:grid-cols-2"><div><label className="label">FIR number</label><input className="field" value={f.firNumber} onChange={s("firNumber")} placeholder="112/2024" /></div><div><label className="label">Case number</label><input className="field" value={f.caseNumber} onChange={s("caseNumber")} /></div></div>
            <div className="flex justify-end"><button className="btn btn-gold" disabled={busy}>{busy ? <Spinner /> : <Search className="h-4 w-4" />} Check</button></div>
          </form>
        </Panel>
        <Panel eyebrow={res ? `${res.mattersScreened} active matters screened` : "Result"} title="Outcome">
          {!res ? <p className="text-sm text-mist">Run a check to see related matters and possible conflicts.</p> : (
            <div className="space-y-3 text-sm">
              <ConflictResult r={res} />
              <div><div className="eyebrow mb-1">Your related matters</div>{!res.related.length ? <p className="text-mist">None of your matters mention these names.</p> :
                <ul className="space-y-1">{res.related.map((m: any) => <li key={m.id} className="text-mist"><span className="text-ivory">{m.title}</span> ({m.status}) — {m.hits.join(", ")}</li>)}</ul>}</div>
              <p className="text-xs text-dim">{res.note}</p>
            </div>
          )}
        </Panel>
      </div>
      <Panel eyebrow="History" title="Your checks" bodyClass="p-0">
        {!hist ? <div className="p-5"><Spinner /></div> : !hist.length ? <p className="p-5 text-sm text-mist">No checks yet.</p> : <ul className="divide-y divide-white/5">{hist.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-sm">
            <div><div className="flex items-center gap-2 text-xs"><span className={cx("chip", c.result === "conflict" ? "border-alarm/40 text-alarm" : c.result === "possible" ? "border-caution/40 text-caution" : "border-verdict/40 text-verdict")}>{c.result}</span>
              <span className="text-dim">{c.purpose === "share_request" ? "shared-material request" : "self-check"} · {fmtDateTime(c.createdAt)}</span>{c.review?.status && c.review.status !== "none" && <span className="chip">review {c.review.status}</span>}</div>
              {(c.matches ?? []).map((m: any, i: number) => <p key={i} className="text-xs text-mist">“{m.yourMatter.title}”: {m.reason}</p>)}{c.review?.note && <p className="text-xs text-dim">Reviewer: {c.review.note}</p>}</div>
            {c.result !== "clear" && (!c.review || c.review.status === "none") && <button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={async () => { const note = prompt("Explain why this match is wrong (sent to an administrator for review):"); if (note && note.trim().length >= 10) { await api(`/conflicts/${c.id}/request-review`, { json: { note } }).catch(setErr); loadHist(); } }}><Scale className="h-3.5 w-3.5" /> Request review</button>}
          </li>))}</ul>}
      </Panel>
    </div>
  );
}
