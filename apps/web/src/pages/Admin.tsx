import { Activity, Check, Cpu, Database, FileClock, RefreshCw, ShieldCheck, Upload, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Evaluation from "./Evaluation";
import { Empty, ErrorNote, Panel, Spinner, Stat, StatusPill, Tabs } from "../components/ui";
import UploadDropzone from "../components/UploadDropzone";
import { api } from "../lib/api";
import { DOC_TYPE_LABEL, fmtBytes, fmtDateTime } from "../lib/format";

export default function Admin() {
  const [tab, setTab] = useState<"overview" | "evaluation" | "approvals" | "repository" | "users" | "audit" | "bridge">("overview");
  return (
    <div className="space-y-6">
      <div><div className="eyebrow">Administration</div><h1 className="mt-1 font-display text-4xl">Control room</h1></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "overview", label: "Models & usage" }, { id: "evaluation", label: "AI evaluation" }, { id: "approvals", label: "Approvals" }, { id: "repository", label: "Repository" }, { id: "users", label: "Users" }, { id: "audit", label: "Audit log" }, { id: "bridge", label: "Bridge verification" }]} />
      {tab === "overview" && <Overview />}
      {tab === "evaluation" && <Evaluation />}
      {tab === "approvals" && <Approvals />}
      {tab === "repository" && <Repository />}
      {tab === "users" && <UsersTab />}
      {tab === "audit" && <Audit />}
      {tab === "bridge" && <BridgeAdmin />}
    </div>
  );
}

function Overview() {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = () => api("/admin/stats").then(setS).catch(setErr);
  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, []);
  if (err) return <ErrorNote error={err} />;
  if (!s) return <Spinner />;
  const h = s.aiHealth ?? {};
  const docN = (st: string) => s.docsByStatus.find((x: any) => x._id === st)?.n ?? 0;
  const ok = (v: boolean) => <span className={v ? "text-verdict" : "text-alarm"}>{v ? "online" : "offline"}</span>;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Users" value={s.users.reduce((a: number, u: any) => a + u.n, 0)} icon={<Users className="h-4 w-4" />} />
        <Stat label="Cases" value={s.cases} icon={<FileClock className="h-4 w-4" />} />
        <Stat label="Documents" value={s.docsByStatus.reduce((a: number, d: any) => a + d.n, 0)} hint={`${docN("processed")} processed · ${docN("failed")} failed · ${docN("queued") + docN("processing")} in queue`} icon={<Database className="h-4 w-4" />} />
        <Stat label="Vectors" value={h.vectors ? (h.vectors.public_legal + h.vectors.private_legal).toLocaleString() : "—"} hint={h.vectors ? `${h.vectors.public_legal} public · ${h.vectors.private_legal} private` : "AI service offline"} icon={<Activity className="h-4 w-4" />} />
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <Panel eyebrow="Model monitoring" title={<span className="flex items-center gap-2"><Cpu className="h-4 w-4" /> Inference stack</span>} actions={<button onClick={load} className="text-mist hover:text-ivory"><RefreshCw className="h-4 w-4" /></button>}>
          {!h.ok ? <ErrorNote error={new Error(`AI service unreachable: ${h.error ?? "unknown"}`)} /> : (
            <table className="w-full text-sm"><tbody className="divide-y divide-white/5">
              <tr><td className="py-2 text-mist">LLM</td><td className="py-2 font-mono text-xs">{h.llm.model}<div className="text-dim">ctx {h.llm.num_ctx} · fallback {h.llm.fallback}</div></td><td className="py-2 text-right">{ok(h.llm.ok && h.llm.primary_available)}{h.llm.loaded?.length > 0 && <div className="text-xs text-gold">loaded in VRAM</div>}</td></tr>
              <tr><td className="py-2 text-mist">Embeddings</td><td className="py-2 font-mono text-xs">{h.embedder.model}<div className="text-dim">{h.embedder.device}</div></td><td className="py-2 text-right">{h.embedder.loaded ? <span className="text-verdict">loaded</span> : <span className="text-dim">lazy</span>}</td></tr>
              <tr><td className="py-2 text-mist">Reranker</td><td className="py-2 font-mono text-xs">{h.reranker.model}</td><td className="py-2 text-right">{h.reranker.error ? <span className="text-alarm" title={h.reranker.error}>error</span> : h.reranker.loaded ? <span className="text-verdict">loaded</span> : <span className="text-dim">lazy</span>}</td></tr>
              <tr><td className="py-2 text-mist">Legal NER</td><td className="py-2 font-mono text-xs">{h.ner.model ?? "en_legal_ner_trf"}</td><td className="py-2 text-right">{ok(!!h.ner.ok)}</td></tr>
              <tr><td className="py-2 text-mist">OCR</td><td className="py-2 font-mono text-xs">{h.ocr.primary ?? "none"}{h.ocr.paddleocr ? " · en + kn (PP-OCRv5 / v3)" : ""}{h.ocr.tesseract ? ` · tesseract ${h.ocr.tesseract_languages?.join("+")}` : ""}</td><td className="py-2 text-right">{ok(!!h.ocr.available)}</td></tr>
              <tr><td className="py-2 text-mist">GPU</td><td className="py-2 font-mono text-xs">{h.gpu?.name ?? "—"}</td><td className="py-2 text-right text-xs">{h.gpu?.vram_free_mb != null ? `${h.gpu.vram_free_mb} / ${h.gpu.vram_total_mb} MB free` : "—"}</td></tr>
            </tbody></table>
          )}
        </Panel>
        <Panel eyebrow="Last 7 days" title="AI processing statistics">
          {s.aiByAction.length === 0 ? <p className="text-sm text-mist">No AI calls recorded yet.</p> : (
            <table className="w-full text-sm"><thead><tr className="text-left text-xs text-dim"><th className="pb-2">Action</th><th className="pb-2 text-right">Calls</th><th className="pb-2 text-right">Avg latency</th><th className="pb-2 text-right">Tokens in/out</th></tr></thead>
              <tbody className="divide-y divide-white/5">{s.aiByAction.map((a: any) => (
                <tr key={a._id}><td className="py-2 font-mono text-xs">{a._id}</td><td className="py-2 text-right">{a.n}</td><td className="py-2 text-right">{a.avgLatency ? `${(a.avgLatency / 1000).toFixed(1)} s` : "—"}</td><td className="py-2 text-right text-xs text-mist">{a.promptTokens ?? 0} / {a.completionTokens ?? 0}</td></tr>
              ))}</tbody></table>
          )}
          <div className="mt-4 border-t hairline pt-3 text-xs text-mist">Answer feedback: {s.feedback.map((f: any) => `${f._id ?? "none"} ${f.n} (avg groundedness ${f.groundedness != null ? Math.round(f.groundedness * 100) + "%" : "—"})`).join(" · ") || "none yet"}</div>
        </Panel>
      </div>
    </div>
  );
}

