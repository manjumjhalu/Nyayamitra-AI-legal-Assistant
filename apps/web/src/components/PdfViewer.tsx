import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { apiBlob } from "../lib/api";
import { Spinner } from "./ui";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** Authenticated PDF viewer (fetches the decrypted file through the API) with page navigation and a
 * `page` prop so citations can jump straight to the cited page. Images are shown directly. */
export default function PdfViewer({ docId, mime, page, highlight }: { docId: string; mime: string; page?: number; highlight?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [img, setImg] = useState<string | null>(null);
  const [cur, setCur] = useState(page ?? 1);
  const [scale, setScale] = useState(1.25);
  const [err, setErr] = useState<string | null>(null);
  const renderTask = useRef<pdfjs.RenderTask | null>(null);

  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    apiBlob(`/documents/${docId}/file`).then(async (blob) => {
      if (cancelled) return;
      if (mime !== "application/pdf") { url = URL.createObjectURL(blob); setImg(url); return; }
      const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
      if (!cancelled) setPdf(doc);
    }).catch((e) => setErr(e.message));
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [docId, mime]);

  useEffect(() => { if (page) setCur(page); }, [page]);

  useEffect(() => {
    if (!pdf || !canvas.current) return;
    let alive = true;
    (async () => {
      const p = await pdf.getPage(Math.min(Math.max(1, cur), pdf.numPages));
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const vp = p.getViewport({ scale: scale * ratio });
      const c = canvas.current!;
      c.width = vp.width;
      c.height = vp.height;
      c.style.width = `${vp.width / ratio}px`;
      renderTask.current?.cancel();
      const task = p.render({ canvas: c, viewport: vp });
      renderTask.current = task;
      try { await task.promise; } catch { /* cancelled */ }
      if (!alive) return;
    })();
    return () => { alive = false; };
  }, [pdf, cur, scale]);

  if (err) return <div className="p-6 text-sm text-alarm">Could not load document: {err}</div>;
  if (img) return <div className="scroll-thin h-full overflow-auto p-4"><img src={img} alt="Uploaded document" className="mx-auto max-w-full rounded-lg" /></div>;
  if (!pdf) return <div className="grid h-full place-items-center"><Spinner className="h-6 w-6" /></div>;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b hairline px-3 py-2 text-xs text-mist">
        <div className="flex items-center gap-1">
          <button className="rounded p-1 hover:bg-white/5 disabled:opacity-30" disabled={cur <= 1} onClick={() => setCur(cur - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></button>
          <span className="font-mono">p. {cur} / {pdf.numPages}</span>
          <button className="rounded p-1 hover:bg-white/5 disabled:opacity-30" disabled={cur >= pdf.numPages} onClick={() => setCur(cur + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></button>
        </div>
        {highlight && <span className="hidden truncate text-gold-soft sm:block">Cited passage on this page</span>}
        <div className="flex items-center gap-1">
          <button className="rounded p-1 hover:bg-white/5" onClick={() => setScale(Math.max(0.6, scale - 0.15))} aria-label="Zoom out"><ZoomOut className="h-4 w-4" /></button>
          <button className="rounded p-1 hover:bg-white/5" onClick={() => setScale(Math.min(2.5, scale + 0.15))} aria-label="Zoom in"><ZoomIn className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="scroll-thin flex-1 overflow-auto bg-black/30 p-4">
        <canvas ref={canvas} className="mx-auto block rounded shadow-2xl" />
      </div>
    </div>
  );
}
