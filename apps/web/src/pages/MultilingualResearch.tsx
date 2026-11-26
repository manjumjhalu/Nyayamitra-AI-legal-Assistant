import { ExternalLink, Globe2, Languages, Network, Search } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, Panel, Spinner, Tabs } from "../components/ui";
import type { GLink, GNode } from "../three/Graph3D";
import { api } from "../lib/api";
import { cx } from "../lib/format";
import { useDocuments } from "../lib/modules";

const Graph3D = lazy(() => import("../three/Graph3D"));
const LANG: Record<string, string> = { en: "English", kn: "Kannada", hi: "Hindi", user: "edited by you" };

/** Multilingual legal research (English / ಕನ್ನಡ / हिन्दी) and regional-language summaries. */
export function MultilingualResearch() {
  const [q, setQ] = useState("");
  const [english, setEnglish] = useState<string | null>(null);
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [tab, setTab] = useState<"search" | "summary">("search");
  async function search(useEdited = false) {
    setBusy(true); setErr(null);
    try { const r = await api("/research/multilingual-search", { json: { query: q, ...(useEdited && english ? { english } : {}), useCitationSignal: true } }); setRes(r); setEnglish(r.translation.english); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-6">
      <div>
        <div className="eyebrow">English · ಕನ್ನಡ · हिन्दी</div>
        <h1 className="mt-1 font-display text-4xl sm:text-5xl">Multilingual research</h1>
        <p className="mt-1 max-w-3xl text-sm text-mist">Ask in Kannada or Hindi. The legal retrieval model works in English, so your query is translated and the translation is shown for you to check or correct — it is never applied silently, and section numbers must survive translation unchanged. Source passages stay in their original language.</p>
      </div>
      <Tabs value={tab} onChange={setTab as any} tabs={[{ id: "search", label: "Search" }, { id: "summary", label: "Regional-language summary" }] as any} />
      <ErrorNote error={err} />
      {tab === "search" ? (
        <>
          <Panel>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); search(false); }}>
              <input className="field" placeholder="e.g. ನಿರೀಕ್ಷಣಾ ಜಾಮೀನು ಸೆಕ್ಷನ್ 438  /  अग्रिम जमानत धारा 438  /  anticipatory bail Section 438" value={q} onChange={(e) => setQ(e.target.value)} />
              <button className="btn btn-gold shrink-0" disabled={q.trim().length < 2 || busy}>{busy ? <Spinner /> : <Search className="h-4 w-4" />} Search</button>
            </form>
            {res && (
              <div className="mt-4 rounded-xl border hairline p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2 text-xs"><Languages className="h-4 w-4 text-gold" /><span className="chip">detected: {LANG[res.translation.language] ?? res.translation.language}</span>{res.translation.basis && <span className="text-dim">{res.translation.basis}</span>}</div>
                {res.translation.translated || res.translation.editedByUser ? (
                  <div className="mt-2 flex gap-2"><input className="field" value={english ?? ""} onChange={(e) => setEnglish(e.target.value)} aria-label="English query used for retrieval" />
                    <button className="btn btn-ghost shrink-0" disabled={busy} onClick={() => search(true)}>Re-run with this English</button></div>
                ) : <p className="mt-1 text-xs text-mist">English query — no translation needed.</p>}
                {res.translation.legal_terms?.length > 0 && <p className="mt-1 text-xs text-mist">Legal terms: {res.translation.legal_terms.map((t: any) => `${t.source} → ${t.english}`).join(" · ")}</p>}
                {res.translation.warnings?.map((w: string, i: number) => <p key={i} className="mt-1 text-xs text-caution">{w}</p>)}
              </div>
            )}
          </Panel>
          {res && (
            <Panel eyebrow={`${res.documents?.length ?? 0} judgments`} title="Results">
              <p className="mb-3 text-xs text-dim">{res.ranking}</p>
              {!res.documents?.length ? <p className="text-sm text-mist">No matching judgment in the repository.</p> : (
                <ul className="space-y-3">{res.documents.map((d: any) => (
                  <li key={d.doc_id} className="rounded-xl border hairline p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2"><Link to={`/app/documents/${d.doc_id}`} className="text-ivory hover:text-gold-soft">{d.title}</Link>
                      <span className="flex items-center gap-2 text-xs">{d.citedByInCorpus > 0 && <span className="chip">cited by {d.citedByInCorpus} in corpus</span>}{d.source_url && <a className="text-gold-soft hover:underline" href={d.source_url} target="_blank" rel="noreferrer">source <ExternalLink className="inline h-3 w-3" /></a>}</span></div>
                    <div className="text-xs text-mist">{[d.court, d.decision_date ?? d.year, d.case_number].filter(Boolean).join(" · ")}</div>
                    {d.passages?.slice(0, 1).map((p: any, i: number) => <blockquote key={i} className="mt-1 border-l-2 border-gold/30 pl-2 text-xs text-mist"><b className="text-gold-soft">p.{p.page_start}</b> {p.text.slice(0, 380)}…</blockquote>)}
                  </li>))}</ul>
              )}
            </Panel>
          )}
        </>
      ) : <SummaryTab />}
    </div>
  );
}

