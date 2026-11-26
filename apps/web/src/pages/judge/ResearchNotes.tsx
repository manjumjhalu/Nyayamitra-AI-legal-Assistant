import { Lock, NotebookPen, Pin, Plus, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner } from "../../components/ui";
import { api } from "../../lib/api";
import { cx, fmtDateTime } from "../../lib/format";
import { JudgeHeader, useJudgeCases } from "../../lib/judge";

const KINDS: Record<string, string> = { note: "Note", observation: "Research observation", draft_argument: "Draft argument", bookmark: "Bookmark", hearing_note: "Hearing note" };
const blank = { id: "", caseId: "", kind: "note", title: "", body: "", tags: "", url: "", pinned: false };

export default function ResearchNotes() {
  const { cases } = useJudgeCases();
  const [f, setF] = useState({ q: "", caseId: "", kind: "", tag: "" });
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ed, setEd] = useState<typeof blank | null>(null);
  const load = useCallback(() => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
    api(`/judge/notes?${q}`).then(setData).catch(setErr);
  }, [f]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  async function save() {
    if (!ed) return;
    const body: any = { caseId: ed.caseId || null, kind: ed.kind, title: ed.title, body: ed.body, pinned: ed.pinned,
      tags: ed.tags.split(",").map((t) => t.trim()).filter(Boolean), ...(ed.url ? { link: { url: ed.url } } : {}) };
    try { if (ed.id) await api(`/judge/notes/${ed.id}`, { method: "PATCH", json: body }); else await api("/judge/notes", { json: body }); setEd(null); load(); } catch (e) { setErr(e); }
  }

  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow="Private" title="Research notes"><button className="btn btn-gold" onClick={() => setEd({ ...blank, caseId: f.caseId })}><Plus className="h-4 w-4" /> New note</button></JudgeHeader>
      <p className="flex items-center gap-1.5 text-xs text-dim"><Lock className="h-3.5 w-3.5" /> Visible only to you. Advocates, other judges and administrators cannot read your notes, annotations or drafts through any part of NyāyaMitra.</p>
      <ErrorNote error={err} />
      <Panel bodyClass="p-4">
        <div className="grid gap-2 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" /><input className="field !pl-9" placeholder="Search notes" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></div>
          <select className="field" value={f.caseId} onChange={(e) => setF({ ...f, caseId: e.target.value })} aria-label="Case"><option value="">All cases</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>
          <select className="field" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} aria-label="Kind"><option value="">All kinds</option>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <select className="field" value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })} aria-label="Tag"><option value="">All tags</option>{(data?.tags ?? []).map((t: string) => <option key={t}>{t}</option>)}</select>
        </div>
      </Panel>
      <div className={cx("grid gap-6", ed && "xl:grid-cols-[1fr_1.2fr]")}>
        <Panel eyebrow={data ? `${data.notes.length} notes` : "Notes"} title="Your notes" bodyClass="p-0">
          {!data ? <div className="p-6"><Spinner /></div> : !data.notes.length ? <div className="p-5"><Empty icon={<NotebookPen className="h-6 w-6" />} title="No notes" /></div> : (
            <ul className="divide-y divide-white/5">{data.notes.map((n: any) => (
              <li key={n.id}><button className="w-full px-4 py-3 text-left hover:bg-white/[0.03]" onClick={() => setEd({ id: n.id, caseId: n.caseId ?? "", kind: n.kind, title: n.title, body: n.body, tags: (n.tags ?? []).join(", "), url: n.link?.url ?? "", pinned: !!n.pinned })}>
                <div className="flex items-center gap-2 text-xs">{n.pinned && <Pin className="h-3 w-3 text-gold" />}<span className="chip">{KINDS[n.kind]}</span>{n.caseTitle && <span className="truncate text-dim">{n.caseTitle}</span>}<span className="ml-auto text-dim">{fmtDateTime(n.updatedAt)}</span></div>
                <div className="mt-0.5 text-ivory">{n.title}</div>
                {n.body && <p className="line-clamp-2 text-xs text-mist">{n.body}</p>}
                {n.link?.documentId && <Link onClick={(e) => e.stopPropagation()} className="text-xs text-gold-soft" to={`/app/judge/document-review?doc=${n.link.documentId}&page=${n.link.page ?? 1}`}>document p.{n.link.page}</Link>}
              </button></li>))}</ul>
          )}
        </Panel>
        {ed && (
          <Panel title={ed.id ? "Edit note" : "New note"} actions={ed.id && <button className="text-dim hover:text-alarm" aria-label="Delete note" onClick={async () => { await api(`/judge/notes/${ed.id}`, { method: "DELETE" }); setEd(null); load(); }}><Trash2 className="h-4 w-4" /></button>}>
            <div className="grid gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <select className="field" value={ed.caseId} onChange={(e) => setEd({ ...ed, caseId: e.target.value })} aria-label="Case"><option value="">General (no case)</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>
                <select className="field" value={ed.kind} onChange={(e) => setEd({ ...ed, kind: e.target.value })} aria-label="Kind">{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              </div>
              <input className="field" placeholder="Title" value={ed.title} onChange={(e) => setEd({ ...ed, title: e.target.value })} />
              <textarea className="field min-h-56" placeholder="Your private research, observations or draft reasoning…" value={ed.body} onChange={(e) => setEd({ ...ed, body: e.target.value })} />
              <input className="field" placeholder="Tags (comma-separated)" value={ed.tags} onChange={(e) => setEd({ ...ed, tags: e.target.value })} />
              <input className="field" type="url" placeholder="Link (optional, e.g. a judgment URL)" value={ed.url} onChange={(e) => setEd({ ...ed, url: e.target.value })} />
              <label className="flex items-center gap-2 text-sm text-mist"><input type="checkbox" className="accent-[#d4b77c]" checked={ed.pinned} onChange={(e) => setEd({ ...ed, pinned: e.target.checked })} /> Pin</label>
              <div className="flex justify-end gap-2"><button className="btn btn-ghost" onClick={() => setEd(null)}>Cancel</button><button className="btn btn-gold" disabled={!ed.title.trim()} onClick={save}>Save</button></div>
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
