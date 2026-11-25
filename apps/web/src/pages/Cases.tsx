import { Briefcase, CalendarClock, FileText, MessagesSquare, Plus, Search, Upload } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Modal, Panel, Spinner, StatusPill } from "../components/ui";
import UploadDropzone from "../components/UploadDropzone";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { DOC_TYPE_LABEL, fmtDate, fmtDateTime } from "../lib/format";

const STAGES = ["pre_filing", "filed", "investigation", "trial", "arguments", "reserved", "disposed", "appeal"];
const OUTCOMES = ["pending", "allowed", "dismissed", "partly_allowed", "acquitted", "convicted", "settled", "withdrawn", "bail_granted", "bail_rejected"];
const TYPES = ["criminal", "civil", "writ", "bail", "family", "commercial", "other"];

export function CaseForm({ initial, onSaved }: { initial?: any; onSaved: (c: any) => void }) {
  const [f, setF] = useState<any>({ title: "", caseNumber: "", court: "", caseType: "criminal", stage: "filed", client: "", opposingParty: "", firNumber: "", policeStation: "", sections: "", nextHearing: "", outcome: "pending", notes: "", ...initial,
    ...(initial?.sections ? { sections: initial.sections.join(", ") } : {}), ...(initial?.nextHearing ? { nextHearing: initial.nextHearing.slice(0, 10) } : {}) });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const body: any = { ...f, sections: f.sections ? String(f.sections).split(",").map((s: string) => s.trim()).filter(Boolean) : [], nextHearing: f.nextHearing || null };
      for (const k of ["_id", "id", "orgId", "ownerId", "members", "createdAt", "updatedAt", "__v", "documentCount"]) delete body[k];
      for (const k of Object.keys(body)) if (body[k] === "") delete body[k];
      const r = initial?._id ? await api(`/cases/${initial._id}`, { method: "PATCH", json: body }) : await api("/cases", { json: body });
      onSaved(r.case);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2"><label className="label">Case title *</label><input className="field" required value={f.title} onChange={set("title")} placeholder="State v. … / Anticipatory bail for …" /></div>
      <div><label className="label">Case number</label><input className="field" value={f.caseNumber} onChange={set("caseNumber")} placeholder="Crl.P. No. 1234/2025" /></div>
      <div><label className="label">Court</label><input className="field" value={f.court} onChange={set("court")} /></div>
      <div><label className="label">Type</label><select className="field capitalize" value={f.caseType} onChange={set("caseType")}>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></div>
      <div><label className="label">Stage</label><select className="field" value={f.stage} onChange={set("stage")}>{STAGES.map((t) => <option key={t} value={t}>{t.replace("_", " ")}</option>)}</select></div>
      <div><label className="label">Client</label><input className="field" value={f.client} onChange={set("client")} /></div>
      <div><label className="label">Opposing party</label><input className="field" value={f.opposingParty} onChange={set("opposingParty")} /></div>
      <div><label className="label">FIR number</label><input className="field" value={f.firNumber} onChange={set("firNumber")} /></div>
      <div><label className="label">Police station</label><input className="field" value={f.policeStation} onChange={set("policeStation")} /></div>
      <div className="sm:col-span-2"><label className="label">Sections (comma-separated)</label><input className="field" value={f.sections} onChange={set("sections")} placeholder="BNS 103(1), BNS 3(5)" /></div>
      <div><label className="label">Next hearing</label><input className="field" type="date" value={f.nextHearing} onChange={set("nextHearing")} /></div>
      <div><label className="label">Outcome</label><select className="field" value={f.outcome} onChange={set("outcome")}>{OUTCOMES.map((t) => <option key={t} value={t}>{t.replace("_", " ")}</option>)}</select></div>
      <div className="sm:col-span-2"><label className="label">Notes</label><textarea className="field min-h-24" value={f.notes} onChange={set("notes")} /></div>
      <div className="sm:col-span-2"><ErrorNote error={err} /></div>
      <div className="sm:col-span-2 flex justify-end"><button className="btn btn-gold" disabled={busy}>{busy ? <Spinner /> : initial?._id ? "Save changes" : "Create case"}</button></div>
    </form>
  );
}

