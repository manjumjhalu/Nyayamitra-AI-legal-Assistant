import { HelpCircle, RefreshCw, Scale, Swords } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner } from "../../components/ui";
import { api } from "../../lib/api";
import { fmtDateTime } from "../../lib/format";
import { AiItem, JudgeCaseSelect, JudgeHeader, JudicialNotice, useJudgeCases } from "../../lib/judge";

export default function ArgumentAnalysis() {
  const [params, setParams] = useSearchParams();
  const caseId = params.get("case") ?? "";
  const { cases, loading } = useJudgeCases();
  const [a, setA] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => { if (caseId) api(`/judge/cases/${caseId}/arguments`).then((r) => setA(r.analysis)).catch(setErr); }, [caseId]);
  useEffect(() => { setA(null); load(); }, [load]);
  const r = a?.result;

  const Side = ({ side }: { side: "side_a" | "side_b" }) => (
    <Panel eyebrow={`${r[side].length} submissions`} title={r[`${side}_label`]}>
      {!r[side].length ? <p className="text-sm text-mist">No submissions for this side were found in the authorised documents.</p> : (
        <ul className="space-y-2">{r[side].map((it: any, i: number) => (
          <AiItem key={i} it={it}>
            <div className="mt-1.5 flex flex-wrap gap-1 text-[0.68rem]">
              {it.provisions?.map((p: string) => <span key={p} className="chip !py-0">{p}</span>)}
              {it.precedents?.map((p: any, j: number) => <span key={j} className="chip !py-0 text-[#8fb8a8]" title="Literal citation in the cited passage">{p.case_name ?? ""} {p.citation}</span>)}
            </div>
            {it.needs_clarification && it.clarification_question && <p className="mt-1.5 flex items-start gap-1.5 text-xs text-caution"><HelpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />Clarification: {it.clarification_question}</p>}
          </AiItem>
        ))}</ul>
      )}
    </Panel>
  );

  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow="Submissions" title="Argument analysis">
        <JudgeCaseSelect cases={cases} loading={loading} value={caseId} onChange={(v) => setParams(v ? { case: v } : {})} />
      </JudgeHeader>
      <JudicialNotice />
      <ErrorNote error={err} />
      {!caseId ? <Panel><Empty icon={<Scale className="h-6 w-6" />} title="Choose an assigned case">Submissions of each side are extracted from the authorised record with document and page references.</Empty></Panel> : (
        <>
          <Panel eyebrow={a ? `Generated ${fmtDateTime(a.createdAt)} from ${a.documentsUsed.length} document(s)` : "Not generated yet"} title="Competing submissions" actions={
            <button className="btn btn-gold" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { setA(await api(`/judge/cases/${caseId}/arguments`, { method: "POST" })); } catch (e) { setErr(e); } finally { setBusy(false); } }}>
              {busy ? <Spinner /> : a ? <RefreshCw className="h-4 w-4" /> : <Swords className="h-4 w-4" />} {a ? "Re-analyse" : "Analyse arguments"}</button>}>
            {busy && <p className="text-sm text-mist">Reading submissions from the authorised documents with the local model…</p>}
            {r ? <p className="text-xs text-dim">{r.method}. {r.disclaimer}</p> : !busy && <p className="text-sm text-mist">Runs on the case's authorised documents only.</p>}
          </Panel>
          {r && (
            <>
              <div className="grid gap-6 xl:grid-cols-2"><Side side="side_a" /><Side side="side_b" /></div>
              <Panel eyebrow="Paired by semantic similarity — not a ruling" title="Competing propositions on the same point">
                {!r.competing_propositions.length ? <p className="text-sm text-mist">No closely matching opposing submissions were found.</p> : (
                  <ul className="space-y-3">{r.competing_propositions.map((p: any, i: number) => {
                    const x = r.side_a[p.side_a_index], y = r.side_b[p.side_b_index];
                    return (
                      <li key={i} className="grid gap-2 rounded-xl border hairline p-3 md:grid-cols-[1fr_auto_1fr]">
                        <div className="text-sm"><div className="eyebrow mb-1">{r.side_a_label}</div><p className="text-ivory">{x?.text}</p></div>
                        <div className="self-center text-center text-xs text-gold">⇄<div className="text-dim">{p.similarity}</div></div>
                        <div className="text-sm"><div className="eyebrow mb-1">{r.side_b_label}</div><p className="text-ivory">{y?.text}</p></div>
                      </li>
                    );
                  })}</ul>
                )}
              </Panel>
            </>
          )}
        </>
      )}
    </div>
  );
}
