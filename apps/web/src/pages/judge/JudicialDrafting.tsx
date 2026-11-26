import { BadgeCheck, Download, FilePlus2, GitCompare, Gavel, Save, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Modal, Panel, Spinner } from "../../components/ui";
import { api } from "../../lib/api";
import { cx, fmtDateTime } from "../../lib/format";
import { JudgeCaseSelect, JudgeHeader, useJudgeCases } from "../../lib/judge";
import { download } from "../../lib/modules";

const ORDER = ["case_details", "background", "procedural_history", "issues", "submissions", "evidence_considered", "legal_provisions", "analysis", "findings", "conclusion"];
const JUDGE_ONLY = new Set(["analysis", "findings", "conclusion"]);
const STATUS_LABEL: Record<string, string> = { draft: "Draft", ready_for_review: "Ready for review", reviewed_by_judge: "Reviewed by judge" };

/** Simple line diff (LCS) for comparing two versions of a section. */
function diffLines(a: string, b: string) {
  const A = a.split("\n"), B = b.split("\n");
  const dp = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { op: "=" | "-" | "+"; t: string }[] = [];
  let i = 0, j = 0;
  while (i < A.length && j < B.length) { if (A[i] === B[j]) { out.push({ op: "=", t: A[i] }); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: "-", t: A[i++] }); else out.push({ op: "+", t: B[j++] }); }
  while (i < A.length) out.push({ op: "-", t: A[i++] });
  while (j < B.length) out.push({ op: "+", t: B[j++] });
  return out;
}

export default function JudicialDrafting() {
  const [params, setParams] = useSearchParams();
  const caseId = params.get("case") ?? "";
  const draftId = params.get("draft") ?? "";
  const { cases, loading } = useJudgeCases();
  const [drafts, setDrafts] = useState<any[]>([]);
  const [err, setErr] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);
  const [nf, setNf] = useState({ kind: "order", title: "" });
  const loadDrafts = useCallback(() => api(`/judge/drafts${caseId ? `?caseId=${caseId}` : ""}`).then((r) => setDrafts(r.drafts)).catch(setErr), [caseId]);
  useEffect(() => { void loadDrafts(); }, [loadDrafts]);

  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow="AI-assisted drafting" title="Orders & judgments">
        <JudgeCaseSelect cases={cases} loading={loading} value={caseId} onChange={(v) => setParams(v ? { case: v } : {})} />
      </JudgeHeader>
      <p className="text-xs text-dim">AI only assists. It drafts factual sections from the authorised record with page references and gives neutral scaffolds for analysis, findings and directions — never conclusions. NyāyaMitra never signs, issues or publishes an order; that follows the court's authorised process.</p>
      <ErrorNote error={err} />
      {draftId ? <DraftEditor id={draftId} onBack={() => { setParams(caseId ? { case: caseId } : {}); void loadDrafts(); }} /> : (
        <Panel eyebrow={`${drafts.length} drafts`} title="Your drafts" actions={caseId && <button className="btn btn-gold" onClick={() => setCreating(true)}><FilePlus2 className="h-4 w-4" /> New draft</button>}>
          {!drafts.length ? <Empty icon={<Gavel className="h-6 w-6" />} title="No drafts yet">{caseId ? "Create an order, judgment or procedural directions for this case." : "Choose an assigned case to start a draft."}</Empty> : (
            <ul className="space-y-2">{drafts.map((d) => (
              <li key={d.id}><button className="glass w-full rounded-xl px-4 py-3 text-left hover:border-gold/30" onClick={() => setParams({ case: String(d.caseId), draft: d.id })}>
                <div className="flex items-center justify-between gap-2"><span className="text-ivory">{d.title}</span><span className={cx("chip", d.status === "reviewed_by_judge" && "border-verdict/40 text-verdict")}>{STATUS_LABEL[d.status]}</span></div>
                <div className="text-xs text-mist">{d.kind.replace("_", " ")} · {d.caseTitle} · v{d.currentVersion} · updated {fmtDateTime(d.updatedAt)}</div></button></li>))}</ul>
          )}
        </Panel>
      )}
      <Modal open={creating} onClose={() => setCreating(false)} title="New draft">
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); try { const r = await api("/judge/drafts", { json: { caseId, ...nf } }); setCreating(false); setParams({ case: caseId, draft: r.draft.id }); } catch (x) { setErr(x); } }}>
          <div><label className="label">Kind</label><select className="field" value={nf.kind} onChange={(e) => setNf({ ...nf, kind: e.target.value })}><option value="order">Order</option><option value="judgment">Judgment</option><option value="procedural_directions">Procedural directions</option></select></div>
          <div><label className="label">Title *</label><input required minLength={3} className="field" value={nf.title} onChange={(e) => setNf({ ...nf, title: e.target.value })} placeholder="Order on application for regular bail" /></div>
          <div className="flex justify-end"><button className="btn btn-gold">Create</button></div>
        </form>
      </Modal>
    </div>
  );
}

