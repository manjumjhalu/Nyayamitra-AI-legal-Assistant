import { Brain, CalendarDays, FileQuestion, MessageSquareText, RefreshCw, Send } from "lucide-react";
import { Fragment, useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner } from "../../components/ui";
import { api } from "../../lib/api";
import { fmtDateTime } from "../../lib/format";
import { AiItem, JudgeCaseSelect, JudgeHeader, JudicialNotice, KIND_LABEL, KIND_STYLE, SourceChips, useJudgeCases } from "../../lib/judge";

const SECTIONS: [string, string][] = [["summary", "Case summary"], ["background", "Background"], ["procedural_history", "Procedural history"], ["parties", "Parties"],
  ["legal_issues", "Legal issues identified"], ["provisions_in_context", "Statutory provisions in context"], ["evidence_references", "Evidence referred to"],
  ["questions_for_examination", "Questions that may need judicial examination"]];

export default function CaseIntelligence() {
  const [params, setParams] = useSearchParams();
  const caseId = params.get("case") ?? "";
  const { cases, loading } = useJudgeCases();
  const [a, setA] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [q, setQ] = useState("");
  const [ans, setAns] = useState<any>(null);
  const [asking, setAsking] = useState(false);

  const load = useCallback(() => { if (caseId) api(`/judge/cases/${caseId}/intelligence`).then((r) => setA(r.analysis)).catch(setErr); }, [caseId]);
  useEffect(() => { setA(null); setAns(null); load(); }, [load]);
  const r = a?.result;
  const s = r?.sections;

  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow="AI case intelligence" title="Case intelligence">
        <JudgeCaseSelect cases={cases} loading={loading} value={caseId} onChange={(v) => setParams(v ? { case: v } : {})} />
      </JudgeHeader>
      <JudicialNotice />
      <ErrorNote error={err} />
      {!caseId ? <Panel><Empty icon={<Brain className="h-6 w-6" />} title="Choose an assigned case">The brief is generated from that case's authorised documents only.</Empty></Panel> : (
        <>
          <Panel eyebrow={a ? `Generated ${fmtDateTime(a.createdAt)} from ${a.documentsUsed.length} document(s)` : "Not generated yet"} title="Source-grounded case brief" actions={
            <button className="btn btn-gold" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { setA(await api(`/judge/cases/${caseId}/intelligence`, { method: "POST" })); } catch (e) { setErr(e); } finally { setBusy(false); } }}>
              {busy ? <Spinner /> : a ? <RefreshCw className="h-4 w-4" /> : <Brain className="h-4 w-4" />} {a ? "Regenerate" : "Generate brief"}</button>}>
            {busy && <p className="mb-3 text-sm text-mist">Retrieving authorised passages from ChromaDB and asking the local model, section by section… this takes a few minutes on this machine.</p>}
            {!r ? <p className="text-sm text-mist">Generate a brief to see the summary, parties, dates, issues, provisions, arguments, evidence references and questions — every statement with its document and page.</p> : (
              <div className="space-y-2 text-xs text-mist">
                <div className="flex flex-wrap gap-2">{Object.entries(KIND_LABEL).map(([k, v]) => <span key={k} className={`chip ${KIND_STYLE[k]}`}>{v}</span>)}</div>
                <p>Grounding: {r.grounding.verified} of {r.grounding.items} statements match their cited source; {r.grounding.weak} partly; {r.grounding.unsupported} not found (struck through). {r.grounding.relabelled} relabelled as allegations.</p>
                <p>Documents used: {a.documentsUsed.map((d: any) => d.title).join(", ")}.{r.missing_documents?.excluded?.length ? ` Not used: ${r.missing_documents.excluded.map((x: any) => `${x.title} (${x.reason})`).join("; ")}.` : ""}</p>
              </div>
            )}
          </Panel>

          {s && (
            <div className="grid gap-6 xl:grid-cols-2">
              {SECTIONS.map(([k, label]) => (
                <Panel key={k} eyebrow={`${(s[k] ?? []).length} items`} title={label}>
                  {!(s[k] ?? []).length ? <p className="text-sm text-mist">The sources did not support any statement for this section.</p> : <ul className="space-y-2">{s[k].map((it: any, i: number) => <AiItem key={i} it={it} />)}</ul>}
                </Panel>
              ))}
              <Panel eyebrow="As submitted" title="Key arguments of each side" className="xl:col-span-2">
                <div className="grid gap-4 md:grid-cols-2">
                  {(["side_a", "side_b"] as const).map((side) => (
                    <div key={side}><div className="eyebrow mb-2">{s.arguments[`${side}_label`]}</div>
                      {!s.arguments[side].length ? <p className="text-sm text-mist">No submissions found in the authorised documents.</p> : <ul className="space-y-2">{s.arguments[side].map((it: any, i: number) => <AiItem key={i} it={it} />)}</ul>}</div>
                  ))}
                </div>
              </Panel>
              <Panel eyebrow="Rule-based, from document text" title="Important dates and events">
                {!s.important_dates.length ? <p className="text-sm text-mist">No explicit dates found.</p> : (
                  <ol className="relative ml-2 max-h-96 overflow-auto border-l border-gold/25 pl-4 text-sm scroll-thin">{s.important_dates.map((e: any, i: number) => (
                    <li key={i} className="mb-2"><span className="font-mono text-xs text-gold"><CalendarDays className="mr-1 inline h-3 w-3" />{e.date}</span> <span className="text-xs text-dim">“{e.raw}”</span>
                      <div className="text-mist">{e.event}</div><SourceChips sources={[{ document_id: e.document_id, title: e.title, page_start: e.page, page_end: e.page }]} /></li>))}</ol>
                )}
              </Panel>
              <Panel eyebrow="Literal matches in the documents" title="Statutory provisions">
                {!s.provisions.length ? <p className="text-sm text-mist">No provisions found.</p> : (
                  <ul className="space-y-2 text-sm">{s.provisions.map((p: any) => (
                    <li key={p.provision}><b className="text-ivory">{p.provision}</b> <span className="text-xs text-dim">{p.statute}</span>
                      <div className="mt-0.5"><SourceChips sources={p.occurrences.map((o: any) => ({ document_id: o.document_id, title: o.title, page_start: o.page, page_end: o.page }))} /></div></li>))}</ul>
                )}
              </Panel>
              <Panel eyebrow="Rule-based check" title="Missing or unavailable documents" className="xl:col-span-2">
                <div className="text-sm text-mist">
                  {r.missing_documents?.missing?.length ? <p><FileQuestion className="mr-1 inline h-4 w-4 text-caution" />Not on record for a {r.missing_documents.expected_for} case: <b className="text-ivory">{r.missing_documents.missing.join(", ").replace(/_/g, " ")}</b>.</p>
                    : <p>The document types normally on record for this case type are present.</p>}
                  {r.missing_documents?.excluded?.length > 0 && <ul className="mt-2 list-disc pl-5">{r.missing_documents.excluded.map((x: any) => <li key={x.id}>{x.title}: {x.reason}</li>)}</ul>}
                  <p className="mt-2 text-xs text-dim">{r.missing_documents?.basis}</p>
                </div>
              </Panel>
            </div>
          )}

          <Panel eyebrow="Grounded question answering" title="Ask about this case">
            <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); setAsking(true); setErr(null); try { setAns(await api(`/judge/cases/${caseId}/ask`, { json: { question: q } })); } catch (x) { setErr(x); } finally { setAsking(false); } }}>
              <input className="field" placeholder="e.g. When was the FIR registered and under which sections?" value={q} onChange={(e) => setQ(e.target.value)} />
              <button className="btn btn-gold shrink-0" disabled={q.trim().length < 3 || asking}>{asking ? <Spinner /> : <Send className="h-4 w-4" />} Ask</button>
            </form>
            {ans && (
              <div className="mt-4 space-y-3">
                <div className="whitespace-pre-wrap text-sm text-ivory"><MessageSquareText className="mr-1 inline h-4 w-4 text-gold" />{ans.answer}</div>
                {ans.verification?.general && <p className="text-xs text-caution">{ans.verification.cited_sources?.length ? "Part of this answer is general knowledge, not from the case documents. Verify before relying on it." : "General answer from the model, not from the case documents. Verify before relying on it."}</p>}
                {ans.verification && ans.verification.groundedness != null && <p className="text-xs text-mist">Groundedness {Math.round((ans.verification.groundedness ?? 0) * 100)}%{ans.verification.refused ? " · the sources did not support an answer" : ""}{ans.verification.unsupported_citations?.length ? ` · unsupported citations: ${ans.verification.unsupported_citations.join(", ")}` : ""}</p>}
                {ans.sources?.length > 0 && <ul className="space-y-1 text-xs">{ans.sources.map((s2: any, i: number) => (
                  <li key={i} className="text-mist"><b className="text-gold-soft">[{s2.ref ?? `S${i + 1}`}]</b> <Link className="hover:text-ivory" to={`/app/judge/document-review?doc=${s2.doc_id}&page=${s2.page_start}`}>{s2.title} · p.{s2.page_start}</Link></li>))}</ul>}
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}

export const _F = Fragment;