function Approvals() {
  const [docs, setDocs] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = () => api("/admin/documents/pending").then((r) => setDocs(r.documents)).catch(setErr);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, []);
  async function decide(id: string, decision: "approved" | "rejected", d: any) {
    const reason = decision === "rejected" ? prompt("Reason for rejection?") ?? undefined : undefined;
    try { await api(`/admin/documents/${id}/approval`, { json: { decision, reason, court: d.court || undefined, year: d.year ? Number(d.year) : undefined } }); load(); }
    catch (e) { setErr(e); }
  }
  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_1.4fr]">
      <Panel eyebrow="Public repository" title={<span className="flex items-center gap-2"><Upload className="h-4 w-4" /> Add judgment or statute</span>}>
        <UploadDropzone repo="public" onUploaded={load} />
        <p className="mt-3 text-xs text-dim">Only add documents you're authorised to use (e.g. judgments published by the Supreme Court or High Courts). Record the source URL for provenance. Nothing is searchable until approved.</p>
      </Panel>
      <Panel eyebrow="Verification queue" title={`Pending approval (${docs?.length ?? 0})`} bodyClass="p-0">
        <ErrorNote error={err} />
        {!docs ? <div className="p-5"><Spinner /></div> : docs.length === 0 ? <Empty icon={<ShieldCheck className="h-6 w-6" />} title="Queue is clear" /> : (
          <ul className="divide-y divide-white/5">{docs.map((d) => <ApprovalRow key={d.id} d={d} onDecide={decide} />)}</ul>
        )}
      </Panel>
    </div>
  );
}

