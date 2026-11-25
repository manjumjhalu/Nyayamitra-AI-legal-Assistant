import { Copy, Download, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { Disclaimer, ErrorNote, Panel, Spinner } from "../components/ui";
import { api } from "../lib/api";

const KINDS = ["Anticipatory bail application (Sec. 482 BNSS)", "Regular bail application (Sec. 483 BNSS)", "Petition under Sec. 528 BNSS for quashing", "Legal notice under Sec. 138 NI Act",
  "Written arguments", "List of dates and synopsis", "Vakalatnama cover letter", "Case report for client"];

export default function Drafting() {
  const [kind, setKind] = useState(KINDS[0]);
  const [instructions, setInstructions] = useState("");
  const [caseId, setCaseId] = useState("");
  const [cases, setCases] = useState<any[]>([]);
  const [out, setOut] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { api("/cases").then((r) => setCases(r.cases)); }, []);

  async function run() {
    setBusy(true); setErr(null);
    try { setOut(await api("/research/draft", { json: { kind, instructions, caseId: caseId || undefined } })); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  }
  const download = () => {
    const blob = new Blob([out.draft], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${kind.replace(/[^a-z0-9]+/gi, "_")}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="space-y-6">
      <div><div className="eyebrow">Drafting assistance</div><h1 className="mt-1 font-display text-4xl">First drafts, grounded in your case file</h1>
        <p className="mt-1 max-w-2xl text-sm text-mist">Pick a draft type and a case. The assistant retrieves relevant passages from that case and writes a professional first draft. Missing facts become [PLACEHOLDERS] rather than being invented.</p></div>
      <div className="grid gap-6 xl:grid-cols-[420px_1fr]">
        <Panel eyebrow="Brief" title="Instructions">
          <div className="space-y-4">
            <div><label className="label">Draft type</label><select className="field" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select></div>
            <div><label className="label">Ground in case file</label><select className="field" value={caseId} onChange={(e) => setCaseId(e.target.value)}><option value="">No case (instructions only)</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></div>
            <div><label className="label">Your instructions</label><textarea className="field min-h-48" value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Key grounds to urge, client's role, relief sought, court…" /></div>
            <button className="btn btn-gold w-full" disabled={busy || instructions.trim().length < 10} onClick={run}>{busy ? <><Spinner /> Drafting with Llama 3.1…</> : <><Sparkles className="h-4 w-4" /> Generate draft</>}</button>
            <ErrorNote error={err} />
          </div>
        </Panel>
        <Panel eyebrow="Draft" title={out ? kind : "No draft yet"} actions={out && <div className="flex gap-2"><button className="btn btn-ghost !py-1.5 text-xs" onClick={() => navigator.clipboard.writeText(out.draft)}><Copy className="h-3.5 w-3.5" /> Copy</button><button className="btn btn-ghost !py-1.5 text-xs" onClick={download}><Download className="h-3.5 w-3.5" /> .txt</button></div>}>
          {!out ? <p className="text-sm text-mist">Generated drafts appear here for review and editing.</p> : (
            <>
              {out.placeholders?.length > 0 && <div className="mb-4 rounded-xl border border-caution/30 bg-caution/10 p-3 text-xs text-caution">Fill before filing: {out.placeholders.join(", ")}</div>}
              <textarea className="field min-h-[60vh] font-serif text-[0.95rem] leading-relaxed" defaultValue={out.draft} key={out.draft} />
              {out.sources?.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{out.sources.map((s: any) => <span key={s.ref} className="chip">{s.ref} · {s.title} · p.{s.page_start}</span>)}</div>}
              <Disclaimer className="mt-3" />
            </>
          )}
        </Panel>
      </div>
    </div>
  );
}
