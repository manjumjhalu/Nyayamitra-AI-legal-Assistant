import { Gavel, Plus, Search, UserCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Empty, ErrorNote, Modal, Panel, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { cx, fmtDate } from "../lib/format";
import { RESTRICTED } from "../lib/modules";

/** Administration: verify judges and assign them to cases (court authorisation). Case metadata only. */
export default function JudgeAssignments() {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [show, setShow] = useState(false);
  const load = useCallback(() => api("/admin/judges").then(setD).catch(setErr), []);
  useEffect(() => { void load(); }, [load]);
  async function verify(id: string) { try { await api(`/admin/users/${id}`, { method: "PATCH", json: { status: "active" } }); await load(); } catch (e) { setErr(e); } }
  async function revoke(id: string) {
    const reason = prompt("Reason for revoking this assignment?");
    if (!reason || reason.trim().length < 3) return;
    try { await api(`/admin/judges/assignments/${id}/revoke`, { json: { reason } }); await load(); } catch (e) { setErr(e); }
  }
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><div className="eyebrow">Administration</div><h1 className="mt-1 font-display text-4xl sm:text-5xl">Judge assignments</h1>
          <p className="mt-1 max-w-3xl text-sm text-mist">Judges see only the cases assigned here, with the restricted categories you authorise. Revocation and expiry take effect immediately. You see case metadata only — never documents, notes or drafts.</p></div>
        <button className="btn btn-gold" onClick={() => setShow(true)} disabled={!d?.judges?.some((j: any) => j.status === "active")}><Plus className="h-4 w-4" /> Assign case</button>
      </div>
      <ErrorNote error={err} />
      {!d ? <Spinner /> : (
        <div className="grid gap-6 xl:grid-cols-[1fr_1.8fr]">
          <Panel eyebrow={`${d.judges.length} accounts`} title="Judges">
            {!d.judges.length ? <Empty icon={<Gavel className="h-6 w-6" />} title="No judge accounts">Judges register with the judge role and appear here for verification.</Empty> : (
              <ul className="space-y-2 text-sm">{d.judges.map((j: any) => (
                <li key={j.id} className="flex items-center justify-between gap-2 rounded-lg border hairline px-3 py-2">
                  <div><div className="text-ivory">{j.name}</div><div className="text-xs text-mist">{j.email}{j.court ? ` · ${j.court}` : ""}</div></div>
                  {j.status === "active" ? <span className="chip border-verdict/40 text-verdict">verified</span> : <button className="btn btn-ghost !px-2 !py-1 text-xs" onClick={() => verify(j.id)}><UserCheck className="h-3.5 w-3.5" /> Verify</button>}
                </li>))}</ul>
            )}
          </Panel>
          <Panel eyebrow={`${d.assignments.filter((a: any) => a.status === "active").length} active`} title="Assignments">
            {!d.assignments.length ? <p className="text-sm text-mist">No assignments yet.</p> : (
              <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm"><thead className="text-left text-xs text-dim"><tr><th className="py-1">Judge</th><th>Case</th><th>Authorised categories</th><th>Valid until</th><th>Status</th><th /></tr></thead>
                <tbody>{d.assignments.map((a: any) => (
                  <tr key={a.id} className="border-t hairline align-top">
                    <td className="py-2 text-ivory">{a.judgeName}<div className="text-xs text-dim">{a.role.replace("_", " ")} · {a.authorizationRef}</div></td>
                    <td className="py-2">{a.caseTitle}<div className="text-xs text-dim">{a.caseNumber}</div></td>
                    <td className="py-2 text-xs text-mist">{a.authorizedCategories.length === 6 ? "all" : a.authorizedCategories.map((c: string) => RESTRICTED[c]).join(", ") || "none"}</td>
                    <td className="py-2 text-xs text-mist">{a.validUntil ? fmtDate(a.validUntil) : "—"}</td>
                    <td className="py-2"><span className={cx("chip", a.status === "active" ? "border-verdict/40 text-verdict" : "text-dim")}>{a.status}</span>{a.revokeReason && <div className="text-[0.65rem] text-dim">{a.revokeReason}</div>}</td>
                    <td className="py-2 text-right">{a.status === "active" && <button className="text-xs text-alarm hover:underline" onClick={() => revoke(a.id)}>Revoke</button>}</td>
                  </tr>))}</tbody></table></div>
            )}
          </Panel>
        </div>
      )}
      <Modal open={show} onClose={() => setShow(false)} title="Assign a case to a judge" wide>{d && <AssignForm judges={d.judges.filter((j: any) => j.status === "active")} onDone={async () => { setShow(false); await load(); }} />}</Modal>
    </div>
  );
}

