import { Lock, AlertTriangle, ArrowRightLeft, Download, FileUp, Fingerprint, Link2, Network, RefreshCw, Search, ShieldCheck, Sparkles, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Modal, Panel, Spinner, StatusPill, Tabs } from "../components/ui";
import { api, apiBlob, upload } from "../lib/api";
import { useAuth } from "../lib/auth";
import { cx, DOC_TYPE_LABEL, fmtDateTime } from "../lib/format";
import { download, fmtSize, RESTRICTED, useCases } from "../lib/modules";

const CATS = ["documentary", "digital", "photographic", "audio", "video", "supporting"];
const CAT_COLOR: Record<string, string> = { documentary: "#e9d6ab", digital: "#b79ad6", photographic: "#8fb8a8", audio: "#d9a35a", video: "#d27a6c", supporting: "#a39d91" };
const ACCEPT = ".pdf,.png,.jpg,.jpeg,.tif,.tiff,.webp,.mp3,.wav,.m4a,.ogg,.flac,.mp4,.mov,.webm,.avi";
const statusMap = (s: string) => (s === "analyzed" ? "processed" : s === "stored" ? "uploaded" : s);
const Disclaimer = () => (
  <p className="flex items-start gap-2 text-[0.72rem] leading-relaxed text-dim"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-caution" />
    NyāyaMitra records hashes, versions, access and custody to support evidence management. It does not authenticate evidence or establish admissibility — that requires appropriate human and forensic expert review.</p>
);