function ApprovalRow({ d, onDecide }: { d: any; onDecide: (id: string, dec: "approved" | "rejected", meta: any) => void }) {
  const [meta, setMeta] = useState({ court: d.court ?? "", year: d.year ?? "" });
  return (
    <li className="space-y-2 px-5 py-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><Link to={`/app/documents/${d.id}`} className="block truncate font-display text-lg hover:text-gold-soft">{d.title}</Link>
          <div className="text-xs text-dim">{DOC_TYPE_LABEL[d.docType] ?? "—"} · {d.pageCount ?? "?"} pp · {d.sourceUrl ?? d.source} · {fmtDateTime(d.createdAt)}</div></div>
        <StatusPill status={d.status} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input className="field !w-56 !py-1.5 text-xs" placeholder="Court" value={meta.court} onChange={(e) => setMeta({ ...meta, court: e.target.value })} />
        <input className="field !w-24 !py-1.5 text-xs" placeholder="Year" value={meta.year} onChange={(e) => setMeta({ ...meta, year: e.target.value })} />
        <button className="btn btn-gold !py-1.5 text-xs" disabled={d.status !== "processed"} onClick={() => onDecide(d.id, "approved", meta)}><Check className="h-3.5 w-3.5" /> Approve</button>
        <button className="btn btn-ghost !py-1.5 text-xs" onClick={() => onDecide(d.id, "rejected", meta)}><X className="h-3.5 w-3.5" /> Reject</button>
      </div>
    </li>
  );
}

function Repository() {
  const [docs, setDocs] = useState<any[] | null>(null);
  const [repo, setRepo] = useState("");
  const load = () => api(`/admin/documents${repo ? `?repo=${repo}` : ""}`).then((r) => setDocs(r.documents));
  useEffect(() => { load(); }, [repo]);
  return (
    <Panel eyebrow="Legal document management" title="All documents (metadata only)" bodyClass="p-0"
      actions={<div className="flex gap-2"><select className="field !py-1.5 text-xs" value={repo} onChange={(e) => setRepo(e.target.value)}><option value="">All</option><option value="public">Public</option><option value="private">Private</option></select>
        <button className="btn btn-ghost !py-1.5 text-xs" onClick={() => api("/admin/documents/retry-failed", { method: "POST" }).then(load)}><RefreshCw className="h-3.5 w-3.5" /> Retry failed</button></div>}>
      {!docs ? <div className="p-5"><Spinner /></div> : (
        <div className="scroll-thin overflow-auto"><table className="w-full min-w-[800px] text-sm">
          <thead><tr className="text-left text-xs text-dim"><th className="px-5 py-2">Title</th><th>Repo</th><th>Type</th><th>Pages</th><th>Size</th><th>Vectors</th><th>Status</th><th className="pr-5">Created</th></tr></thead>
          <tbody className="divide-y divide-white/5">{docs.map((d) => (
            <tr key={d.id}><td className="max-w-xs truncate px-5 py-2" title={d.processingError}>{d.title}</td><td className="text-xs">{d.repo}{d.repo === "public" && ` · ${d.approval}`}</td><td className="text-xs">{DOC_TYPE_LABEL[d.docType] ?? "—"}</td>
              <td className="text-xs">{d.pageCount ?? "—"}{d.ocrPages ? ` (${d.ocrPages} OCR)` : ""}</td><td className="text-xs">{fmtBytes(d.sizeBytes)}</td><td className="text-xs">{d.vectorCount ?? "—"}</td><td><StatusPill status={d.status} /></td><td className="pr-5 text-xs text-dim">{fmtDateTime(d.createdAt)}</td></tr>
          ))}</tbody></table></div>
      )}
    </Panel>
  );
}

function UsersTab() {
  const [users, setUsers] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = () => api("/admin/users").then((r) => setUsers(r.users)).catch(setErr);
  useEffect(() => { load(); }, []);
  const patch = (id: string, body: any) => api(`/admin/users/${id}`, { method: "PATCH", json: body }).then(load).catch(setErr);
  return (
    <Panel eyebrow="User management" title={`${users?.length ?? 0} users`} bodyClass="p-0">
      <ErrorNote error={err} />
      {!users ? <div className="p-5"><Spinner /></div> : (
        <div className="scroll-thin overflow-auto"><table className="w-full min-w-[760px] text-sm">
          <thead><tr className="text-left text-xs text-dim"><th className="px-5 py-2">Name</th><th>Email</th><th>Role</th><th>Bar / ID</th><th>Status</th><th className="pr-5 text-right">Actions</th></tr></thead>
          <tbody className="divide-y divide-white/5">{users.map((u) => (
            <tr key={u.id}><td className="px-5 py-2.5">{u.name}</td><td className="text-xs text-mist">{u.email}</td>
              <td><select className="field !w-32 !py-1 text-xs" value={u.role} onChange={(e) => patch(u.id, { role: e.target.value })}>{["advocate", "judge", "researcher", "admin"].map((r) => <option key={r}>{r}</option>)}</select></td>
              <td className="text-xs">{u.barCouncilId ?? "—"}</td><td><StatusPill status={u.status} /></td>
              <td className="pr-5 text-right">{u.status !== "active" ? <button className="btn btn-gold !px-2.5 !py-1 text-xs" onClick={() => patch(u.id, { status: "active" })}>Activate</button>
                : <button className="btn btn-ghost !px-2.5 !py-1 text-xs" onClick={() => patch(u.id, { status: "disabled" })}>Disable</button>}</td></tr>
          ))}</tbody></table></div>
      )}
    </Panel>
  );
}

