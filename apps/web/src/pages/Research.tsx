import { ArrowRightLeft, BarChart3, Filter, Globe, Lightbulb, Network, Search } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { DOC_TYPE_LABEL, pages } from "../lib/format";
import type { GNode } from "../three/Graph3D";

const Graph3D = lazy(() => import("../three/Graph3D"));
const IndianKanoonTab = lazy(() => import("./IndianKanoon"));

/** Research tools: each has its own URL (/app/research/<id>) and sidebar entry. */
export const RESEARCH_TOOLS = [
  { id: "search", label: "Search", icon: Search, title: "Knowledge-base search",
    lede: "Semantic and keyword search over approved judgments in the public knowledge base and your own case files." },
  { id: "ikanoon", label: "Indian Kanoon", icon: Globe, title: "Indian Kanoon",
    lede: "Search real Indian judgments on Indian Kanoon, preview them, save references and add them to NyāyaMitra." },
  { id: "recommend", label: "Section recommender", icon: Lightbulb, title: "Section recommender",
    lede: "Provisions invoked in documents most similar to your facts, each linked to its evidence." },
  { id: "bridge", label: "BNS ⇄ IPC bridge", icon: ArrowRightLeft, title: "BNS ⇄ IPC bridge",
    lede: "Corresponding provisions across IPC/BNS, CrPC/BNSS and IEA/BSA." },
  { id: "graph", label: "Knowledge graph", icon: Network, title: "Knowledge graph",
    lede: "Documents, provisions, precedents and courts, and how they connect." },
  { id: "analytics", label: "Outcome analytics", icon: BarChart3, title: "Outcome analytics",
    lede: "Outcomes, stages and provisions across your cases and the public repository." },
] as const;
type ToolId = (typeof RESEARCH_TOOLS)[number]["id"];

export default function Research() {
  const { tab: param } = useParams();
  const tool = RESEARCH_TOOLS.find((t) => t.id === param);
  if (!tool) return <Navigate to="/app/research/search" replace />;
  const tab: ToolId = tool.id;
  return (
    <div className="space-y-6">
      <div><div className="eyebrow">Legal research</div><h1 className="mt-1 font-display text-4xl">{tool.title}</h1>
        <p className="mt-1 max-w-2xl text-sm text-mist">{tool.lede}</p></div>
      {tab === "search" && <SearchTab />}
      {tab === "ikanoon" && <Suspense fallback={<Spinner />}><IndianKanoonTab /></Suspense>}
      {tab === "recommend" && <RecommendTab />}
      {tab === "bridge" && <BridgeTab />}
      {tab === "graph" && <GraphTab />}
      {tab === "analytics" && <AnalyticsTab />}
    </div>
  );
}

