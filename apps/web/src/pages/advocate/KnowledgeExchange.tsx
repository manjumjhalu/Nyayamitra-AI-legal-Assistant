import { BookOpenCheck, Download, Eye, KeyRound, Lock, Plus, Search, Send, ShieldAlert, Share2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Modal, Panel, Spinner, Tabs } from "../../components/ui";
import { api } from "../../lib/api";
import { cx, fmtDate, fmtDateTime } from "../../lib/format";
import { download, useCases } from "../../lib/modules";

type T = "discover" | "mine" | "incoming" | "outgoing" | "shares";
const KINDS: Record<string, string> = { case_summary: "Concluded case summary", argument: "Legal argument", citation: "Important citations", research_note: "Research note", document: "Anonymised document" };
const STATUS_STYLE: Record<string, string> = { pending: "text-mist", needs_conflict_review: "border-caution/40 text-caution", blocked_conflict: "border-alarm/40 text-alarm",
  approved: "border-verdict/40 text-verdict", rejected: "text-alarm", withdrawn: "text-dim", draft: "text-mist", published: "border-verdict/40 text-verdict" };

export default function KnowledgeExchange() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as T) || "discover";
  const open = params.get("id");
  const [err, setErr] = useState<unknown>(null);
  return (
    <div className="space-y-6">
      <div>
        <div className="eyebrow">Advocate community</div>
        <h1 className="mt-1 font-display text-4xl sm:text-5xl">Knowledge exchange</h1>
        <p className="mt-1 max-w-3xl text-sm text-mist">Share what worked in concluded matters — summaries, arguments, citations, notes and anonymised documents — and discover other advocates' contributions. Nothing is published until it has been screened for personal information and you confirm it; restricted items open only after the contributor approves a time-limited request and a conflict check.</p>
      </div>
      <ErrorNote error={err} />
      <Tabs<T> value={tab} onChange={(t) => setParams({ tab: t })} tabs={[{ id: "discover", label: "Discover" }, { id: "mine", label: "My contributions" }, { id: "incoming", label: "Requests to me" }, { id: "outgoing", label: "My requests" }, { id: "shares", label: "Shares" }]} />
      {tab === "discover" && <Discover onOpen={(id) => setParams({ tab, id })} />}
      {tab === "mine" && <Mine onOpen={(id) => setParams({ tab, id })} setErr={setErr} />}
      {tab === "incoming" && <Incoming />}
      {tab === "outgoing" && <Outgoing />}
      {tab === "shares" && <Shares />}
      <Modal open={!!open} onClose={() => setParams({ tab })} title="Contribution" wide>{open && <Detail id={open} />}</Modal>
    </div>
  );
}

