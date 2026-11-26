import { BookOpenText, ExternalLink, Globe, Library, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, Modal, Panel, Spinner, Tabs } from "../../components/ui";
import { api } from "../../lib/api";
import { JudgeHeader } from "../../lib/judge";

type Src = "repository" | "ikanoon";

export default function JudgeLegalResearch() {
  const [src, setSrc] = useState<Src>("repository");
  const [q, setQ] = useState("");
  const [court, setCourt] = useState("");
  const [year, setYear] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [repo, setRepo] = useState<any>(null);
  const [ik, setIk] = useState<any>(null);
  const [ikStatus, setIkStatus] = useState<any>(null);
  const [preview, setPreview] = useState<any>(null);
  useEffect(() => { api("/ikanoon/status").then(setIkStatus).catch(() => setIkStatus({ enabled: false })); }, []);

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true); setErr(null);
    try {
      if (src === "repository") setRepo(await api("/research/search", { json: { query: q, scope: { includePublic: true, includePrivate: false, ...(court ? { court } : {}), ...(year ? { yearFrom: Number(year), yearTo: Number(year) } : {}) }, topK: 20 } }));
      else setIk(await api("/ikanoon/search", { json: { query: q, ...(court ? { court } : {}), ...(year ? { year: Number(year) } : {}) } }));
    } catch (x) { setErr(x); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow="Independent research" title="Judicial legal research" />
      <p className="text-xs text-dim">Results come from real sources only: the platform's administrator-approved public judgment repository (searched with InLegal-SBERT) and the Indian Kanoon API. The Supreme Court website and eCourts portal are not queried automatically (no suitable public API; CAPTCHA and terms restrict automated access) — open them directly when needed:
        {" "}<a className="text-gold-soft hover:underline" href="https://www.sci.gov.in/" target="_blank" rel="noreferrer">sci.gov.in</a> · <a className="text-gold-soft hover:underline" href="https://services.ecourts.gov.in/ecourtindia_v6/" target="_blank" rel="noreferrer">eCourts services</a>.</p>
      <Panel bodyClass="p-0">
        <div className="px-3"><Tabs<Src> value={src} onChange={setSrc} tabs={[{ id: "repository", label: "Public judgment repository" }, { id: "ikanoon", label: `Indian Kanoon${ikStatus && !ikStatus.enabled ? " (not configured)" : ""}` }]} /></div>
        <form onSubmit={search} className="grid gap-2 p-4 md:grid-cols-[1fr_200px_110px_auto]">
          <input className="field" placeholder={src === "repository" ? "Legal question or proposition, e.g. anticipatory bail where custodial interrogation not required" : "Search terms, e.g. Section 438 anticipatory bail parity"} value={q} onChange={(e) => setQ(e.target.value)} />
          {src === "ikanoon" ? (
            <select className="field" value={court} onChange={(e) => setCourt(e.target.value)} aria-label="Court"><option value="">All courts</option>{Object.entries(ikStatus?.courts ?? {}).map(([k, v]) => <option key={k} value={k}>{String(v)}</option>)}</select>
          ) : <input className="field" placeholder="Court (optional)" value={court} onChange={(e) => setCourt(e.target.value)} />}
          <input className="field" type="number" placeholder="Year" value={year} onChange={(e) => setYear(e.target.value)} aria-label="Year" />
          <button className="btn btn-gold" disabled={q.trim().length < 2 || busy || (src === "ikanoon" && !ikStatus?.enabled)}>{busy ? <Spinner /> : <Search className="h-4 w-4" />} Search</button>
        </form>
        {src === "ikanoon" && ikStatus?.enabled && <p className="px-4 pb-3 text-[0.7rem] text-dim">Each uncached search is a paid Indian Kanoon call (₹{ikStatus.prices?.search}); today {ikStatus.usage?.calls}/{ikStatus.usage?.limit} calls. Powered by IndianKanoon.</p>}
      </Panel>
      <ErrorNote error={err} />

      {src === "repository" && repo && (
        <Panel eyebrow={`${repo.documents?.length ?? 0} judgments`} title="Repository results">
          {!repo.documents?.length ? <p className="text-sm text-mist">No approved judgment in the repository matched. This does not mean no precedent exists — try Indian Kanoon.</p> : (
            <ul className="space-y-3">{repo.documents.map((d: any) => (
              <li key={d.doc_id} className="rounded-xl border hairline p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><Link to={`/app/documents/${d.doc_id}`} className="text-ivory hover:text-gold-soft"><Library className="mr-1 inline h-4 w-4 text-gold" />{d.title}</Link>
                  {d.source_url && <a href={d.source_url} target="_blank" rel="noreferrer" className="text-xs text-gold-soft hover:underline">Original source <ExternalLink className="inline h-3 w-3" /></a>}</div>
                <div className="text-xs text-mist">{[d.court, d.decision_date ?? d.year, d.case_number].filter(Boolean).join(" · ") || "court/date not recorded"}</div>
                {d.passages.slice(0, 2).map((p: any, i: number) => <blockquote key={i} className="mt-2 border-l-2 border-gold/30 pl-2 text-xs text-mist"><b className="text-gold-soft">p.{p.page_start}</b> {p.text.slice(0, 420)}…</blockquote>)}
              </li>))}</ul>
          )}
        </Panel>
      )}
      {src === "ikanoon" && ik && (
        <Panel eyebrow={`${ik.found ?? ik.docs.length} found · query ${ik.formInput}`} title="Indian Kanoon results">
          {!ik.docs.length ? <p className="text-sm text-mist">No results.</p> : (
            <ul className="space-y-3">{ik.docs.map((d: any) => (
              <li key={d.tid} className="rounded-xl border hairline p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-ivory"><Globe className="mr-1 inline h-4 w-4 text-gold" />{d.title}</span>
                  <a href={d.url} target="_blank" rel="noreferrer" className="text-xs text-gold-soft hover:underline">indiankanoon.org <ExternalLink className="inline h-3 w-3" /></a></div>
                <div className="text-xs text-mist">{d.court} · {d.date} · cites {d.numcites} · cited by {d.numcitedby}</div>
                {d.headline && <p className="mt-1 text-xs text-mist" dangerouslySetInnerHTML={{ __html: d.headline }} />}
                <button className="mt-2 text-xs text-gold-soft hover:underline" onClick={async () => { setPreview({ loading: true }); try { setPreview(await api(`/ikanoon/doc/${d.tid}`)); } catch (x) { setPreview(null); setErr(x); } }}><BookOpenText className="mr-1 inline h-3.5 w-3.5" />Read judgment text (₹{ikStatus?.prices?.doc} unless cached)</button>
              </li>))}</ul>
          )}
          <p className="mt-3 text-[0.7rem] text-dim">{ik.attribution?.text}. Headlines are Indian Kanoon's search extracts (matching terms in bold).</p>
        </Panel>
      )}
      <Modal open={!!preview} onClose={() => setPreview(null)} title={preview?.title ?? "Judgment"} wide>
        {preview?.loading ? <Spinner /> : preview && (
          <div className="space-y-2 text-sm">
            <div className="text-xs text-mist">{preview.court} · {preview.date} · <a className="text-gold-soft hover:underline" href={preview.url} target="_blank" rel="noreferrer">original on Indian Kanoon</a></div>
            <pre className="scroll-thin max-h-[60vh] overflow-auto whitespace-pre-wrap font-sans text-xs text-mist">{preview.text}</pre>
            {preview.truncated && <p className="text-xs text-dim">Text truncated; open the original for the full judgment.</p>}
          </div>
        )}
      </Modal>
    </div>
  );
}
