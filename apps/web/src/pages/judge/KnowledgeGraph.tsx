import { ExternalLink, Network } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Panel, Spinner } from "../../components/ui";
import type { GLink, GNode } from "../../three/Graph3D";
import { GRAPH_COLORS } from "../../three/Graph3D";
import { api } from "../../lib/api";
import { JudgeCaseSelect, JudgeHeader, useJudgeCases } from "../../lib/judge";

const Graph3D = lazy(() => import("../../three/Graph3D"));

export default function KnowledgeGraph() {
  const [params, setParams] = useSearchParams();
  const caseId = params.get("case") ?? "";
  const { cases, loading } = useJudgeCases();
  const [g, setG] = useState<{ nodes: any[]; links: any[] } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [selected, setSelected] = useState<GNode | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  useEffect(() => { setG(null); setSelected(null); if (caseId) api(`/judge/cases/${caseId}/graph`).then(setG).catch(setErr); }, [caseId]);

  const view = useMemo(() => {
    if (!g) return { nodes: [] as GNode[], links: [] as GLink[] };
    const deg = new Map<string, number>();
    g.links.forEach((l) => { deg.set(l.source, (deg.get(l.source) ?? 0) + 1); deg.set(l.target, (deg.get(l.target) ?? 0) + 1); });
    const nodes = g.nodes.filter((n) => !hidden.has(n.type)).map((n) => ({ id: n.id, type: n.type, label: n.label, weight: deg.get(n.id) ?? 1 } as GNode));
    const ids = new Set(nodes.map((n) => n.id));
    return { nodes, links: g.links.filter((l) => ids.has(l.source) && ids.has(l.target)).map((l) => ({ source: l.source, target: l.target, kind: l.kind })) };
  }, [g, hidden]);
  const types = useMemo(() => [...new Set((g?.nodes ?? []).map((n) => n.type))], [g]);
  const info = selected && g ? g.nodes.find((n) => n.id === selected.id) : null;
  const rels = selected && g ? g.links.filter((l) => l.source === selected.id || l.target === selected.id) : [];
  const label = (id: string) => g?.nodes.find((n) => n.id === id)?.label ?? id;

  return (
    <div className="space-y-6">
      <JudgeHeader eyebrow="Connections" title="Legal knowledge graph">
        <JudgeCaseSelect cases={cases} loading={loading} value={caseId} onChange={(v) => setParams(v ? { case: v } : {})} />
      </JudgeHeader>
      <p className="text-xs text-dim">Built only from recorded relationships: case records and membership, judge assignments, legal NER on the authorised documents, citations (with their verification status), evidence links, connected proceedings by FIR number, and legal issues from your own latest AI brief (marked as AI-identified).</p>
      <ErrorNote error={err} />
      {!caseId ? <Panel><Empty icon={<Network className="h-6 w-6" />} title="Choose an assigned case" /></Panel> : !g ? <Spinner /> : (
        <>
          <div className="flex flex-wrap gap-2">{types.map((t) => (
            <button key={t} onClick={() => { const n = new Set(hidden); if (n.has(t)) n.delete(t); else n.add(t); setHidden(n); }} className={`chip capitalize ${hidden.has(t) ? "opacity-40" : ""}`} aria-pressed={!hidden.has(t)}>
              <span className="h-2 w-2 rounded-full" style={{ background: (GRAPH_COLORS as any)[t] }} /> {t} · {g.nodes.filter((n) => n.type === t).length}</button>))}</div>
          <div className="grid gap-6 xl:grid-cols-[1.7fr_1fr]">
            <Panel bodyClass="p-0">{view.nodes.length > 1 ? <Suspense fallback={<div className="h-[560px]" />}><Graph3D nodes={view.nodes} links={view.links} height={560} onSelect={setSelected} selected={selected} /></Suspense> : <div className="p-5 text-sm text-mist">Not enough recorded relationships yet.</div>}</Panel>
            <Panel eyebrow={info?.type ?? "Select a node"} title={info?.label ?? "Details"}>
              {!info ? <p className="text-sm text-mist">Click a node to see its relationships and open the underlying source.</p> : (
                <div className="space-y-3 text-sm">
                  {info.documentId && <Link className="text-gold-soft hover:underline" to={`/app/judge/document-review?doc=${info.documentId}`}>Open document</Link>}
                  {info.caseId && <Link className="text-gold-soft hover:underline" to={`/app/judge/assigned-cases?case=${info.caseId}`}>Open case</Link>}
                  {info.evidenceId && !info.locked && <Link className="text-gold-soft hover:underline" to={`/app/judge/evidence-review?id=${info.evidenceId}`}>Open evidence</Link>}
                  {info.locked && <p className="text-xs text-dim">Restricted evidence beyond your authorisation.</p>}
                  {info.url && <a className="text-gold-soft hover:underline" href={info.url} target="_blank" rel="noreferrer">Original judgment <ExternalLink className="inline h-3 w-3" /></a>}
                  {info.status && <p className="text-xs text-mist">Citation verification: {String(info.status).replace(/_/g, " ")}</p>}
                  {info.aiGenerated && <p className="text-xs text-gold">AI-identified issue from your case brief</p>}
                  <ul className="scroll-thin max-h-80 space-y-1.5 overflow-auto">{rels.map((l, i) => (
                    <li key={i} className="rounded-lg border hairline p-2 text-xs"><span className="text-ivory">{label(l.source)}</span> <b className="text-gold">{l.kind}</b> <span className="text-ivory">{label(l.target)}</span><div className="text-dim">basis: {l.basis}</div></li>))}</ul>
                </div>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