function Discover({ onOpen }: { onOpen: (id: string) => void }) {
  const [f, setF] = useState({ q: "", issue: "", statute: "", court: "", caseType: "", kind: "" });
  const [list, setList] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    const t = setTimeout(() => api(`/knowledge?${new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][])}`).then((r) => setList(r.contributions)).catch(setErr), 250);
    return () => clearTimeout(t);
  }, [f]);
  const s = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="space-y-4">
      <Panel bodyClass="p-4">
        <div className="grid gap-2 md:grid-cols-[1.4fr_1fr_1fr_1fr_0.8fr_1fr]">
          <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" /><input className="field !pl-9" placeholder="Search contributions" value={f.q} onChange={s("q")} /></div>
          <input className="field" placeholder="Legal issue" value={f.issue} onChange={s("issue")} />
          <input className="field" placeholder="Statute (e.g. BNS 103)" value={f.statute} onChange={s("statute")} />
          <input className="field" placeholder="Court" value={f.court} onChange={s("court")} />
          <select className="field capitalize" value={f.caseType} onChange={s("caseType")} aria-label="Case type"><option value="">Any type</option>{["criminal", "civil", "writ", "bail", "family", "commercial", "other"].map((t) => <option key={t}>{t}</option>)}</select>
          <select className="field" value={f.kind} onChange={s("kind")} aria-label="Kind"><option value="">Any kind</option>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </div>
      </Panel>
      <ErrorNote error={err} />
      {!list ? <Spinner /> : !list.length ? <Panel><Empty icon={<BookOpenCheck className="h-6 w-6" />} title="No published contributions match">Contributions appear here once advocates publish them.</Empty></Panel> : (
        <div className="grid gap-3 md:grid-cols-2">
          {list.map((c) => (
            <button key={c.id} onClick={() => onOpen(c.id)} className="glass rounded-2xl p-4 text-left transition-colors hover:border-gold/30">
              <div className="flex flex-wrap items-center gap-2 text-xs"><span className="chip">{KINDS[c.kind]}</span>{c.synthetic && <span className="chip border-caution/40 text-caution">synthetic demo</span>}
                {c.visibility === "restricted" ? <span className="chip">{c.hasAccess ? <><Eye className="h-3 w-3" /> access granted</> : <><Lock className="h-3 w-3" /> restricted</>}</span> : <span className="chip border-verdict/40 text-verdict">open</span>}</div>
              <div className="mt-1 text-ivory">{c.title}</div>
              <p className="line-clamp-2 text-xs text-mist">{c.summary}</p>
              <div className="mt-1 flex flex-wrap gap-1">{c.statutes?.slice(0, 5).map((x: string) => <span key={x} className="chip !py-0 text-[0.65rem]">{x}</span>)}</div>
              <div className="mt-1 text-[0.7rem] text-dim">{c.contributor} · {c.court ?? "court not stated"} · {c.caseType ?? ""} · {fmtDate(c.publishedAt)}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Detail({ id }: { id: string }) {
  const [d, setD] = useState<any>(null);
  const [rel, setRel] = useState<any>(null);
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => { api(`/knowledge/${id}`).then(setD).catch(setErr); api(`/knowledge/${id}/related`).then(setRel).catch(() => undefined); }, [id]);
  useEffect(() => { load(); }, [load]);
  if (!d) return err ? <ErrorNote error={err} /> : <Spinner />;
  const c = d.contribution;
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap gap-2 text-xs"><span className="chip">{KINDS[c.kind]}</span>{c.synthetic && <span className="chip border-caution/40 text-caution">synthetic demonstration material</span>}<span className="chip">{c.visibility}</span></div>
      <h3 className="font-display text-2xl text-ivory">{c.title}</h3>
      <p className="text-mist">{c.summary}</p>
      <div className="flex flex-wrap gap-1">{[...(c.statutes ?? []), ...(c.legalIssues ?? [])].map((x: string) => <span key={x} className="chip !py-0 text-[0.68rem]">{x}</span>)}</div>
      {d.access.ok ? (
        <>
          {c.body && <pre className="scroll-thin max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-black/30 p-3 font-sans text-sm text-ivory">{c.body}</pre>}
          {c.citations?.length > 0 && <div><div className="eyebrow mb-1">Citations</div><ul className="list-disc pl-5 text-mist">{c.citations.map((x: string) => <li key={x}>{x}</li>)}</ul></div>}
          {d.attachment && <div><div className="eyebrow mb-1">Anonymised document — {d.attachment.title}</div><pre className="scroll-thin max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-black/30 p-3 font-sans text-xs text-mist">{d.attachment.pages.map((p: any) => `— page ${p.page} —\n${p.text}`).join("\n\n")}</pre></div>}
        </>
      ) : (
        <div className="rounded-xl border hairline p-3">
          <p className="flex items-center gap-2 text-mist"><Lock className="h-4 w-4 text-gold" /> Restricted. Request time-limited access; a conflict-of-interest check runs against your active matters first.</p>
          {d.myRequest ? <p className="mt-2 text-xs">Your request: <span className={cx("chip", STATUS_STYLE[d.myRequest.status])}>{d.myRequest.status.replace(/_/g, " ")}</span></p> : (
            <div className="mt-2 flex gap-2"><input className="field" placeholder="Why you need it (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="btn btn-gold shrink-0" disabled={reason.trim().length < 10} onClick={async () => { setErr(null); try { setResult(await api(`/knowledge/${id}/request-access`, { json: { reason } })); load(); } catch (e) { setErr(e); } }}><KeyRound className="h-4 w-4" /> Request</button></div>
          )}
          {result && <ConflictResult r={result.conflict} note={result.note} />}
        </div>
      )}
      <ErrorNote error={err} />
      {rel?.related?.length > 0 && <div><div className="eyebrow mb-1">Related materials</div><ul className="space-y-1">{rel.related.map((x: any) => <li key={x.id} className="text-xs text-mist">{x.title} <span className="text-dim">· {KINDS[x.kind]} · score {x.score}</span></li>)}</ul><p className="text-[0.68rem] text-dim">{rel.basis}</p></div>}
    </div>
  );
}

export function ConflictResult({ r, note }: { r: any; note?: string }) {
  if (!r) return null;
  return (
    <div className={cx("mt-3 rounded-lg border p-3 text-xs", r.result === "conflict" ? "border-alarm/30 bg-alarm/5" : r.result === "possible" ? "border-caution/30 bg-caution/5" : "border-verdict/30 bg-verdict/5")}>
      <div className="font-medium text-ivory"><ShieldAlert className="mr-1 inline h-4 w-4" />Conflict check: {r.result === "conflict" ? "conflict rule matched — access blocked" : r.result === "possible" ? "possible conflict — sent for human review" : "no conflict found"}</div>
      {r.matches?.map((m: any, i: number) => <p key={i} className="mt-1 text-mist">Your matter “{m.yourMatter.title}”: {m.reason}.</p>)}
      {r.priorReview && <p className="mt-1 text-dim">An earlier authorised review dismissed this match.</p>}
      {note && <p className="mt-1 text-mist">{note}</p>}
      <p className="mt-1 text-dim">Automated name matching is not a legal determination of a conflict.</p>
    </div>
  );
}

function Mine({ onOpen, setErr }: { onOpen: (id: string) => void; setErr: (e: unknown) => void }) {
  const [list, setList] = useState<any[] | null>(null);
  const [ed, setEd] = useState<any>(null);
  const load = useCallback(() => api("/knowledge?mine=true").then((r) => setList(r.contributions)).catch(setErr), [setErr]);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><button className="btn btn-gold" onClick={() => setEd({})}><Plus className="h-4 w-4" /> New contribution</button></div>
      {!list ? <Spinner /> : !list.length ? <Panel><Empty icon={<Share2 className="h-6 w-6" />} title="No contributions yet" /></Panel> : (
        <Panel bodyClass="p-0"><ul className="divide-y divide-white/5">{list.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div><div className="flex items-center gap-2 text-xs"><span className={cx("chip", STATUS_STYLE[c.status])}>{c.status}</span><span className="chip">{KINDS[c.kind]}</span>{c.synthetic && <span className="chip text-caution">synthetic</span>}</div><div className="mt-0.5 text-ivory">{c.title}</div><div className="text-xs text-dim">{c.views} views</div></div>
            <div className="flex gap-2"><button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => onOpen(c.id)}>View</button><button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setEd(c)}>Edit / publish</button></div>
          </li>))}</ul></Panel>
      )}
      <Modal open={!!ed} onClose={() => setEd(null)} title={ed?.id ? "Edit contribution" : "New contribution"} wide>{ed && <Editor initial={ed} onDone={() => { setEd(null); load(); }} />}</Modal>
    </div>
  );
}

