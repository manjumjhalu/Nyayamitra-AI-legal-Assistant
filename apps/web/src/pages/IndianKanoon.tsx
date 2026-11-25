import { Bookmark, BookmarkCheck, BookmarkPlus, ExternalLink, Eye, Globe, Search, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Empty, ErrorNote, Modal, Panel, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";

/** Attribution required by the Indian Kanoon API terms wherever its content is shown. */
export function IkAttribution({ className = "" }: { className?: string }) {
  const [logo, setLogo] = useState(true);
  return (
    <a href="https://indiankanoon.org" target="_blank" rel="noreferrer"
      className={"inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-mist hover:text-ivory " + className}>
      {/* Place the official "powered by IKanoon" logo at apps/web/public/ikanoon-logo.png to show it here unaltered. */}
      {logo && <img src="/ikanoon-logo.png" alt="" className="h-5" onError={() => setLogo(false)} />}
      <span>Powered by <strong className="text-ivory">IndianKanoon</strong></span>
    </a>
  );
}

export default function IndianKanoonTab() {
  const { user } = useAuth();
  const [status, setStatus] = useState<any>(null);
  const [f, setF] = useState({ query: "", court: "", fromDate: "", toDate: "", category: "", year: "", title: "" });
  const [saved, setSaved] = useState<any[]>([]);
  const loadSaved = () => api("/ikanoon/saved").then((r) => setSaved(r.saved)).catch(() => null);
  const isSaved = (tid: string) => saved.some((x) => x.tid === tid);
  async function toggleSave(d: any) {
    if (isSaved(d.tid)) await api(`/ikanoon/saved/${d.tid}`, { method: "DELETE" });
    else await api("/ikanoon/saved", { json: { tid: d.tid, title: d.title, court: d.court, date: d.date } });
    loadSaved();
  }
  const [res, setRes] = useState<any>(null);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [preview, setPreview] = useState<any>(null);
  const [importing, setImporting] = useState<any>(null);

  useEffect(() => { api("/ikanoon/status").then(setStatus).catch(setErr); loadSaved(); }, []);

  async function search(p = 0) {
    if (f.query.trim().length < 2 && !f.category && f.title.trim().length < 2) return;
    setBusy(true); setErr(null);
    try {
      const body: any = { query: f.query, page: p };
      for (const k of ["court", "fromDate", "toDate", "category", "title"] as const) if (f[k]) body[k] = f[k];
      if (f.year && !f.fromDate && !f.toDate) body.year = Number(f.year);
      const r = await api("/ikanoon/search", { json: body });
      setRes(r); setPage(p); setStatus((s: any) => ({ ...s, usage: r.usage }));
    } catch (e) { setErr(e); } finally { setBusy(false); }
  }
  async function openPreview(tid: string) {
    setPreview({ loading: true, tid });
    try { const r = await api(`/ikanoon/doc/${tid}`); setPreview(r); setStatus((s: any) => ({ ...s, usage: r.usage })); }
    catch (e) { setPreview(null); setErr(e); }
  }

  if (status && !status.enabled)
    return <Panel><Empty icon={<Globe className="h-6 w-6" />} title="Indian Kanoon is not configured">Add <code>INDIANKANOON_API_TOKEN</code> to <code>.env</code> and restart the API.</Empty></Panel>;

  const u = status?.usage;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <IkAttribution />
        {u && <span className="text-xs text-dim">Today: {u.calls}/{u.limit} paid calls · ₹{u.costInr.toFixed(2)} · search ₹{status.prices.search} · document ₹{status.prices.doc} (repeat views are cached and free)</span>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); search(0); }} className="glass grid gap-2 rounded-2xl p-3 md:grid-cols-[1fr_190px_170px_110px_auto] xl:grid-cols-[1fr_190px_170px_110px_140px_140px_auto]">
        <div className="flex items-center gap-2"><Search className="ml-2 h-5 w-5 shrink-0 text-gold" />
          <input className="w-full bg-transparent px-1 py-2 outline-none placeholder:text-dim" value={f.query} onChange={(e) => setF({ ...f, query: e.target.value })}
            placeholder='e.g. anticipatory bail "cooperated with investigation"' aria-label="Search Indian Kanoon" /></div>
        <select className="field" value={f.court} onChange={(e) => setF({ ...f, court: e.target.value })} aria-label="Court">
          <option value="">All courts &amp; laws</option>{status && Object.entries(status.courts).map(([k, v]) => <option key={k} value={k}>{v as string}</option>)}</select>
        <select className="field" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} aria-label="Case category">
          <option value="">Any category</option>{status?.categories && Object.entries(status.categories).map(([k, v]) => <option key={k} value={k}>{v as string}</option>)}</select>
        <select className="field" value={f.year} onChange={(e) => setF({ ...f, year: e.target.value, fromDate: "", toDate: "" })} aria-label="Year">
          <option value="">Any year</option>{Array.from({ length: 2026 - 1950 + 1 }, (_, i) => 2026 - i).map((y) => <option key={y} value={y}>{y}</option>)}</select>
        <input className="field hidden xl:block" type="date" value={f.fromDate} onChange={(e) => setF({ ...f, fromDate: e.target.value, year: "" })} aria-label="From date" title="Decided on or after" />
        <input className="field hidden xl:block" type="date" value={f.toDate} onChange={(e) => setF({ ...f, toDate: e.target.value, year: "" })} aria-label="To date" title="Decided on or before" />
        <button className="btn btn-gold" disabled={busy || (f.query.trim().length < 2 && !f.category && f.title.trim().length < 2)}>{busy ? <Spinner /> : "Search"}</button>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <input className="field !w-72" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Case name contains (e.g. Arnesh Kumar)" aria-label="Case name contains" />
        <span className="text-xs text-dim">Best way to find a specific known judgment.</span>
      </div>
      <p className="text-xs text-dim">Operators: quotes for phrases, <code>ANDD</code> / <code>ORR</code> / <code>NOTT</code> (with spaces). Results come from Indian Kanoon and are not in NyāyaMitra's index until you add them.</p>
      <ErrorNote error={err} />

      {res && (res.docs.length === 0 ? <Panel><Empty title="No results">Try fewer words or remove filters.</Empty></Panel> : (
        <div className="space-y-3">
          <div className="text-xs text-dim">{res.found} · page {res.page + 1}{res.cached ? " · from cache (free)" : ` · ₹${res.costInr}`} · query sent: <code className="text-mist">{res.formInput}</code></div>
          {res.docs.map((d: any) => (
            <div key={d.tid} className="glass rounded-2xl p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-display text-xl leading-snug">{d.title}</div>
                  <div className="mt-0.5 text-xs text-dim">{d.court} · {d.date}{d.author ? ` · ${d.author}` : ""} · cites {d.numcites} · cited by {d.numcitedby}</div>
                </div>
                {d.imported && <Link to={`/app/documents/${d.imported.id}`} className="chip chip-gold">In NyāyaMitra ({d.imported.repo}{d.imported.repo === "public" ? `, ${d.imported.approval}` : ""})</Link>}
              </div>
              {/* headline is sanitised server-side to plain text + <b> only */}
              <p className="mt-2 text-sm text-mist [&_b]:text-gold-soft" dangerouslySetInnerHTML={{ __html: d.headline }} />
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="btn btn-ghost !py-1.5 text-xs" onClick={() => openPreview(d.tid)}><Eye className="h-3.5 w-3.5" /> Preview</button>
                <button className="btn btn-gold !py-1.5 text-xs" onClick={() => setImporting(d)}><BookmarkPlus className="h-3.5 w-3.5" /> Add to NyāyaMitra</button>
                <button className="btn btn-ghost !py-1.5 text-xs" onClick={() => toggleSave(d)} aria-pressed={isSaved(d.tid)}>
                  {isSaved(d.tid) ? <><BookmarkCheck className="h-3.5 w-3.5 text-gold" /> Saved</> : <><Bookmark className="h-3.5 w-3.5" /> Save reference</>}</button>
                <a className="btn btn-ghost !py-1.5 text-xs" href={d.url} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" /> indiankanoon.org</a>
              </div>
            </div>
          ))}
          <div className="flex justify-center gap-2">
            <button className="btn btn-ghost" disabled={busy || page === 0} onClick={() => search(page - 1)}>Previous</button>
            <button className="btn btn-ghost" disabled={busy || res.docs.length < 10} onClick={() => search(page + 1)}>Next page (₹{status?.prices.search})</button>
          </div>
        </div>
      ))}

      <Panel eyebrow="Your bookmarks" title={`Saved references (${saved.length})`} bodyClass="p-0">
        {saved.length === 0 ? <p className="px-5 py-4 text-sm text-mist">Save judgments from the results to keep a verifiable reading list (title, court, date and Indian Kanoon link).</p> : (
          <ul className="divide-y divide-white/5">{saved.map((x) => (
            <li key={x.tid} className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0"><div className="truncate text-sm">{x.title}</div><div className="text-xs text-dim">{x.court} · {x.date}</div></div>
              <div className="flex shrink-0 gap-1">
                <button className="btn btn-ghost !px-2 !py-1 text-xs" onClick={() => openPreview(x.tid)}><Eye className="h-3.5 w-3.5" /></button>
                <button className="btn btn-ghost !px-2 !py-1 text-xs" onClick={() => setImporting({ tid: x.tid, title: x.title })}><BookmarkPlus className="h-3.5 w-3.5" /></button>
                <a className="btn btn-ghost !px-2 !py-1 text-xs" href={x.url} target="_blank" rel="noreferrer" aria-label="Open on indiankanoon.org"><ExternalLink className="h-3.5 w-3.5" /></a>
                <button className="btn btn-ghost !px-2 !py-1 text-xs" aria-label="Remove" onClick={() => toggleSave(x)}><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            </li>
          ))}</ul>
        )}
      </Panel>

      <Modal open={!!preview} onClose={() => setPreview(null)} title={preview?.title ?? "Loading…"} wide>
        {preview?.loading ? <Spinner /> : preview && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-dim">
              <span>{preview.court} · {preview.date} · cites {preview.numcites} · cited by {preview.numcitedby}{preview.courtCopyAvailable ? " · court copy available" : ""}</span>
              <IkAttribution />
            </div>
            <pre className="scroll-thin max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-xl border hairline bg-black/30 p-4 font-sans text-[0.85rem] leading-relaxed text-ivory/90">{preview.text}{preview.truncated ? "\n\n[… preview truncated]" : ""}</pre>
            <button className="btn btn-gold" onClick={() => { setImporting({ tid: preview.tid, title: preview.title }); setPreview(null); }}><BookmarkPlus className="h-4 w-4" /> Add to NyāyaMitra</button>
          </div>
        )}
      </Modal>
      <ImportDialog doc={importing} isAdmin={user?.role === "admin"} onClose={() => setImporting(null)}
        onDone={() => { setImporting(null); search(page); }} />
    </div>
  );
}