export default function EvidenceManagement() {
  const { user } = useAuth();
  const canWrite = user?.role === "advocate" || user?.role === "admin";
  const [params, setParams] = useSearchParams();
  const selected = params.get("id");
  const { cases } = useCases();
  const [f, setF] = useState({ caseId: params.get("case") ?? "", category: "", q: "", from: "", to: "" });
  const [list, setList] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [semQ, setSemQ] = useState("");
  const [sem, setSem] = useState<any[] | null>(null);
  const [semBusy, setSemBusy] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [showGraph, setShowGraph] = useState(false);

  const load = useCallback(() => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
    return api(`/evidence?${q}`).then((r) => setList(r.evidence)).catch(setErr);
  }, [f]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!list?.some((e) => e.status === "queued" || e.status === "processing")) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [list, load]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">Case evidence</div>
          <h1 className="mt-1 font-display text-4xl sm:text-5xl">Evidence management</h1>
          <p className="mt-1 max-w-3xl text-sm text-mist">Register documents, photographs, audio and video against a case. Each file is hashed (SHA-256), encrypted, versioned and tracked in an append-only chain of custody.</p>
        </div>
        <div className="flex gap-2">
          <button className="btn btn-ghost" disabled={!f.caseId} title={f.caseId ? "" : "Choose a case first"} onClick={() => setShowGraph(true)}><Network className="h-4 w-4" /> Relationship map</button>
          {canWrite && <button className="btn btn-gold" onClick={() => setShowUpload(true)}><Upload className="h-4 w-4" /> Add evidence</button>}
        </div>
      </div>
      <Disclaimer />
      <ErrorNote error={err} />

      <Panel bodyClass="p-4">
        <div className="grid gap-2 md:grid-cols-[1.4fr_1fr_1fr_0.8fr_0.8fr]">
          <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" /><input className="field !pl-9" placeholder="Evidence ID (EV-2026-000001), title, filename, tag…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} aria-label="Search evidence" /></div>
          <select className="field" value={f.caseId} onChange={(e) => setF({ ...f, caseId: e.target.value })} aria-label="Filter by case"><option value="">All cases</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>
          <select className="field capitalize" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} aria-label="Filter by category"><option value="">All categories</option>{CATS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
          <input type="date" className="field" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="Uploaded from" />
          <input type="date" className="field" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="Uploaded to" />
        </div>
        <form className="mt-3 flex gap-2" onSubmit={async (e) => { e.preventDefault(); setSemBusy(true); setErr(null);
          try { setSem((await api("/evidence/search/semantic", { json: { query: semQ, caseId: f.caseId || undefined } })).hits); } catch (x) { setErr(x); } finally { setSemBusy(false); } }}>
          <input className="field" placeholder="Semantic search inside extracted text, transcripts and descriptions (InLegal-SBERT)…" value={semQ} onChange={(e) => setSemQ(e.target.value)} aria-label="Semantic search" />
          <button className="btn btn-ghost shrink-0" disabled={semQ.trim().length < 2 || semBusy}>{semBusy ? <Spinner /> : <Sparkles className="h-4 w-4" />} Search</button>
        </form>
        {sem && (
          <div className="mt-3 rounded-xl border hairline p-3">
            <div className="mb-2 flex items-center justify-between text-xs text-dim"><span>{sem.length} semantic matches (only evidence in cases you can access)</span><button onClick={() => setSem(null)} aria-label="Close results"><X className="h-4 w-4" /></button></div>
            <ul className="space-y-2">{sem.map((h) => <li key={h.evidence_id}><button className="w-full text-left text-sm" onClick={() => setParams({ id: h.evidence_id })}><span className="font-mono text-gold">{h.evidence.evidenceId}</span> <span className="text-ivory">{h.evidence.title}</span> <span className="text-xs text-dim">score {h.score}</span><p className="line-clamp-2 text-xs text-mist">{h.text}</p></button></li>)}
              {!sem.length && <li className="text-sm text-mist">No matches. Only analysed evidence with text is searchable.</li>}</ul>
          </div>
        )}
      </Panel>

      <div className={cx("grid gap-6", selected && "xl:grid-cols-[1fr_1.4fr]")}>
        <Panel eyebrow={list ? `${list.length} items` : "Register"} title="Evidence register" bodyClass="p-0">
          {!list ? <div className="p-6"><Spinner /></div> : !list.length ? <div className="p-5"><Empty icon={<Fingerprint className="h-6 w-6" />} title="No evidence registered">{canWrite ? "Use Add evidence to upload files for a case." : "Nothing has been registered for your cases."}</Empty></div> : (
            <ul className="divide-y divide-white/5">
              {list.map((e) => (
                <li key={e.id}>
                  <button onClick={() => setParams({ id: e.id })} className={cx("flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03]", selected === e.id && "bg-gold/[0.06]")}>
                    <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: CAT_COLOR[e.category] }} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs text-gold">{e.evidenceId}</span><span className="chip capitalize">{e.category}</span><StatusPill status={statusMap(e.status)} />{e.locked ? <span className="chip border-alarm/40 text-alarm"><Lock className="h-3 w-3" /> restricted</span> : e.restrictedCategory && <span className="chip border-caution/40 text-caution">{RESTRICTED[e.restrictedCategory]}</span>}</div>
                      <div className="mt-0.5 truncate text-ivory">{e.title}</div>
                      <div className="text-xs text-mist">{e.format} · {fmtSize(e.sizeBytes)} · {fmtDateTime(e.createdAt)} · {e.caseTitle}</div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        {selected && <EvidenceDetail id={selected} canWrite={canWrite} onClose={() => setParams({})} onChanged={load} />}
      </div>

      <Modal open={showUpload} onClose={() => setShowUpload(false)} title="Add evidence" wide>
        <UploadForm cases={cases} defaultCase={f.caseId} onDone={(caseId) => { setShowUpload(false); setF((x) => ({ ...x, caseId })); void load(); }} />
      </Modal>
      <Modal open={showGraph} onClose={() => setShowGraph(false)} title="Evidence relationship map" wide>
        {f.caseId && <RelationGraph caseId={f.caseId} onOpen={(id) => { setShowGraph(false); setParams({ id }); }} />}
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------------- upload */
function UploadForm({ cases, defaultCase, onDone }: { cases: any[]; defaultCase: string; onDone: (caseId: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  const [m, setM] = useState({ caseId: defaultCase, category: "", restrictedCategory: "", description: "", sourceInfo: "", tags: "", describe: true, transcribe: true, analyzeFrames: false, ocrLang: "auto" });
  const [authorised, setAuthorised] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const add = (list: FileList | null) => list && setFiles((x) => [...x, ...Array.from(list)].slice(0, 10));
  const hasVideo = files.some((f) => f.type.startsWith("video/") || /\.(mp4|mov|webm|avi)$/i.test(f.name));

  async function send() {
    setErr(null); setResult(null); setProgress(0);
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    for (const [k, v] of Object.entries(m)) if (v !== "" && k !== "analyzeFrames") fd.append(k, String(v));
    fd.append("analyzeFrames", String(m.analyzeFrames && authorised));
    try { const r = await upload("/evidence", fd, setProgress); setResult(r); if (!r.rejected) setTimeout(() => onDone(m.caseId), 900); }
    catch (e: any) { if (e?.details?.results) setResult(e.details); else setErr(e); } finally { setProgress(null); }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label">Case *</label><select className="field" value={m.caseId} onChange={(e) => setM({ ...m, caseId: e.target.value })}><option value="">Choose…</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></div>
        <div><label className="label">Category</label><select className="field capitalize" value={m.category} onChange={(e) => setM({ ...m, category: e.target.value })}><option value="">Detect from file type</option>{CATS.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
        <div className="sm:col-span-2"><label className="label">Restricted category (requires approval for other users)</label><select className="field" value={m.restrictedCategory} onChange={(e) => setM({ ...m, restrictedCategory: e.target.value })}><option value="">Not restricted</option>{Object.entries(RESTRICTED).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="sm:col-span-2"><label className="label">Description</label><textarea className="field min-h-16" value={m.description} onChange={(e) => setM({ ...m, description: e.target.value })} /></div>
        <div><label className="label">Source information</label><input className="field" value={m.sourceInfo} onChange={(e) => setM({ ...m, sourceInfo: e.target.value })} placeholder="Produced by complainant on 12/03/2026" /></div>
        <div><label className="label">Tags (comma-separated)</label><input className="field" value={m.tags} onChange={(e) => setM({ ...m, tags: e.target.value })} /></div>
      </div>
      <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}
        onClick={() => input.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && input.current?.click()}
        className={cx("grid cursor-pointer place-items-center rounded-2xl border border-dashed px-6 py-8 text-center transition-colors", drag ? "border-gold bg-gold/5" : "border-white/15 hover:border-gold/40")}>
        <FileUp className="h-7 w-7 text-gold" />
        <div className="mt-2 text-ivory">Drop up to 10 files or click to choose</div>
        <div className="text-xs text-dim">PDF · PNG/JPEG/TIFF/WebP · MP3/WAV/M4A/OGG/FLAC · MP4/MOV/WebM/AVI. File type is checked from content, not the name.</div>
        <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => add(e.target.files)} />
      </div>
      {files.length > 0 && <ul className="space-y-1 text-sm">{files.map((f, i) => <li key={i} className="flex items-center justify-between rounded-lg border hairline px-3 py-1.5"><span className="truncate">{f.name} <span className="text-xs text-dim">{fmtSize(f.size)}</span></span><button onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}><X className="h-4 w-4 text-dim" /></button></li>)}</ul>}
      <div className="grid gap-2 rounded-xl border hairline p-3 text-sm text-mist">
        <div className="eyebrow">AI analysis (local models)</div>
        <label className="flex gap-2"><input type="checkbox" className="accent-[#d4b77c]" checked={m.describe} onChange={(e) => setM({ ...m, describe: e.target.checked })} /> Describe images (Qwen vision) — text extraction / OCR always runs</label>
        <label className="flex gap-2"><input type="checkbox" className="accent-[#d4b77c]" checked={m.transcribe} onChange={(e) => setM({ ...m, transcribe: e.target.checked })} /> Transcribe audio (faster-whisper large-v3, on CPU — several minutes for long recordings)</label>
        <label className="flex gap-2"><input type="checkbox" className="accent-[#d4b77c]" checked={m.analyzeFrames} onChange={(e) => setM({ ...m, analyzeFrames: e.target.checked })} /> Describe sampled video frames</label>
        {m.analyzeFrames && hasVideo && <label className="ml-6 flex gap-2 text-xs text-caution"><input type="checkbox" className="accent-[#d4b77c]" checked={authorised} onChange={(e) => setAuthorised(e.target.checked)} /> I am authorised to have this video's frames analysed by the local model.</label>}
        <label className="flex items-center gap-2">OCR language <select className="field !w-auto !py-1" value={m.ocrLang} onChange={(e) => setM({ ...m, ocrLang: e.target.value })}><option value="auto">Auto</option><option value="en">English</option><option value="kn">Kannada</option></select></label>
      </div>
      <ErrorNote error={err} />
      {result && (
        <ul className="space-y-1 text-sm">{result.results.map((r: any, i: number) => <li key={i} className={r.evidence ? "text-verdict" : "text-alarm"}>{r.file}: {r.evidence ? `registered as ${r.evidence.evidenceId} (SHA-256 ${r.evidence.sha256.slice(0, 12)}…)` : r.error}</li>)}</ul>
      )}
      <div className="flex items-center justify-end gap-3">
        {progress !== null && <span className="text-xs text-mist">Uploading {Math.round(progress * 100)}%</span>}
        <button className="btn btn-gold" disabled={!m.caseId || !files.length || progress !== null || (m.analyzeFrames && hasVideo && !authorised)} onClick={send}>{progress !== null ? <Spinner /> : <Upload className="h-4 w-4" />} Register {files.length || ""} file{files.length === 1 ? "" : "s"}</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- detail */
type DTab = "overview" | "analysis" | "links" | "versions" | "custody" | "access";
function EvidenceDetail({ id, canWrite, onClose, onChanged }: { id: string; canWrite: boolean; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [tab, setTab] = useState<DTab>("overview");
  const load = useCallback(() => api(`/evidence/${id}`).then(setD).catch(setErr), [id]);
  useEffect(() => { setD(null); setTab("overview"); void load(); }, [load]);
  useEffect(() => {
    if (!d || !["queued", "processing"].includes(d.evidence.status)) return;
    const t = setInterval(() => { void load(); onChanged(); }, 5000);
    return () => clearInterval(t);
  }, [d, load, onChanged]);
  if (!d) return <Panel>{err ? <ErrorNote error={err} /> : <Spinner />}</Panel>;
  const e = d.evidence;
  return (
    <Panel eyebrow={e.evidenceId} title={e.title} actions={<button className="rounded-lg p-1.5 text-mist hover:bg-white/5" onClick={onClose} aria-label="Close details"><X className="h-4 w-4" /></button>} bodyClass="p-0">
      <div className="px-3"><Tabs<DTab> value={tab} onChange={setTab} tabs={[{ id: "overview", label: "Overview" }, { id: "analysis", label: "AI analysis" }, { id: "links", label: "Links", count: e.links.length },
        { id: "versions", label: "Versions", count: d.versions.length }, { id: "custody", label: "Chain of custody" }, { id: "access", label: "Access log" }]} /></div>
      <div className="p-5">
        <ErrorNote error={err} />
        {tab === "overview" && <Overview d={d} canWrite={canWrite} reload={async () => { await load(); onChanged(); }} />}
        {tab === "analysis" && <Analysis e={e} canWrite={canWrite} reload={load} />}
        {tab === "links" && <Links e={e} canWrite={canWrite} reload={load} />}
        {tab === "versions" && <Versions d={d} canWrite={canWrite} reload={load} />}
        {tab === "custody" && <Custody id={e.id} code={e.evidenceId} />}
        {tab === "access" && <Access id={e.id} />}
      </div>
    </Panel>
  );
}

function Preview({ e, version }: { e: any; version?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!show) return;
    let u: string | null = null;
    apiBlob(`/evidence/${e.id}/file${version ? `?version=${version}` : ""}`).then((b) => { u = URL.createObjectURL(b); setUrl(u); }).catch((x) => setErr(x.message));
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [show, e.id, version]);
  if (!show) return <button className="btn btn-ghost w-full justify-center py-6" onClick={() => setShow(true)}>Preview file <span className="text-xs text-dim">(access is recorded in the chain of custody)</span></button>;
  if (err) return <p className="text-sm text-alarm">{err}</p>;
  if (!url) return <div className="grid h-40 place-items-center"><Spinner /></div>;
  if (e.mimeType.startsWith("image/")) return <img src={url} alt={e.title} className="max-h-96 w-full rounded-xl object-contain" />;
  if (e.mimeType.startsWith("audio/")) return <audio controls src={url} className="w-full" />;
  if (e.mimeType.startsWith("video/")) return <video controls src={url} className="max-h-96 w-full rounded-xl" />;
  return <iframe title={e.title} src={url} className="h-96 w-full rounded-xl bg-white" />;
}

function Overview({ d, canWrite, reload }: { d: any; canWrite: boolean; reload: () => Promise<void> }) {
  const e = d.evidence;
  const [edit, setEdit] = useState(false);
  const [m, setM] = useState({ title: e.title, description: e.description ?? "", sourceInfo: e.sourceInfo ?? "", category: e.category, tags: (e.tags ?? []).join(", ") });
  const [integrity, setIntegrity] = useState<any>(null);
  const [transfer, setTransfer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const row = (k: string, v: any) => <><dt className="text-dim">{k}</dt><dd className="break-all text-ivory">{v ?? "—"}</dd></>;
  return (
    <div className="space-y-5">
      <Preview e={e} />
      {edit ? (
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={async (x) => { x.preventDefault(); setErr(null);
          try { await api(`/evidence/${e.id}`, { method: "PATCH", json: { ...m, tags: m.tags.split(",").map((t: string) => t.trim()).filter(Boolean) } }); setEdit(false); await reload(); } catch (y) { setErr(y); } }}>
          <div className="sm:col-span-2"><label className="label">Title</label><input className="field" value={m.title} onChange={(x) => setM({ ...m, title: x.target.value })} /></div>
          <div><label className="label">Category</label><select className="field capitalize" value={m.category} onChange={(x) => setM({ ...m, category: x.target.value })}>{CATS.map((c) => <option key={c}>{c}</option>)}</select></div>
          <div><label className="label">Tags</label><input className="field" value={m.tags} onChange={(x) => setM({ ...m, tags: x.target.value })} /></div>
          <div className="sm:col-span-2"><label className="label">Description</label><textarea className="field min-h-16" value={m.description} onChange={(x) => setM({ ...m, description: x.target.value })} /></div>
          <div className="sm:col-span-2"><label className="label">Source information</label><input className="field" value={m.sourceInfo} onChange={(x) => setM({ ...m, sourceInfo: x.target.value })} /></div>
          <p className="text-xs text-dim sm:col-span-2">Changes are recorded (old → new) in the chain of custody. The file itself cannot be edited.</p>
          <div className="flex justify-end gap-2 sm:col-span-2"><button type="button" className="btn btn-ghost" onClick={() => setEdit(false)}>Cancel</button><button className="btn btn-gold">Save</button></div>
        </form>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {row("Evidence ID", <span className="font-mono">{e.evidenceId}</span>)}
          {row("Case", <Link className="text-gold-soft hover:underline" to={`/app/cases/${e.caseId}`}>{e.caseTitle}</Link>)}
          {row("Category", <span className="capitalize">{e.category}</span>)}
          {row("Restricted category", e.restrictedCategory ? RESTRICTED[e.restrictedCategory] : "not restricted")}
          {row("Original filename", e.originalName)}
          {row("Format", `${e.format} · ${e.mimeType} · ${fmtSize(e.sizeBytes)}`)}
          {row("Uploaded", `${fmtDateTime(e.createdAt)} by ${e.uploader?.name ?? "—"}`)}
          {row("Current custodian", e.custodian?.name)}
          {row("Description", e.description)}
          {row("Source information", e.sourceInfo)}
          {row("Tags", (e.tags ?? []).join(", ") || "—")}
          {row("Original SHA-256", <span className="font-mono text-xs">{e.sha256}</span>)}
          {row("Current version", e.currentVersion)}
          {row("Last integrity check", e.lastIntegrityCheck?.at ? `${fmtDateTime(e.lastIntegrityCheck.at)} — ${e.lastIntegrityCheck.ok ? "intact" : "FAILED"}` : "never")}
        </dl>
      )}
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-gold" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { setIntegrity(await api(`/evidence/${e.id}/verify-integrity`, { method: "POST" })); await reload(); } catch (x) { setErr(x); } finally { setBusy(false); } }}>{busy ? <Spinner /> : <ShieldCheck className="h-4 w-4" />} Verify integrity</button>
        <button className="btn btn-ghost" onClick={() => download(`/evidence/${e.id}/file?download=1`, e.originalName).catch(setErr)}><Download className="h-4 w-4" /> Download original</button>
        {canWrite && !edit && <button className="btn btn-ghost" onClick={() => setEdit(true)}>Edit metadata</button>}
        {canWrite && <button className="btn btn-ghost" onClick={() => setTransfer(true)}><ArrowRightLeft className="h-4 w-4" /> Transfer custody</button>}
      </div>
      <ErrorNote error={err} />
      {integrity && (
        <div className={cx("rounded-xl border p-3 text-sm", integrity.ok ? "border-verdict/30 bg-verdict/5 text-verdict" : "border-alarm/30 bg-alarm/5 text-alarm")}>
          <div className="font-medium">{integrity.ok ? "All stored versions match their recorded SHA-256 and the custody chain is unbroken." : "Integrity problem detected."}</div>
          <ul className="mt-1 text-xs">{integrity.versions.map((v: any) => <li key={v.version}>v{v.version}: {v.ok ? "match" : `MISMATCH${v.error ? ` (${v.error})` : ""}`}</li>)}<li>Custody chain: {integrity.custodyChain.ok ? `${integrity.custodyChain.entries} entries, intact` : integrity.custodyChain.problems.join("; ")}</li></ul>
          <p className="mt-1 text-xs text-dim">{integrity.note}</p>
        </div>
      )}
      <Disclaimer />
      <Modal open={transfer} onClose={() => setTransfer(false)} title="Transfer custody"><TransferForm id={e.id} onDone={async () => { setTransfer(false); await reload(); }} /></Modal>
    </div>
  );
}

function TransferForm({ id, onDone }: { id: string; onDone: () => Promise<void> }) {
  const [toEmail, setTo] = useState(""); const [reason, setReason] = useState(""); const [err, setErr] = useState<unknown>(null);
  return (
    <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { await api(`/evidence/${id}/transfer`, { json: { toEmail, reason } }); await onDone(); } catch (x) { setErr(x); } }}>
      <p className="text-xs text-mist">The recipient must be an active member of this case in your organisation. The transfer is recorded permanently.</p>
      <div><label className="label">Recipient email *</label><input type="email" required className="field" value={toEmail} onChange={(e) => setTo(e.target.value)} /></div>
      <div><label className="label">Reason *</label><input required minLength={5} className="field" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      <ErrorNote error={err} /><div className="flex justify-end"><button className="btn btn-gold">Transfer</button></div>
    </form>
  );
}

function Analysis({ e, canWrite, reload }: { e: any; canWrite: boolean; reload: () => Promise<unknown> }) {
  const a = e.analysis;
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  if (e.status === "queued" || e.status === "processing") return <div className="flex items-center gap-3 text-sm text-mist"><Spinner /> Analysis {e.status}… transcription and OCR run on this computer and can take a few minutes.</div>;
  return (
    <div className="space-y-4 text-sm">
      {e.status === "failed" && <div className="rounded-lg border border-alarm/30 bg-alarm/10 p-3 text-alarm">Analysis failed: {e.processingError}</div>}
      {e.status === "stored" && <p className="text-mist">Stored without analysis.</p>}
      {canWrite && <button className="btn btn-ghost" onClick={async () => { try { await api(`/evidence/${e.id}/reanalyze`, { json: {} }); await reload(); } catch (x) { setErr(x); } }}><RefreshCw className="h-4 w-4" /> {a ? "Re-run analysis" : "Run analysis"}</button>}
      <ErrorNote error={err} />
      {a && (
        <>
          <div><div className="eyebrow mb-1">Processing steps</div><ul className="space-y-1 text-xs">{(a.steps ?? []).map((s: any, i: number) => <li key={i} className={s.ok ? "text-mist" : "text-alarm"}>{s.ok ? "✓" : "✗"} {s.step.replace(/_/g, " ")} · {(s.ms / 1000).toFixed(1)} s{s.detail ? ` · ${s.detail}` : ""}</li>)}</ul></div>
          {a.description && <div><div className="eyebrow mb-1">Image description — AI-generated ({a.description.engine})</div><p className="text-ivory">{a.description.text}</p></div>}
          {a.exif && <div><div className="eyebrow mb-1">Image metadata (EXIF)</div><p className="text-xs text-mist">{Object.entries(a.exif).map(([k, v]) => `${k}: ${v}`).join(" · ")}</p></div>}
          {a.media && <div><div className="eyebrow mb-1">Media metadata (ffprobe)</div><p className="text-xs text-mist">{a.media.format} · {a.media.duration_s?.toFixed?.(1)} s · {(a.media.streams ?? []).map((s: any) => `${s.codec_type} ${s.codec_name}${s.width ? ` ${s.width}×${s.height}` : ""}`).join(", ")}{Object.keys(a.media.tags ?? {}).length ? ` · ${Object.entries(a.media.tags).map(([k, v]) => `${k}: ${v}`).join(", ")}` : ""}</p></div>}
          {a.transcript && <div><div className="eyebrow mb-1">Transcript — {a.transcript.engine}, language {a.transcript.language}</div>
            <ul className="scroll-thin max-h-60 space-y-1 overflow-auto">{a.transcript.segments.map((s: any, i: number) => <li key={i}><span className="font-mono text-xs text-gold">{s.start.toFixed(1)}s</span> <span className="text-ivory">{s.text}</span></li>)}</ul>
            <p className="mt-1 text-xs text-dim">Automatic transcription; verify against the recording.</p></div>}
          {a.frames?.length > 0 && <div><div className="eyebrow mb-1">Sampled frames — AI descriptions</div><ul className="space-y-1">{a.frames.map((f: any, i: number) => <li key={i}><span className="font-mono text-xs text-gold">{f.t}s</span> <span className={f.error ? "text-alarm" : "text-mist"}>{f.description ?? f.error}</span></li>)}</ul></div>}
          {Object.keys(a.entities ?? {}).length > 0 && <div><div className="eyebrow mb-1">Entities</div><div className="space-y-1">{Object.entries(a.entities).map(([k, v]: any) => <div key={k} className="text-xs"><span className="text-dim">{k}: </span>{v.slice(0, 12).map((x: any) => <span key={x.text} className="chip mr-1 mb-1">{x.text}</span>)}</div>)}</div></div>}
          {a.dates?.length > 0 && <div><div className="eyebrow mb-1">Dates found</div><ul className="space-y-1 text-xs">{a.dates.slice(0, 20).map((x: any, i: number) => <li key={i}><span className="font-mono text-gold">{x.date}</span> <span className="text-mist">{x.event}</span></li>)}</ul></div>}
          {a.sections?.length > 0 && <div><div className="eyebrow mb-1">Legal provisions mentioned</div>{a.sections.map((s: any) => <span key={`${s.statute}${s.section}`} className="chip mr-1">{s.statute} {s.section}</span>)}</div>}
          {a.textChars > 0 && <div><button className="text-xs text-gold-soft hover:underline" onClick={async () => setText((await api(`/evidence/${e.id}/text`)).text)}>Show extracted text ({a.textChars.toLocaleString()} characters)</button>
            {text !== null && <pre className="scroll-thin mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-black/30 p-3 text-xs text-mist">{text}</pre>}</div>}
          <p className="text-xs text-dim">{a.disclaimer}</p>
        </>
      )}
    </div>
  );
}

function Links({ e, canWrite, reload }: { e: any; canWrite: boolean; reload: () => Promise<unknown> }) {
  const [docs, setDocs] = useState<any[]>([]);
  const [sugg, setSugg] = useState<any>(null);
  const [f, setF] = useState({ documentId: "", type: "document", note: "" });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api(`/documents?caseId=${e.caseId}&limit=200`).then((r) => setDocs(r.documents)).catch(() => undefined); }, [e.caseId]);
  const typeFor = (dt?: string) => (dt === "fir" ? "fir" : dt === "charge_sheet" ? "charge_sheet" : dt === "judgment" || dt === "order" ? "judgment" : "document");
  async function link(documentId: string, type: string, note?: string) { setErr(null); try { await api(`/evidence/${e.id}/links`, { json: { documentId, type, note: note || undefined } }); await reload(); } catch (x) { setErr(x); } }
  return (
    <div className="space-y-4 text-sm">
      {!e.links.length ? <p className="text-mist">Not linked to any case document yet.</p> : (
        <ul className="space-y-2">{e.links.map((l: any) => (
          <li key={l.id} className="flex items-center justify-between gap-2 rounded-lg border hairline px-3 py-2">
            <div><span className="chip mr-2 uppercase">{l.type.replace("_", " ")}</span><Link className="text-gold-soft hover:underline" to={`/app/documents/${l.documentId}`}>{l.title ?? l.documentId}</Link>{l.note && <div className="text-xs text-mist">{l.note}</div>}</div>
            {canWrite && <button className="text-xs text-dim hover:text-alarm" onClick={async () => { try { await api(`/evidence/${e.id}/links/${l.id}`, { method: "DELETE" }); await reload(); } catch (x) { setErr(x); } }}>Unlink</button>}
          </li>))}</ul>
      )}
      {canWrite && (
        <div className="grid gap-2 rounded-xl border hairline p-3 sm:grid-cols-[1.4fr_0.8fr_1fr_auto]">
          <select className="field" value={f.documentId} onChange={(x) => { const d = docs.find((y) => y.id === x.target.value); setF({ ...f, documentId: x.target.value, type: typeFor(d?.docType) }); }} aria-label="Case document"><option value="">Case document…</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.title} ({DOC_TYPE_LABEL[d.docType] ?? d.docType ?? d.status})</option>)}</select>
          <select className="field" value={f.type} onChange={(x) => setF({ ...f, type: x.target.value })} aria-label="Link type">{["fir", "charge_sheet", "statement", "judgment", "document"].map((t) => <option key={t} value={t}>{t.replace("_", " ")}</option>)}</select>
          <input className="field" placeholder="Note (optional)" value={f.note} onChange={(x) => setF({ ...f, note: x.target.value })} />
          <button className="btn btn-gold" disabled={!f.documentId} onClick={() => link(f.documentId, f.type, f.note)}><Link2 className="h-4 w-4" /> Link</button>
        </div>
      )}
      <ErrorNote error={err} />
      <div>
        <button className="btn btn-ghost" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { setSugg(await api(`/evidence/${e.id}/related-documents`)); } catch (x) { setErr(x); } finally { setBusy(false); } }}>{busy ? <Spinner /> : <Sparkles className="h-4 w-4" />} Suggest related case documents</button>
        {sugg && <div className="mt-2 space-y-2"><p className="text-xs text-dim">{sugg.note}</p>
          {sugg.suggestions.map((s: any) => <div key={s.document_id} className="rounded-lg border hairline p-2 text-xs"><div className="flex items-center justify-between gap-2"><span className="text-ivory">{s.title} <span className="text-dim">· p.{s.page} · similarity {s.score}</span></span>
            {canWrite && !e.links.some((l: any) => l.documentId === s.document_id) && <button className="btn btn-ghost !px-2 !py-1 text-xs" onClick={() => link(s.document_id, typeFor(s.docType), `Suggested by similarity ${s.score}; confirmed by user`)}>Confirm link</button>}</div>
            <p className="mt-1 text-mist">{s.passage}</p></div>)}
          {!sugg.suggestions.length && <p className="text-xs text-mist">No similar processed documents in this case.</p>}</div>}
      </div>
    </div>
  );
}