function Editor({ initial, onDone }: { initial: any; onDone: () => void }) {
  const { cases } = useCases();
  const [anons, setAnons] = useState<any[]>([]);
  const [f, setF] = useState<any>({ kind: "case_summary", title: "", summary: "", body: "", court: "", caseType: "", sourceCaseId: "", anonymizationId: "", visibility: "restricted", synthetic: false, ...initial,
    legalIssues: (initial.legalIssues ?? []).join("; "), statutes: (initial.statutes ?? []).join(", "), citations: (initial.citations ?? []).join("\n") });
  const [id, setId] = useState<string | undefined>(initial.id);
  const [screen, setScreen] = useState<any>(null);
  const [keep, setKeep] = useState<string[]>([]);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { api("/anonymization").then((r) => setAnons(r.anonymizations.filter((a: any) => a.status === "approved"))).catch(() => undefined); }, []);
  const s = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const payload = () => {
    const b: any = { ...f, legalIssues: f.legalIssues.split(";").map((x: string) => x.trim()).filter(Boolean), statutes: f.statutes.split(",").map((x: string) => x.trim()).filter(Boolean),
      citations: f.citations.split("\n").map((x: string) => x.trim()).filter(Boolean), year: f.year ? Number(f.year) : undefined };
    for (const k of ["id", "_id", "ownerId", "orgId", "status", "createdAt", "updatedAt", "__v", "views", "mine", "contributor", "hasAccess", "publishedAt", "piiCheck", "ownerConfirmation"]) delete b[k];
    for (const k of Object.keys(b)) if (b[k] === "") delete b[k];
    if (id) delete b.sourceCaseId;
    return b;
  };
  async function save() {
    const r = id ? await api(`/knowledge/${id}`, { method: "PATCH", json: payload() }) : await api("/knowledge", { json: payload() });
    setId(r.contribution.id); return r.contribution.id as string;
  }
  async function step(label: string, fn: () => Promise<void>) { setBusy(label); setErr(null); try { await fn(); } catch (e: any) { if (e?.details?.detected) setScreen({ detected: e.details.detected, anonymized: e.details.anonymized }); setErr(e); } finally { setBusy(null); } }
  return (
    <div className="grid gap-3 text-sm">
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label">Kind</label><select className="field" value={f.kind} onChange={s("kind")} disabled={!!id}>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div><label className="label">Source case {f.kind === "case_summary" && "(concluded) *"}</label><select className="field" value={f.sourceCaseId} onChange={s("sourceCaseId")} disabled={!!id}><option value="">None</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title} ({c.status})</option>)}</select></div>
      </div>
      <p className="text-[0.7rem] text-dim">The source case is used only for conflict-of-interest checks and is never shown to other advocates.</p>
      <div><label className="label">Title *</label><input className="field" value={f.title} onChange={s("title")} /></div>
      <div><label className="label">Short summary (shown to everyone)</label><textarea className="field min-h-16" value={f.summary} onChange={s("summary")} /></div>
      <div><label className="label">Content</label><textarea className="field min-h-40" value={f.body} onChange={s("body")} placeholder="Arguments, reasoning, research notes… Do not include names or identifiers; the screening step will flag them." /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label">Legal issues (separate with ;)</label><input className="field" value={f.legalIssues} onChange={s("legalIssues")} /></div>
        <div><label className="label">Statutes (comma-separated)</label><input className="field" value={f.statutes} onChange={s("statutes")} placeholder="BNS 103(1), BNSS 482" /></div>
        <div><label className="label">Court</label><input className="field" value={f.court} onChange={s("court")} /></div>
        <div><label className="label">Case type</label><input className="field" value={f.caseType} onChange={s("caseType")} placeholder="criminal / bail / writ …" /></div>
      </div>
      <div><label className="label">Citations (one per line)</label><textarea className="field min-h-16" value={f.citations} onChange={s("citations")} /></div>
      {(f.kind === "document" || anons.length > 0) && <div><label className="label">Attach anonymised document {f.kind === "document" && "*"}</label><select className="field" value={f.anonymizationId} onChange={s("anonymizationId")}><option value="">None</option>{anons.map((a) => <option key={a.id} value={a.id}>{a.documentTitle} (approved {fmtDate(a.approvedAt)})</option>)}</select>
        {!anons.length && <p className="text-[0.7rem] text-dim">Create and approve one under Document anonymisation first.</p>}</div>}
      <div className="flex flex-wrap gap-4 text-mist">
        <label className="flex items-center gap-2"><input type="radio" checked={f.visibility === "restricted"} onChange={() => setF({ ...f, visibility: "restricted" })} className="accent-[#d4b77c]" /> Restricted (access on request)</label>
        <label className="flex items-center gap-2"><input type="radio" checked={f.visibility === "open"} onChange={() => setF({ ...f, visibility: "open" })} className="accent-[#d4b77c]" /> Open to all advocates</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.synthetic} onChange={s("synthetic")} className="accent-[#d4b77c]" /> Synthetic demonstration material</label>
      </div>
      <ErrorNote error={err} />
      {screen && (
        <div className="rounded-xl border border-caution/30 bg-caution/5 p-3 text-xs">
          <div className="font-medium text-caution">Possible personal information found ({screen.detected.length})</div>
          <ul className="mt-1 space-y-1">{screen.detected.map((e: any, i: number) => <li key={i} className="flex items-center justify-between gap-2"><span className="text-ivory">{e.type}: “{e.text}” <span className="text-dim">conf {e.confidence}</span></span>
            <label className="flex items-center gap-1 text-mist"><input type="checkbox" className="accent-[#d4b77c]" checked={keep.includes(e.text)} onChange={(x) => setKeep(x.target.checked ? [...keep, e.text] : keep.filter((k) => k !== e.text))} /> keep (not personal)</label></li>)}</ul>
          <button className="btn btn-ghost mt-2 !px-3 !py-1.5 text-xs" onClick={() => { setF({ ...f, title: screen.anonymized.title, summary: screen.anonymized.summary, body: screen.anonymized.body }); setScreen(null); }}>Use anonymised text (placeholders)</button>
          <p className="mt-1 text-dim">{screen.warning ?? "Automated detection can miss personal information; review the text yourself."}</p>
        </div>
      )}
      <div><label className="label">Your confirmation (required to publish)</label><input className="field" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="I reviewed this content and it contains no personal or confidential information" /></div>
      <div className="flex flex-wrap justify-end gap-2">
        <button className="btn btn-ghost" disabled={!!busy || f.title.trim().length < 5} onClick={() => step("save", async () => { await save(); })}>{busy === "save" ? <Spinner /> : "Save draft"}</button>
        <button className="btn btn-ghost" disabled={!!busy || f.title.trim().length < 5} onClick={() => step("screen", async () => { const cid = await save(); const r = await api(`/knowledge/${cid}/screen`, { method: "POST" }); setScreen(r.detected.length ? r : null); if (!r.detected.length) setErr(new Error("No personal information detected by the automated screen. Still review the text yourself.")); })}>{busy === "screen" ? <Spinner /> : "Screen for personal data"}</button>
        <button className="btn btn-gold" disabled={!!busy || confirm.trim().length < 10} onClick={() => step("publish", async () => { const cid = await save(); await api(`/knowledge/${cid}/publish`, { json: { confirmation: confirm, keepValues: keep } }); onDone(); })}>{busy === "publish" ? <Spinner /> : <><Send className="h-4 w-4" /> Publish</>}</button>
        {id && initial.status === "published" && <button className="btn btn-ghost text-alarm" onClick={() => step("withdraw", async () => { await api(`/knowledge/${id}/withdraw`, { method: "POST" }); onDone(); })}>Withdraw</button>}
      </div>
    </div>
  );
}