function ImportDialog({ doc, isAdmin, onClose, onDone }: { doc: any; isAdmin: boolean; onClose: () => void; onDone: () => void }) {
  const [cases, setCases] = useState<any[]>([]);
  const [target, setTarget] = useState<"case" | "public">(isAdmin ? "public" : "case");
  const [caseId, setCaseId] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [done, setDone] = useState<any>(null);
  useEffect(() => { if (doc) { setDone(null); setErr(null); api("/cases").then((r) => setCases(r.cases)); } }, [doc]);
  async function go() {
    setBusy(true); setErr(null);
    try { setDone(await api("/ikanoon/import", { json: { tid: doc.tid, target, caseId: target === "case" ? caseId : undefined } })); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!doc} onClose={done ? onDone : onClose} title="Add judgment to NyāyaMitra">
      {done ? (
        <div className="space-y-3 text-sm">
          <p>{done.alreadyImported ? "Already in NyāyaMitra; nothing was charged again." : `Added (${done.basis}). It's now being processed: OCR if needed, entities, sections and indexing.`}</p>
          {!done.alreadyImported && <p className="text-xs text-dim">Indian Kanoon cost: ₹{done.costInr}{target === "public" ? " · Public documents become searchable after approval (Admin → Approvals)." : ""}</p>}
          <div className="flex gap-2"><Link className="btn btn-gold" to={`/app/documents/${done.document.id}`}>Open document</Link><button className="btn btn-ghost" onClick={onDone}>Close</button></div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-mist">{doc?.title}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <button onClick={() => setTarget("case")} className={"rounded-xl border p-3 text-left text-sm " + (target === "case" ? "border-gold/60 bg-gold/10" : "border-white/10")}>
              <div className="font-semibold">Into one of my cases</div><div className="text-[0.7rem] text-dim">Private to your organisation; usable in case chat right away</div></button>
            <button disabled={!isAdmin} onClick={() => setTarget("public")} className={"rounded-xl border p-3 text-left text-sm disabled:opacity-40 " + (target === "public" ? "border-gold/60 bg-gold/10" : "border-white/10")}>
              <div className="font-semibold">Public repository</div><div className="text-[0.7rem] text-dim">{isAdmin ? "Searchable by everyone after approval" : "Administrators only"}</div></button>
          </div>
          {target === "case" && <select className="field" value={caseId} onChange={(e) => setCaseId(e.target.value)} aria-label="Case"><option value="">Select a case…</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>}
          <p className="text-xs text-dim">Uses the court's original PDF when Indian Kanoon has one, so page citations match the official copy. Otherwise the Indian Kanoon text is rendered to a PDF stamped "page numbers refer to this rendering". Typical cost ₹0.22–0.72 (once; cached afterwards).</p>
          <ErrorNote error={err} />
          <button className="btn btn-gold w-full" disabled={busy || (target === "case" && !caseId)} onClick={go}>{busy ? <><Spinner /> Fetching from Indian Kanoon…</> : "Add"}</button>
        </div>
      )}
    </Modal>
  );
}