function Versions({ d, canWrite, reload }: { d: any; canWrite: boolean; reload: () => Promise<unknown> }) {
  const e = d.evidence;
  const [file, setFile] = useState<File | null>(null); const [reason, setReason] = useState(""); const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-4 text-sm">
      <ul className="space-y-2">{d.versions.map((v: any) => (
        <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border hairline px-3 py-2">
          <div><span className="chip mr-2">v{v.version}{v.version === 1 ? " · original" : ""}</span>{v.originalName} <span className="text-xs text-dim">{fmtSize(v.sizeBytes)} · {fmtDateTime(v.createdAt)}</span>
            <div className="font-mono text-[0.68rem] text-dim">{v.sha256}</div>{v.reason && <div className="text-xs text-mist">{v.reason}</div>}</div>
          <button className="btn btn-ghost !px-2 !py-1 text-xs" onClick={() => download(`/evidence/${e.id}/file?version=${v.version}&download=1`, v.originalName).catch(setErr)}><Download className="h-3 w-3" /> Download</button>
        </li>))}</ul>
      {canWrite && (
        <div className="space-y-2 rounded-xl border hairline p-3">
          <div className="eyebrow">Add a new version</div>
          <p className="text-xs text-dim">The original and earlier versions are kept unchanged; a reason is required and recorded in the chain of custody.</p>
          <input type="file" accept={ACCEPT} onChange={(x) => setFile(x.target.files?.[0] ?? null)} className="text-xs text-mist" aria-label="New version file" />
          <input className="field" placeholder="Reason (e.g. enhanced copy from forensic lab)" value={reason} onChange={(x) => setReason(x.target.value)} />
          <ErrorNote error={err} />
          <div className="flex justify-end"><button className="btn btn-gold" disabled={!file || reason.trim().length < 5 || busy} onClick={async () => {
            setBusy(true); setErr(null); const fd = new FormData(); fd.append("file", file!); fd.append("reason", reason);
            try { await upload(`/evidence/${e.id}/versions`, fd); setFile(null); setReason(""); await reload(); } catch (x) { setErr(x); } finally { setBusy(false); } }}>{busy ? <Spinner /> : "Add version"}</button></div>
        </div>
      )}
    </div>
  );
}

