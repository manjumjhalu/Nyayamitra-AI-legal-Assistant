import { useState, type FormEvent } from "react";
import { ErrorNote, Panel, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";

export default function Profile() {
  const { user, setUser } = useAuth();
  const [f, setF] = useState({ name: user?.name ?? "", barCouncilId: user?.barCouncilId ?? "", court: user?.court ?? "", phone: user?.phone ?? "", preferredLanguage: user?.preferredLanguage ?? "en" });
  const [pw, setPw] = useState({ current: "", next: "" });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null); setMsg(null);
    try { const r = await api("/auth/me", { method: "PATCH", json: f }); setUser(r.user); setMsg("Profile saved."); } catch (e) { setErr(e); } finally { setBusy(false); }
  }
  async function change(e: FormEvent) {
    e.preventDefault(); setErr(null); setMsg(null);
    try { await api("/auth/change-password", { json: pw }); setPw({ current: "", next: "" }); setMsg("Password changed. Other sessions have been signed out."); } catch (e) { setErr(e); }
  }
  return (
    <div className="max-w-3xl space-y-6">
      <div><div className="eyebrow">Account</div><h1 className="mt-1 font-display text-4xl">Profile</h1></div>
      {msg && <div className="rounded-xl border border-verdict/30 bg-verdict/10 px-3 py-2 text-sm text-verdict">{msg}</div>}
      <ErrorNote error={err} />
      <Panel eyebrow={user?.role} title={user?.email}>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><label className="label">Name</label><input className="field" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><label className="label">Bar Council / ID</label><input className="field" value={f.barCouncilId} onChange={(e) => setF({ ...f, barCouncilId: e.target.value })} /></div>
          <div><label className="label">Primary court</label><input className="field" value={f.court} onChange={(e) => setF({ ...f, court: e.target.value })} /></div>
          <div><label className="label">Phone</label><input className="field" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
          <div><label className="label">Preferred language</label><select className="field" value={f.preferredLanguage} onChange={(e) => setF({ ...f, preferredLanguage: e.target.value as "en" | "kn" })}><option value="en">English</option><option value="kn">ಕನ್ನಡ (Kannada)</option></select></div>
          <div className="sm:col-span-2 flex justify-end"><button className="btn btn-gold" disabled={busy}>{busy ? <Spinner /> : "Save"}</button></div>
        </form>
      </Panel>
      <Panel title="Change password">
        <form onSubmit={change} className="grid gap-4 sm:grid-cols-2">
          <input className="field" type="password" placeholder="Current password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required />
          <input className="field" type="password" placeholder="New password (10+ chars)" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required minLength={10} />
          <div className="sm:col-span-2 flex justify-end"><button className="btn btn-ghost">Update password</button></div>
        </form>
      </Panel>
    </div>
  );
}
