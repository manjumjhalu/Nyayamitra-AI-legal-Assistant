import { KeyRound, Plus, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ErrorNote, Modal, Panel, Spinner, Tabs } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { cx, fmtDate, fmtDateTime } from "../lib/format";
import { useCases } from "../lib/modules";

const STATUS_STYLE: Record<string, string> = { pending: "border-white/15 text-mist", under_review: "border-gold/40 text-gold", approved: "border-verdict/40 text-verdict",
  partially_approved: "border-caution/40 text-caution", rejected: "border-alarm/40 text-alarm", expired: "text-dim", revoked: "border-alarm/40 text-alarm" };

/** Restricted documents: advocates request access; administrators review, set expiry and revoke. */
export default function AccessRequests() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [tab, setTab] = useState<"requests" | "permissions" | "audit">("requests");
  const [d, setD] = useState<any>(null);
  const [perms, setPerms] = useState<any[] | null>(null);
  const [logs, setLogs] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);
  const [reviewing, setReviewing] = useState<any>(null);
  const load = useCallback(() => {
    api("/restricted-access/requests").then(setD).catch(setErr);
    api("/restricted-access/permissions").then((r) => setPerms(r.permissions)).catch(setErr);
    if (isAdmin) api("/restricted-access/audit").then((r) => setLogs(r.logs)).catch(setErr);
  }, [isAdmin]);
  useEffect(() => { load(); }, [load]);
  const cat = (k: string) => d?.categories?.[k] ?? k;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><div className="eyebrow">{isAdmin ? "Administration" : "Case access"}</div><h1 className="mt-1 font-display text-4xl sm:text-5xl">Restricted documents</h1>
          <p className="mt-1 max-w-3xl text-sm text-mist">FIRs, police investigation records, charge sheets, witness statements, crime-scene photographs and forensic reports uploaded by others open only after an approved request.</p></div>
        {!isAdmin && <button className="btn btn-gold" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Request access</button>}
      </div>
      <p className="flex items-start gap-2 rounded-xl border border-caution/30 bg-caution/5 p-3 text-xs text-caution"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />{d?.notice ?? "Approval in NyāyaMitra grants application-level access only."}</p>
      <ErrorNote error={err} />
      <Tabs value={tab} onChange={setTab as any} tabs={[{ id: "requests", label: "Requests", count: d?.requests?.length }, { id: "permissions", label: "Permissions", count: perms?.length }, ...(isAdmin ? [{ id: "audit", label: "Audit log" }] : [])] as any} />
      {tab === "requests" && (!d ? <Spinner /> : (
        <Panel bodyClass="p-0">
          {!d.requests.length ? <p className="p-5 text-sm text-mist">No requests.</p> : (
            <ul className="divide-y divide-white/5">{d.requests.map((x: any) => (
              <li key={x.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs"><span className={cx("chip capitalize", STATUS_STYLE[x.status])}>{x.status.replace("_", " ")}</span><span className="text-dim">{fmtDateTime(x.createdAt)}</span>{x.expiresAt && <span className="text-dim">expires {fmtDate(x.expiresAt)}</span>}</div>
                  <div className="mt-0.5 text-ivory">{x.caseTitle} {x.caseNumber ? <span className="text-dim">· {x.caseNumber}</span> : null}</div>
                  {isAdmin && <div className="text-xs text-mist">Requested by {x.requester?.name} ({x.requester?.email})</div>}
                  <div className="mt-1 flex flex-wrap gap-1">{x.categories.map((c: string) => { const dec = x.decisions?.find((y: any) => y.category === c); return <span key={c} className={cx("chip !py-0 text-[0.68rem]", dec?.decision === "approved" ? "border-verdict/40 text-verdict" : dec?.decision === "rejected" ? "border-alarm/40 text-alarm" : "")} title={dec?.reason}>{cat(c)}{dec ? ` · ${dec.decision}` : ""}</span>; })}</div>
                  <p className="mt-1 text-xs text-mist"><b>Reason:</b> {x.reason} · <b>Lawful basis:</b> {x.lawfulBasis}</p>
                  {x.reviewNote && <p className="text-xs text-dim">Reviewer note: {x.reviewNote}</p>}
                </div>
                {isAdmin && ["pending", "under_review"].includes(x.status) && (
                  <div className="flex gap-2">
                    {x.status === "pending" && <button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={async () => { await api(`/restricted-access/requests/${x.id}/start-review`, { method: "POST" }).catch(setErr); load(); }}>Start review</button>}
                    <button className="btn btn-gold !px-3 !py-1.5 text-xs" onClick={() => setReviewing(x)}>Decide</button>
                  </div>
                )}
              </li>))}</ul>
          )}
        </Panel>
      ))}
      {tab === "permissions" && (!perms ? <Spinner /> : (
        <Panel bodyClass="p-0">
          {!perms.length ? <p className="p-5 text-sm text-mist">No permissions granted.</p> : (
            <table className="w-full text-sm"><thead className="text-left text-xs text-dim"><tr><th className="px-4 py-2">{isAdmin ? "User" : "Category"}</th><th>Case</th>{isAdmin && <th>Category</th>}<th>Expires</th><th>State</th><th /></tr></thead>
              <tbody>{perms.map((p) => (
                <tr key={p.id} className="border-t hairline">
                  <td className="px-4 py-2 text-ivory">{isAdmin ? p.user : cat(p.category)}</td><td className="text-mist">{p.caseTitle}</td>{isAdmin && <td className="text-mist">{cat(p.category)}</td>}
                  <td className="text-xs text-mist">{p.expiresAt ? fmtDate(p.expiresAt) : "—"}</td>
                  <td><span className={cx("chip", p.state === "active" ? "border-verdict/40 text-verdict" : "text-dim")}>{p.state}</span></td>
                  <td className="pr-4 text-right">{isAdmin && p.state === "active" && <button className="text-xs text-alarm hover:underline" onClick={async () => { const reason = prompt("Reason for revocation?"); if (reason && reason.trim().length >= 3) { await api(`/restricted-access/permissions/${p.id}/revoke`, { json: { reason } }).catch(setErr); load(); } }}>Revoke</button>}</td>
                </tr>))}</tbody></table>
          )}
        </Panel>
      ))}
      {tab === "audit" && isAdmin && (!logs ? <Spinner /> : (
        <Panel bodyClass="p-0"><table className="w-full text-xs"><thead className="text-left text-dim"><tr><th className="px-4 py-2">When</th><th>User</th><th>Action</th><th>Category</th><th>Basis</th></tr></thead>
          <tbody>{logs.map((l) => <tr key={l.id} className="border-t hairline"><td className="px-4 py-1.5 font-mono text-gold">{fmtDateTime(l.at)}</td><td className="text-ivory">{l.userName} <span className="text-dim">({l.role})</span></td><td className={l.action === "access.denied" ? "text-alarm" : "text-mist"}>{l.action}</td><td className="text-mist">{l.category ? cat(l.category) : "—"}</td><td className="text-dim">{l.basis ?? ""}</td></tr>)}</tbody></table></Panel>
      ))}

      <Modal open={creating} onClose={() => setCreating(false)} title="Request restricted document access" wide>{d && <RequestForm categories={d.categories} onDone={() => { setCreating(false); load(); }} />}</Modal>
      <Modal open={!!reviewing} onClose={() => setReviewing(null)} title="Review request" wide>{reviewing && <ReviewForm req={reviewing} categories={d.categories} onDone={() => { setReviewing(null); load(); }} />}</Modal>
    </div>
  );
}