export function CaseList() {
  const [params, setParams] = useSearchParams();
  const [cases, setCases] = useState<any[] | null>(null);
  const [q, setQ] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const nav = useNavigate();
  const { user } = useAuth();
  const canWrite = user?.role === "advocate" || user?.role === "admin";

  useEffect(() => {
    const t = setTimeout(() => api(`/cases${q ? `?search=${encodeURIComponent(q)}` : ""}`).then((r) => setCases(r.cases)).catch(setErr), 200);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><div className="eyebrow">Case management</div><h1 className="mt-1 font-display text-4xl">Cases</h1></div>
        <div className="flex gap-2">
          <div className="relative"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" /><input className="field !pl-9 w-64" placeholder="Search cases" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {canWrite && <button className="btn btn-gold" onClick={() => setParams({ new: "1" })}><Plus className="h-4 w-4" /> New case</button>}
        </div>
      </div>
      <ErrorNote error={err} />
      {!cases ? <Spinner /> : cases.length === 0 ? (
        <Panel><Empty icon={<Briefcase className="h-7 w-7" />} title="No cases yet">Create a case to organise documents, research and drafts in one place.</Empty></Panel>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {cases.map((c) => (
            <Link key={c.id} to={`/app/cases/${c.id}`} className="glass group rounded-2xl p-5 transition-all hover:-translate-y-0.5 hover:shadow-[var(--shadow-gold)]">
              <div className="flex items-start justify-between gap-3">
                <span className="eyebrow !text-[0.6rem]">{c.caseType} · {c.stage?.replace("_", " ")}</span>
                <StatusPill status={c.status} />
              </div>
              <h3 className="mt-3 font-display text-2xl leading-tight group-hover:text-gold-soft">{c.title}</h3>
              <p className="mt-1 text-xs text-dim">{c.caseNumber ?? "No case number"} · {c.court ?? "Court not set"}</p>
              <div className="mt-4 flex flex-wrap gap-1.5">{(c.sections ?? []).slice(0, 4).map((s: string) => <span key={s} className="chip chip-gold">{s}</span>)}</div>
              <div className="mt-4 flex items-center gap-4 border-t hairline pt-3 text-xs text-mist">
                <span className="flex items-center gap-1"><FileText className="h-3.5 w-3.5" />{c.documentCount} docs</span>
                {c.nextHearing && <span className="flex items-center gap-1"><CalendarClock className="h-3.5 w-3.5" />{fmtDate(c.nextHearing)}</span>}
              </div>
            </Link>
          ))}
        </div>
      )}
      <Modal open={params.get("new") === "1"} onClose={() => setParams({})} title="New case" wide>
        <CaseForm onSaved={(c) => nav(`/app/cases/${c._id ?? c.id}`)} />
      </Modal>
    </div>
  );
}

export function CaseDetail() {
  const { id } = useParams();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [edit, setEdit] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const nav = useNavigate();

  const load = () => api(`/cases/${id}`).then(setData).catch(setErr);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (data?.documents?.some((d: any) => ["queued", "processing"].includes(d.status))) load(); }, 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, data?.documents?.map((d: any) => d.status).join()]);

  async function startChat() {
    const r = await api("/chat/conversations", { json: { mode: "case", caseId: id, includePublic: true } });
    nav(`/app/workspace/${r.conversation._id}`);
  }

  if (err) return <ErrorNote error={err} />;
  if (!data) return <Spinner />;
  const c = data.case;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <Link to="/app/cases" className="eyebrow hover:underline">← Cases</Link>
          <h1 className="mt-1 font-display text-4xl leading-tight">{c.title}</h1>
          <p className="mt-1 text-sm text-mist">{[c.caseNumber, c.court, c.firNumber && `FIR ${c.firNumber}`, c.policeStation].filter(Boolean).join(" · ") || "Add case details"}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-ghost" onClick={() => setEdit(true)}>Edit</button>
          <button className="btn btn-ghost" onClick={() => setUploadOpen(true)}><Upload className="h-4 w-4" /> Add document</button>
          <button className="btn btn-gold" onClick={startChat} disabled={!data.documents.some((d: any) => d.status === "processed")}><MessagesSquare className="h-4 w-4" /> Ask about this case</button>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[2fr_1fr]">
        <Panel eyebrow="Case file" title={`Documents (${data.documents.length})`} bodyClass="p-0">
          {data.documents.length === 0 ? (
            <div className="p-5"><UploadDropzone caseId={id} onUploaded={load} /></div>
          ) : (
            <ul className="divide-y divide-white/5">
              {data.documents.map((d: any) => (
                <li key={d.id}><Link to={`/app/documents/${d.id}`} className="flex items-center gap-4 px-5 py-3.5 hover:bg-white/[0.02]">
                  <FileText className="h-4 w-4 text-gold/70" />
                  <div className="min-w-0 flex-1"><div className="truncate text-sm">{d.title} {d.version > 1 && <span className="chip ml-1">v{d.version}</span>}</div>
                    <div className="text-xs text-dim">{DOC_TYPE_LABEL[d.docType] ?? "Unclassified"} · {d.pageCount ?? "?"} pages · {fmtDateTime(d.createdAt)}</div></div>
                  <StatusPill status={d.status} />
                </Link></li>
              ))}
            </ul>
          )}
        </Panel>
        <div className="space-y-6">
          <Panel eyebrow="Overview" title="Particulars">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
              {[["Type", c.caseType], ["Stage", c.stage?.replace("_", " ")], ["Outcome", c.outcome?.replace("_", " ")], ["Next hearing", fmtDate(c.nextHearing)], ["Client", c.client ?? "—"], ["Opposing", c.opposingParty ?? "—"]].map(([k, v]) => (
                <div key={k}><dt className="text-xs text-dim">{k}</dt><dd className="capitalize">{v}</dd></div>
              ))}
            </dl>
            {c.sections?.length > 0 && <div className="mt-4 flex flex-wrap gap-1.5">{c.sections.map((s: string) => <span key={s} className="chip chip-gold">{s}</span>)}</div>}
            {c.notes && <p className="mt-4 whitespace-pre-wrap border-t hairline pt-3 text-sm text-mist">{c.notes}</p>}
          </Panel>
          <Panel eyebrow="Research" title="Conversations" bodyClass="p-0">
            {data.conversations.length === 0 ? <p className="px-5 py-5 text-sm text-mist">No conversations for this case yet.</p> :
              <ul className="divide-y divide-white/5">{data.conversations.map((cv: any) => <li key={cv._id}><Link className="block truncate px-5 py-3 text-sm hover:bg-white/[0.02]" to={`/app/workspace/${cv._id}`}>{cv.title}</Link></li>)}</ul>}
          </Panel>
        </div>
      </div>

      <Modal open={edit} onClose={() => setEdit(false)} title="Edit case" wide><CaseForm initial={c} onSaved={() => { setEdit(false); load(); }} /></Modal>
      <Modal open={uploadOpen} onClose={() => setUploadOpen(false)} title="Add document to case"><UploadDropzone caseId={id} onUploaded={() => { setUploadOpen(false); load(); }} /></Modal>
    </div>
  );
}
