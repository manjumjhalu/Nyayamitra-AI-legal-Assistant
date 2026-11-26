import { ChevronLeft, ChevronRight, Link2, Link2Off, ZoomIn, ZoomOut } from "lucide-react";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { apiBlob } from "../lib/api";
import { cx } from "../lib/format";
import { Spinner } from "./ui";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PaneHandle { goTo: (page: number) => void }
export interface Highlight { page: number; quote: string; color?: string }
interface PaneProps { docId: string; mime: string; label: string; scale: number; onScroll?: (ratio: number) => void; onPage?: (p: number) => void; highlights?: Highlight[]; initialPage?: number }
const norm = (t: string) => t.toLowerCase().replace(/s+/g, " ").trim();

/** One continuous-scroll document pane: every page is a canvas + selectable text layer, rendered lazily when visible. */
export const Pane = forwardRef<PaneHandle & { setRatio: (r: number) => void }, PaneProps>(function Pane({ docId, mime, label, scale, onScroll, onPage, highlights, initialPage }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [img, setImg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [cur, setCur] = useState(1);
  const pageEls = useRef<(HTMLDivElement | null)[]>([]);
  const rendered = useRef<Map<number, number>>(new Map()); // page -> scale rendered at
  const programmatic = useRef(false);
  const hlRef = useRef<Highlight[]>(highlights ?? []);
  hlRef.current = highlights ?? [];

  /** Marks text-layer spans whose text is part of a saved highlight on that page. */
  function applyHighlights(n: number) {
    const holder = pageEls.current[n - 1];
    const spans = holder?.querySelectorAll<HTMLSpanElement>(".textLayer span");
    if (!spans) return;
    const quotes = hlRef.current.filter((h) => h.page === n).map((h) => ({ q: norm(h.quote), c: h.color ?? "gold" }));
    spans.forEach((sp) => {
      sp.classList.remove("nm-hl", "nm-hl-gold", "nm-hl-sage", "nm-hl-rose", "nm-hl-violet");
      const t = norm(sp.textContent ?? "");
      if (t.length < 3) return;
      const hit = quotes.find((x) => x.q.includes(t));
      if (hit) sp.classList.add("nm-hl", `nm-hl-${hit.c}`);
    });
  }
  useEffect(() => { rendered.current.forEach((_, n) => applyHighlights(n)); }, [highlights]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    setPdf(null); setImg(null); setErr(null); rendered.current.clear();
    apiBlob(`/documents/${docId}/file`).then(async (blob) => {
      if (cancelled) return;
      if (mime !== "application/pdf") { url = URL.createObjectURL(blob); setImg(url); return; }
      const d = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
      if (!cancelled) setPdf(d);
    }).catch((e) => setErr(e.message));
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [docId, mime]);

  async function renderPage(n: number) {
    if (!pdf || rendered.current.get(n) === scale) return;
    rendered.current.set(n, scale);
    const holder = pageEls.current[n - 1];
    if (!holder) return;
    const page = await pdf.getPage(n);
    const vp = page.getViewport({ scale });
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement("canvas");
    canvas.width = vp.width * ratio; canvas.height = vp.height * ratio;
    canvas.style.width = `${vp.width}px`; canvas.style.height = `${vp.height}px`;
    canvas.className = "block rounded";
    const text = document.createElement("div");
    text.className = "textLayer";
    text.style.setProperty("--total-scale-factor", String(vp.scale));
    holder.replaceChildren(canvas, text);
    holder.style.width = `${vp.width}px`; holder.style.height = `${vp.height}px`;
    await page.render({ canvas, viewport: page.getViewport({ scale: scale * ratio }) }).promise.catch(() => undefined);
    try {
      await new pdfjs.TextLayer({ textContentSource: await page.getTextContent(), container: text, viewport: vp }).render();
      applyHighlights(n);
    } catch { /* text layer is optional (scanned pages have none) */ }
  }

  // size placeholders, then render visible pages
  useEffect(() => {
    if (!pdf) return;
    rendered.current.clear();
    let io: IntersectionObserver | null = null;
    let alive = true;
    (async () => {
      const first = await pdf.getPage(1);
      if (!alive) return;
      const vp = first.getViewport({ scale });
      pageEls.current.forEach((el) => { if (el) { el.style.width = `${vp.width}px`; el.style.height = `${vp.height}px`; el.replaceChildren(); } });
      io = new IntersectionObserver((entries) => entries.forEach((e) => {
        if (e.isIntersecting) void renderPage(Number((e.target as HTMLElement).dataset.page));
      }), { root: box.current, rootMargin: "600px 0px" });
      pageEls.current.forEach((el) => el && io!.observe(el));
      if (initialPage && initialPage > 1) setTimeout(() => { const el = pageEls.current[initialPage - 1]; if (el && box.current) { programmatic.current = true; box.current.scrollTop = el.offsetTop - 8; } }, 50);
    })();
    return () => { alive = false; io?.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf, scale]);

  function handleScroll() {
    const el = box.current;
    if (!el || !pdf) return;
    const mid = el.scrollTop + el.clientHeight / 3;
    const idx = pageEls.current.findIndex((p) => p && p.offsetTop + p.offsetHeight > mid);
    const p = idx === -1 ? pdf.numPages : idx + 1;
    if (p !== cur) { setCur(p); onPage?.(p); }
    if (programmatic.current) { programmatic.current = false; return; }
    onScroll?.(el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight));
  }

  useImperativeHandle(ref, () => ({
    goTo: (n: number) => { const el = pageEls.current[n - 1]; if (el && box.current) { programmatic.current = true; box.current.scrollTo({ top: el.offsetTop - 8, behavior: "smooth" }); } },
    setRatio: (r: number) => { const el = box.current; if (el) { programmatic.current = true; el.scrollTop = r * (el.scrollHeight - el.clientHeight); } },
  }), []);

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b hairline px-3 py-2 text-xs text-mist">
        <span className="truncate font-medium text-ivory">{label}</span>
        {pdf && (
          <div className="flex shrink-0 items-center gap-1">
            <button className="rounded p-1 hover:bg-white/5 disabled:opacity-30" disabled={cur <= 1} onClick={() => (ref as any)?.current?.goTo(cur - 1)} aria-label={`Previous page of ${label}`}><ChevronLeft className="h-4 w-4" /></button>
            <span className="font-mono">p. {cur} / {pdf.numPages}</span>
            <button className="rounded p-1 hover:bg-white/5 disabled:opacity-30" disabled={cur >= pdf.numPages} onClick={() => (ref as any)?.current?.goTo(cur + 1)} aria-label={`Next page of ${label}`}><ChevronRight className="h-4 w-4" /></button>
          </div>
        )}
      </div>
      <div ref={box} onScroll={handleScroll} className="scroll-thin relative flex-1 overflow-auto bg-black/30 p-3">
        {err && <div className="p-6 text-sm text-alarm">Could not load document: {err}</div>}
        {img && <img src={img} alt={label} className="mx-auto max-w-full rounded" />}
        {!pdf && !img && !err && <div className="grid h-full place-items-center"><Spinner className="h-6 w-6" /></div>}
        {pdf && Array.from({ length: pdf.numPages }, (_, i) => (
          <div key={i} data-page={i + 1} ref={(el) => { pageEls.current[i] = el; }} className="relative mx-auto mb-3 rounded bg-white/[0.03] shadow-2xl" />
        ))}
      </div>
    </div>
  );
});