function Incoming() {
  const [list, setList] = useState<any[] | null>(null);
  const [dec, setDec] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => api("/knowledge/requests/incoming").then((r) => setList(r.requests)).catch(setErr), []);
  useEffect(() => { load(); }, [load]);
  if (!list) return err ? <ErrorNote error={err} /> : <Spinner />;
  return (
    <Panel bodyClass="p-0">
      {!list.length ? <p className="p-5 text-sm text-mist">No requests.</p> : <ul className="divide-y divide-white/5">{list.map((x) => (
        <li key={x.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-sm">
          <div><div className="flex items-center gap-2 text-xs"><span className={cx("chip", STATUS_STYLE[x.status])}>{x.status.replace(/_/g, " ")}</span><span className="text-dim">{fmtDateTime(x.createdAt)}</span></div>
            <div className="text-ivory">{x.requester?.name} <span className="text-dim">({x.requester?.email})</span> → {x.contributionTitle}</div><div className="text-xs text-mist">Reason: {x.reason}</div>
            {x.conflict && x.conflict.result !== "clear" && <div className="mt-1 text-xs text-caution">Conflict check: {x.conflict.result}{x.conflict.review && x.conflict.review !== "none" ? ` · review ${x.conflict.review}` : ""} — {x.conflict.rules.join("; ")}</div>}</div>
          {["pending", "needs_conflict_review"].includes(x.status) && <button className="btn btn-gold !px-3 !py-1.5 text-xs" onClick={() => setDec(x)}>Decide</button>}
        </li>))}</ul>}
      <Modal open={!!dec} onClose={() => setDec(null)} title="Decide request">{dec && <DecideForm req={dec} onDone={() => { setDec(null); load(); }} />}</Modal>
    </Panel>
  );
}

