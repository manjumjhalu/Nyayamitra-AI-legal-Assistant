import { Bookmark, Columns2, Download, FileText, Highlighter, Lock, MessageSquarePlus, Search, Sparkles, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import DualPdfViewer, { Pane } from "../../components/DualPdfViewer";
import { Empty, ErrorNote, Panel, Spinner, Tabs } from "../../components/ui";
import { api } from "../../lib/api";
import { cx, DOC_TYPE_LABEL, fmtDateTime } from "../../lib/format";
import { AiItem, JudgeCaseSelect, JudgeHeader, useJudgeCases } from "../../lib/judge";
import { download } from "../../lib/modules";

const COLORS = ["gold", "sage", "rose", "violet"] as const;
const SWATCH: Record<string, string> = { gold: "#d4b77c", sage: "#7fb59a", rose: "#d27a6c", violet: "#b79ad6" };
type Side = "annotations" | "search" | "summary" | "info";

export default function DocumentReview() {
  const [params, setParams] = useSearchParams();
  const docId = params.get("doc") ?? "";
  const caseParam = params.get("case") ?? "";
  const startPage = Number(params.get("page")) || 1;
  const { cases, loading } = useJudgeCases();
  const [caseId, setCaseId] = useState(caseParam);
  const [caseDocs, setCaseDocs] = useState<any[]>([]);
  const [doc, setDoc] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [scale, setScale] = useState(1.1);
  const [page, setPage] = useState(startPage);
  const [anns, setAnns] = useState<any[]>([]);
  const [sel, setSel] = useState<{ text: string; page: number } | null>(null);
  const [color, setColor] = useState<(typeof COLORS)[number]>("gold");
  const [note, setNote] = useState("");
  const [side, setSide] = useState<Side>("annotations");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<any>(null);
  const [summary, setSummary] = useState<Record<number, any>>({});
  const [sumBusy, setSumBusy] = useState(false);
  const [compareWith, setCompareWith] = useState("");
  const pane = useRef<any>(null);

  // case of the opened document (when arriving with ?doc=)
  useEffect(() => {
    if (!docId) { setDoc(null); return; }
    setDoc(null); setErr(null); setSummary({}); setHits(null);
    api(`/documents/${docId}`).then((r) => { setDoc(r.document); if (r.document.caseId) setCaseId(String(r.document.caseId)); }).catch(setErr);
    api(`/judge/annotations?documentId=${docId}`).then((r) => setAnns(r.annotations)).catch(() => setAnns([]));
  }, [docId]);
  useEffect(() => { if (caseId) api(`/judge/cases/${caseId}`).then((r) => setCaseDocs(r.documents)).catch(setErr); else setCaseDocs([]); }, [caseId]);

  const reloadAnns = useCallback(() => api(`/judge/annotations?documentId=${docId}`).then((r) => setAnns(r.annotations)), [docId]);
  const highlights = useMemo(() => anns.filter((a) => a.quote).map((a) => ({ page: a.page, quote: a.quote, color: a.color })), [anns]);

  function captureSelection() {
    const s = window.getSelection();
    const text = s?.toString().trim() ?? "";
    if (!s || !text || text.length < 3) return;
    const el = (s.anchorNode instanceof Element ? s.anchorNode : s.anchorNode?.parentElement)?.closest("[data-page]") as HTMLElement | null;
    if (!el) return;
    setSel({ text: text.slice(0, 2000), page: Number(el.dataset.page) });
    setSide("annotations");
  }
  async function addAnn(kind: "highlight" | "note" | "bookmark", p = sel?.page ?? page, quote = sel?.text) {
    try {
      await api("/judge/annotations", { json: { documentId: docId, kind, page: p, quote: kind === "bookmark" ? undefined : quote, note: note || undefined, color } });
      setSel(null); setNote(""); window.getSelection()?.removeAllRanges(); await reloadAnns();
    } catch (e) { setErr(e); }
  }
  const pageMethod = (n: number) => doc?.pages?.find((p: any) => p.page === n)?.method;
  const compareDoc = caseDocs.find((d) => d.id === compareWith);

  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow="Judicial document review" title="Document review">
        <div className="flex flex-wrap gap-2">
          <JudgeCaseSelect cases={cases} loading={loading} value={caseId} onChange={(v) => { setCaseId(v); setParams(v ? { case: v } : {}); }} />
          <select className="field max-w-xs" value={docId} onChange={(e) => setParams({ ...(caseId ? { case: caseId } : {}), ...(e.target.value ? { doc: e.target.value } : {}) })} aria-label="Document">
            <option value="">{caseId ? "Choose a document…" : "Choose a case first"}</option>
            {caseDocs.map((d) => <option key={d.id} value={d.id} disabled={d.locked}>{d.locked ? "🔒 " : ""}{d.title}</option>)}
          </select>
        </div>
      </JudgeHeader>
      <ErrorNote error={err} />
      {caseDocs.some((d) => d.locked) && <p className="flex items-center gap-1.5 text-xs text-dim"><Lock className="h-3.5 w-3.5" /> Some documents are restricted beyond your assignment's authorised categories and cannot be opened.</p>}
      {!docId ? <Panel><Empty icon={<FileText className="h-6 w-6" />} title="Choose a document">Original page numbering is preserved; every annotation is private to you.</Empty></Panel> : !doc ? (!err && <div className="grid h-40 place-items-center"><Spinner className="h-6 w-6" /></div>) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-mist">
              <span className="font-display text-xl text-ivory">{doc.title}</span>
              <span className="chip">{DOC_TYPE_LABEL[doc.docType] ?? doc.docType ?? "document"}</span>
              {pageMethod(page) === "ocr" && <span className="chip chip-gold" title="This page's text was produced by PaddleOCR">OCR page</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select className="field !w-auto !py-1.5 text-xs" value={compareWith} onChange={(e) => setCompareWith(e.target.value)} aria-label="Side-by-side with"><option value="">Side-by-side with…</option>{caseDocs.filter((d) => d.id !== docId && !d.locked).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select>
              {!compareWith && <><button className="btn btn-ghost !p-2" onClick={() => setScale(Math.max(0.6, scale - 0.15))} aria-label="Zoom out"><ZoomOut className="h-4 w-4" /></button>
                <button className="btn btn-ghost !p-2" onClick={() => setScale(Math.min(2.4, scale + 0.15))} aria-label="Zoom in"><ZoomIn className="h-4 w-4" /></button></>}
              <button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => addAnn("bookmark", page)}><Bookmark className="h-3.5 w-3.5" /> Bookmark p.{page}</button>
              <button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => download(`/documents/${docId}/file`, doc.originalName).catch(setErr)}><Download className="h-3.5 w-3.5" /> Download</button>
            </div>
          </div>
          {compareWith && compareDoc ? (
            <div>
              <div className="mb-2 flex items-center gap-2 text-xs text-mist"><Columns2 className="h-4 w-4 text-gold" /> Side-by-side view <button className="text-gold-soft hover:underline" onClick={() => setCompareWith("")}>close</button></div>
              <DualPdfViewer a={{ id: docId, mime: doc.mimeType, title: doc.title }} b={{ id: compareDoc.id, mime: compareDoc.mimeType ?? "application/pdf", title: compareDoc.title }} height={720} />
            </div>
          ) : (
            <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
              <div className="glass flex h-[78vh] overflow-hidden rounded-2xl" onMouseUp={captureSelection}>
                <Pane ref={pane} docId={docId} mime={doc.mimeType} label={doc.title} scale={scale} highlights={highlights} initialPage={startPage} onPage={setPage} />
              </div>
              <Panel bodyClass="p-0" className="flex h-[78vh] flex-col">
                <div className="px-3"><Tabs<Side> value={side} onChange={setSide} tabs={[{ id: "annotations", label: "Annotations", count: anns.length }, { id: "search", label: "Search" }, { id: "summary", label: `AI · p.${page}` }, { id: "info", label: "Metadata" }]} /></div>
                <div className="scroll-thin flex-1 overflow-auto p-4 text-sm">
                  {side === "annotations" && (
                    <div className="space-y-3">
                      {sel ? (
                        <div className="rounded-xl border border-gold/30 bg-gold/5 p-3">
                          <div className="text-xs text-dim">Selected on p.{sel.page}</div>
                          <blockquote className="my-1 border-l-2 border-gold/40 pl-2 text-ivory">{sel.text.slice(0, 400)}</blockquote>
                          <div className="my-2 flex gap-1.5">{COLORS.map((c) => <button key={c} onClick={() => setColor(c)} aria-label={`${c} highlight`} className={cx("h-5 w-5 rounded-full ring-offset-2 ring-offset-graphite", color === c && "ring-2 ring-ivory")} style={{ background: SWATCH[c] }} />)}</div>
                          <textarea className="field min-h-16" placeholder="Private note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
                          <div className="mt-2 flex gap-2"><button className="btn btn-gold !px-3 !py-1.5 text-xs" onClick={() => addAnn(note ? "note" : "highlight")}><Highlighter className="h-3.5 w-3.5" /> Save {note ? "note" : "highlight"}</button><button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setSel(null)}>Cancel</button></div>
                        </div>
                      ) : <p className="text-xs text-dim"><MessageSquarePlus className="mr-1 inline h-3.5 w-3.5" />Select text in the document to highlight it or attach a private note.</p>}
                      {!anns.length ? <p className="text-mist">No annotations yet.</p> : (
                        <ul className="space-y-2">{anns.map((a) => (
                          <li key={a.id} className="rounded-lg border hairline p-2.5">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <button className="flex items-center gap-1.5 text-gold-soft hover:underline" onClick={() => pane.current?.goTo(a.page)}>
                                <span className="h-2.5 w-2.5 rounded-full" style={{ background: SWATCH[a.color] }} />{a.kind} · p.{a.page}</button>
                              <button className="text-dim hover:text-alarm" aria-label="Delete annotation" onClick={async () => { await api(`/judge/annotations/${a.id}`, { method: "DELETE" }); await reloadAnns(); }}><Trash2 className="h-3.5 w-3.5" /></button>
                            </div>
                            {a.quote && <blockquote className="mt-1 border-l-2 border-gold/30 pl-2 text-xs text-mist">{a.quote.slice(0, 300)}</blockquote>}
                            {a.note && <p className="mt-1 text-ivory">{a.note}</p>}
                          </li>))}</ul>
                      )}
                    </div>
                  )}
                  {side === "search" && (
                    <div className="space-y-3">
                      <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); try { setHits(await api(`/judge/documents/${docId}/search?q=${encodeURIComponent(q)}`)); } catch (x) { setErr(x); } }}>
                        <input className="field" placeholder="Search this document" value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn btn-ghost shrink-0" disabled={q.trim().length < 2}><Search className="h-4 w-4" /></button>
                      </form>
                      {hits && <p className="text-xs text-dim">{hits.hits.length} matches on {hits.pages.length} page(s)</p>}
                      <ul className="space-y-1.5">{hits?.hits.map((h: any, i: number) => <li key={i}><button className="w-full text-left text-xs text-mist hover:text-ivory" onClick={() => pane.current?.goTo(h.page)}><b className="text-gold-soft">p.{h.page}</b> …{h.snippet}…</button></li>)}</ul>
                    </div>
                  )}
                  {side === "summary" && (
                    <div className="space-y-3">
                      <button className="btn btn-gold !px-3 !py-1.5 text-xs" disabled={sumBusy} onClick={async () => { setSumBusy(true); setErr(null); try { const r = await api(`/judge/documents/${docId}/page-summary`, { json: { page } }); setSummary((m) => ({ ...m, [page]: r })); } catch (x) { setErr(x); } finally { setSumBusy(false); } }}>
                        {sumBusy ? <Spinner /> : <Sparkles className="h-3.5 w-3.5" />} Summarise page {page}</button>
                      {summary[page] && (summary[page].points.length ? <ul className="space-y-2">{summary[page].points.map((it: any, i: number) => <AiItem key={i} it={{ ...it, sources: [{ document_id: docId, title: doc.title, page_start: page, page_end: page }] }} />)}</ul> : <p className="text-mist">{summary[page].note ?? "No points could be grounded in this page."}</p>)}
                      <p className="text-[0.7rem] text-dim">Summaries cover only the selected page and are checked against its text.</p>
                    </div>
                  )}
                  {side === "info" && (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                      {[["Title", doc.title], ["Original file", doc.originalName], ["Type", DOC_TYPE_LABEL[doc.docType] ?? doc.docType], ["Restricted category", doc.restrictedCategory?.replace(/_/g, " ") ?? "none"],
                        ["Pages", doc.pageCount], ["OCR pages", `${doc.ocrPages ?? 0} (PaddleOCR)`], ["Language", doc.language], ["Court", doc.court], ["Uploaded", fmtDateTime(doc.createdAt)], ["Version", doc.version],
                        ["SHA-256", doc.sha256], ["Source", doc.source]].map(([k, v]) => [<dt key={`k${k}`} className="text-dim">{k}</dt>, <dd key={`v${k}`} className="break-all text-ivory">{v ?? "—"}</dd>])}
                    </dl>
                  )}
                </div>
              </Panel>
            </div>
          )}
        </>
      )}
    </div>
  );
}
