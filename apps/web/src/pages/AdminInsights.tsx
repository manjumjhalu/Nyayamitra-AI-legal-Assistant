import { Database, Download, MessageSquareHeart, Scale, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, Panel, Spinner, Stat } from "../components/ui";
import { api } from "../lib/api";
import { cx, fmtDate, fmtDateTime } from "../lib/format";

const fmtRate = (v: number | null | undefined) => (v == null ? "NOT EVALUATED" : `${Math.round(v * 100)}%`);

/** Corpus provenance and expansion (public judgment repository). */
export function CorpusAdmin() {
  const [s, setS] = useState<any>(null);
  const [q, setQ] = useState({ query: "", fromDate: "2024-07-01", court: "" });
  const [ik, setIk] = useState<any>(null);
  const [pick, setPick] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [out, setOut] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => api("/research/corpus/stats").then(setS).catch(setErr), []);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="space-y-6">
      <div><div className="eyebrow">Administration</div><h1 className="mt-1 font-display text-4xl sm:text-5xl">Judgment corpus</h1>
        <p className="mt-1 max-w-3xl text-sm text-mist">Provenance of every public judgment (source, court, decision date, citation, version, retrieval time) and expansion from the Indian Kanoon API. Imported judgments wait for your approval before they enter search. {s?.vectorStore}</p></div>
      <ErrorNote error={err} />
      {s && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat label="Public judgments" value={s.total} icon={<Database className="h-4 w-4" />} />
          <Stat label="Decided 2021 or later" value={s.post2020} />
          <Stat label="After 1 July 2024 (BNS era)" value={s.postBnsCommencement} />
          <Stat label="Courts" value={s.byCourt.length} hint={s.byCourt.map((c: any) => `${c._id ?? "unknown"} ${c.n}`).join(" · ")} />
        </div>
      )}
      <Panel eyebrow="Expand from Indian Kanoon (paid API, daily cap applies)" title="Find judgments to import">
        <form className="grid gap-2 md:grid-cols-[1.4fr_1fr_1fr_auto]" onSubmit={async (e) => { e.preventDefault(); setBusy("search"); setErr(null); setPick([]);
          try { setIk(await api("/ikanoon/search", { json: { query: q.query || "Bharatiya Nyaya Sanhita", fromDate: q.fromDate || undefined, ...(q.court ? { court: q.court } : {}) } })); } catch (x) { setErr(x); } finally { setBusy(null); } }}>
          <input className="field" placeholder='Query (default: "Bharatiya Nyaya Sanhita")' value={q.query} onChange={(e) => setQ({ ...q, query: e.target.value })} />
          <input className="field" type="date" value={q.fromDate} onChange={(e) => setQ({ ...q, fromDate: e.target.value })} aria-label="Decided from" />
          <select className="field" value={q.court} onChange={(e) => setQ({ ...q, court: e.target.value })} aria-label="Court"><option value="">All courts</option><option value="supremecourt">Supreme Court</option><option value="highcourts">All High Courts</option><option value="karnataka">Karnataka HC</option><option value="delhi">Delhi HC</option><option value="bombay">Bombay HC</option></select>
          <button className="btn btn-ghost" disabled={!!busy}>{busy === "search" ? <Spinner /> : <Search className="h-4 w-4" />} Search</button>
        </form>
        {ik && (
          <div className="mt-3 space-y-2">
            <p className="text-xs text-dim">{ik.found ?? ik.docs.length} found · query {ik.formInput} · {ik.cached ? "cached (free)" : `₹${ik.costInr}`}</p>
            <ul className="max-h-80 space-y-1 overflow-auto scroll-thin">{ik.docs.map((d: any) => (
              <li key={d.tid} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-[#d4b77c]" disabled={!!d.imported} checked={pick.includes(String(d.tid))} onChange={(e) => setPick(e.target.checked ? [...pick, String(d.tid)] : pick.filter((x) => x !== String(d.tid)))} />
                <span><span className="text-ivory">{d.title}</span> <span className="text-xs text-dim">{d.court} · {d.date}{d.imported ? " · already in NyāyaMitra" : ""}</span></span></li>))}</ul>
            <button className="btn btn-gold" disabled={!pick.length || !!busy} onClick={async () => { if (!confirm(`Import ${pick.length} judgment(s)? Each costs about ₹0.70–1.20 in Indian Kanoon API calls unless cached.`)) return;
              setBusy("import"); setErr(null); try { setOut(await api("/research/corpus/import-batch", { json: { tids: pick } })); load(); } catch (x) { setErr(x); } finally { setBusy(null); } }}>{busy === "import" ? <Spinner /> : <Download className="h-4 w-4" />} Import {pick.length || ""} into the public repository</button>
            {out && <ul className="text-xs">{out.results.map((r: any) => <li key={r.tid} className={r.status === "failed" ? "text-alarm" : "text-verdict"}>{r.tid}: {r.status}{r.error ? ` — ${r.error}` : ""}{r.basis ? ` (${r.basis})` : ""}</li>)}<li className="text-dim">Cost ₹{out.costInr}. Approve them under Administration → Approvals.</li></ul>}
          </div>
        )}
      </Panel>
      {s && (
        <Panel eyebrow="Provenance" title="Public judgments" bodyClass="p-0">
          <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-xs"><thead className="text-left text-dim"><tr><th className="px-4 py-2">Title</th><th>Court</th><th>Decided</th><th>Citation / case no.</th><th>Source</th><th>Version</th><th>Retrieved</th><th>Status</th></tr></thead>
            <tbody>{s.documents.map((d: any) => (
              <tr key={d.id} className="border-t hairline align-top"><td className="px-4 py-1.5"><Link className="text-ivory hover:text-gold-soft" to={`/app/documents/${d.id}`}>{d.title}</Link></td><td className="text-mist">{d.court ?? "—"}</td><td>{fmtDate(d.decisionDate) || d.year || "—"}</td>
                <td className="text-mist">{d.citation ?? d.caseNumber ?? "—"}</td><td className="text-mist">{d.sourceUrl ? <a className="text-gold-soft hover:underline" href={d.sourceUrl} target="_blank" rel="noreferrer">{String(d.source).split(" (")[0]}</a> : d.source}</td>
                <td>v{d.version}</td><td title={d.retrievedAtBasis}>{fmtDateTime(d.retrievedAt)}</td><td className="capitalize">{d.approval} · {d.status}</td></tr>))}</tbody></table></div>
        </Panel>
      )}
    </div>
  );
}