function DecideForm({ req, onDone }: { req: any; onDone: () => void }) {
  const [f, setF] = useState({ expiresAt: new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10), allowDownload: false, note: "", ack: false });
  const [err, setErr] = useState<unknown>(null);
  const send = async (decision: "approve" | "reject") => { setErr(null); try { await api(`/knowledge/requests/${req.id}/decide`, { json: { decision, expiresAt: new Date(`${f.expiresAt}T23:59:59`).toISOString(), allowDownload: f.allowDownload, note: f.note || undefined, acknowledgeConflictReview: f.ack } }); onDone(); } catch (e) { setErr(e); } };
  return (
    <div className="grid gap-3 text-sm">
      <p className="text-mist">{req.requester?.name} requests “{req.contributionTitle}”.</p>
      {req.status === "needs_conflict_review" && <label className="flex items-start gap-2 rounded-lg border border-caution/30 bg-caution/5 p-2 text-xs text-caution"><input type="checkbox" className="mt-0.5 accent-[#d4b77c]" checked={f.ack} onChange={(e) => setF({ ...f, ack: e.target.checked })} /> A possible conflict was found ({req.conflict?.rules?.join("; ")}). I reviewed it and judge it is not a conflict.</label>}
      <div className="grid gap-3 sm:grid-cols-2"><div><label className="label">Access expires *</label><input type="date" className="field" value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} /></div>
        <label className="mt-6 flex items-center gap-2 text-mist"><input type="checkbox" className="accent-[#d4b77c]" checked={f.allowDownload} onChange={(e) => setF({ ...f, allowDownload: e.target.checked })} /> Allow PDF download</label></div>
      <input className="field" placeholder="Note (optional)" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      <ErrorNote error={err} />
      <div className="flex justify-end gap-2"><button className="btn btn-ghost text-alarm" onClick={() => send("reject")}><X className="h-4 w-4" /> Reject</button><button className="btn btn-gold" onClick={() => send("approve")}>Approve</button></div>
    </div>
  );
}

