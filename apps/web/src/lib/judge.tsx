import { FileSearch } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "./api";
import { cx } from "./format";

/** Cases assigned to the signed-in judge (server-enforced). */
export function useJudgeCases() {
  const [cases, setCases] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api("/judge/cases").then((r) => setCases(r.cases)).catch(setError).finally(() => setLoading(false)); }, []);
  return { cases, loading, error };
}

export function JudgeCaseSelect({ cases, value, onChange, loading }: { cases: any[]; value: string; onChange: (v: string) => void; loading?: boolean }) {
  return (
    <select className="field max-w-md" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Assigned case">
      <option value="">{loading ? "Loading assigned cases…" : cases.length ? "Choose an assigned case…" : "No cases assigned to you"}</option>
      {cases.map((c) => <option key={c.id} value={c.id}>{c.caseNumber ? `${c.caseNumber} · ` : ""}{c.title}</option>)}
    </select>
  );
}

export const KIND_LABEL: Record<string, string> = {
  record_fact: "Court record", allegation: "Allegation", argument: "Argument", court_finding: "Court finding", ai_observation: "AI observation",
};
export const KIND_STYLE: Record<string, string> = {
  record_fact: "border-verdict/40 text-verdict bg-verdict/10", allegation: "border-caution/40 text-caution bg-caution/10",
  argument: "border-[#b79ad6]/40 text-[#b79ad6] bg-[#b79ad6]/10", court_finding: "border-ivory/40 text-ivory bg-white/5",
  ai_observation: "border-gold/40 text-gold bg-gold/10",
};
export const SUPPORT_STYLE: Record<string, string> = {
  verified: "text-verdict", weak: "text-caution", unsupported: "text-alarm", observation: "text-gold",
};
export const SUPPORT_LABEL: Record<string, string> = {
  verified: "matches cited source", weak: "partly matches source", unsupported: "NOT found in cited source", observation: "AI observation with source",
};

export function SourceChips({ sources }: { sources: any[] }) {
  if (!sources?.length) return <span className="text-[0.68rem] text-alarm">no source</span>;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {sources.map((s, i) => (
        <Link key={i} to={`/app/judge/document-review?doc=${s.document_id}&page=${s.page_start}`} className="chip !py-0 text-[0.66rem] hover:border-gold/40" title={`Open ${s.title} at page ${s.page_start}`}>
          <FileSearch className="h-3 w-3" /> {String(s.title ?? "document").slice(0, 32)} · p.{s.page_start}{s.page_end !== s.page_start ? `–${s.page_end}` : ""}
        </Link>
      ))}
    </span>
  );
}

/** One AI statement with its classification, grounding status and sources. */
export function AiItem({ it, children }: { it: any; children?: React.ReactNode }) {
  return (
    <li className="rounded-xl border hairline p-3">
      <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[0.68rem]">
        <span className={cx("chip !py-0", KIND_STYLE[it.kind])}>{KIND_LABEL[it.kind] ?? it.kind}</span>
        <span className={SUPPORT_STYLE[it.support]}>{SUPPORT_LABEL[it.support] ?? it.support}</span>
        {it.note && <span className="text-dim" title={it.note}>· relabelled</span>}
      </div>
      <div className={cx("text-sm", it.support === "unsupported" ? "text-mist line-through decoration-alarm/50" : "text-ivory")}>
        {it.name ? <><b>{it.name}</b>{it.role ? ` — ${it.role}` : ""}</> : it.provision ? <><b>{it.provision}</b>{it.context ? ` — ${it.context}` : ""}</> : it.text}
      </div>
      {children}
      <div className="mt-1.5"><SourceChips sources={it.sources} /></div>
    </li>
  );
}

export function JudgeHeader({ eyebrow, title, children }: { eyebrow: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <div className="eyebrow">Judge workspace · {eyebrow}</div>
        <h1 className="mt-1 font-display text-4xl sm:text-5xl">{title}</h1>
      </div>
      {children}
    </div>
  );
}

export const JudicialNotice = () => (
  <p className="text-[0.7rem] leading-relaxed text-dim">AI output here is decision support drawn only from the documents you are authorised to see. It never decides an issue,
    assesses credibility or admissibility, or indicates which party should succeed. Verify every statement against the cited page.</p>
);
