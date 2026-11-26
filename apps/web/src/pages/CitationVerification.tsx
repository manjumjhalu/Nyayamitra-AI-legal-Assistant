import { BadgeCheck, BookMarked, Download, ExternalLink, GitBranch, History, Network, ScanSearch, ShieldQuestion, Sparkles } from "lucide-react";
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Modal, Panel, Spinner } from "../components/ui";
import type { GLink, GNode } from "../three/Graph3D";
import { api } from "../lib/api";
import { cx, fmtDateTime } from "../lib/format";
import { download, useDocuments, VERIFY_STYLE } from "../lib/modules";

const Graph3D = lazy(() => import("../three/Graph3D"));
const LABEL: Record<string, string> = { UNVERIFIED: "Not verified", VERIFIED: "Verified", PARTIALLY_VERIFIED: "Partially verified", NOT_FOUND: "Not found", CONFLICTING_SOURCES: "Conflicting sources", MANUAL_REVIEW_REQUIRED: "Manual review required" };
const TREAT_STYLE: Record<string, string> = { followed: "text-verdict border-verdict/40", distinguished: "text-caution border-caution/40", overruled: "text-alarm border-alarm/40", reversed: "text-alarm border-alarm/40",
  modified: "text-caution border-caution/40", referred: "text-mist", cited_by_counsel: "text-[#b79ad6] border-[#b79ad6]/40", unknown: "text-dim" };