function Outgoing() {
  const [list, setList] = useState<any[] | null>(null);
  const [view, setView] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { api("/knowledge/requests/outgoing").then((r) => setList(r.requests)).catch(setErr); }, []);
  async function openShare(shareId: string, dl = false) {
    setErr(null);
    try {
      const { token } = await api(`/knowledge/shares/${shareId}/token`, { method: "POST" });
      if (dl) await download(`/knowledge/shares/download?token=${encodeURIComponent(token)}`, "shared.pdf");
      else setView(await api(`/knowledge/shares/open?token=${encodeURIComponent(token)}`));
    } catch (e) { setErr(e); }
  }
  if (!list) return err ? <ErrorNote error={err} /> : <Spinner />;
  return (
    <div className="space-y-3">
      <ErrorNote error={err} />
      <Panel bodyClass="p-0">
        {!list.length ? <p className="p-5 text-sm text-mist">You have not requested any contributions.</p> : <ul className="divide-y divide-white/5">{list.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
            <div><div className="flex items-center gap-2 text-xs"><span className={cx("chip", STATUS_STYLE[x.status])}>{x.status.replace(/_/g, " ")}</span>{x.share && <span className="text-dim">{x.share.active ? `until ${fmtDate(x.share.expiresAt)}` : x.share.revoked ? "revoked" : "expired"}</span>}</div>
              <div className="text-ivory">{x.contributionTitle}</div>{x.decisionNote && <div className="text-xs text-mist">{x.decisionNote}</div>}</div>
            {x.share?.active && <div className="flex gap-2"><button className="btn btn-gold !px-3 !py-1.5 text-xs" onClick={() => openShare(x.share.id)}><Eye className="h-3.5 w-3.5" /> Open</button>
              {x.share.allowDownload && <button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => openShare(x.share.id, true)}><Download className="h-3.5 w-3.5" /> PDF</button>}</div>}
          </li>))}</ul>}
      </Panel>
      <Modal open={!!view} onClose={() => setView(null)} title={view?.contribution?.title ?? "Shared contribution"} wide>
        {view && <div className="space-y-2 text-sm"><p className="text-xs text-dim">Access until {fmtDateTime(view.share.expiresAt)} · every view is logged</p><p className="text-mist">{view.contribution.summary}</p>
          <pre className="scroll-thin max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-black/30 p-3 font-sans text-ivory">{view.contribution.body}</pre>
          {view.attachment && <pre className="scroll-thin max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-black/30 p-3 font-sans text-xs text-mist">{view.attachment.pages.map((p: any) => `— page ${p.page} —\n${p.text}`).join("\n\n")}</pre>}</div>}
      </Modal>
    </div>
  );
}