function SummaryTab() {
  const { docs } = useDocuments({ includePublic: true });
  const [docId, setDocId] = useState("");
  const [lang, setLang] = useState<"kn" | "hi" | "en">("kn");
  const [out, setOut] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <Panel eyebrow="Summary in a regional language with English alongside" title="Summarise a document">
      <div className="flex flex-wrap gap-2">
        <select className="field max-w-md" value={docId} onChange={(e) => setDocId(e.target.value)} aria-label="Document"><option value="">Choose a processed document…</option>{docs.filter((d) => !d.locked).map((d) => <option key={d.id} value={d.id}>{d.repo === "public" ? "[Public] " : ""}{d.title}</option>)}</select>
        <select className="field !w-auto" value={lang} onChange={(e) => setLang(e.target.value as any)} aria-label="Language"><option value="kn">ಕನ್ನಡ Kannada</option><option value="hi">हिन्दी Hindi</option><option value="en">English</option></select>
        <button className="btn btn-gold" disabled={!docId || busy} onClick={async () => { setBusy(true); setErr(null); try { setOut(await api("/research/multilingual-summary", { json: { documentId: docId, language: lang } })); } catch (e) { setErr(e); } finally { setBusy(false); } }}>{busy ? <Spinner /> : <Globe2 className="h-4 w-4" />} Summarise</button>
      </div>
      <ErrorNote error={err} />
      {out && (
        <div className="mt-4 grid gap-4 md:grid-cols-2 text-sm">
          <div><div className="eyebrow mb-1">{LANG[out.language]}</div><p className="whitespace-pre-wrap text-ivory">{out.summary ?? "—"}</p></div>
          <div><div className="eyebrow mb-1">English</div><p className="whitespace-pre-wrap text-mist">{out.english}</p></div>
          <div className="md:col-span-2 space-y-1 text-xs text-dim">
            <p>Pages cited: {(out.pages_cited ?? []).join(", ") || "—"} · coverage: {out.coverage} · model: {out.llm?.model}</p>
            {out.warnings?.map((w: string, i: number) => <p key={i} className="text-caution">{w}</p>)}
            <p>{out.note} Original document language: {out.document?.language ?? "unknown"}.</p>
          </div>
        </div>
      )}
    </Panel>
  );
}

/** Corpus-level citation graph over the approved public judgments. */
export function CorpusCitationGraph() {
  const [g, setG] = useState<any>(null);
  const [sel, setSel] = useState<GNode | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { api("/research/citation-graph").then(setG).catch(setErr); }, []);
  const view = useMemo(() => g ? { nodes: g.nodes.map((n: any) => ({ id: n.id, type: "precedent", label: n.title, weight: 1 + n.citedByInCorpus } as GNode)), links: g.edges.map((e: any) => ({ source: e.source, target: e.target, kind: e.treatment } as GLink)) } : { nodes: [], links: [] }, [g]);
  const info = sel && g ? g.nodes.find((n: any) => n.id === sel.id) : null;
  const rel = sel && g ? g.edges.filter((e: any) => e.source === sel.id || e.target === sel.id) : [];
  const title = (id: string) => g?.nodes.find((n: any) => n.id === id)?.title ?? id;
  return (
    <div className="space-y-6">
      <div><div className="eyebrow">Precedent relationships</div><h1 className="mt-1 font-display text-4xl sm:text-5xl">Citation graph</h1>
        <p className="mt-1 max-w-3xl text-sm text-mist">Links between the approved public judgments, resolved from citations found in their text. Treatment (followed, distinguished, overruled …) is shown only where the citing sentence states it. The number of times a judgment is cited inside the corpus is also used as a small ranking signal in multilingual search.</p></div>
      <ErrorNote error={err} />
      {!g ? <Spinner /> : (
        <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
          <Panel bodyClass="p-0">{view.nodes.length > 1 ? <Suspense fallback={<div className="h-[520px]" />}><Graph3D nodes={view.nodes} links={view.links} height={520} onSelect={setSel} selected={sel} /></Suspense> : <p className="p-5 text-sm text-mist">Not enough judgments in the repository.</p>}</Panel>
          <Panel eyebrow={`${g.nodes.length} judgments · ${g.edges.length} citation links`} title={info?.title ?? "Select a judgment"}>
            {!info ? <ul className="space-y-1 text-sm">{[...g.nodes].sort((a: any, b: any) => b.citedByInCorpus - a.citedByInCorpus).map((n: any) => <li key={n.id} className="flex justify-between gap-2"><span className="truncate text-ivory">{n.title}</span><span className="shrink-0 text-xs text-dim">cited {n.citedByInCorpus}×</span></li>)}</ul> : (
              <div className="space-y-2 text-sm">
                <p className="text-xs text-mist">{info.court} (level {info.courtLevel ?? "?"}) · {String(info.date ?? "").slice(0, 10)} {info.citation ? `· ${info.citation}` : ""}</p>
                {info.url && <a className="text-gold-soft hover:underline" href={info.url} target="_blank" rel="noreferrer">Original judgment <ExternalLink className="inline h-3 w-3" /></a>}
                {!rel.length ? <p className="text-mist">No citation links to or from other judgments in the corpus.</p> : <ul className="space-y-2">{rel.map((e: any, i: number) => (
                  <li key={i} className="rounded-lg border hairline p-2 text-xs"><span className="text-ivory">{title(e.source)}</span> <b className="text-gold">cites</b> <span className="text-ivory">{title(e.target)}</span>
                    <div className="mt-1 flex flex-wrap gap-1"><span className={cx("chip capitalize", e.treatment === "unknown" && "text-dim")}>{e.treatment}</span><span className="chip text-dim">matched by {e.matchedBy}</span></div>
                    <div className="mt-1 text-dim">{e.treatmentBasis}</div>{e.sentence && <blockquote className="mt-1 border-l-2 border-gold/30 pl-2 text-mist">{e.sentence}</blockquote>}</li>))}</ul>}
              </div>
            )}
          </Panel>
        </div>
      )}
      <p className="text-xs text-dim"><Network className="mr-1 inline h-3.5 w-3.5" />{g?.note}</p>
    </div>
  );
}