/** Authorised review of conflict-of-interest matches. */
export function ConflictReviews() {
  const [status, setStatus] = useState<"requested" | "confirmed" | "dismissed">("requested");
  const [list, setList] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => api(`/conflicts/reviews?status=${status}`).then((r) => setList(r.checks)).catch(setErr), [status]);
  useEffect(() => { setList(null); load(); }, [load]);
  async function decide(id: string, decision: "confirmed" | "dismissed") {
    const note = prompt(decision === "dismissed" ? "Why is this match wrong? (recorded)" : "Why is this a real conflict? (recorded)");
    if (!note || note.trim().length < 5) return;
    try { await api(`/conflicts/${id}/review`, { json: { decision, note } }); load(); } catch (e) { setErr(e); }
  }
  return (
    <div className="space-y-6">
      <div><div className="eyebrow">Administration</div><h1 className="mt-1 font-display text-4xl sm:text-5xl">Conflict reviews</h1>
        <p className="mt-1 max-w-3xl text-sm text-mist">Advocates can ask for a review when an automated name match blocked or flagged their request. Dismissing a match returns the request to the contributor, who still decides; confirming keeps it blocked.</p></div>
      <div className="flex gap-2">{(["requested", "confirmed", "dismissed"] as const).map((s) => <button key={s} className={cx("chip capitalize", status === s && "chip-gold")} onClick={() => setStatus(s)}>{s}</button>)}</div>
      <ErrorNote error={err} />
      {!list ? <Spinner /> : !list.length ? <Panel><p className="text-sm text-mist">Nothing here.</p></Panel> : (
        <Panel bodyClass="p-0"><ul className="divide-y divide-white/5">{list.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-sm">
            <div><div className="text-ivory">{c.requester?.name} <span className="text-xs text-dim">({c.requester?.email}) · {c.purpose} · result {c.result}</span></div>
              {(c.matches ?? []).map((m: any, i: number) => <p key={i} className="text-xs text-mist">{m.level}: their matter “{m.yourMatter.title}” — {m.reason} (match: {m.match}{m.score ? `, ${m.score}` : ""})</p>)}
              <p className="text-xs text-caution">Requester's explanation: {c.review?.requestedNote}</p>{c.review?.note && <p className="text-xs text-dim">Decision note: {c.review.note}</p>}</div>
            {status === "requested" && <div className="flex gap-2"><button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => decide(c.id, "dismissed")}>Dismiss match</button><button className="btn btn-ghost !px-3 !py-1.5 text-xs text-alarm" onClick={() => decide(c.id, "confirmed")}><Scale className="h-3.5 w-3.5" /> Confirm conflict</button></div>}
          </li>))}</ul></Panel>
      )}
    </div>
  );
}