function Shares() {
  const [list, setList] = useState<any[] | null>(null);
  const [logs, setLogs] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => api("/knowledge/shares/mine").then((r) => setList(r.shares)).catch(setErr), []);
  useEffect(() => { load(); }, [load]);
  if (!list) return err ? <ErrorNote error={err} /> : <Spinner />;
  return (
    <Panel bodyClass="p-0">
      <ErrorNote error={err} />
      {!list.length ? <p className="p-5 text-sm text-mist">No shares.</p> : <table className="w-full text-sm"><thead className="text-left text-xs text-dim"><tr><th className="px-4 py-2">Contribution</th><th>Direction</th><th>Expires</th><th>Download</th><th>State</th><th /></tr></thead>
        <tbody>{list.map((s) => (
          <tr key={s.id} className="border-t hairline"><td className="px-4 py-2 text-ivory">{s.contributionTitle}</td><td className="text-mist">{s.role === "granted" ? `to ${s.grantee}` : `from ${s.owner}`}</td>
            <td className="text-xs text-mist">{fmtDate(s.expiresAt)}</td><td className="text-xs">{s.allowDownload ? "allowed" : "view only"}</td><td><span className={cx("chip", s.state === "active" ? "border-verdict/40 text-verdict" : "text-dim")}>{s.state}</span></td>
            <td className="pr-4 text-right"><button className="text-xs text-gold-soft hover:underline" onClick={async () => setLogs((await api(`/knowledge/shares/${s.id}/logs`)).logs)}>Access log</button>
              {s.role === "granted" && s.state === "active" && <button className="ml-3 text-xs text-alarm hover:underline" onClick={async () => { const reason = prompt("Reason for revoking?"); if (reason && reason.trim().length >= 3) { await api(`/knowledge/shares/${s.id}/revoke`, { json: { reason } }).catch(setErr); load(); } }}>Revoke</button>}</td></tr>))}</tbody></table>}
      <Modal open={logs !== null} onClose={() => setLogs(null)} title="Access history">{logs && (!logs.length ? <p className="text-sm text-mist">No accesses yet.</p> : <ul className="space-y-1 text-xs">{logs.map((l) => <li key={l.id}><span className="font-mono text-gold">{fmtDateTime(l.at)}</span> <span className={l.action === "denied" ? "text-alarm" : "text-ivory"}>{l.action}</span> {l.reason && <span className="text-dim">— {l.reason}</span>}</li>)}</ul>)}</Modal>
    </Panel>
  );
}