function AssignForm({ judges, onDone }: { judges: any[]; onDone: () => Promise<void> }) {
  const [q, setQ] = useState("");
  const [cases, setCases] = useState<any[]>([]);
  const [f, setF] = useState({ judgeId: judges[0]?.id ?? "", caseId: "", role: "presiding", authorizationRef: "", priority: "normal", validUntil: "", court: "" });
  const [cats, setCats] = useState<string[]>(Object.keys(RESTRICTED));
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { const t = setTimeout(() => api(`/admin/judges/cases${q ? `?q=${encodeURIComponent(q)}` : ""}`).then((r) => setCases(r.cases)).catch(setErr), 250); return () => clearTimeout(t); }, [q]);
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); setErr(null);
      try { await api("/admin/judges/assignments", { json: { ...f, authorizedCategories: cats, validUntil: f.validUntil || undefined, court: f.court || undefined } }); await onDone(); } catch (x) { setErr(x); } }}>
      <div><label className="label">Judge *</label><select className="field" value={f.judgeId} onChange={(e) => setF({ ...f, judgeId: e.target.value })}>{judges.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select></div>
      <div><label className="label">Role</label><select className="field" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="presiding">Presiding</option><option value="bench_member">Bench member</option></select></div>
      <div className="sm:col-span-2"><label className="label">Case *</label>
        <div className="relative mb-2"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" /><input className="field !pl-9" placeholder="Search title, case number, CNR, court" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select required className="field" size={6} value={f.caseId} onChange={(e) => setF({ ...f, caseId: e.target.value })}>{cases.map((c) => <option key={c.id} value={c.id}>{c.caseNumber ? `${c.caseNumber} · ` : ""}{c.title}{c.court ? ` · ${c.court}` : ""}{c.judges ? ` · ${c.judges} judge(s)` : ""}</option>)}</select></div>
      <div><label className="label">Authorisation reference *</label><input required minLength={3} className="field" value={f.authorizationRef} onChange={(e) => setF({ ...f, authorizationRef: e.target.value })} placeholder="Roster / allocation order no." /></div>
      <div><label className="label">Court (defaults to the case's court)</label><input className="field" value={f.court} onChange={(e) => setF({ ...f, court: e.target.value })} /></div>
      <div><label className="label">Priority</label><select className="field" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></div>
      <div><label className="label">Valid until (optional)</label><input type="date" className="field" value={f.validUntil} onChange={(e) => setF({ ...f, validUntil: e.target.value })} /></div>
      <div className="sm:col-span-2"><label className="label">Restricted categories the judge may open</label>
        <div className="flex flex-wrap gap-2">{Object.entries(RESTRICTED).map(([k, v]) => <label key={k} className="flex items-center gap-1.5 rounded-lg border hairline px-2 py-1 text-xs text-mist"><input type="checkbox" className="accent-[#d4b77c]" checked={cats.includes(k)} onChange={(e) => setCats(e.target.checked ? [...cats, k] : cats.filter((c) => c !== k))} />{v}</label>)}</div></div>
      <div className="sm:col-span-2"><ErrorNote error={err} /></div>
      <div className="flex justify-end sm:col-span-2"><button className="btn btn-gold" disabled={!f.caseId || !f.judgeId}>Assign</button></div>
    </form>
  );
}