function Audit() {
  const [logs, setLogs] = useState<any[] | null>(null);
  const [action, setAction] = useState("");
  useEffect(() => { const t = setTimeout(() => api(`/admin/audit?limit=200${action ? `&action=${encodeURIComponent(action)}` : ""}`).then((r) => setLogs(r.logs)), 250); return () => clearTimeout(t); }, [action]);
  return (
    <Panel eyebrow="Append-only" title="Audit log" bodyClass="p-0" actions={<input className="field !w-56 !py-1.5 text-xs" placeholder="Filter by action prefix (e.g. ai.)" value={action} onChange={(e) => setAction(e.target.value)} />}>
      {!logs ? <div className="p-5"><Spinner /></div> : (
        <div className="scroll-thin max-h-[640px] overflow-auto"><table className="w-full min-w-[860px] text-sm">
          <thead className="sticky top-0 bg-graphite"><tr className="text-left text-xs text-dim"><th className="px-5 py-2">Time</th><th>User</th><th>Action</th><th>Resource</th><th>Status</th><th className="pr-5">Details</th></tr></thead>
          <tbody className="divide-y divide-white/5">{logs.map((l) => (
            <tr key={l._id}><td className="whitespace-nowrap px-5 py-2 text-xs text-dim">{fmtDateTime(l.at)}</td><td className="text-xs">{l.userId?.name ?? "system"}<div className="text-dim">{l.role}</div></td>
              <td className="font-mono text-xs text-gold-soft">{l.action}</td><td className="text-xs text-mist">{l.resourceType} {l.resourceId?.slice(-6)}</td>
              <td className={`text-xs ${l.status === "success" ? "text-verdict" : "text-alarm"}`}>{l.status}</td>
              <td className="max-w-sm truncate pr-5 font-mono text-[0.65rem] text-dim" title={JSON.stringify(l.meta ?? l.ai)}>{l.ai?.model ? `${l.ai.model} · ${l.ai.latencyMs}ms · ` : ""}{l.meta ? JSON.stringify(l.meta) : ""}</td></tr>
          ))}</tbody></table></div>
      )}
    </Panel>
  );
}

function BridgeAdmin() {
  const [rows, setRows] = useState<any[]>([]);
  const [f, setF] = useState({ old: "", new: "", subject: "", note: "" });
  const [err, setErr] = useState<unknown>(null);
  const load = () => api("/research/bridge", { json: {} }).then((r) => setRows(r.mappings));
  useEffect(() => { load(); }, []);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    try { await api("/admin/bridge", { json: { ...f, new: f.new || null } }); setF({ old: "", new: "", subject: "", note: "" }); load(); } catch (e) { setErr(e); }
  }
  return (
    <div className="grid gap-6 xl:grid-cols-[380px_1fr]">
      <Panel eyebrow="Verify / correct" title="Upsert mapping">
        <form onSubmit={save} className="space-y-3">
          <input className="field" placeholder="Old provision (e.g. IPC 302)" value={f.old} onChange={(e) => setF({ ...f, old: e.target.value })} required />
          <input className="field" placeholder="New provision (blank = no equivalent)" value={f.new} onChange={(e) => setF({ ...f, new: e.target.value })} />
          <input className="field" placeholder="Subject" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} required />
          <input className="field" placeholder="Verification note / source" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          <button className="btn btn-gold w-full">Save as verified</button>
          <ErrorNote error={err} />
        </form>
      </Panel>
      <Panel eyebrow="Seed + overrides" title="Mappings" bodyClass="p-0">
        <div className="scroll-thin max-h-[560px] overflow-auto"><table className="w-full text-sm"><tbody className="divide-y divide-white/5">{rows.map((m, i) => (
          <tr key={i} className="cursor-pointer hover:bg-white/[0.02]" onClick={() => setF({ old: m.old, new: m.new ?? "", subject: m.subject, note: "" })}>
            <td className="px-5 py-2 font-mono text-xs">{m.old}</td><td className="font-mono text-xs text-gold-soft">{m.new ?? "—"}</td><td className="text-xs text-mist">{m.subject}</td>
            <td className="pr-5 text-xs">{m.verified ? <span className="text-verdict">verified</span> : m.source_check ? <span className="text-gold" title={m.source_check.name}>source-checked</span> : <span className="text-caution">seed</span>}</td></tr>
        ))}</tbody></table></div>
      </Panel>
    </div>
  );
}
