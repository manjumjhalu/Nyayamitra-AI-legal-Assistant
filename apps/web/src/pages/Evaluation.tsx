import { FlaskConical, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { Empty, ErrorNote, Panel, Spinner, Stat } from "../components/ui";
import { api } from "../lib/api";
import { cx, fmtDateTime } from "../lib/format";

const pct = (v: any) => (v == null ? "—" : `${Math.round(Number(v) * 100)}%`);

export default function Evaluation() {
  const [datasets, setDatasets] = useState<any[]>([]);
  const [docs, setDocs] = useState<any[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [sel, setSel] = useState<any>(null);
  const [f, setF] = useState({ dataset: "", documentId: "", mode: "retrieval" as "retrieval" | "rag", rerank: true });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  const loadHistory = () => api("/admin/evaluations").then((r) => setHistory(r.evaluations));
  useEffect(() => {
    api("/admin/evaluations/datasets").then((r) => setDatasets(r.datasets)).catch(setErr);
    api("/admin/documents?status=processed").then((r) => setDocs(r.documents));
    loadHistory();
  }, []);
  // auto-pick the document whose title matches the dataset's hint
  useEffect(() => {
    const ds = datasets.find((d) => d.name === f.dataset);
    if (ds?.document_hint) {
      const m = docs.find((d) => d.title?.includes(ds.document_hint));
      if (m) setF((x) => ({ ...x, documentId: m.id }));
    }
  }, [f.dataset, datasets, docs]);

  async function run() {
    setBusy(true); setErr(null);
    try { const r = await api("/admin/evaluations", { json: f }); setSel(r.evaluation); loadHistory(); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  }
  async function open(id: string) { setSel((await api(`/admin/evaluations/${id}`)).evaluation); }

  const s = sel?.summary;
  return (
    <div className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-[380px_1fr]">
        <Panel eyebrow="Labelled benchmark" title={<span className="flex items-center gap-2"><FlaskConical className="h-4 w-4" /> Run evaluation</span>}>
          <div className="space-y-3">
            <div><label className="label">Dataset</label><select className="field" value={f.dataset} onChange={(e) => setF({ ...f, dataset: e.target.value })}>
              <option value="">Select…</option>{datasets.map((d) => <option key={d.name} value={d.name}>{d.name} ({d.items} q, {d.unanswerable} unanswerable)</option>)}</select></div>
            <div><label className="label">Target document</label><select className="field" value={f.documentId} onChange={(e) => setF({ ...f, documentId: e.target.value })}>
              <option value="">Select…</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.title} · {d.repo}</option>)}</select></div>
            <div className="grid grid-cols-2 gap-2">
              {(["retrieval", "rag"] as const).map((m) => (
                <button key={m} onClick={() => setF({ ...f, mode: m })} className={cx("rounded-xl border p-3 text-left text-sm", f.mode === m ? "border-gold/60 bg-gold/10" : "border-white/10")}>
                  <div className="font-semibold">{m === "retrieval" ? "Retrieval" : "Full RAG"}</div>
                  <div className="text-[0.68rem] text-dim">{m === "retrieval" ? "Recall@K, P@K, MRR · seconds" : "Groundedness, hallucination, citations · minutes"}</div>
                </button>
              ))}
            </div>
            {f.mode === "retrieval" && <label className="flex items-center gap-2 text-sm text-mist"><input type="checkbox" className="accent-[#d4b77c]" checked={f.rerank} onChange={(e) => setF({ ...f, rerank: e.target.checked })} /> Use cross-encoder reranker</label>}
            <button className="btn btn-gold w-full" disabled={busy || !f.dataset || !f.documentId} onClick={run}>{busy ? <><Spinner /> Running…</> : <><Play className="h-4 w-4" /> Run</>}</button>
            <ErrorNote error={err} />
            <p className="text-xs text-dim">Retrieval runs across the document's whole repository, so other files act as distractors. Datasets live in <code>services/ai/eval/datasets</code>.</p>
          </div>
        </Panel>
        <Panel eyebrow="History" title="Previous runs" bodyClass="p-0">
          {history.length === 0 ? <Empty title="No evaluations yet" /> : (
            <div className="scroll-thin max-h-[420px] overflow-auto"><table className="w-full text-sm"><thead className="sticky top-0 bg-graphite"><tr className="text-left text-xs text-dim"><th className="px-5 py-2">When</th><th>Mode</th><th>Dataset</th><th>Key metrics</th></tr></thead>
              <tbody className="divide-y divide-white/5">{history.map((e) => (
                <tr key={e._id} onClick={() => open(e._id)} className={cx("cursor-pointer hover:bg-white/[0.02]", sel?._id === e._id && "bg-gold/[0.05]")}>
                  <td className="px-5 py-2 text-xs text-dim">{fmtDateTime(e.createdAt)}</td><td className="text-xs">{e.mode}{e.config?.rerank === false ? " (no rerank)" : ""}</td><td className="text-xs">{e.dataset}</td>
                  <td className="font-mono text-xs text-gold-soft">{e.mode === "retrieval" ? `R@1 ${pct(e.summary["recall@1"])} · R@3 ${pct(e.summary["recall@3"])} · MRR ${e.summary.mrr}` : `grnd ${pct(e.summary.groundedness_mean)} · halluc ${pct(e.summary.hallucination_rate)} · cite ${pct(e.summary.citation_accuracy)}`}</td></tr>
              ))}</tbody></table></div>
          )}
        </Panel>
      </div>

      {sel && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {sel.mode === "retrieval" ? (<>
              <Stat label="Recall@1" value={pct(s["recall@1"])} hint={`Recall@3 ${pct(s["recall@3"])} · @5 ${pct(s["recall@5"])}`} />
              <Stat label="Precision@3" value={pct(s["precision@3"])} hint={`P@1 ${pct(s["precision@1"])} · P@5 ${pct(s["precision@5"])}`} />
              <Stat label="MRR" value={s.mrr} hint={`${s.questions} answerable questions`} />
              <Stat label="Latency p50" value={`${s.latency_ms_p50} ms`} hint={`p95 ${s.latency_ms_p95} ms · rerank ${String(s.reranked)}`} />
            </>) : (<>
              <Stat label="Groundedness" value={pct(s.groundedness_mean)} hint="Mean over answerable questions" />
              <Stat label="Hallucination rate" value={pct(s.hallucination_rate)} hint="Answers citing missing sources, sections or cases" />
              <Stat label="Citation accuracy" value={pct(s.citation_accuracy)} hint={`Abstention ${pct(s.abstention_accuracy)} · unanswerable refused ${s.unanswerable_refused}`} />
              <Stat label="Latency p50" value={`${(s.latency_ms_p50 / 1000).toFixed(1)} s`} hint={`p95 ${(s.latency_ms_p95 / 1000).toFixed(1)} s · GPU peak ${s.gpu_memory_peak_mb ?? "—"}/${s.gpu_memory_total_mb ?? "—"} MB`} />
            </>)}
          </div>
          <Panel eyebrow={`${sel.dataset} · ${sel.documentTitle}`} title="Per-question results" bodyClass="p-0">
            <div className="scroll-thin overflow-auto"><table className="w-full min-w-[900px] text-sm"><thead><tr className="text-left text-xs text-dim"><th className="px-5 py-2">Question</th><th>Expected</th>
              {sel.mode === "retrieval" ? <><th>First hit</th><th className="pr-5">Retrieved pages</th></> : <><th>Cited</th><th>Grounded</th><th className="pr-5">Answer</th></>}</tr></thead>
              <tbody className="divide-y divide-white/5">{sel.rows.map((r: any, i: number) => (
                <tr key={i} className="align-top">
                  <td className="max-w-xs px-5 py-2.5">{r.q}{r.answerable === false && <span className="chip ml-1">unanswerable</span>}</td>
                  <td className="py-2.5 font-mono text-xs">{r.expected_pages?.join(", ") || "—"}</td>
                  {sel.mode === "retrieval" ? (<>
                    <td className={cx("py-2.5 font-mono text-xs", r.first_relevant_rank === 1 ? "text-verdict" : r.first_relevant_rank ? "text-caution" : "text-alarm")}>{r.first_relevant_rank ? `#${r.first_relevant_rank}` : "miss"}</td>
                    <td className="py-2.5 pr-5 font-mono text-xs">{r.retrieved.map((h: any, j: number) => <span key={j} className={h.relevant ? "text-verdict" : "text-dim"}>{j > 0 && " · "}p{h.page_start}{h.page_end !== h.page_start ? `–${h.page_end}` : ""}</span>)}</td>
                  </>) : (<>
                    <td className={cx("py-2.5 font-mono text-xs", r.citation_correct ? "text-verdict" : r.answerable ? "text-alarm" : "text-dim")}>{r.cited_pages?.join(", ") || "—"}</td>
                    <td className="py-2.5 text-xs">{r.refused ? <span className={r.abstention_correct ? "text-verdict" : "text-alarm"}>refused</span> : pct(r.groundedness)}{r.hallucination_flag && <span className="ml-1 text-alarm">⚠</span>}</td>
                    <td className="max-w-md py-2.5 pr-5 text-xs text-mist">{r.answer.slice(0, 260)}{r.answer.length > 260 ? "…" : ""}</td>
                  </>)}
                </tr>
              ))}</tbody></table></div>
          </Panel>
        </>
      )}
    </div>
  );
}
