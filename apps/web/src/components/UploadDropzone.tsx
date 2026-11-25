import { FileUp, ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";
import { upload } from "../lib/api";
import { cx } from "../lib/format";
import { ErrorNote } from "./ui";

const ACCEPT = ".pdf,.png,.jpg,.jpeg,.tif,.tiff";

export default function UploadDropzone({ caseId, repo = "private", onUploaded, compact }: { caseId?: string; repo?: "private" | "public"; onUploaded?: (doc: any) => void; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [title, setTitle] = useState("");
  const [maskNames, setMaskNames] = useState(false);
  const [ocrLang, setOcrLang] = useState<"auto" | "en" | "kn">("auto");
  const [forceOcr, setForceOcr] = useState(false);
  const [meta, setMeta] = useState({ court: "", year: "", source: "", sourceUrl: "" });

  async function send(file: File) {
    setErr(null);
    setProgress(0);
    const fd = new FormData();
    fd.append("file", file);
    fd.append("repo", repo);
    if (caseId) fd.append("caseId", caseId);
    if (title) fd.append("title", title);
    if (maskNames) fd.append("maskNames", "true");
    fd.append("ocrLang", ocrLang);
    if (forceOcr) fd.append("forceOcr", "true");
    for (const [k, v] of Object.entries(meta)) if (v) fd.append(k, v);
    try {
      const r = await upload("/documents", fd, setProgress);
      setTitle("");
      onUploaded?.(r.document);
    } catch (e) {
      setErr(e);
    } finally {
      setProgress(null);
    }
  }

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) send(f); }}
        onClick={() => progress === null && input.current?.click()}
        role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && input.current?.click()}
        className={cx("relative flex cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl border border-dashed text-center transition-all",
          compact ? "px-4 py-6" : "px-6 py-12", drag ? "border-gold bg-gold/[0.06]" : "border-white/15 hover:border-gold/50 hover:bg-white/[0.02]")}>
        {progress !== null && <div className="absolute inset-x-0 bottom-0 h-1 bg-gold/80 transition-all" style={{ width: `${progress * 100}%` }} />}
        <div className={cx("grid place-items-center rounded-full border border-gold/30 bg-gold/10 text-gold", compact ? "h-10 w-10" : "h-14 w-14")}><FileUp className="h-5 w-5" /></div>
        <div className="mt-4 font-display text-xl">{progress !== null ? `Uploading… ${Math.round(progress * 100)}%` : "Drop a legal document here"}</div>
        <div className="mt-1 text-xs text-mist">PDF (text or scanned), PNG, JPEG or TIFF · up to 40 MB</div>
        <div className="mt-3 flex items-center gap-1.5 text-[0.7rem] text-dim"><ShieldCheck className="h-3.5 w-3.5 text-verdict" /> Encrypted at rest · {repo === "private" ? "visible only to your organisation" : "public after admin approval"}</div>
        <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) send(f); e.target.value = ""; }} />
      </div>
      {!compact && (
        <div className="grid gap-3 sm:grid-cols-2">
          <input className="field" placeholder="Title (optional; defaults to the file name)" value={title} onChange={(e) => setTitle(e.target.value)} />
          {repo === "public" ? (
            <>
              <input className="field" placeholder="Court" value={meta.court} onChange={(e) => setMeta({ ...meta, court: e.target.value })} />
              <input className="field" placeholder="Year" inputMode="numeric" value={meta.year} onChange={(e) => setMeta({ ...meta, year: e.target.value })} />
              <input className="field" placeholder="Source URL (provenance)" value={meta.sourceUrl} onChange={(e) => setMeta({ ...meta, sourceUrl: e.target.value })} />
            </>
          ) : (
            <label className="flex items-center gap-2 text-sm text-mist">
              <input type="checkbox" className="accent-[#d4b77c]" checked={maskNames} onChange={(e) => setMaskNames(e.target.checked)} />
              Also mask witness &amp; victim names (sexual-offence / POCSO matters)
            </label>
          )}
        </div>
      )}
      {!compact && (
        <div className="flex flex-wrap items-center gap-4 text-sm text-mist">
          <label className="flex items-center gap-2">OCR language
            <select className="field !w-auto !py-1.5 text-xs" value={ocrLang} onChange={(e) => setOcrLang(e.target.value as "auto" | "en" | "kn")}>
              <option value="auto">Auto (English, Kannada if needed)</option><option value="en">English</option><option value="kn">ಕನ್ನಡ Kannada</option>
            </select>
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" className="accent-[#d4b77c]" checked={forceOcr} onChange={(e) => setForceOcr(e.target.checked)} /> Force OCR (ignore embedded text layer)</label>
        </div>
      )}
      <ErrorNote error={err} />
    </div>
  );
}
