import { CheckCircle2, Download, EyeOff, Plus, ShieldCheck, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner } from "../../components/ui";
import { api } from "../../lib/api";
import { cx, fmtDateTime } from "../../lib/format";
import { download, useDocuments } from "../../lib/modules";

const TYPE_LABEL: Record<string, string> = { PERSON: "Person", WITNESS: "Witness", PETITIONER: "Petitioner", RESPONDENT: "Respondent", LAWYER: "Advocate", JUDGE: "Judge", ORG: "Organisation",
  GPE: "Place", ADDRESS: "Address", PHONE: "Phone", EMAIL: "Email", AADHAAR: "Aadhaar", PAN: "PAN", UPI: "UPI", IFSC: "IFSC", BANK_ACCOUNT: "Bank account", PASSPORT: "Passport", VEHICLE: "Vehicle", CUSTOM: "Confidential term" };
const DEFAULT_MASK = ["PERSON", "WITNESS", "PETITIONER", "RESPONDENT", "ADDRESS", "PHONE", "EMAIL", "AADHAAR", "PAN", "UPI", "IFSC", "BANK_ACCOUNT", "PASSPORT", "VEHICLE", "CUSTOM"];

/** Highlights values (original side) or placeholders (anonymised side) inside a page of text. */
function Highlighted({ text, terms, cls }: { text: string; terms: string[]; cls: string }) {
  const parts = useMemo(() => {
    const t = terms.filter((x) => x && x.length > 1).sort((a, b) => b.length - a.length);
    if (!t.length) return [text];
    const rx = new RegExp(`(${t.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "g");
    return text.split(rx);
  }, [text, terms]);
  const set = new Set(terms);
  return <>{parts.map((p, i) => (set.has(p) ? <mark key={i} className={cx("rounded px-0.5", cls)}>{p}</mark> : <span key={i}>{p}</span>))}</>;
}

export default function DocumentAnonymization() {
  const [params, setParams] = useSearchParams();
  const id = params.get("id");
  const { docs } = useDocuments();
  const [list, setList] = useState<any[]>([]);
  const [docId, setDocId] = useState("");
  const [terms, setTerms] = useState("");
  const [mask, setMask] = useState<string[]>(DEFAULT_MASK);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const loadList = useCallback(() => api("/anonymization").then((r) => setList(r.anonymizations)).catch(setErr), []);
  useEffect(() => { loadList(); }, [loadList]);
  const caseDocs = docs.filter((d) => d.repo === "private" && !d.locked);

  return (
    <div className="space-y-6">
      <div>
        <div className="eyebrow">Before sharing</div>
        <h1 className="mt-1 font-display text-4xl sm:text-5xl">Document anonymisation</h1>
        <p className="mt-1 max-w-3xl text-sm text-mist">Detects names (OpenNyAI legal NER), witnesses, addresses, phone numbers, emails, Aadhaar/PAN and other identifiers, plus confidential terms you list, and replaces them with placeholders such as [PERSON_1] or [PHONE_REDACTED]. The original file is never changed. A human review and your approval are required before anything is shared.</p>
      </div>
      <ErrorNote error={err} />
      {id ? <Review id={id} onBack={() => { setParams({}); loadList(); }} /> : (
        <div className="grid gap-6 xl:grid-cols-[1fr_1.2fr]">
          <Panel eyebrow="New" title="Anonymise a case document">
            <div className="grid gap-3 text-sm">
              <select className="field" value={docId} onChange={(e) => setDocId(e.target.value)} aria-label="Document"><option value="">Choose a processed case document…</option>{caseDocs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select>
              <div><label className="label">Mask these types</label><div className="flex flex-wrap gap-1.5">{Object.entries(TYPE_LABEL).map(([k, v]) => (
                <label key={k} className={cx("chip cursor-pointer", mask.includes(k) && "chip-gold")}><input type="checkbox" className="hidden" checked={mask.includes(k)} onChange={(e) => setMask(e.target.checked ? [...mask, k] : mask.filter((x) => x !== k))} />{v}</label>))}</div>
                <p className="mt-1 text-[0.7rem] text-dim">Judges, advocates, organisations and places are not masked by default (usually public in court records); switch them on if needed.</p></div>
              <div><label className="label">Case-specific confidential terms (one per line)</label><textarea className="field min-h-20" value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={"e.g. a shop name, a village, a company"} /></div>
              <div className="flex justify-end"><button className="btn btn-gold" disabled={!docId || busy} onClick={async () => { setBusy(true); setErr(null);
                try { const r = await api("/anonymization", { json: { documentId: docId, maskTypes: mask, customTerms: terms.split("\n").map((x) => x.trim()).filter((x) => x.length >= 2) } }); setParams({ id: r.anonymization.id }); } catch (e) { setErr(e); } finally { setBusy(false); } }}>
                {busy ? <Spinner /> : <Sparkles className="h-4 w-4" />} Detect & anonymise</button></div>
              {busy && <p className="text-xs text-mist">Extracting the original text and running legal NER… scanned pages take longer (OCR).</p>}
            </div>
          </Panel>
          <Panel eyebrow={`${list.length}`} title="Your anonymisations" bodyClass="p-0">
            {!list.length ? <div className="p-5"><Empty icon={<EyeOff className="h-6 w-6" />} title="None yet" /></div> : <ul className="divide-y divide-white/5">{list.map((a) => (
              <li key={a.id}><button className="w-full px-4 py-3 text-left hover:bg-white/[0.03]" onClick={() => setParams({ id: a.id })}>
                <div className="flex items-center gap-2 text-xs"><span className={cx("chip", a.status === "approved" ? "border-verdict/40 text-verdict" : "")}>{a.status}</span><span className="text-dim">{fmtDateTime(a.updatedAt)}</span></div>
                <div className="text-ivory">{a.documentTitle}</div><div className="text-xs text-mist">{a.result?.summary?.masked ?? 0} values masked · detector confidence {a.result?.masking_confidence ?? "—"}</div></button></li>))}</ul>}
          </Panel>
        </div>
      )}
    </div>
  );
}

function Review({ id, onBack }: { id: string; onBack: () => void }) {
  const [a, setA] = useState<any>(null);
  const [page, setPage] = useState(0);
  const [keep, setKeep] = useState<string[]>([]);
  const [extra, setExtra] = useState<{ text: string; type: string }[]>([]);
  const [add, setAdd] = useState({ text: "", type: "PERSON" });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => api(`/anonymization/${id}`).then((r) => { setA(r.anonymization); setKeep(r.anonymization.keepValues ?? []); setExtra(r.anonymization.extraValues ?? []); }).catch(setErr), [id]);
  useEffect(() => { load(); }, [load]);
  if (!a) return err ? <ErrorNote error={err} /> : <Spinner />;
  const res = a.result ?? {};
  const ents: any[] = res.entities ?? [];
  const orig = a.originalPages?.[page]?.text ?? "";
  const anon = a.anonymizedPages?.[page]?.text ?? "";
  const dirty = JSON.stringify(keep) !== JSON.stringify(a.keepValues ?? []) || JSON.stringify(extra) !== JSON.stringify(a.extraValues ?? []);
  async function act(label: string, fn: () => Promise<void>) { setBusy(label); setErr(null); try { await fn(); } catch (e) { setErr(e); } finally { setBusy(null); } }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button className="btn btn-ghost" onClick={onBack}>← All anonymisations</button>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-ghost !px-3" disabled={!dirty || !!busy} onClick={() => act("apply", async () => { const r = await api(`/anonymization/${id}`, { method: "PATCH", json: { keepValues: keep, extraValues: extra } }); setA(r.anonymization); })}>{busy === "apply" ? <Spinner /> : "Apply corrections"}</button>
          <button className="btn btn-ghost !px-3" onClick={() => download(`/anonymization/${id}/export`, "anonymised.pdf").catch(setErr)}><Download className="h-4 w-4" /> PDF</button>
          <button className="btn btn-gold !px-3" disabled={dirty || a.status === "approved" || !!busy} onClick={() => act("approve", async () => { if (!confirm("Approve this anonymised copy for sharing? Confirm you reviewed every page.")) return; await api(`/anonymization/${id}/approve`, { json: { confirm: true } }); await load(); })}><CheckCircle2 className="h-4 w-4" /> {a.status === "approved" ? "Approved" : "Approve after review"}</button>
        </div>
      </div>
      <ErrorNote error={err} />
      <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
        {[["Detected", res.summary?.detected], ["Masked", res.summary?.masked], ["Kept", res.summary?.kept], ["Detector confidence", res.masking_confidence ?? "—"], ["Residual identifiers", res.residual_identifiers?.length ?? 0]].map(([l, v]) => (
          <div key={l as string} className="glass rounded-xl px-3 py-2"><div className="text-[0.65rem] uppercase tracking-wider text-dim">{l}</div><div className="font-display text-2xl text-ivory">{String(v)}</div></div>))}
      </div>
      <p className="rounded-lg border border-caution/30 bg-caution/5 p-2 text-xs text-caution"><ShieldCheck className="mr-1 inline h-3.5 w-3.5" />{res.warning} NER engine: {res.ner_engine}.</p>
      <div className="flex items-center gap-2 text-xs text-mist">Page <select className="field !w-auto !py-1" value={page} onChange={(e) => setPage(Number(e.target.value))}>{(a.originalPages ?? []).map((p: any, i: number) => <option key={i} value={i}>{p.page}</option>)}</select> of {a.originalPages?.length}</div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel eyebrow="Original (never modified)" title="Detected values highlighted"><pre className="scroll-thin max-h-[55vh] overflow-auto whitespace-pre-wrap font-sans text-sm text-mist"><Highlighted text={orig} terms={ents.map((e) => e.text)} cls="bg-alarm/25 text-ivory" /></pre></Panel>
        <Panel eyebrow={`Anonymised · ${a.status}`} title="Placeholders highlighted"><pre className="scroll-thin max-h-[55vh] overflow-auto whitespace-pre-wrap font-sans text-sm text-mist"><Highlighted text={anon} terms={ents.filter((e) => e.placeholder).map((e) => e.placeholder)} cls="bg-verdict/20 text-verdict" /></pre></Panel>
      </div>
      <Panel eyebrow="Manual correction" title="Detected values">
        <table className="w-full text-sm"><thead className="text-left text-xs text-dim"><tr><th className="py-1">Value</th><th>Type</th><th>Detector</th><th>Confidence</th><th>Placeholder</th><th>Occurrences</th><th>Mask</th></tr></thead>
          <tbody>{ents.map((e, i) => (
            <tr key={i} className="border-t hairline"><td className="py-1.5 text-ivory">{e.text}</td><td className="text-mist">{TYPE_LABEL[e.type] ?? e.type}</td><td className="text-xs text-dim">{e.source}</td><td className="text-xs">{e.confidence}</td>
              <td className="font-mono text-xs text-verdict">{e.placeholder ?? "—"}</td><td className="text-xs text-dim">{e.occurrences.length} (p.{[...new Set(e.occurrences.map((o: any) => o.page))].join(",")})</td>
              <td><input type="checkbox" className="accent-[#d4b77c]" checked={!keep.includes(e.text)} onChange={(x) => setKeep(x.target.checked ? keep.filter((k) => k !== e.text) : [...keep, e.text])} aria-label={`Mask ${e.text}`} /></td></tr>))}</tbody></table>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input className="field max-w-xs" placeholder="Missed value to mask" value={add.text} onChange={(e) => setAdd({ ...add, text: e.target.value })} />
          <select className="field !w-auto" value={add.type} onChange={(e) => setAdd({ ...add, type: e.target.value })}>{Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <button className="btn btn-ghost !px-3" disabled={add.text.trim().length < 2} onClick={() => { setExtra([...extra, { text: add.text.trim(), type: add.type }]); setAdd({ ...add, text: "" }); }}><Plus className="h-4 w-4" /> Add</button>
          {extra.map((x, i) => <span key={i} className="chip">{x.text} · {TYPE_LABEL[x.type]} <button onClick={() => setExtra(extra.filter((_, j) => j !== i))} aria-label="Remove">×</button></span>)}
        </div>
        {dirty && <p className="mt-2 text-xs text-caution">Unsaved corrections — apply them to re-run detection (this returns the anonymisation to draft).</p>}
      </Panel>
      <Panel eyebrow="Redaction audit" title="History"><ul className="space-y-1 text-xs">{(a.history ?? []).map((h: any, i: number) => <li key={i}><span className="font-mono text-gold">{fmtDateTime(h.at)}</span> <span className="text-ivory">{h.action}</span> <span className="text-dim">{JSON.stringify(h.detail ?? {}).slice(0, 160)}</span></li>)}</ul></Panel>
    </div>
  );
}