export interface DualHandle { goTo: (a?: number, b?: number) => void }

export default forwardRef<DualHandle, { a: { id: string; mime: string; title: string }; b: { id: string; mime: string; title: string }; height?: number }>(function DualPdfViewer({ a, b, height = 640 }, ref) {
  const [scale, setScale] = useState(1.0);
  const [sync, setSync] = useState(true);
  const pa = useRef<any>(null);
  const pb = useRef<any>(null);
  useImperativeHandle(ref, () => ({ goTo: (x?: number, y?: number) => { if (x) pa.current?.goTo(x); if (y) pb.current?.goTo(y); } }), []);
  return (
    <div className="glass overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b hairline px-4 py-2.5">
        <div className="eyebrow">Side-by-side viewer</div>
        <div className="flex items-center gap-1 text-xs text-mist">
          <button onClick={() => setSync(!sync)} className={cx("chip", sync ? "chip-gold" : "")} aria-pressed={sync} title="Synchronised scrolling">
            {sync ? <Link2 className="h-3.5 w-3.5" /> : <Link2Off className="h-3.5 w-3.5" />} {sync ? "Scroll linked" : "Scroll independent"}
          </button>
          <button className="rounded p-1.5 hover:bg-white/5" onClick={() => setScale(Math.max(0.5, +(scale - 0.15).toFixed(2)))} aria-label="Zoom out"><ZoomOut className="h-4 w-4" /></button>
          <span className="w-10 text-center font-mono">{Math.round(scale * 100)}%</span>
          <button className="rounded p-1.5 hover:bg-white/5" onClick={() => setScale(Math.min(2.5, +(scale + 0.15).toFixed(2)))} aria-label="Zoom in"><ZoomIn className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="flex flex-col divide-y divide-white/5 md:flex-row md:divide-x md:divide-y-0" style={{ height }}>
        <Pane ref={pa} docId={a.id} mime={a.mime} label={`A · ${a.title}`} scale={scale} onScroll={(r) => sync && pb.current?.setRatio(r)} />
        <Pane ref={pb} docId={b.id} mime={b.mime} label={`B · ${b.title}`} scale={scale} onScroll={(r) => sync && pa.current?.setRatio(r)} />
      </div>
    </div>
  );
});
