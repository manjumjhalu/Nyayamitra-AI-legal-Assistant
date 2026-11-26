import { AlertTriangle, ArrowLeftRight, Bot, Download, FileDiff, MessageSquarePlus, RefreshCw, Save, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import DualPdfViewer, { type DualHandle } from "../components/DualPdfViewer";
import { Empty, ErrorNote, Panel, Spinner, StatusPill, Tabs } from "../components/ui";
import { api } from "../lib/api";
import { cx, DOC_TYPE_LABEL, fmtDateTime } from "../lib/format";
import { download, useCases, useDocuments } from "../lib/modules";

type RTab = "explain" | "modified" | "added" | "removed" | "similar" | "contradictions" | "entities" | "repeated";

export default function DocumentComparison() {
  const [params, setParams] = useSearchParams();
  const id = params.get("id");
  const [list, setList] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const loadList = useCallback(() => api("/comparisons").then((r) => setList(r.comparisons)).catch(setErr), []);
  useEffect(() => { void loadList(); }, [loadList]);

  return (
    <div className="space-y-6">
      <div>
        <div className="eyebrow">Document intelligence</div>
        <h1 className="mt-1 font-display text-4xl sm:text-5xl">Document comparison</h1>
        <p className="mt-1 max-w-3xl text-sm text-mist">Compare an FIR with a charge sheet, two versions of a petition, or any two processed legal documents. Textual and entity differences are computed exactly; contradictions and explanations are AI inferences and are labelled as such.</p>
      </div>
      <ErrorNote error={err} />
      {id ? <ComparisonView id={id} onBack={() => { setParams({}); void loadList(); }} onDeleted={() => { setParams({}); void loadList(); }} /> : (
        <div className="grid gap-6 xl:grid-cols-[1fr_1.2fr]">
          <NewComparison onCreated={(c) => setParams({ id: c.id })} />
          <Panel eyebrow="History" title="Comparisons">
            {!list ? <Spinner /> : !list.length ? <Empty icon={<FileDiff className="h-6 w-6" />} title="No comparisons yet">Choose two processed documents to start.</Empty> : (
              <ul className="space-y-2">
                {list.map((c) => (
                  <li key={c.id}>
                    <button onClick={() => setParams({ id: c.id })} className="glass w-full rounded-xl px-4 py-3 text-left transition-colors hover:border-gold/30">
                      <div className="flex items-center justify-between gap-2"><span className="truncate text-ivory">{c.title}</span><StatusPill status={c.status === "done" ? "processed" : c.status === "processing" ? "processing" : c.status} /></div>
                      <div className="mt-1 text-xs text-mist">{fmtDateTime(c.createdAt)}{c.stats ? ` · ${c.stats.modified} modified · ${c.stats.added} added · ${c.stats.removed} removed · ${c.stats.potential_contradictions} possible contradictions` : ""}</div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}

function NewComparison({ onCreated }: { onCreated: (c: any) => void }) {
  const { cases } = useCases();
  const [caseId, setCaseId] = useState("");
  const { docs, loading } = useDocuments({ caseId: caseId || undefined, includePublic: !caseId });
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [useNer, setUseNer] = useState(true);
  const [useLlm, setUseLlm] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const opt = (d: any) => <option key={d.id} value={d.id}>{d.repo === "public" ? "[Public] " : ""}{d.title} · {DOC_TYPE_LABEL[d.docType] ?? d.docType ?? "document"} · {d.pageCount ?? "?"}p</option>;
  return (
    <Panel eyebrow="New" title="Compare two documents">
      <div className="grid gap-3">
        <div><label className="label">Case (optional — limits the list and saves the comparison to the case)</label>
          <select className="field" value={caseId} onChange={(e) => { setCaseId(e.target.value); setA(""); setB(""); }}><option value="">All accessible documents</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></div>
        <div><label className="label">Document A</label><select className="field" value={a} onChange={(e) => setA(e.target.value)}><option value="">{loading ? "Loading…" : "Choose…"}</option>{docs.map(opt)}</select></div>
        <div className="flex justify-center"><button type="button" className="rounded-full border hairline p-2 text-gold hover:bg-white/5" onClick={() => { setA(b); setB(a); }} aria-label="Swap documents"><ArrowLeftRight className="h-4 w-4" /></button></div>
        <div><label className="label">Document B</label><select className="field" value={b} onChange={(e) => setB(e.target.value)}><option value="">{loading ? "Loading…" : "Choose…"}</option>{docs.filter((d) => d.id !== a).map(opt)}</select></div>
        <label className="flex items-start gap-2 text-sm text-mist"><input type="checkbox" checked={useNer} onChange={(e) => setUseNer(e.target.checked)} className="mt-1 accent-[#d4b77c]" /> Compare person names with OpenNyAI legal NER (slower on long documents)</label>
        <label className="flex items-start gap-2 text-sm text-mist"><input type="checkbox" checked={useLlm} onChange={(e) => setUseLlm(e.target.checked)} className="mt-1 accent-[#d4b77c]" /> Use the local LLM to flag possible contradictions and explain the differences</label>
        <ErrorNote error={err} />
        <div className="flex justify-end">
          <button className="btn btn-gold" disabled={!a || !b || busy} onClick={async () => {
            setBusy(true); setErr(null);
            try { const r = await api("/comparisons", { json: { documentIds: [a, b], caseId: caseId || undefined, useNer, useLlm } }); onCreated(r.comparison); } catch (e) { setErr(e); } finally { setBusy(false); }
          }}>{busy ? <Spinner /> : <FileDiff className="h-4 w-4" />} Compare</button>
        </div>
        {!loading && !docs.length && <p className="text-xs text-dim">No processed documents available. Upload documents first.</p>}
      </div>
    </Panel>
  );
}

function ComparisonView({ id, onBack, onDeleted }: { id: string; onBack: () => void; onDeleted: () => void }) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [tab, setTab] = useState<RTab>("explain");
  const [note, setNote] = useState("");
  const [noteRef, setNoteRef] = useState("");
  const [docMeta, setDocMeta] = useState<Record<string, any>>({});
  const viewer = useRef<DualHandle>(null);
  const { cases } = useCases();

  const load = useCallback(() => api(`/comparisons/${id}`).then(setData).catch(setErr), [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!data || ["done", "failed"].includes(data.comparison.status)) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [data, load]);
  useEffect(() => {
    if (!data) return;
    for (const d of data.comparison.documents) if (!docMeta[d.documentId]) api(`/documents/${d.documentId}`).then((r) => setDocMeta((m) => ({ ...m, [d.documentId]: r.document }))).catch(() => undefined);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const c = data?.comparison;
  const r = data?.result;
  const [A, B] = c?.documents ?? [];
  const jump = (pa?: number, pb?: number) => viewer.current?.goTo(pa, pb);
  const counts = r?.stats;
  const entityRows = useMemo(() => {
    if (!r) return [];
    return Object.entries(r.entity_diffs as Record<string, any>).flatMap(([k, v]) => [
      ...v.only_in_a.map((x: any) => ({ cat: k, side: "A", ...x })), ...v.only_in_b.map((x: any) => ({ cat: k, side: "B", ...x }))]);
  }, [r]);

  if (!data) return <div className="grid h-40 place-items-center">{err ? <ErrorNote error={err} /> : <Spinner className="h-6 w-6" />}</div>;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button className="btn btn-ghost" onClick={onBack}>← All comparisons</button>
        <div className="flex flex-wrap gap-2">
          <select className="field max-w-xs" value={c.caseId ?? ""} onChange={async (e) => { try { await api(`/comparisons/${id}`, { method: "PATCH", json: { caseId: e.target.value || null } }); await load(); } catch (x) { setErr(x); } }} aria-label="Save comparison to case">
            <option value="">Not saved to a case</option>{cases.map((x) => <option key={x.id} value={x.id}>Saved to: {x.title}</option>)}
          </select>
          {r && <><button className="btn btn-ghost !px-3" onClick={() => download(`/comparisons/${id}/export?format=pdf`, "comparison.pdf").catch(setErr)}><Download className="h-4 w-4" /> PDF</button>
            <button className="btn btn-ghost !px-3" onClick={() => download(`/comparisons/${id}/export?format=docx`, "comparison.docx").catch(setErr)}><Download className="h-4 w-4" /> DOCX</button></>}
          <button className="btn btn-ghost !px-3 text-alarm" onClick={async () => { if (confirm("Delete this comparison?")) { try { await api(`/comparisons/${id}`, { method: "DELETE" }); onDeleted(); } catch (x) { setErr(x); } } }} aria-label="Delete comparison"><Trash2 className="h-4 w-4" /></button>
        </div>
      </div>
      <ErrorNote error={err} />

      <div className="grid gap-3 md:grid-cols-2">
        {[A, B].map((d: any, i: number) => {
          const m = docMeta[d.documentId];
          return (
            <div key={d.documentId} className="glass rounded-2xl p-4">
              <div className="eyebrow">Document {i ? "B" : "A"}</div>
              <div className="mt-1 font-display text-xl text-ivory">{d.title}</div>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-mist">
                <dt>Type</dt><dd className="text-ivory">{DOC_TYPE_LABEL[d.docType] ?? d.docType ?? "—"}</dd>
                <dt>Pages</dt><dd className="text-ivory">{d.pageCount ?? "—"}</dd>
                <dt>Court</dt><dd className="text-ivory">{m?.court ?? "—"}</dd>
                <dt>Language</dt><dd className="text-ivory">{m?.language ?? "—"}</dd>
                <dt>OCR pages</dt><dd className="text-ivory">{m?.ocrPages ?? "—"}</dd>
                <dt>SHA-256</dt><dd className="truncate font-mono text-ivory" title={d.sha256}>{d.sha256?.slice(0, 16)}…</dd>
              </dl>
            </div>
          );
        })}
      </div>

      {A && B && docMeta[A.documentId] && docMeta[B.documentId] && (
        <DualPdfViewer ref={viewer} a={{ id: A.documentId, mime: docMeta[A.documentId].mimeType, title: A.title }} b={{ id: B.documentId, mime: docMeta[B.documentId].mimeType, title: B.title }} />
      )}

      {c.status !== "done" && (
        <Panel>
          {c.status === "failed" ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2 text-sm text-alarm"><AlertTriangle className="mt-0.5 h-4 w-4" /> Comparison failed: {c.error}</div>
              <button className="btn btn-ghost" onClick={async () => { await api(`/comparisons/${id}/retry`, { method: "POST" }).catch(setErr); await load(); }}><RefreshCw className="h-4 w-4" /> Retry</button>
            </div>
          ) : <div className="flex items-center gap-3 text-sm text-mist"><Spinner /> {c.status === "queued" ? "Queued…" : "Aligning paragraphs with InLegal-SBERT, extracting entities and asking the local LLM… (usually 1–3 minutes)"}</div>}
        </Panel>
      )}

      {r && (
        <>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            {[["Unchanged", counts.unchanged], ["Modified", counts.modified], ["Reworded", counts.similar], ["Added (B)", counts.added], ["Removed (A)", counts.removed], ["Repeated", counts.repeated],
              ["Entity diffs", entityRows.length], ["Possible conflicts", counts.potential_contradictions]].map(([l, v]) => (
              <div key={l as string} className="glass rounded-xl px-3 py-2"><div className="text-[0.65rem] uppercase tracking-wider text-dim">{l}</div><div className="font-display text-2xl text-ivory">{v}</div></div>
            ))}
          </div>
          <Panel bodyClass="p-0">
            <div className="px-3"><Tabs<RTab> value={tab} onChange={setTab} tabs={[
              { id: "explain", label: "AI explanation" }, { id: "modified", label: "Modified", count: counts.modified }, { id: "added", label: "Added", count: counts.added },
              { id: "removed", label: "Removed", count: counts.removed }, { id: "similar", label: "Reworded", count: counts.similar },
              { id: "contradictions", label: "Contradictions", count: counts.potential_contradictions }, { id: "entities", label: "Dates · sections · names", count: entityRows.length },
              { id: "repeated", label: "Repeated", count: counts.repeated },
            ]} /></div>
            <div className="scroll-thin max-h-[640px] overflow-auto p-5">
              {tab === "explain" && (r.explanation ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs text-gold"><Bot className="h-4 w-4" /> AI-GENERATED from the computed differences only — verify against the documents</div>
                  {r.explanation.overall && <p className="text-ivory">{r.explanation.overall}</p>}
                  <ul className="space-y-3">
                    {r.explanation.points.map((p: any, i: number) => (
                      <li key={i} className="rounded-xl border hairline p-3">
                        <div className="text-ivory">{p.difference}</div>
                        <div className="mt-1 text-sm text-mist"><span className="text-gold-soft">Why it may matter: </span>{p.why_it_matters}</div>
                        <div className="mt-2 flex flex-wrap gap-1.5">{p.sources.map((s: any, j: number) => (
                          <button key={j} className="chip hover:border-gold/40" onClick={() => jump(s.pages.a?.[0], s.pages.b?.[0])}>{p.ids[j]} · {s.kind}{s.pages.a ? ` · A p.${s.pages.a.slice(0, 3).join(",")}` : ""}{s.pages.b ? ` · B p.${s.pages.b.slice(0, 3).join(",")}` : ""}</button>
                        ))}</div>
                      </li>
                    ))}
                  </ul>
                  {r.explanation.dropped_ungrounded > 0 && <p className="text-xs text-dim">{r.explanation.dropped_ungrounded} AI point(s) were discarded because they did not refer to a computed difference.</p>}
                </div>
              ) : <p className="text-sm text-mist">{c.options?.useLlm === false ? "AI explanation was switched off for this comparison." : `No AI explanation available${r.engines?.llm_errors?.length ? `: ${r.engines.llm_errors.join("; ")}` : "."}`}</p>)}
              {tab === "modified" && <PairList items={r.modified} jump={jump} showChanges />}
              {tab === "similar" && <PairList items={r.similar} jump={jump} note="Semantically similar (InLegal-SBERT ≥ 0.80) but worded differently." />}
              {tab === "added" && <SingleList items={r.added} side="B" jump={jump} />}
              {tab === "removed" && <SingleList items={r.removed} side="A" jump={jump} />}
              {tab === "repeated" && (r.repeated.length ? <ul className="space-y-2">{r.repeated.map((x: any, i: number) => <li key={i} className="rounded-xl border hairline p-3 text-sm"><span className="chip">Doc {x.document.toUpperCase()} · p.{x.first.page} ≈ p.{x.repeat.page} · {x.similarity}</span><p className="mt-1 text-mist">{x.first.text.slice(0, 300)}</p></li>)}</ul> : <p className="text-sm text-mist">No repeated passages.</p>)}
              {tab === "contradictions" && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 rounded-lg border border-caution/30 bg-caution/10 px-3 py-2 text-xs text-caution"><AlertTriangle className="h-4 w-4" /> AI-INFERRED. These pairs were flagged by the local LLM from aligned passages; they are not established contradictions.</div>
                  {!r.contradictions.length ? <p className="text-sm text-mist">No potential contradictions flagged.</p> : r.contradictions.map((x: any, i: number) => (
                    <div key={i} className="rounded-xl border hairline p-3">
                      <div className="mb-2 flex flex-wrap gap-2 text-xs"><span className={cx("chip", x.relation === "contradiction" ? "border-alarm/40 text-alarm" : "border-caution/40 text-caution")}>{x.relation}</span><span className="chip">{x.aspect}</span>{x.signals.map((s: string) => <span key={s} className="chip text-dim">{s}</span>)}</div>
                      <p className="text-sm text-ivory">{x.explanation}</p>
                      <div className="mt-2 grid gap-2 md:grid-cols-2 text-xs">
                        <button className="rounded-lg bg-white/[0.03] p-2 text-left text-mist hover:bg-white/[0.06]" onClick={() => jump(x.a.page)}><b className="text-gold-soft">A p.{x.a.page}</b> {x.a.text}</button>
                        <button className="rounded-lg bg-white/[0.03] p-2 text-left text-mist hover:bg-white/[0.06]" onClick={() => jump(undefined, x.b.page)}><b className="text-gold-soft">B p.{x.b.page}</b> {x.b.text}</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {tab === "entities" && (
                <div>
                  <p className="mb-3 text-xs text-dim">Exact differences: values found in only one document. Names via {r.engines.ner_a}.</p>
                  {!entityRows.length ? <p className="text-sm text-mist">No differences in dates, sections, case numbers or names.</p> : (
                    <table className="w-full text-sm"><thead className="text-left text-xs text-dim"><tr><th className="py-1">Category</th><th>Value</th><th>Only in</th><th>Pages</th></tr></thead>
                      <tbody>{entityRows.map((x, i) => <tr key={i} className="border-t hairline"><td className="py-1.5 capitalize text-mist">{x.cat.replace("_", " ")}</td><td className="text-ivory">{x.value}</td><td><span className="chip">{x.side}</span></td>
                        <td>{x.pages.slice(0, 6).map((p: number) => <button key={p} className="mr-1 text-gold-soft hover:underline" onClick={() => x.side === "A" ? jump(p) : jump(undefined, p)}>p.{p}</button>)}</td></tr>)}</tbody></table>
                  )}
                </div>
              )}
            </div>
          </Panel>
          <Panel eyebrow="Your notes" title="Observations">
            <ul className="mb-3 space-y-2">{c.observations.map((o: any, i: number) => <li key={i} className="rounded-lg border hairline px-3 py-2 text-sm"><span className="text-xs text-dim">{o.userName} · {fmtDateTime(o.at)}{o.ref ? ` · ${o.ref}` : ""}</span><div className="text-ivory">{o.text}</div></li>)}</ul>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input className="field sm:max-w-40" placeholder="Ref (e.g. M3, A p.4)" value={noteRef} onChange={(e) => setNoteRef(e.target.value)} />
              <input className="field" placeholder="Add an observation…" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn btn-gold shrink-0" disabled={!note.trim()} onClick={async () => { try { await api(`/comparisons/${id}/observations`, { json: { text: note, ref: noteRef || undefined } }); setNote(""); setNoteRef(""); await load(); } catch (e) { setErr(e); } }}><MessageSquarePlus className="h-4 w-4" /> Add</button>
            </div>
            <p className="mt-3 text-[0.7rem] text-dim"><Save className="mr-1 inline h-3 w-3" />Engines: {r.engines.embedding}; NER {r.engines.ner_a}; LLM {r.engines.llm?.[0] ?? "not used"}. Took {(r.timings.total_ms / 1000).toFixed(1)} s.</p>
          </Panel>
        </>
      )}
    </div>
  );
}

function PairList({ items, jump, showChanges, note }: { items: any[]; jump: (a?: number, b?: number) => void; showChanges?: boolean; note?: string }) {
  if (!items.length) return <p className="text-sm text-mist">None.</p>;
  return (
    <div className="space-y-3">
      {note && <p className="text-xs text-dim">{note}</p>}
      {items.map((m, i) => (
        <div key={i} className="rounded-xl border hairline p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
            <button className="chip hover:border-gold/40" onClick={() => jump(m.a.page, m.b.page)}>A p.{m.a.page} ⇄ B p.{m.b.page}</button>
            <span className="text-dim">semantic {m.semantic_similarity} · lexical {m.lexical_ratio}</span>
          </div>
          {showChanges ? (
            <div className="space-y-1 text-sm">{m.changes.map((ch: any, j: number) => (
              <div key={j}>{ch.from && <del className="rounded bg-alarm/15 px-1 text-alarm decoration-alarm/60">{ch.from}</del>}{ch.from && ch.to && " → "}{ch.to && <ins className="rounded bg-verdict/15 px-1 text-verdict no-underline">{ch.to}</ins>}</div>
            ))}<details className="mt-1 text-xs text-mist"><summary className="cursor-pointer text-dim">Full passages</summary><p className="mt-1"><b>A:</b> {m.a.text}</p><p className="mt-1"><b>B:</b> {m.b.text}</p></details></div>
          ) : (
            <div className="grid gap-2 text-xs text-mist md:grid-cols-2"><p><b className="text-gold-soft">A</b> {m.a.text}</p><p><b className="text-gold-soft">B</b> {m.b.text}</p></div>
          )}
        </div>
      ))}
    </div>
  );
}

function SingleList({ items, side, jump }: { items: any[]; side: "A" | "B"; jump: (a?: number, b?: number) => void }) {
  if (!items.length) return <p className="text-sm text-mist">None.</p>;
  return (
    <ul className="space-y-2">
      {items.map((x, i) => (
        <li key={i} className={cx("rounded-xl border p-3 text-sm", side === "B" ? "border-verdict/20 bg-verdict/[0.04]" : "border-alarm/20 bg-alarm/[0.04]")}>
          <button className="chip mb-1 hover:border-gold/40" onClick={() => side === "A" ? jump(x.page) : jump(undefined, x.page)}>{side} p.{x.page}</button>
          <span className="ml-2 text-xs text-dim">closest match in the other document: {x.nearest_similarity}</span>
          <p className="text-mist">{x.text}</p>
        </li>
      ))}
    </ul>
  );
}