/** User-study results. */
export function FeedbackAdmin() {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => api("/feedback/summary").then(setS).catch(setErr), []);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="space-y-6">
      <div><div className="eyebrow">User study</div><h1 className="mt-1 font-display text-4xl sm:text-5xl">Feedback</h1>
        <p className="mt-1 max-w-3xl text-sm text-mist">Ratings and reports from advocates, judges and researchers. Used to improve retrieval and usability through aggregated measures — never to train models on confidential case documents.</p></div>
      <ErrorNote error={err} />
      {!s ? <Spinner /> : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4"><Stat label="Responses" value={s.total} icon={<MessageSquareHeart className="h-4 w-4" />} />{s.byRole.map((r: any) => <Stat key={r._id} label={r._id ?? "unknown"} value={r.n} hint={r.avgRating ? `avg rating ${r.avgRating.toFixed(1)}` : undefined} />)}</div>
          <Panel title="By area"><table className="w-full text-sm"><thead className="text-left text-xs text-dim"><tr><th className="py-1">Area</th><th>Responses</th><th>Avg rating</th><th>Relevant judgment found</th><th>All citations correct</th><th>Avg research time</th></tr></thead>
            <tbody>{s.byArea.map((a: any) => <tr key={a.area} className="border-t hairline"><td className="py-1.5 capitalize text-ivory">{a.area.replace(/_/g, " ")}</td><td>{a.n}</td><td>{a.avgRating ? a.avgRating.toFixed(2) : "NOT EVALUATED"}</td>
              <td>{fmtRate(a.relevantFoundRate)}</td><td>{fmtRate(a.citationsAllCorrectRate)}</td><td>{a.avgMinutes != null ? `${a.avgMinutes.toFixed(1)} min` : "NOT EVALUATED"}</td></tr>)}</tbody></table>
            <p className="mt-2 text-xs text-dim">{s.note}</p></Panel>
          <Panel title="Recent responses" bodyClass="p-0"><ul className="divide-y divide-white/5">{s.recent.map((f: any) => (
            <li key={f.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-2 text-sm">
              <div><div className="text-xs text-dim">{fmtDateTime(f.createdAt)} · {f.userName} ({f.role}) · {f.area.replace(/_/g, " ")}{f.rating ? ` · ${f.rating}/5` : ""}{f.context?.path ? ` · ${f.context.path}` : ""}</div>{f.comment && <div className="text-ivory">{f.comment}</div>}</div>
              <select className="field !w-auto !py-1 text-xs" value={f.status} onChange={async (e) => { await api(`/feedback/${f.id}`, { method: "PATCH", json: { status: e.target.value } }).catch(setErr); load(); }} aria-label="Status"><option value="new">new</option><option value="triaged">triaged</option><option value="resolved">resolved</option></select>
            </li>))}</ul></Panel>
        </>
      )}
    </div>
  );
}