function RequestForm({ categories, onDone }: { categories: Record<string, string>; onDone: () => void }) {
  const { cases } = useCases();
  const [f, setF] = useState({ caseId: "", reason: "", lawfulBasis: "" });
  const [cats, setCats] = useState<string[]>([]);
  const [err, setErr] = useState<unknown>(null);
  return (
    <form className="grid gap-3" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { await api("/restricted-access/requests", { json: { ...f, categories: cats } }); onDone(); } catch (x) { setErr(x); } }}>
      <div><label className="label">Case *</label><select required className="field" value={f.caseId} onChange={(e) => setF({ ...f, caseId: e.target.value })}><option value="">Choose…</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></div>
      <div><label className="label">Categories *</label><div className="flex flex-wrap gap-2">{Object.entries(categories).map(([k, v]) => <label key={k} className="flex items-center gap-1.5 rounded-lg border hairline px-2 py-1 text-xs text-mist"><input type="checkbox" className="accent-[#d4b77c]" checked={cats.includes(k)} onChange={(e) => setCats(e.target.checked ? [...cats, k] : cats.filter((c) => c !== k))} />{v}</label>)}</div></div>
      <div><label className="label">Reason *</label><textarea required minLength={10} className="field min-h-20" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Why the material is needed for this case" /></div>
      <div><label className="label">Lawful basis *</label><input required minLength={5} className="field" value={f.lawfulBasis} onChange={(e) => setF({ ...f, lawfulBasis: e.target.value })} placeholder="e.g. copy supplied under Section 230 BNSS / court order dated …" /></div>
      <ErrorNote error={err} />
      <div className="flex justify-end"><button className="btn btn-gold" disabled={!cats.length}><KeyRound className="h-4 w-4" /> Submit request</button></div>
    </form>
  );
}

function ReviewForm({ req, categories, onDone }: { req: any; categories: Record<string, string>; onDone: () => void }) {
  const [dec, setDec] = useState<Record<string, { decision: string; reason: string }>>(Object.fromEntries(req.categories.map((c: string) => [c, { decision: "approved", reason: "" }])));
  const [expiresAt, setExpires] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<unknown>(null);
  return (
    <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setErr(null);
      try { await api(`/restricted-access/requests/${req.id}/review`, { json: { decisions: Object.entries(dec).map(([category, v]) => ({ category, ...v })), expiresAt: expiresAt || undefined, note: note || undefined } }); onDone(); } catch (x) { setErr(x); } }}>
      <p className="text-xs text-mist">{req.caseTitle} · {req.requester?.name} · lawful basis: {req.lawfulBasis}</p>
      {req.categories.map((c: string) => (
        <div key={c} className="grid gap-2 rounded-lg border hairline p-2 sm:grid-cols-[180px_140px_1fr]">
          <span className="self-center text-sm text-ivory">{categories[c]}</span>
          <select className="field" value={dec[c].decision} onChange={(e) => setDec({ ...dec, [c]: { ...dec[c], decision: e.target.value } })}><option value="approved">Approve</option><option value="rejected">Reject</option></select>
          <input required minLength={3} className="field" placeholder="Reason (required)" value={dec[c].reason} onChange={(e) => setDec({ ...dec, [c]: { ...dec[c], reason: e.target.value } })} />
        </div>
      ))}
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label">Access expires (recommended)</label><input type="date" className="field" value={expiresAt} onChange={(e) => setExpires(e.target.value)} /></div>
        <div><label className="label">Note</label><input className="field" value={note} onChange={(e) => setNote(e.target.value)} /></div>
      </div>
      <ErrorNote error={err} />
      <div className="flex justify-end"><button className="btn btn-gold">Record decision</button></div>
    </form>
  );
}
