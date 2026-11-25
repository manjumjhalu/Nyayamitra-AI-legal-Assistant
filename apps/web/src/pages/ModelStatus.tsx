import { Activity, AlertTriangle, CheckCircle2, Cpu, HelpCircle, Loader2, RefreshCw, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { ErrorNote, Panel, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { cx, fmtDateTime } from "../lib/format";

const STATUS: Record<string, { label: string; cls: string; Icon: any }> = {
  connected: { label: "Connected", cls: "text-verdict border-verdict/40 bg-verdict/10", Icon: CheckCircle2 },
  warming: { label: "Warming up", cls: "text-gold border-gold/40 bg-gold/10", Icon: Loader2 },
  untested: { label: "Not yet tested", cls: "text-mist border-white/15", Icon: HelpCircle },
  error: { label: "Failing", cls: "text-alarm border-alarm/40 bg-alarm/10", Icon: AlertTriangle },
  disconnected: { label: "Disconnected", cls: "text-alarm border-alarm/40 bg-alarm/10", Icon: XCircle },
};

function ago(d?: string) {
  if (!d) return "never";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return fmtDateTime(d);
}

export default function ModelStatus() {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [running, setRunning] = useState<string | null>(null);
  const load = () => api("/system/status").then(setData).catch(setErr);
  useEffect(() => { load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, []);

  async function diagnose(only?: string) {
    setRunning(only ?? "all"); setErr(null);
    try { setData(await api("/system/diagnose", { json: only ? { only } : {} })); }
    catch (e) { setErr(e); } finally { setRunning(null); }
  }

  const comps = data?.components ?? [];
  const healthy = comps.filter((c: any) => c.status === "connected").length;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">System</div>
          <h1 className="mt-1 font-display text-4xl">AI Model Status</h1>
          <p className="mt-1 max-w-2xl text-sm text-mist">Every model is marked connected only after a real inference request succeeds: the LLM must answer, embeddings must be 768-d and semantically sane, NER must return legal entities, OCR must read a rendered sample.</p>
        </div>
        <button className="btn btn-gold" disabled={!!running} onClick={() => diagnose()}>
          {running === "all" ? <><Spinner /> Running all probes…</> : <><RefreshCw className="h-4 w-4" /> Run all diagnostics</>}
        </button>
      </div>
      <ErrorNote error={err} />
      {!data ? <Spinner className="h-6 w-6" /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Panel><div className="flex items-center gap-3"><Activity className="h-5 w-5 text-gold" /><div><div className="font-display text-3xl">{healthy}/{comps.length}</div><div className="text-xs text-dim">components verified healthy</div></div></div></Panel>
            <Panel><div className="flex items-center gap-3"><Cpu className="h-5 w-5 text-gold" /><div>
              <div className="text-sm">{data.gpu?.name ?? "No GPU reported"}</div>
              <div className="text-xs text-dim">{data.gpu?.vram_total_mb ? `VRAM ${data.gpu.vram_used_mb} / ${data.gpu.vram_total_mb} MB · utilisation ${data.gpu.util_pct}%` : "—"}</div></div></div></Panel>
            <Panel><div className="text-xs text-dim">Status refreshed {ago(data.checkedAt)} (auto every 10 s). Model probes run on API start and when you click a test button.</div></Panel>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {comps.map((c: any) => {
              const st = STATUS[c.status] ?? STATUS.untested;
              return (
                <section key={c.key} className="glass rounded-2xl p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="font-display text-xl">{c.label}</h3>
                      <div className="mt-0.5 truncate font-mono text-xs text-mist" title={c.model}>{c.model ?? "—"}</div>
                    </div>
                    <span className={cx("chip shrink-0", st.cls)}><st.Icon className={cx("h-3.5 w-3.5", c.status === "warming" && "animate-spin")} />{st.label}</span>
                  </div>
                  <dl className="mt-4 grid grid-cols-3 gap-3 text-xs">
                    <div><dt className="text-dim">Latency</dt><dd className="mt-0.5 font-mono">{c.latencyMs != null ? `${c.latencyMs} ms` : "—"}</dd></div>
                    <div><dt className="text-dim">Last success</dt><dd className="mt-0.5">{ago(c.lastSuccessAt)}</dd></div>
                    <div><dt className="text-dim">Device</dt><dd className="mt-0.5 truncate" title={c.device}>{c.device ?? "—"}</dd></div>
                  </dl>
                  {c.detail && <p className="mt-3 text-xs leading-relaxed text-ivory/80">{c.detail}</p>}
                  {c.error && c.status !== "connected" && <p className="mt-2 flex items-start gap-1.5 text-xs text-alarm"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{c.error}</p>}
                  {c.probe && (
                    <div className="mt-3 flex items-center justify-between border-t hairline pt-3 text-[0.7rem] text-dim">
                      <span>Last probe {ago(c.checkedAt)}</span>
                      <button className="btn btn-ghost !px-2.5 !py-1 text-xs" disabled={!!running} onClick={() => diagnose(c.key)}>
                        {running === c.key ? <Spinner className="h-3 w-3" /> : <RefreshCw className="h-3 w-3" />} Test now
                      </button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
