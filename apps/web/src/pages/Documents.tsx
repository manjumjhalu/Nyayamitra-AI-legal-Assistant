import { motion } from "framer-motion";
import { AlertTriangle, ArrowRightLeft, CalendarRange, Check, FileText, Fingerprint, Languages, MessagesSquare, RefreshCw, ScanText, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import PdfViewer from "../components/PdfViewer";
import { Disclaimer, Empty, ErrorNote, Panel, Spinner, StatusPill, Tabs } from "../components/ui";
import UploadDropzone from "../components/UploadDropzone";
import { api } from "../lib/api";
import { DOC_TYPE_LABEL, ENTITY_LABEL, cx, fmtBytes, fmtDateTime } from "../lib/format";

const STAGES = [
  ["validate", "Validate"], ["extract", "Extract"], ["ocr", "OCR"], ["language", "Language"], ["ner", "Legal NER"], ["pii", "PII mask"],
  ["legal_refs", "Sections"], ["chunk", "Chunk"], ["embed", "Embed"], ["classify", "Classify"], ["index", "Index"],
] as const;

export function DocumentList() {
  const [docs, setDocs] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const nav = useNavigate();
  const load = () => api("/documents?limit=100").then((r) => setDocs(r.documents)).catch(setErr);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="space-y-6">
      <div><div className="eyebrow">Document intelligence</div><h1 className="mt-1 font-display text-4xl">Process a legal document</h1>
        <p className="mt-1 max-w-2xl text-sm text-mist">Upload an FIR, charge sheet, judgment, petition or notice. NyāyaMitra extracts text (with OCR for scans), masks personal identifiers, tags legal entities, identifies provisions and indexes it for cited Q&amp;A.</p></div>
      <div className="grid gap-6 xl:grid-cols-[1fr_1.3fr]">
        <Panel eyebrow="Upload" title="New document"><UploadDropzone onUploaded={(d) => nav(`/app/documents/${d.id}`)} /></Panel>
        <Panel eyebrow="Repository" title="Your documents" bodyClass="p-0">
          <ErrorNote error={err} />
          {!docs ? <div className="p-5"><Spinner /></div> : docs.length === 0 ? <Empty icon={<FileText className="h-6 w-6" />} title="Nothing uploaded yet" /> : (
            <ul className="scroll-thin max-h-[560px] divide-y divide-white/5 overflow-auto">
              {docs.map((d) => (
                <li key={d.id}><Link to={`/app/documents/${d.id}`} className="flex items-center gap-4 px-5 py-3.5 hover:bg-white/[0.02]">
                  <FileText className="h-4 w-4 text-gold/70" />
                  <div className="min-w-0 flex-1"><div className="truncate text-sm">{d.title}</div>
                    <div className="text-xs text-dim">{DOC_TYPE_LABEL[d.docType] ?? "—"} · {d.pageCount ?? "?"} pp · {d.ocrPages ? `${d.ocrPages} OCR · ` : ""}{fmtBytes(d.sizeBytes)} · {fmtDateTime(d.createdAt)}</div></div>
                  <StatusPill status={d.status} />
                </Link></li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

function Pipeline({ logs, status }: { logs: any[]; status: string }) {
  const byStage = new Map(logs.map((l) => [l.stage, l]));
  const currentIdx = status === "processed" ? STAGES.length : Math.max(0, ...STAGES.map(([s], i) => (byStage.has(s) ? i + 1 : 0)));
  return (
    <div className="scroll-thin overflow-x-auto pb-2">
      <ol className="flex min-w-[860px] items-start">
        {STAGES.map(([id, label], i) => {
          const log = byStage.get(id);
          const done = log && log.status !== "error";
          const active = !log && i === currentIdx && (status === "processing" || status === "queued");
          const failed = log?.status === "error" || (status === "failed" && i === currentIdx);
          const degraded = log?.status === "degraded";
          return (
            <li key={id} className="relative flex flex-1 flex-col items-center text-center">
              {i > 0 && <div className={cx("absolute right-1/2 top-4 h-px w-full", done ? "bg-gold/70" : "bg-white/10")} />}
              <motion.div initial={false} animate={{ scale: active ? [1, 1.12, 1] : 1 }} transition={{ repeat: active ? Infinity : 0, duration: 1.4 }}
                className={cx("relative z-10 grid h-8 w-8 place-items-center rounded-full border text-[0.7rem]",
                  failed ? "border-alarm bg-alarm/20 text-alarm" : degraded ? "border-caution bg-caution/15 text-caution" : done ? "border-gold bg-gold/20 text-gold" : active ? "border-gold/70 text-gold shimmer" : "border-white/15 text-dim")}>
                {failed ? <AlertTriangle className="h-3.5 w-3.5" /> : done ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </motion.div>
              <div className={cx("mt-2 text-[0.72rem] font-semibold", done ? "text-ivory" : "text-dim")}>{label}</div>
              {log && <div className="mt-0.5 px-1 text-[0.62rem] leading-tight text-dim" title={log.detail}>{log.ms ? `${log.ms} ms · ` : ""}{String(log.detail).slice(0, 38)}</div>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function DocumentDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [tab, setTab] = useState<"overview" | "entities" | "sections" | "text" | "analysis" | "timeline" | "similar">("overview");
  const [pageTexts, setPageTexts] = useState<any[] | null>(null);
  const [analysis, setAnalysis] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<any[] | null>(null);
  const [similar, setSimilar] = useState<any[] | null>(null);
  const [actionErr, setActionErr] = useState<unknown>(null);
  const [qs] = useSearchParams();
  const [viewPage, setViewPage] = useState<number | undefined>(() => Number(qs.get("page")) || undefined);

  const load = () => api(`/documents/${id}`).then((r) => { setData(r); setAnalysis(r.document.analyses ?? {}); if (r.document.timeline?.length) setTimeline(r.document.timeline); }).catch(setErr);
  useEffect(() => { load(); }, [id]);
  const status = data?.document.status;
  useEffect(() => {
    if (!status || status === "processed" || status === "failed") return;
    const t = setInterval(load, 1500);
    return () => clearInterval(t);
  }, [status]);
  useEffect(() => {
    if (tab === "text" && !pageTexts && status === "processed") api(`/documents/${id}/text`).then((r) => setPageTexts(r.pageTexts)).catch(setActionErr);
  }, [tab, status]);

  async function run(kind: string) {
    setBusy(kind); setActionErr(null);
    try { const r = await api(`/documents/${id}/analyze`, { json: { kind } }); setAnalysis((a) => ({ ...a, [kind]: r })); setTab("analysis"); }
    catch (e) { setActionErr(e); } finally { setBusy(null); }
  }
  async function runTimeline() {
    setBusy("timeline"); setActionErr(null);
    try { const r = await api(`/documents/${id}/timeline`, { method: "POST" }); setTimeline(r.events); setTab("timeline"); }
    catch (e) { setActionErr(e); } finally { setBusy(null); }
  }
  async function runSimilar() {
    setBusy("similar"); setActionErr(null);
    try { const r = await api(`/documents/${id}/similar`, { json: { includePublic: true, includePrivate: true } }); setSimilar(r.similar); setTab("similar"); }
    catch (e) { setActionErr(e); } finally { setBusy(null); }
  }
  async function chat() {
    const r = await api("/chat/conversations", { json: { mode: "document", documentIds: [id], includePublic: false } });
    nav(`/app/workspace/${r.conversation._id}`);
  }
  async function del() {
    if (!confirm("Delete this document? The encrypted original and its search index entries will be removed.")) return;
    await api(`/documents/${id}`, { method: "DELETE" });
    nav("/app/documents");
  }

  const doc = data?.document;
  const groupedEntities = useMemo(() => {
    const g: Record<string, any[]> = {};
    for (const e of data?.entities ?? []) (g[e.label] ??= []).push(e);
    return g;
  }, [data]);

  if (err) return <ErrorNote error={err} />;
  if (!doc) return <Spinner />;
  const preferredKind = doc.docType === "fir" ? "fir" : doc.docType === "charge_sheet" ? "charge_sheet" : doc.docType === "judgment" ? "judgment" : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <Link to={doc.caseId ? `/app/cases/${doc.caseId}` : "/app/documents"} className="eyebrow hover:underline">← {doc.caseId ? "Case" : "Documents"}</Link>
          <h1 className="mt-1 truncate font-display text-4xl">{doc.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <StatusPill status={doc.status} />
            {doc.docType && <span className="chip chip-gold">{DOC_TYPE_LABEL[doc.docType]} · {Math.round((doc.classification?.confidence ?? 0) * 100)}%</span>}
            <span className="chip">{doc.repo === "private" ? "Private case file" : `Public · ${doc.approval}`}</span>
            {doc.pageCount && <span className="chip">{doc.pageCount} pages</span>}
            {doc.ocrPages > 0 && <span className="chip"><ScanText className="h-3 w-3" />{doc.ocrPages} OCR</span>}
            {doc.language && <span className="chip"><Languages className="h-3 w-3" />{doc.language}</span>}
            {doc.version > 1 && <span className="chip">v{doc.version}</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-ghost" onClick={del}><Trash2 className="h-4 w-4" /></button>
          {doc.status === "failed" && <button className="btn btn-ghost" onClick={() => api(`/documents/${id}/reprocess`, { method: "POST" }).then(load)}><RefreshCw className="h-4 w-4" /> Retry</button>}
          <button className="btn btn-gold" disabled={doc.status !== "processed"} onClick={chat}><MessagesSquare className="h-4 w-4" /> Chat with document</button>
        </div>
      </div>

      <Panel eyebrow="Processing pipeline" title={doc.status === "processed" ? "Completed" : doc.status === "failed" ? "Processing failed" : "Processing…"}
        actions={doc.nerEngine && <span className={cx("chip", doc.nerEngine.startsWith("rules") ? "!text-caution" : "chip-gold")}>NER: {doc.nerEngine}</span>}>
        <Pipeline logs={doc.processingLogs ?? []} status={doc.status} />
        {doc.processingError && <div className="mt-3"><ErrorNote error={new Error(doc.processingError)} /></div>}
      </Panel>

      {doc.status === "processed" && (
        <div className="grid gap-6 2xl:grid-cols-[1.25fr_1fr]">
          <div className="glass min-h-[540px] overflow-hidden rounded-2xl 2xl:order-2 2xl:h-[calc(100vh-14rem)]">
            <PdfViewer docId={id!} mime={doc.mimeType} page={viewPage} />
          </div>
          <div className="glass rounded-2xl 2xl:order-1">
            <div className="flex flex-wrap gap-2 border-b hairline p-4">
              <button className="btn btn-ghost" disabled={!!busy} onClick={() => run("summary")}>{busy === "summary" ? <Spinner /> : <Sparkles className="h-4 w-4" />} Summarise</button>
              {preferredKind && <button className="btn btn-ghost" disabled={!!busy} onClick={() => run(preferredKind)}>{busy === preferredKind ? <Spinner /> : <ScanText className="h-4 w-4" />} {DOC_TYPE_LABEL[preferredKind]} analysis</button>}
              <button className="btn btn-ghost" disabled={!!busy} onClick={runTimeline}>{busy === "timeline" ? <Spinner /> : <CalendarRange className="h-4 w-4" />} Timeline</button>
              <button className="btn btn-ghost" disabled={!!busy} onClick={runSimilar}>{busy === "similar" ? <Spinner /> : <ArrowRightLeft className="h-4 w-4" />} Similar cases</button>
            </div>
            {busy && busy !== "timeline" && <div className="px-4 pt-3 text-xs text-mist">Running Llama 3.1 locally. This can take 30–90 s on a laptop GPU…</div>}
            <div className="px-4 pt-3"><ErrorNote error={actionErr} /></div>
            <div className="px-2">
              <Tabs value={tab} onChange={setTab} tabs={[
                { id: "overview", label: "Overview" }, { id: "entities", label: "Entities", count: data.entities.length },
                { id: "sections", label: "Provisions", count: doc.sections?.length ?? 0 }, { id: "analysis", label: "AI analysis", count: Object.keys(analysis).length },
                { id: "timeline", label: "Timeline" }, { id: "similar", label: "Similar" }, { id: "text", label: "Extracted text" },
              ]} />
            </div>
            <div className="scroll-thin max-h-[calc(100vh-22rem)] min-h-[380px] overflow-auto p-5">
              {tab === "overview" && <Overview doc={doc} citations={data.citations} />}
              {tab === "entities" && <Entities grouped={groupedEntities} />}
              {tab === "sections" && <Sections sections={doc.sections ?? []} />}
              {tab === "analysis" && <AnalysisView analysis={analysis} onPage={setViewPage} />}
              {tab === "timeline" && (timeline ? <Timeline events={timeline} onPage={setViewPage} /> : <Empty icon={<CalendarRange className="h-6 w-6" />} title="No timeline yet">Click “Timeline” to extract dated events from the document.</Empty>)}
              {tab === "similar" && (similar ? <Similar items={similar} /> : <Empty icon={<ArrowRightLeft className="h-6 w-6" />} title="Find similar cases">Compares this document's InLegal-SBERT embedding with approved public judgments and your organisation's files.</Empty>)}
              {tab === "text" && (!pageTexts ? <Spinner /> : pageTexts.map((p) => (
                <div key={p.page} className="mb-6">
                  <button onClick={() => setViewPage(p.page)} className="eyebrow mb-2 hover:underline">Page {p.page} · {doc.pages?.[p.page - 1]?.method}</button>
                  <pre className="whitespace-pre-wrap font-sans text-[0.83rem] leading-relaxed text-ivory/85">{p.text}</pre>
                </div>
              )))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Overview({ doc, citations }: { doc: any; citations: any[] }) {
  const pii = doc.pii?.counts ?? {};
  return (
    <div className="space-y-6">
      <div>
        <div className="eyebrow mb-2">Classification</div>
        <div className="space-y-1.5">{(doc.classification?.ranking ?? []).map((r: any) => (
          <div key={r.label} className="flex items-center gap-3 text-sm">
            <span className="w-32 shrink-0 text-mist">{DOC_TYPE_LABEL[r.label]}</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/5"><div className="h-full bg-gold" style={{ width: `${r.score * 100}%` }} /></div>
            <span className="w-10 text-right font-mono text-xs">{Math.round(r.score * 100)}%</span>
          </div>
        ))}</div>
        {doc.classification?.evidence?.length > 0 && <p className="mt-2 text-xs text-dim">Evidence: {doc.classification.evidence.map((e: string) => `“${e}”`).join(", ")}</p>}
      </div>
      <div>
        <div className="eyebrow mb-2 flex items-center gap-2"><Fingerprint className="h-3.5 w-3.5" /> Personal identifiers masked</div>
        {Object.keys(pii).length === 0 ? <p className="text-sm text-mist">No hard identifiers detected.</p> :
          <div className="flex flex-wrap gap-2">{Object.entries(pii).map(([k, v]) => <span key={k} className="chip">{k.replace("_", " ").toLowerCase()} × {String(v)}</span>)}</div>}
        <p className="mt-2 text-xs text-dim">Only masked text is indexed, sent to the language model, or shown in search results.</p>
      </div>
      <div>
        <div className="eyebrow mb-2">Citations found ({citations.length})</div>
        {citations.length === 0 ? <p className="text-sm text-mist">No reporter citations detected.</p> : (
          <ul className="space-y-1.5 text-sm">{citations.map((c) => <li key={c._id} className="flex items-baseline gap-2"><span className="font-mono text-xs text-gold">{c.citation}</span><span className="text-mist">{c.caseName ?? ""}</span></li>)}</ul>
        )}
      </div>
      {doc.caseNumbers?.length > 0 && <div><div className="eyebrow mb-2">Case / FIR numbers</div><div className="flex flex-wrap gap-2">{doc.caseNumbers.map((c: string) => <span key={c} className="chip">{c}</span>)}</div></div>}
    </div>
  );
}

function Entities({ grouped }: { grouped: Record<string, any[]> }) {
  const order = ["COURT", "JUDGE", "PETITIONER", "RESPONDENT", "LAWYER", "WITNESS", "OTHER_PERSON", "STATUTE", "PROVISION", "PRECEDENT", "CASE_NUMBER", "DATE", "ORG", "GPE"];
  const labels = Object.keys(grouped).sort((a, b) => (order.indexOf(a) + 99) % 99 - (order.indexOf(b) + 99) % 99);
  if (!labels.length) return <Empty title="No entities extracted" />;
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      {labels.map((l) => (
        <div key={l}>
          <div className="eyebrow mb-2">{ENTITY_LABEL[l] ?? l}</div>
          <div className="flex flex-wrap gap-1.5">{grouped[l].slice(0, 30).map((e) => <span key={e._id} className="chip" title={`${e.count}×`}>{e.text}{e.count > 1 && <span className="text-dim">×{e.count}</span>}</span>)}</div>
        </div>
      ))}
    </div>
  );
}

function Sections({ sections }: { sections: any[] }) {
  const [bridge, setBridge] = useState<Record<string, any[]>>({});
  useEffect(() => {
    sections.filter((s) => ["IPC", "CrPC", "IEA", "BNS", "BNSS", "BSA"].includes(s.statute)).slice(0, 30).forEach((s) => {
      api("/research/bridge", { json: { ref: `${s.statute} ${s.section}` } }).then((r) => setBridge((b) => ({ ...b, [`${s.statute} ${s.section}`]: r.results })));
    });
  }, [sections]);
  if (!sections.length) return <Empty title="No statutory provisions detected" />;
  return (
    <table className="w-full text-sm">
      <thead><tr className="text-left text-xs text-dim"><th className="pb-2 font-medium">Provision</th><th className="pb-2 font-medium">Mentions</th><th className="pb-2 font-medium">BNS / BNSS / BSA bridge</th></tr></thead>
      <tbody className="divide-y divide-white/5">
        {sections.map((s) => {
          const k = `${s.statute} ${s.section}`;
          return (
            <tr key={k}>
              <td className="py-2.5"><span className="font-mono text-gold-soft">{k}</span><div className="text-xs text-dim">{s.statute_name}</div></td>
              <td className="py-2.5">{s.count}</td>
              <td className="py-2.5 text-xs">{(bridge[k] ?? []).map((b, i) => <div key={i}><span className="text-ivory">{b.direction === "old→new" ? b.new ?? "No equivalent" : b.old}</span> <span className="text-dim">· {b.subject}</span>{!b.verified && <span className="ml-1 text-caution" title="Seed mapping, not yet verified by an administrator">⚠</span>}</div>)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function renderValue(v: any, onPage: (p: number) => void): React.ReactNode {
  if (v == null || v === "") return <span className="text-dim">Not stated</span>;
  if (Array.isArray(v)) return v.length === 0 ? <span className="text-dim">None</span> : <ul className="list-disc space-y-1 pl-5">{v.map((x, i) => <li key={i}>{renderValue(x, onPage)}</li>)}</ul>;
  if (typeof v === "object") {
    const pages = v.pages as number[] | undefined;
    const rest = Object.entries(v).filter(([k]) => k !== "pages" && k !== "verified");
    return (
      <span>
        {rest.map(([k, x], i) => <span key={k}>{i > 0 && " — "}{rest.length > 1 && <span className="text-dim">{k.replace(/_/g, " ")}: </span>}{typeof x === "object" ? renderValue(x, onPage) : String(x ?? "—")}</span>)}
        {pages?.length ? pages.map((p) => <button key={p} onClick={() => onPage(p)} className="ml-1.5 font-mono text-[0.7rem] text-gold hover:underline">p.{p}</button>) : null}
        {v.verified === false && <span className="ml-1.5 text-[0.68rem] text-caution" title="Could not locate this item's wording in the source passages">⚠ unverified</span>}
      </span>
    );
  }
  return String(v);
}

function AnalysisView({ analysis, onPage }: { analysis: Record<string, any>; onPage: (p: number) => void }) {
  const kinds = Object.keys(analysis);
  if (!kinds.length) return <Empty icon={<Sparkles className="h-6 w-6" />} title="No AI analysis yet">Run “Summarise” or the type-specific analysis above.</Empty>;
  return (
    <div className="space-y-8">
      {kinds.map((k) => {
        const a = analysis[k];
        return (
          <div key={k}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="font-display text-2xl capitalize">{k.replace("_", " ")}</h4>
              <span className="text-xs text-dim">{a.grounding ? `${a.grounding.verified}/${a.grounding.items} items verified in source · ` : ""}{a.coverage?.passages_used}/{a.coverage?.passages_total} passages · {a.llm?.model} · {a.llm?.latency_ms ? `${(a.llm.latency_ms / 1000).toFixed(1)} s` : ""}</span>
            </div>
            {!a.parse_ok ? <pre className="mt-2 whitespace-pre-wrap text-sm">{a.data?.raw}</pre> : (
              <dl className="mt-3 space-y-3 text-sm">
                {Object.entries(a.data ?? {}).map(([field, v]) => (
                  <div key={field} className="grid gap-1 sm:grid-cols-[180px_1fr]">
                    <dt className="text-xs uppercase tracking-wide text-dim">{field.replace(/_/g, " ")}</dt>
                    <dd className="leading-relaxed">{renderValue(v, onPage)}</dd>
                  </div>
                ))}
              </dl>
            )}
            <p className="mt-3 text-[0.7rem] text-caution">{a.disclaimer}</p>
          </div>
        );
      })}
      <Disclaimer />
    </div>
  );
}

function Timeline({ events, onPage }: { events: any[]; onPage: (p: number) => void }) {
  if (!events.length) return <Empty title="No dated events found" />;
  return (
    <ol className="relative ml-2 border-l border-gold/30">
      {events.map((e, i) => (
        <li key={i} className="mb-5 ml-5">
          <span className="absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full border border-gold bg-obsidian" />
          <div className="flex items-baseline gap-2"><span className="font-mono text-xs text-gold">{e.date}</span><button onClick={() => onPage(e.page)} className="text-[0.7rem] text-dim hover:text-gold">p.{e.page}</button></div>
          <p className="mt-1 text-sm leading-relaxed text-ivory/90">{e.event}</p>
        </li>
      ))}
    </ol>
  );
}

function Similar({ items }: { items: any[] }) {
  if (!items.length) return <Empty title="No similar documents found">Add approved judgments to the public repository to enable precedent matching.</Empty>;
  return (
    <ul className="space-y-3">
      {items.map((s) => (
        <li key={s.doc_id} className="rounded-xl border hairline p-4">
          <div className="flex items-center justify-between gap-3">
            <Link to={`/app/documents/${s.doc_id}`} className="font-display text-lg hover:text-gold-soft">{s.title}</Link>
            <span className="chip chip-gold">{Math.round(s.similarity * 100)}% similar</span>
          </div>
          <div className="mt-1 text-xs text-dim">{[s.repo === "public" ? "Public repository" : "Your files", DOC_TYPE_LABEL[s.doc_type], s.court, s.year].filter(Boolean).join(" · ")}</div>
          {s.passages?.[0] && <p className="mt-2 line-clamp-3 text-sm text-mist">p.{s.passages[0].page_start}: {s.passages[0].text}</p>}
        </li>
      ))}
    </ul>
  );
}