function DraftEditor({ id, onBack }: { id: string; onBack: () => void }) {
  const [d, setD] = useState<any>(null);
  const [secs, setSecs] = useState<Record<string, string>>({});
  const [aiUsed, setAiUsed] = useState<Set<string>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [assist, setAssist] = useState<{ section: string; busy: boolean; out?: any; instructions: string } | null>(null);
  const [cites, setCites] = useState<any[]>([]);
  const [cmp, setCmp] = useState<{ a: number; b: number; data?: [any, any] } | null>(null);
  const load = useCallback(async () => {
    const r = await api(`/judge/drafts/${id}`);
    setD(r); setSecs(r.current?.sections ?? {}); setAiUsed(new Set(r.current?.aiAssisted ?? [])); setDirty(false);
    api(`/judge/cases/${r.draft.caseId}/citations`).then((x) => setCites(x.citations.filter((c: any) => c.status === "VERIFIED"))).catch(() => setCites([]));
  }, [id]);
  useEffect(() => { load().catch(setErr); }, [load]);
  const titles = d?.sectionTitles ?? {};

  async function save(note?: string) {
    try { await api(`/judge/drafts/${id}`, { method: "PUT", json: { sections: secs, aiAssisted: [...aiUsed], note } }); await load(); } catch (e) { setErr(e); }
  }
  async function setStatus(status: string) { try { if (dirty) await save("saved before status change"); await api(`/judge/drafts/${id}/status`, { json: { status } }); await load(); } catch (e) { setErr(e); } }
  const diff = useMemo(() => cmp?.data ? ORDER.map((k) => ({ k, rows: diffLines(cmp.data![0].sections[k] ?? "", cmp.data![1].sections[k] ?? "") })).filter((x) => x.rows.some((r) => r.op !== "=")) : [], [cmp]);

  if (!d) return <Panel>{err ? <ErrorNote error={err} /> : <Spinner />}</Panel>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button className="btn btn-ghost" onClick={onBack}>← All drafts</button>
        <div className="flex flex-wrap items-center gap-2">
          <span className={cx("chip", d.draft.status === "reviewed_by_judge" && "border-verdict/40 text-verdict")}>{STATUS_LABEL[d.draft.status]} · v{d.draft.currentVersion}{dirty ? " · unsaved changes" : ""}</span>
          <button className="btn btn-gold !px-3" disabled={!dirty} onClick={() => save()}><Save className="h-4 w-4" /> Save version</button>
          <select className="field !w-auto !py-2 text-xs" value={d.draft.status} onChange={(e) => setStatus(e.target.value)} aria-label="Draft status">{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <button className="btn btn-ghost !px-3" onClick={() => setCmp({ a: Math.max(1, d.draft.currentVersion - 1), b: d.draft.currentVersion })}><GitCompare className="h-4 w-4" /> Compare</button>
          <button className="btn btn-ghost !px-3" onClick={() => download(`/judge/drafts/${id}/export?format=pdf`, "draft.pdf").catch(setErr)}><Download className="h-4 w-4" /> PDF</button>
          <button className="btn btn-ghost !px-3" onClick={() => download(`/judge/drafts/${id}/export?format=docx`, "draft.docx").catch(setErr)}><Download className="h-4 w-4" /> DOCX</button>
        </div>
      </div>
      <ErrorNote error={err} />
      <div className="grid gap-4 xl:grid-cols-[1fr_300px]">
        <div className="space-y-4">
          <div className="font-display text-3xl text-ivory">{d.draft.title}</div>
          {ORDER.map((k) => (
            <Panel key={k} title={titles[k]} eyebrow={JUDGE_ONLY.has(k) ? "Judge's own reasoning — AI gives a neutral scaffold only" : aiUsed.has(k) ? "Started from an AI suggestion" : undefined} actions={
              <button className="btn btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setAssist({ section: k, busy: false, instructions: "" })}><Sparkles className="h-3.5 w-3.5" /> {JUDGE_ONLY.has(k) ? "Scaffold" : "AI assist"}</button>}>
              <textarea className="field min-h-36 font-serif text-[0.95rem] leading-relaxed" value={secs[k] ?? ""} onChange={(e) => { setSecs({ ...secs, [k]: e.target.value }); setDirty(true); }} aria-label={titles[k]} />
            </Panel>
          ))}
        </div>
        <div className="space-y-4">
          <Panel eyebrow="Verified only" title="Citations">
            {!cites.length ? <p className="text-xs text-mist">No VERIFIED citations in this case's documents yet. Verify them under Citation verification first.</p> : (
              <ul className="space-y-2 text-xs">{cites.map((c) => (
                <li key={c.id} className="rounded-lg border hairline p-2"><div className="text-ivory">{c.caseName}</div><div className="font-mono text-gold-soft">{c.citation}</div><div className="text-dim">{c.court} · {c.date}</div>
                  <button className="mt-1 text-gold-soft hover:underline" onClick={() => { setSecs({ ...secs, analysis: `${secs.analysis ?? ""}${secs.analysis ? "\n" : ""}${c.caseName ?? ""}, ${c.citation ?? ""} (${c.court ?? ""}, ${c.date ?? ""})` }); setDirty(true); }}>Insert into Judicial analysis</button></li>))}</ul>
            )}
          </Panel>
          <Panel eyebrow="History" title="Versions">
            <ul className="space-y-1 text-xs">{d.versions.map((v: any) => <li key={v.id} className="flex justify-between gap-2"><span className="text-ivory">v{v.version}{v.note ? ` · ${v.note}` : ""}</span><span className="text-dim">{fmtDateTime(v.createdAt)}</span></li>)}</ul>
          </Panel>
          {d.draft.status === "reviewed_by_judge" && <p className="flex items-start gap-1.5 text-xs text-verdict"><BadgeCheck className="mt-0.5 h-4 w-4 shrink-0" />Marked as reviewed by you. Any further edit returns it to draft. Signing and publication happen outside NyāyaMitra.</p>}
        </div>
      </div>

      <Modal open={!!assist} onClose={() => setAssist(null)} title={`AI assistance — ${titles[assist?.section ?? ""] ?? ""}`} wide>
        {assist && (
          <div className="space-y-3 text-sm">
            {JUDGE_ONLY.has(assist.section) && <p className="rounded-lg border border-gold/30 bg-gold/5 p-2 text-xs text-gold-soft">For this section the AI only organises the issues and relevant material with placeholders. It will not suggest findings, an outcome or directions.</p>}
            <textarea className="field min-h-16" placeholder="Instructions (optional), e.g. 'keep to the bail application and the order of 20.09.2024'" value={assist.instructions} onChange={(e) => setAssist({ ...assist, instructions: e.target.value })} />
            <button className="btn btn-gold" disabled={assist.busy} onClick={async () => { setAssist({ ...assist, busy: true, out: undefined }); try { const out = await api(`/judge/drafts/${id}/assist`, { json: { section: assist.section, instructions: assist.instructions } }); setAssist((x) => x && { ...x, busy: false, out }); } catch (e) { setErr(e); setAssist((x) => x && { ...x, busy: false }); } }}>
              {assist.busy ? <Spinner /> : <Sparkles className="h-4 w-4" />} Generate suggestion</button>
            {assist.busy && <p className="text-xs text-mist">Retrieving the relevant passages and drafting with the local model…</p>}
            {assist.out && (
              <>
                <pre className="scroll-thin max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-black/30 p-3 font-serif text-[0.92rem] text-ivory">{assist.out.text}</pre>
                <p className="text-xs text-mist">Sources: {assist.out.sources.map((s: any) => `${s.title} p.${s.page_start}`).join("; ") || "none cited"}{assist.out.unverified_references ? ` · ${assist.out.unverified_references} unverified reference(s) marked` : ""}{assist.out.placeholders.length ? ` · placeholders to fill: ${assist.out.placeholders.join(", ")}` : ""}</p>
                <div className="flex justify-end gap-2">
                  <button className="btn btn-ghost" onClick={() => { setSecs({ ...secs, [assist.section]: `${secs[assist.section] ?? ""}${secs[assist.section] ? "\n\n" : ""}${assist.out.text}` }); setAiUsed(new Set([...aiUsed, assist.section])); setDirty(true); setAssist(null); }}>Append</button>
                  <button className="btn btn-gold" onClick={() => { setSecs({ ...secs, [assist.section]: assist.out.text }); setAiUsed(new Set([...aiUsed, assist.section])); setDirty(true); setAssist(null); }}>Replace section</button>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>
      <Modal open={!!cmp} onClose={() => setCmp(null)} title="Compare versions" wide>
        {cmp && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <select className="field !w-auto" value={cmp.a} onChange={(e) => setCmp({ ...cmp, a: Number(e.target.value), data: undefined })}>{d.versions.map((v: any) => <option key={v.id} value={v.version}>v{v.version}</option>)}</select>
              <span className="text-dim">→</span>
              <select className="field !w-auto" value={cmp.b} onChange={(e) => setCmp({ ...cmp, b: Number(e.target.value), data: undefined })}>{d.versions.map((v: any) => <option key={v.id} value={v.version}>v{v.version}</option>)}</select>
              <button className="btn btn-gold !px-3" onClick={async () => { const [x, y] = await Promise.all([api(`/judge/drafts/${id}/versions/${cmp.a}`), api(`/judge/drafts/${id}/versions/${cmp.b}`)]); setCmp({ ...cmp, data: [x.version, y.version] }); }}>Compare</button>
            </div>
            {cmp.data && (!diff.length ? <p className="text-sm text-mist">No differences.</p> : diff.map(({ k, rows }) => (
              <div key={k}><div className="eyebrow mb-1">{titles[k]}</div>
                <pre className="whitespace-pre-wrap rounded-lg bg-black/30 p-2 text-xs">{rows.map((r, i) => <div key={i} className={r.op === "+" ? "bg-verdict/15 text-verdict" : r.op === "-" ? "bg-alarm/15 text-alarm line-through" : "text-mist"}>{r.op === "=" ? "  " : `${r.op} `}{r.t}</div>)}</pre></div>
            )))}
          </div>
        )}
      </Modal>
    </div>
  );
}