function Custody({ id, code }: { id: string; code: string }) {
  const [c, setC] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  useEffect(() => { api(`/evidence/${id}/custody`).then(setC).catch(setErr); }, [id]);
  if (!c) return err ? <ErrorNote error={err} /> : <Spinner />;
  return (
    <div className="space-y-4 text-sm">
      <div className={cx("flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3", c.chain.ok ? "border-verdict/30 bg-verdict/5" : "border-alarm/30 bg-alarm/5")}>
        <span className={c.chain.ok ? "text-verdict" : "text-alarm"}>{c.chain.ok ? `Chain intact — ${c.chain.entries} hash-linked entries` : `Chain broken: ${c.chain.problems.join("; ")}`}</span>
        <div className="flex gap-2"><button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => download(`/evidence/${id}/custody/export?format=pdf`, `custody-${code}.pdf`).catch(setErr)}><Download className="h-3.5 w-3.5" /> PDF</button>
          <button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => download(`/evidence/${id}/custody/export?format=docx`, `custody-${code}.docx`).catch(setErr)}><Download className="h-3.5 w-3.5" /> DOCX</button></div>
      </div>
      <ErrorNote error={err} />
      <ol className="relative ml-2 border-l border-gold/25 pl-5">
        {c.entries.map((x: any) => (
          <li key={x.id} className="relative mb-3">
            <span className="absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full bg-gold ring-4 ring-obsidian" />
            <div className="flex flex-wrap items-center gap-2 text-xs"><span className="font-mono text-dim">#{x.seq}</span><span className="font-mono text-gold">{fmtDateTime(x.at)}</span><span className="chip capitalize">{x.action.replace(/_/g, " ")}</span><span className="text-ivory">{x.actorName}</span></div>
            {x.action === "transferred" && <div className="text-xs text-mist">{x.fromName} → {x.toName}</div>}
            {x.integrity && <div className={cx("text-xs", x.integrity.ok ? "text-verdict" : "text-alarm")}>Integrity {x.integrity.ok ? "verified" : "FAILED"}</div>}
            {x.details && <div className="break-all text-[0.7rem] text-dim">{JSON.stringify(x.details).slice(0, 260)}</div>}
            <div className="font-mono text-[0.62rem] text-dim/70">hash {x.hash.slice(0, 24)}… ← {x.prevHash.slice(0, 12)}…</div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Access({ id }: { id: string }) {
  const [logs, setLogs] = useState<any[] | null>(null); const [err, setErr] = useState<unknown>(null);
  useEffect(() => { api(`/evidence/${id}/access-logs`).then((r) => setLogs(r.logs)).catch(setErr); }, [id]);
  if (!logs) return err ? <ErrorNote error={err} /> : <Spinner />;
  return (
    <table className="w-full text-xs"><thead className="text-left text-dim"><tr><th className="py-1">When</th><th>User</th><th>Action</th><th>Version</th></tr></thead>
      <tbody>{logs.map((l) => <tr key={l.id} className="border-t hairline"><td className="py-1.5 font-mono text-gold">{fmtDateTime(l.at)}</td><td className="text-ivory">{l.userName} <span className="text-dim">({l.userRole})</span></td><td className="text-mist">{l.action.replace(/_/g, " ")}</td><td className="text-mist">{l.version ?? "—"}</td></tr>)}</tbody></table>
  );
}

/* ---------------------------------------------------------------- relationship graph (2D, readable labels) */
function RelationGraph({ caseId, onOpen }: { caseId: string; onOpen: (id: string) => void }) {
  const [g, setG] = useState<any>(null); const [err, setErr] = useState<unknown>(null); const [hover, setHover] = useState<string | null>(null);
  useEffect(() => { api(`/evidence/graph?caseId=${caseId}`).then(setG).catch(setErr); }, [caseId]);
  const layout = useMemo(() => {
    if (!g) return null;
    const rowH = 46, H = Math.max(g.evidence.length, g.documents.length, 1) * rowH + 40;
    const ev = new Map(g.evidence.map((e: any, i: number) => [e.id, { ...e, x: 40, y: 30 + i * rowH }]));
    const dc = new Map(g.documents.map((d: any, i: number) => [d.id, { ...d, x: 560, y: 30 + i * rowH }]));
    return { H, ev, dc };
  }, [g]);
  if (!g || !layout) return err ? <ErrorNote error={err} /> : <Spinner />;
  if (!g.evidence.length) return <p className="text-sm text-mist">No evidence registered for this case.</p>;
  return (
    <div>
      <p className="mb-2 text-xs text-dim">Left: evidence ({g.evidence.length}). Right: case documents ({g.documents.length}). Lines are links you created; hover to highlight, click evidence to open.</p>
      <div className="scroll-thin max-h-[60vh] overflow-auto">
        <svg viewBox={`0 0 860 ${layout.H}`} className="w-full min-w-[640px]" role="img" aria-label="Evidence to document relationship graph">
          {g.links.map((l: any, i: number) => {
            const a: any = layout.ev.get(l.evidence), b: any = layout.dc.get(l.document);
            if (!a || !b) return null;
            const on = !hover || hover === l.evidence || hover === l.document;
            return <g key={i} opacity={on ? 1 : 0.15}><path d={`M${a.x + 250},${a.y} C${a.x + 380},${a.y} ${b.x - 130},${b.y} ${b.x},${b.y}`} fill="none" stroke="#d4b77c" strokeWidth={1.4} strokeOpacity={0.7} />
              <text x={(a.x + 250 + b.x) / 2} y={(a.y + b.y) / 2 - 4} fill="#a39d91" fontSize={10} textAnchor="middle">{l.type.replace("_", " ")}</text></g>;
          })}
          {[...layout.ev.values()].map((e: any) => (
            <g key={e.id} transform={`translate(${e.x},${e.y})`} className="cursor-pointer" onMouseEnter={() => setHover(e.id)} onMouseLeave={() => setHover(null)} onClick={() => onOpen(e.id)}>
              <rect x={0} y={-15} width={250} height={30} rx={8} fill="#1c1d22" stroke={CAT_COLOR[e.category]} strokeOpacity={0.6} />
              <circle cx={14} cy={0} r={4} fill={CAT_COLOR[e.category]} />
              <text x={26} y={4} fill="#f3eee3" fontSize={11}>{e.evidenceId} · {e.title.slice(0, 22)}</text>
            </g>
          ))}
          {[...layout.dc.values()].map((d: any) => (
            <g key={d.id} transform={`translate(${d.x},${d.y})`} onMouseEnter={() => setHover(d.id)} onMouseLeave={() => setHover(null)}>
              <rect x={0} y={-15} width={260} height={30} rx={8} fill="#141518" stroke="rgba(212,183,124,.35)" />
              <text x={12} y={4} fill="#e9d6ab" fontSize={11}>{(DOC_TYPE_LABEL[d.docType] ?? d.docType ?? "Document")} · {d.title.slice(0, 26)}</text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}