function SearchTab() {
  const [q, setQ] = useState("");
  const [f, setF] = useState({ includePublic: true, includePrivate: true, court: "", docType: "", yearFrom: "", yearTo: "" });
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  async function run(e?: React.FormEvent) {
    e?.preventDefault();
    if (q.trim().length < 2) return;
    setBusy(true); setErr(null);
    try {
      setRes(await api("/research/search", { json: { query: q, topK: 25, scope: {
        includePublic: f.includePublic, includePrivate: f.includePrivate, court: f.court || undefined, docType: f.docType || undefined,
        yearFrom: f.yearFrom ? Number(f.yearFrom) : undefined, yearTo: f.yearTo ? Number(f.yearTo) : undefined } } }));
    } catch (e) { setErr(e); } finally { setBusy(false); }
  }
  return (
    <div className="grid gap-6 xl:grid-cols-[280px_1fr]">
      <Panel eyebrow="Filters" title={<span className="flex items-center gap-2"><Filter className="h-4 w-4" /> Scope</span>}>
        <div className="space-y-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" className="accent-[#d4b77c]" checked={f.includePublic} onChange={(e) => setF({ ...f, includePublic: e.target.checked })} /> Public judgments</label>
          <label className="flex items-center gap-2"><input type="checkbox" className="accent-[#d4b77c]" checked={f.includePrivate} onChange={(e) => setF({ ...f, includePrivate: e.target.checked })} /> My case files</label>
          <div><label className="label">Court (exact)</label><input className="field" value={f.court} onChange={(e) => setF({ ...f, court: e.target.value })} placeholder="e.g. High Court of Karnataka" /></div>
          <div><label className="label">Document type</label><select className="field" value={f.docType} onChange={(e) => setF({ ...f, docType: e.target.value })}><option value="">Any</option>{Object.entries(DOC_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
          <div className="grid grid-cols-2 gap-2"><div><label className="label">Year from</label><input className="field" inputMode="numeric" value={f.yearFrom} onChange={(e) => setF({ ...f, yearFrom: e.target.value })} /></div>
            <div><label className="label">Year to</label><input className="field" inputMode="numeric" value={f.yearTo} onChange={(e) => setF({ ...f, yearTo: e.target.value })} /></div></div>
          <p className="text-xs text-dim">Court and year filters only match documents that have those fields set (public documents get them at approval).</p>
        </div>
      </Panel>
      <div className="space-y-4">
        <form onSubmit={run} className="glass flex items-center gap-2 rounded-2xl p-2">
          <Search className="ml-3 h-5 w-5 text-gold" />
          <input className="flex-1 bg-transparent px-2 py-2.5 outline-none placeholder:text-dim" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. anticipatory bail where the accused had cooperated with the investigation" />
          <button className="btn btn-gold" disabled={busy}>{busy ? <Spinner /> : "Search"}</button>
        </form>
        <ErrorNote error={err} />
        {res && (res.documents.length === 0 ? <Panel><Empty title="No matching passages">Try broader wording or include more scopes.</Empty></Panel> : (
          <div className="space-y-3">
            <div className="text-xs text-dim">{res.documents.length} documents · {res.diagnostics.candidates} candidates · reranked: {String(res.diagnostics.reranked)} · {res.diagnostics.ms.embed + res.diagnostics.ms.retrieve + res.diagnostics.ms.rerank} ms</div>
            {res.documents.map((d: any) => (
              <div key={d.doc_id} className="glass rounded-2xl p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  {d.doc_type === "statute"
                    ? <span className="font-display text-2xl">{d.title}</span>
                    : <Link to={`/app/documents/${d.doc_id}`} className="font-display text-2xl hover:text-gold-soft">{d.title}</Link>}
                  <span className="chip chip-gold">{d.repo === "public" ? "Public" : "Case file"}{d.doc_type ? ` · ${DOC_TYPE_LABEL[d.doc_type] ?? d.doc_type}` : ""}</span>
                </div>
                <div className="text-xs text-dim">{[d.court, d.decision_date ?? d.year, d.case_number].filter(Boolean).join(" · ")}
                  {d.source_url && <a href={d.source_url} target="_blank" rel="noreferrer" className="ml-2 text-gold hover:underline">Original source ↗</a>}</div>
                <ul className="mt-3 space-y-2">
                  {d.passages.slice(0, 3).map((p: any) => (
                    <li key={p.chunk_id} className="border-l-2 border-gold/40 pl-3 text-sm text-mist">
                      <span className="mr-2 font-mono text-xs text-gold">{d.doc_type === "statute" ? p.section : pages(p.page_start, p.page_end)}</span>{p.text.slice(0, 420)}{p.text.length > 420 ? "…" : ""}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function RecommendTab() {
  const [facts, setFacts] = useState("");
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  async function run() {
    setBusy(true); setErr(null);
    try { setRes(await api("/research/recommend-sections", { json: { facts, scope: { includePublic: true, includePrivate: true } } })); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  }
  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_1.2fr]">
      <Panel eyebrow="Facts" title={<span className="flex items-center gap-2"><Lightbulb className="h-4 w-4" /> Describe the facts</span>}>
        <textarea className="field min-h-56" value={facts} onChange={(e) => setFacts(e.target.value)} placeholder="Neutral statement of facts, e.g. the accused demanded additional dowry and subjected the deceased to cruelty; she died within five years of marriage…" />
        <button className="btn btn-gold mt-3" disabled={busy || facts.trim().length < 20} onClick={run}>{busy ? <Spinner /> : "Recommend provisions"}</button>
        <p className="mt-3 text-xs text-dim">Recommendations come from provisions actually invoked in the most similar retrieved documents, weighted by rank. The model doesn't guess them, and each one links to its evidence.</p>
        <div className="mt-3"><ErrorNote error={err} /></div>
      </Panel>
      <Panel eyebrow="Evidence-based" title="Candidate provisions">
        {!res ? <Empty title="No recommendations yet" /> : res.recommendations.length === 0 ? <Empty title="No provisions found in similar documents">Add more judgments to the repository.</Empty> : (
          <ul className="space-y-3">
            {res.recommendations.map((r: any) => (
              <li key={r.provision} className="rounded-xl border hairline p-3">
                <div className="flex items-center justify-between"><span className="font-mono text-gold-soft">{r.provision}</span><span className="text-xs text-dim">score {r.score}</span></div>
                <div className="text-xs text-dim">{r.statute_name}</div>
                {r.bridge?.[0] && <div className="mt-1 text-xs text-mist">↔ {r.bridge[0].direction === "old→new" ? r.bridge[0].new ?? "no equivalent" : r.bridge[0].old} · {r.bridge[0].subject}</div>}
                <div className="mt-2 flex flex-wrap gap-1.5">{r.evidence.map((e: any, i: number) => <Link key={i} to={`/app/documents/${e.doc_id}`} className="chip hover:border-gold/40">{e.title?.slice(0, 30)} · p.{e.page}</Link>)}</div>
              </li>
            ))}
            <li className="text-xs text-caution">{res.disclaimer}</li>
          </ul>
        )}
      </Panel>
    </div>
  );
}

function BridgeTab() {
  const [ref, setRef] = useState("");
  const [res, setRes] = useState<any>(null);
  const [all, setAll] = useState<any>(null);
  useEffect(() => { api("/research/bridge", { json: {} }).then(setAll); }, []);
  async function look(e: React.FormEvent) { e.preventDefault(); setRes(await api("/research/bridge", { json: { ref } })); }
  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_1.4fr]">
      <Panel eyebrow="Lookup" title={<span className="flex items-center gap-2"><ArrowRightLeft className="h-4 w-4" /> Find the corresponding provision</span>}>
        <form onSubmit={look} className="flex gap-2"><input className="field" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="IPC 302 · CrPC 438 · BNS 103" /><button className="btn btn-gold">Look up</button></form>
        {res && (res.results.length === 0 ? <p className="mt-4 text-sm text-mist">No mapping in the table for “{res.query}”.</p> : (
          <ul className="mt-4 space-y-2">{res.results.map((r: any, i: number) => (
            <li key={i} className="rounded-xl border hairline p-3"><div className="font-mono text-gold-soft">{r.old ?? "no legacy equivalent"} → {r.new ?? "no equivalent"} {r.relation && <span className="chip ml-1 !py-0 font-sans text-[0.65rem] capitalize">{String(r.relation).replace(/_/g, " ")}</span>}</div><div className="text-sm text-mist">{r.subject}</div>{r.note && <div className="text-xs text-dim">{r.note}</div>}
              {r.source_check && <div className="mt-1 text-xs text-verdict">Cross-checked: <a className="underline" href={r.source_check.url} target="_blank" rel="noreferrer">{r.source_check.name}</a></div>}
              {!r.verified && <div className="mt-1 text-xs text-caution">Not yet verified by an administrator against the Gazette.</div>}</li>
          ))}</ul>
        ))}
        {all && <p className="mt-4 text-xs leading-relaxed text-dim">{all.meta?.status} {all.meta?.note}</p>}
      </Panel>
      <Panel eyebrow="Correspondence table" title={`${all?.mappings?.length ?? 0} mappings`} bodyClass="p-0">
        <div className="scroll-thin max-h-[560px] overflow-auto">
          <table className="w-full text-sm"><thead className="sticky top-0 bg-graphite"><tr className="text-left text-xs text-dim"><th className="px-5 py-2">Old</th><th className="py-2">New</th><th className="py-2 pr-5">Subject</th></tr></thead>
            <tbody className="divide-y divide-white/5">{all?.mappings?.map((m: any, i: number) => (
              <tr key={i}><td className="px-5 py-2 font-mono text-xs">{m.old ?? "— (new)"}</td><td className="py-2 font-mono text-xs text-gold-soft">{m.new ?? "— (removed)"}</td><td className="py-2 pr-5 text-xs text-mist">{m.relation && m.relation !== "corresponding" && <span className="chip mr-1 !py-0 text-[0.62rem] capitalize">{String(m.relation).replace(/_/g, " ")}</span>}{m.subject}{m.verified ? <span className="ml-1 text-verdict" title="Admin-verified">✓✓</span> : m.source_check ? <span className="ml-1 text-verdict" title={`Cross-checked: ${m.source_check.name}`}>✓</span> : null}</td></tr>
            ))}</tbody></table>
        </div>
      </Panel>
    </div>
  );
}

function GraphTab() {
  const [g, setG] = useState<any>(null);
  const [sel, setSel] = useState<GNode | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [shared, setShared] = useState(true);
  useEffect(() => { setG(null); setSel(null); api(`/research/graph?limit=80&shared=${shared}`).then(setG).catch(setErr); }, [shared]);
  const neighbours = sel && g ? g.links.filter((l: any) => l.source === sel.id || l.target === sel.id).map((l: any) => g.nodes.find((n: any) => n.id === (l.source === sel.id ? l.target : l.source))).filter(Boolean) : [];
  const pick = (id: string) => setSel(g.nodes.find((n: any) => n.id === id) ?? null);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-sm text-mist">Use it to find which judgments and case files rely on the same provision, and which precedents are cited by more than one judgment (likely leading authorities). Everything is extracted from the documents themselves.</p>
        <label className="flex items-center gap-2 text-sm text-mist">
          <input type="checkbox" className="accent-[#d4b77c]" checked={shared} onChange={(e) => setShared(e.target.checked)} />
          Only show links shared by 2+ documents{g && shared && g.hidden > 0 ? ` (${g.hidden} single-use items hidden)` : ""}
        </label>
      </div>
      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <Panel eyebrow="Interactive" title={<span className="flex items-center gap-2"><Network className="h-4 w-4" /> Provisions, precedents & documents</span>} bodyClass="p-0"
          actions={<div className="hidden gap-3 text-xs text-mist sm:flex">{[["#f3eee3", "Document"], ["#d4b77c", "Provision"], ["#8fb8a8", "Precedent"], ["#b79ad6", "Court"]].map(([c, l]) => <span key={l} className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: c }} />{l}</span>)}</div>}>
          <ErrorNote error={err} />
          {!g ? <div className="grid h-[520px] place-items-center"><Spinner /></div> : g.documents < 2 ? <Empty icon={<Network className="h-6 w-6" />} title="Add more documents">The graph needs at least two processed documents to show shared provisions and precedents.</Empty>
            : <Suspense fallback={<div className="h-[520px]" />}><Graph3D nodes={g.nodes} links={g.links} onSelect={setSel} selected={sel} /></Suspense>}
        </Panel>
        <div className="space-y-6">
          <Panel eyebrow="Selection" title={sel ? sel.label : "Click a node"}>
            {!sel ? <p className="text-sm text-mist">Drag to orbit, scroll to zoom. Click any node, or an item below, to see what it connects to.</p> : (
              <div className="space-y-3 text-sm">
                <span className="chip chip-gold capitalize">{sel.type === "statute" ? "provision" : sel.type}</span>
                {sel.type === "document" && <Link className="block text-gold hover:underline" to={`/app/documents/${sel.id.slice(2)}`}>Open document →</Link>}
                <div className="eyebrow mt-3">Connected ({neighbours.length})</div>
                <ul className="scroll-thin max-h-64 space-y-1 overflow-auto">{neighbours.slice(0, 60).map((n: any) => <li key={n.id}>
                  {n.type === "document" ? <Link className="text-ivory hover:text-gold-soft" to={`/app/documents/${n.id.slice(2)}`}>{n.label}</Link>
                    : <button className="text-left text-mist hover:text-ivory" onClick={() => setSel(n)}>{n.label}</button>}</li>)}</ul>
              </div>
            )}
          </Panel>
          {g?.top?.length > 0 && (
            <Panel eyebrow="Shared across documents" title="Most connected" bodyClass="p-0">
              <ul className="scroll-thin max-h-80 divide-y divide-white/5 overflow-auto">{g.top.map((t: any) => (
                <li key={t.id}><button onClick={() => pick(t.id)} className="w-full px-5 py-2.5 text-left hover:bg-white/[0.03]">
                  <div className="flex items-center justify-between gap-2 text-sm"><span className={t.type === "statute" ? "font-mono text-gold-soft" : "text-[#8fb8a8]"}>{t.label}</span><span className="text-xs text-dim">{t.documents.length} docs</span></div>
                  <div className="mt-0.5 truncate text-[0.7rem] text-dim">{t.documents.map((d: any) => d.title).join(" · ")}</div>
                </button></li>
              ))}</ul>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

function AnalyticsTab() {
  const [a, setA] = useState<any>(null);
  useEffect(() => { api("/research/analytics").then(setA); }, []);
  if (!a) return <Spinner />;
  const bar = (rows: any[], label: (id: string) => string = (x) => x?.replace(/_/g, " ") ?? "unknown") => {
    const max = Math.max(1, ...rows.map((r) => r.n));
    return rows.length === 0 ? <p className="text-sm text-mist">No data yet.</p> : (
      <ul className="space-y-2">{rows.sort((x, y) => y.n - x.n).map((r) => (
        <li key={String(r._id)} className="flex items-center gap-3 text-sm"><span className="w-36 shrink-0 truncate capitalize text-mist">{label(r._id)}</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-white/5"><div className="h-full rounded-full bg-gradient-to-r from-gold-deep to-gold" style={{ width: `${(r.n / max) * 100}%` }} /></div><span className="w-8 text-right font-mono text-xs">{r.n}</span></li>
      ))}</ul>
    );
  };
  return (
    <div className="space-y-4">
      {a.note && <p className="text-sm text-caution">{a.note}</p>}
      <div className="grid gap-6 lg:grid-cols-2 xl:grid-cols-3">
        <Panel eyebrow="Your cases" title={<span className="flex items-center gap-2"><BarChart3 className="h-4 w-4" /> Outcomes</span>}>{bar(a.byOutcome)}</Panel>
        <Panel eyebrow="Your cases" title="Stage">{bar(a.byStage)}</Panel>
        <Panel eyebrow="Your cases" title="Type">{bar(a.byType)}</Panel>
        <Panel eyebrow="Public repository" title="Most applied provisions">{bar(a.topStatutesPublic, (x) => x)}</Panel>
        <Panel eyebrow="Your files" title="Document types">{bar(a.docTypes, (x) => DOC_TYPE_LABEL[x] ?? x ?? "unclassified")}</Panel>
        <Panel eyebrow="Your files" title="Extracted entities">{bar(a.entityLabels, (x) => x)}</Panel>
      </div>
      {a.bySectionOutcome.length > 0 && (
        <Panel eyebrow="Your cases" title="Outcome by section">
          <div className="flex flex-wrap gap-2">{a.bySectionOutcome.map((r: any, i: number) => <span key={i} className="chip"><span className="font-mono text-gold-soft">{r._id.s}</span> {r._id.o.replace("_", " ")} × {r.n}</span>)}</div>
        </Panel>
      )}
    </div>
  );
}