export default function CitationVerification() {
  const [params, setParams] = useSearchParams();
  const docId = params.get("doc") ?? "";
  const { docs, loading } = useDocuments({ includePublic: true });
  const judgments = useMemo(() => [...docs].sort((a, b) => Number(b.docType === "judgment") - Number(a.docType === "judgment")), [docs]);
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [graph, setGraph] = useState<{ nodes: any[]; links: any[] } | null>(null);
  const [selected, setSelected] = useState<GNode | null>(null);
  const [confirm, setConfirm] = useState<null | { kind: "one" | "batch" | "precedents"; citation?: any }>(null);
  const [manual, setManual] = useState<any>(null);
  const [logs, setLogs] = useState<any[] | null>(null);
  const [similar, setSimilar] = useState<any>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!docId) return;
    const [d, g] = await Promise.all([api(`/citations/documents/${docId}`), api(`/citations/graph?documentId=${docId}`)]);
    setData(d); setGraph(g);
  }, [docId]);
  useEffect(() => { setData(null); setGraph(null); setSimilar(null); setSelected(null); load().catch(setErr); }, [load]);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(label); setErr(null);
    try { await fn(); await load(); } catch (e) { setErr(e); } finally { setBusy(null); }
  }
  const cites: any[] = data?.citations ?? [];
  const unverified = cites.filter((c) => !c.verification?.status || c.verification.status === "UNVERIFIED");
  const ik = data?.ik;

  const g3 = useMemo(() => {
    if (!graph) return { nodes: [] as GNode[], links: [] as GLink[] };
    const deg = new Map<string, number>();
    graph.links.forEach((l) => { deg.set(l.source, (deg.get(l.source) ?? 0) + 1); deg.set(l.target, (deg.get(l.target) ?? 0) + 1); });
    return { nodes: graph.nodes.map((n) => ({ id: n.id, type: n.kind === "document" ? "document" : "precedent", label: `${n.label}${n.date ? ` (${String(n.date).slice(0, 4)})` : ""}`, weight: deg.get(n.id) ?? 1 } as GNode)),
      links: graph.links.map((l) => ({ source: l.source, target: l.target, kind: l.relation })) };
  }, [graph]);
  const selInfo = selected && graph ? graph.nodes.find((n) => n.id === selected.id) : null;
  const selLinks = selected && graph ? graph.links.filter((l) => l.source === selected.id || l.target === selected.id) : [];
  const nodeLabel = (id: string) => graph?.nodes.find((n) => n.id === id)?.label ?? id;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">Precedent research</div>
          <h1 className="mt-1 font-display text-4xl sm:text-5xl">Citation verification</h1>
          <p className="mt-1 max-w-3xl text-sm text-mist">Extract the cases a judgment cites, check each one against the public repository and Indian Kanoon, see how this judgment treated it, and explore the citation network. Nothing is marked verified without a matching source record.</p>
        </div>
      </div>
      <ErrorNote error={err} />

      <Panel>
        <div className="flex flex-col gap-3 md:flex-row md:items-end">
          <div className="flex-1"><label className="label">Judgment</label>
            <select className="field" value={docId} onChange={(e) => setParams(e.target.value ? { doc: e.target.value } : {})}>
              <option value="">{loading ? "Loading…" : "Choose a processed judgment or order…"}</option>
              {judgments.map((d) => <option key={d.id} value={d.id}>{d.repo === "public" ? "[Public] " : ""}{d.title}{d.docType ? ` · ${d.docType}` : ""}</option>)}
            </select></div>
          <button className="btn btn-gold" disabled={!docId || !!busy} onClick={() => run("extract", () => api("/citations/extract", { json: { documentId: docId } }))}>{busy === "extract" ? <Spinner /> : <ScanSearch className="h-4 w-4" />} {cites.length ? "Re-extract" : "Extract citations"}</button>
        </div>
        {!loading && !docs.length && <p className="mt-2 text-xs text-dim">No processed documents yet. Upload a judgment, or import one from <Link className="text-gold" to="/app/research/ikanoon">Indian Kanoon</Link>.</p>}
      </Panel>

      {docId && !data && !err && <div className="grid h-32 place-items-center"><Spinner className="h-6 w-6" /></div>}
      {data && (
        <>
          <div className="grid gap-4 lg:grid-cols-4">
            <div className="glass rounded-2xl p-4 lg:col-span-2">
              <div className="eyebrow">Judgment</div>
              <div className="mt-1 font-display text-xl text-ivory">{data.document.title}</div>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-mist">
                <dt>Court</dt><dd className="text-ivory">{data.meta?.judgment?.court ?? data.document.court ?? "—"}{data.meta?.judgment?.court_basis ? <span className="text-dim"> ({data.meta.judgment.court_basis})</span> : null}</dd>
                <dt>Date</dt><dd className="text-ivory">{data.meta?.judgment?.date?.date ?? data.document.decisionDate?.slice(0, 10) ?? "—"}</dd>
                <dt>Case numbers</dt><dd className="text-ivory">{data.meta?.judgment?.case_numbers?.join("; ") || "—"}</dd>
              </dl>
            </div>
            <div className="glass rounded-2xl p-4">
              <div className="eyebrow">Statutes cited</div>
              <div className="mt-2 flex max-h-28 flex-wrap gap-1 overflow-auto">{(data.meta?.statutes ?? []).slice(0, 30).map((s: any) => <span key={`${s.statute}${s.section}`} className="chip">{s.statute} {s.section}</span>)}{!data.meta?.statutes?.length && <span className="text-xs text-dim">Extract to see statutes.</span>}</div>
            </div>
            <div className="glass rounded-2xl p-4">
              <div className="eyebrow">Verification status</div>
              <div className="mt-2 space-y-1 text-xs">{Object.keys(LABEL).map((k) => { const n = cites.filter((c) => (c.verification?.status ?? "UNVERIFIED") === k).length; return n ? <div key={k} className="flex justify-between"><span className={cx("chip", VERIFY_STYLE[k])}>{LABEL[k]}</span><span className="font-mono text-ivory">{n}</span></div> : null; })}{!cites.length && <span className="text-dim">No citations extracted.</span>}</div>
            </div>
          </div>

          <Panel eyebrow={`${cites.length} citations`} title="Citations in this judgment" actions={cites.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-ghost !px-3" disabled={!!busy} onClick={() => run("batch-local", () => api("/citations/verify-batch", { json: { documentId: docId, allowPaid: false, onlyUnverified: true } }))}>{busy === "batch-local" ? <Spinner /> : <BadgeCheck className="h-4 w-4" />} Check local repository</button>
              {ik?.enabled && <button className="btn btn-gold !px-3" disabled={!!busy || !unverified.length} onClick={() => setConfirm({ kind: "batch" })}><Sparkles className="h-4 w-4" /> Verify all with Indian Kanoon</button>}
              <button className="btn btn-ghost !px-3" onClick={() => download(`/citations/documents/${docId}/report?format=pdf`, "citation-report.pdf").catch(setErr)}><Download className="h-4 w-4" /> PDF</button>
              <button className="btn btn-ghost !px-3" onClick={() => download(`/citations/documents/${docId}/report?format=docx`, "citation-report.docx").catch(setErr)}><Download className="h-4 w-4" /> DOCX</button>
            </div>)} bodyClass="p-0">
            {!cites.length ? <div className="p-5"><Empty icon={<BookMarked className="h-6 w-6" />} title="No citations yet">Run extraction on this judgment.</Empty></div> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] text-sm">
                  <thead className="text-left text-xs text-dim"><tr className="border-b hairline"><th className="px-4 py-2">Citation</th><th>Court · year</th><th>Treatment here</th><th>Verification</th><th className="pr-4 text-right">Actions</th></tr></thead>
                  <tbody>
                    {cites.map((c) => {
                      const st = c.verification?.status ?? "UNVERIFIED";
                      return (
                        <Fragment key={c.id}>
                          <tr className="border-b hairline align-top">
                            <td className="px-4 py-2.5"><button className="text-left" onClick={() => setOpen(open === c.id ? null : c.id)}><div className="text-ivory">{c.caseName ?? <span className="text-dim">(no case name extracted)</span>}</div><div className="font-mono text-xs text-gold-soft">{c.citation ?? "—"}</div></button></td>
                            <td className="py-2.5 text-xs text-mist">{c.verification?.matchedCourt ?? c.court ?? "—"}<br />{c.verification?.matchedDate ?? c.year ?? "—"}</td>
                            <td className="py-2.5"><span className={cx("chip capitalize", TREAT_STYLE[c.treatment?.treatment ?? "unknown"])} title={c.treatment?.basis}>{(c.treatment?.treatment ?? "unknown").replace(/_/g, " ")}</span>{c.treatment?.needs_review && <div className="mt-1 text-[0.65rem] text-caution">needs review</div>}<div className="text-[0.65rem] text-dim">p.{c.treatment?.page} · ×{c.count}</div></td>
                            <td className="py-2.5"><span className={cx("chip", VERIFY_STYLE[st])}>{LABEL[st]}</span>{c.verification?.source && <div className="mt-1 text-[0.65rem] text-dim">{c.verification.source.replace(/_/g, " ")}</div>}</td>
                            <td className="py-2.5 pr-4 text-right">
                              <div className="flex flex-wrap justify-end gap-1">
                                <button className="btn btn-ghost !px-2 !py-1 text-xs" disabled={!!busy} onClick={() => run(`v${c.id}`, () => api(`/citations/${c.id}/verify`, { json: { allowPaid: false } }))}>{busy === `v${c.id}` ? <Spinner className="h-3 w-3" /> : "Local"}</button>
                                {ik?.enabled && <button className="btn btn-ghost !px-2 !py-1 text-xs" disabled={!!busy} onClick={() => setConfirm({ kind: "one", citation: c })}>Indian Kanoon</button>}
                                {c.verification?.ikTid && <button className="btn btn-ghost !px-2 !py-1 text-xs" disabled={!!busy} onClick={() => setConfirm({ kind: "precedents", citation: c })}><GitBranch className="h-3 w-3" /> Precedents</button>}
                                <button className="btn btn-ghost !px-2 !py-1 text-xs" onClick={() => setManual(c)}><ShieldQuestion className="h-3 w-3" /> Review</button>
                                <button className="btn btn-ghost !px-2 !py-1 text-xs" onClick={async () => { setLogs(null); setLogs((await api(`/citations/${c.id}/logs`)).logs); }} aria-label="Verification history"><History className="h-3 w-3" /></button>
                              </div>
                            </td>
                          </tr>
                          {open === c.id && (
                            <tr key={`${c.id}-d`} className="border-b hairline bg-white/[0.02]"><td colSpan={5} className="px-4 py-3 text-xs">
                              <div className="grid gap-4 md:grid-cols-2">
                                <div><div className="eyebrow mb-1">Where this judgment cites it</div>
                                  {c.occurrences.map((o: any, i: number) => <blockquote key={i} className="mb-2 border-l-2 border-gold/30 pl-2 text-mist"><span className="text-gold-soft">p.{o.page} · {o.treatment.replace(/_/g, " ")}</span> — {o.sentence}<div className="text-dim">{o.basis}</div></blockquote>)}</div>
                                <div><div className="eyebrow mb-1">Verification result</div>
                                  {c.verification?.matchedTitle ? <div className="text-ivory">{c.verification.matchedTitle}</div> : <div className="text-dim">Not verified yet.</div>}
                                  {c.verification?.sourceUrl && <a href={c.verification.sourceUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-gold-soft hover:underline">Open original <ExternalLink className="h-3 w-3" /></a>}
                                  {c.verification?.reasons?.length > 0 && <ul className="mt-1 list-disc pl-4 text-mist">{c.verification.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>}
                                  {c.verification?.supportingPassage && <blockquote className="mt-2 border-l-2 border-verdict/40 pl-2 text-mist">Source passage: “{c.verification.supportingPassage}”</blockquote>}
                                  {c.verification?.manualNote && <p className="mt-1 text-gold-soft">Manual review: {c.verification.manualNote}</p>}
                                  {c.verification?.limitations?.length > 0 && <ul className="mt-2 list-disc pl-4 text-dim">{c.verification.limitations.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>}
                                </div>
                              </div>
                            </td></tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
            <Panel eyebrow="Citation relationship graph" title="Precedent network" bodyClass="p-0">
              {g3.nodes.length > 1 ? <Suspense fallback={<div className="h-[480px]" />}><Graph3D nodes={g3.nodes} links={g3.links} height={480} onSelect={setSelected} selected={selected} /></Suspense>
                : <div className="p-5"><Empty icon={<Network className="h-6 w-6" />} title="Graph appears after extraction">Verify a citation with Indian Kanoon and load its precedents to see later judgments citing it.</Empty></div>}
            </Panel>
            <Panel eyebrow={selInfo ? (selInfo.kind === "document" ? "This judgment" : "Precedent") : "Select a node"} title={selInfo?.label ?? "Details"}>
              {!selInfo ? <p className="text-sm text-mist">Click a node in the graph to see its court, date, relationships and source.</p> : (
                <div className="space-y-3 text-sm">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-mist"><dt>Court</dt><dd className="text-ivory">{selInfo.court ?? "—"}</dd><dt>Date</dt><dd className="text-ivory">{selInfo.date ?? "—"}</dd><dt>Citation</dt><dd className="text-ivory">{selInfo.citation ?? "—"}</dd></dl>
                  {selInfo.url && <a href={selInfo.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-gold-soft hover:underline">Open original judgment <ExternalLink className="h-3 w-3" /></a>}
                  <ul className="scroll-thin max-h-72 space-y-2 overflow-auto">{selLinks.map((l, i) => (
                    <li key={i} className="rounded-lg border hairline p-2 text-xs">
                      <div className="text-mist"><span className="text-ivory">{nodeLabel(l.source)}</span> <b className="text-gold">{l.relation === "cites" ? "cites" : "is cited by"}</b> <span className="text-ivory">{l.relation === "cites" ? nodeLabel(l.target) : nodeLabel(l.source)}</span></div>
                      <div className="mt-1 flex flex-wrap gap-1"><span className={cx("chip capitalize", TREAT_STYLE[l.treatment])}>{l.treatment.replace(/_/g, " ")}</span><span className="chip text-dim">{l.source_kind.replace(/_/g, " ")}</span>{l.verified && <span className="chip border-verdict/40 text-verdict">source-verified link</span>}</div>
                      {l.sentence && <blockquote className="mt-1 border-l-2 border-gold/30 pl-2 text-dim">{l.sentence}</blockquote>}
                      {l.basis && <div className="mt-1 text-dim">{l.basis}</div>}
                    </li>
                  ))}</ul>
                </div>
              )}
            </Panel>
          </div>

          <Panel eyebrow="InLegal-SBERT · local repositories" title="Similar judgments" actions={<button className="btn btn-ghost !px-3" disabled={!!busy} onClick={() => run("similar", async () => setSimilar(await api("/citations/similar", { json: { documentId: docId } })))}>{busy === "similar" ? <Spinner /> : "Find similar"}</button>}>
            {!similar ? <p className="text-sm text-mist">Searches approved public judgments for passages similar to this judgment.</p> : (similar.similar ?? []).length === 0 ? <p className="text-sm text-mist">No similar judgments in the repository.</p> : (
              <ul className="space-y-2">{similar.similar.map((s: any, i: number) => <li key={i} className="rounded-lg border hairline px-3 py-2 text-sm"><Link to={`/app/documents/${s.doc_id}`} className="text-gold-soft hover:underline">{s.title ?? s.doc_id}</Link> <span className="text-xs text-dim">{[s.court, s.year].filter(Boolean).join(" · ")} · similarity {Number(s.similarity ?? 0).toFixed(3)}</span>{s.passages?.[0] && <p className="mt-1 text-xs text-mist"><b className="text-gold-soft">p.{s.passages[0].page_start}</b> {s.passages[0].text.slice(0, 300)}…</p>}</li>)}</ul>
            )}
          </Panel>
          {ik?.enabled && <p className="text-[0.7rem] text-dim">Powered by <a className="text-gold" href="https://indiankanoon.org" target="_blank" rel="noreferrer">IndianKanoon</a>. Each search costs ₹{ik.searchCostInr}; precedent lists ₹{ik.docCostInr}. Today: {ik.usage?.calls}/{ik.usage?.limit} calls, ₹{ik.usage?.costInr}.</p>}
        </>
      )}

      <Modal open={!!confirm} onClose={() => setConfirm(null)} title={confirm?.kind === "precedents" ? "Load precedents" : "Verify with Indian Kanoon"}>
        {confirm && (
          <div className="space-y-3 text-sm">
            <p className="text-mist">{confirm.kind === "batch" ? `This verifies up to ${Math.min(unverified.length, 20)} unverified citations. Each uncached search is a paid Indian Kanoon call (₹${ik?.searchCostInr} each, at most ₹${(Math.min(unverified.length, 20) * (ik?.searchCostInr ?? 0)).toFixed(2)}).`
              : confirm.kind === "one" ? `One search for “${confirm.citation.caseName ?? confirm.citation.citation}” (₹${ik?.searchCostInr} unless cached).`
              : `Loads the judgments this case cites and the later judgments citing it from Indian Kanoon's citation index (₹${ik?.docCostInr} unless cached).`}</p>
            <p className="text-xs text-dim">Today's usage: {ik?.usage?.calls}/{ik?.usage?.limit} calls (daily cap enforced by the server).</p>
            <div className="flex justify-end gap-2">
              <button className="btn btn-ghost" onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn btn-gold" onClick={() => { const cf = confirm; setConfirm(null);
                if (cf.kind === "batch") void run("batch", () => api("/citations/verify-batch", { json: { documentId: docId, allowPaid: true, maxPaidCalls: 20, onlyUnverified: true } }));
                else if (cf.kind === "one") void run(`v${cf.citation.id}`, () => api(`/citations/${cf.citation.id}/verify`, { json: { allowPaid: true } }));
                else void run(`p${cf.citation.id}`, () => api(`/citations/${cf.citation.id}/precedents`, { method: "POST" }));
              }}>Proceed</button>
            </div>
          </div>
        )}
      </Modal>
      <Modal open={!!manual} onClose={() => setManual(null)} title="Manual review">
        {manual && <ManualForm c={manual} onDone={async () => { setManual(null); await load(); }} />}
      </Modal>
      <Modal open={logs !== null} onClose={() => setLogs(null)} title="Verification history" wide>
        {!logs ? <Spinner /> : !logs.length ? <p className="text-sm text-mist">No verification attempts yet.</p> : (
          <ul className="space-y-2 text-xs">{logs.map((l) => <li key={l._id} className="rounded-lg border hairline p-2"><span className="font-mono text-gold">{fmtDateTime(l.at)}</span> · <span className={cx("chip", VERIFY_STYLE[l.result])}>{LABEL[l.result] ?? l.result}</span> · sources: {l.sourcesChecked?.join(", ")}{l.costInr ? ` · ₹${l.costInr}` : ""}{l.query && <div className="text-dim">query: {l.query}</div>}{l.error && <div className="text-alarm">{l.error}</div>}
            {l.candidates?.length > 0 && <ul className="mt-1 list-disc pl-4 text-mist">{l.candidates.slice(0, 5).map((cd: any, i: number) => <li key={i}>{cd.title} · {cd.court} · {cd.date} {cd.scores ? `(title ${Math.round(cd.scores.title * 100)}%)` : ""}</li>)}</ul>}</li>)}</ul>
        )}
      </Modal>
    </div>
  );
}

function ManualForm({ c, onDone }: { c: any; onDone: () => Promise<void> }) {
  const [status, setStatus] = useState(c.verification?.status && c.verification.status !== "UNVERIFIED" ? c.verification.status : "MANUAL_REVIEW_REQUIRED");
  const [note, setNote] = useState("");
  const [url, setUrl] = useState("");
  const [err, setErr] = useState<unknown>(null);
  return (
    <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { await api(`/citations/${c.id}/manual`, { json: { status, note, sourceUrl: url || undefined } }); await onDone(); } catch (x) { setErr(x); } }}>
      <p className="text-xs text-mist">{c.caseName} {c.citation}</p>
      <div><label className="label">Result after your review</label><select className="field" value={status} onChange={(e) => setStatus(e.target.value)}>{Object.entries(LABEL).filter(([k]) => k !== "UNVERIFIED").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      <div><label className="label">What you checked *</label><textarea required minLength={3} className="field min-h-20" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Verified against the certified copy / SCC volume in the library" /></div>
      <div><label className="label">Source URL (optional)</label><input type="url" className="field" value={url} onChange={(e) => setUrl(e.target.value)} /></div>
      <ErrorNote error={err} />
      <div className="flex justify-end"><button className="btn btn-gold">Save review</button></div>
    </form>
  );
}
