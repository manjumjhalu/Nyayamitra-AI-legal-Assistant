import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Loader2, X } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../lib/format";

export function Logo({ className = "" }: { className?: string }) {
  return (
    <div className={cx("flex items-center gap-2.5", className)}>
      <svg viewBox="0 0 64 64" className="h-8 w-8" aria-hidden>
        <rect width="64" height="64" rx="14" fill="#141518" stroke="rgba(212,183,124,.35)" />
        <path d="M32 12v40M18 22h28M18 22l-7 14a7 7 0 0 0 14 0zM46 22l-7 14a7 7 0 0 0 14 0zM24 52h16" fill="none" stroke="#d4b77c" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="leading-none">
        <div className="font-display text-[1.35rem] font-semibold tracking-wide text-ivory">NyāyaMitra</div>
        <div className="whitespace-nowrap font-mono text-[0.55rem] tracking-[0.3em] text-gold">LEGAL INTELLIGENCE 2.0</div>
      </div>
    </div>
  );
}

export function Panel({ title, eyebrow, actions, children, className = "", bodyClass = "p-5" }: { title?: ReactNode; eyebrow?: string; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={cx("glass rounded-2xl", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b hairline px-5 py-3.5">
          <div>
            {eyebrow && <div className="eyebrow mb-0.5">{eyebrow}</div>}
            {title && <h3 className="font-display text-xl text-ivory">{title}</h3>}
          </div>
          {actions}
        </header>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, icon }: { label: string; value: ReactNode; hint?: string; icon?: ReactNode }) {
  return (
    <div className="glass group relative overflow-hidden rounded-2xl p-5">
      <div className="pointer-events-none absolute -right-8 -top-8 h-28 w-28 rounded-full bg-gold/10 blur-2xl transition-opacity group-hover:opacity-100" />
      <div className="flex items-center justify-between">
        <span className="eyebrow !text-mist">{label}</span>
        <span className="text-gold/80">{icon}</span>
      </div>
      <div className="mt-3 font-display text-4xl text-ivory">{value}</div>
      {hint && <div className="mt-1 text-xs text-dim">{hint}</div>}
    </div>
  );
}

export function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return <Loader2 className={cx("animate-spin text-gold", className)} />;
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <div className="text-gold/70">{icon}</div>
      <div className="font-display text-xl">{title}</div>
      {children && <div className="max-w-sm text-sm text-mist">{children}</div>}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  const details = (error as { details?: unknown })?.details;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-alarm/30 bg-alarm/10 px-3 py-2 text-sm text-alarm">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        {msg}
        {Array.isArray(details) && (
          <ul className="mt-1 text-xs opacity-90">
            {details.map((d: any, i) => <li key={i}>{d.path ? `${d.path}: ` : ""}{d.message ?? JSON.stringify(d)}</li>)}
          </ul>
        )}
      </div>
    </div>
  );
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={onClose}>
          <motion.div role="dialog" aria-modal aria-label={title} onMouseDown={(e) => e.stopPropagation()}
            className={cx("glass scroll-thin max-h-[90vh] w-full overflow-auto rounded-2xl", wide ? "max-w-3xl" : "max-w-lg")}
            initial={{ y: 24, opacity: 0, scale: 0.98 }} animate={{ y: 0, opacity: 1, scale: 1 }} exit={{ y: 12, opacity: 0 }} transition={{ type: "spring", damping: 26, stiffness: 300 }}>
            <div className="flex items-center justify-between border-b hairline px-5 py-3.5">
              <h3 className="font-display text-2xl">{title}</h3>
              <button onClick={onClose} className="rounded-lg p-1.5 text-mist hover:bg-white/5 hover:text-ivory" aria-label="Close"><X className="h-4 w-4" /></button>
            </div>
            <div className="p-5">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function StatusPill({ status }: { status: string }) {
  const map: Record<string, string> = {
    processed: "border-verdict/40 text-verdict bg-verdict/10",
    processing: "border-gold/40 text-gold bg-gold/10",
    queued: "border-white/15 text-mist",
    uploaded: "border-white/15 text-mist",
    failed: "border-alarm/40 text-alarm bg-alarm/10",
    pending: "border-caution/40 text-caution bg-caution/10",
    approved: "border-verdict/40 text-verdict bg-verdict/10",
    rejected: "border-alarm/40 text-alarm bg-alarm/10",
    active: "border-verdict/40 text-verdict bg-verdict/10",
    disabled: "border-alarm/40 text-alarm bg-alarm/10",
  };
  return <span className={cx("chip capitalize", map[status] ?? "")}>{status === "processing" && <Spinner className="h-3 w-3" />}{status.replace(/_/g, " ")}</span>;
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="flex gap-1 overflow-x-auto border-b hairline">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)}
          className={cx("relative whitespace-nowrap px-3.5 py-2.5 text-sm transition-colors", value === t.id ? "text-gold-soft" : "text-mist hover:text-ivory")}>
          {t.label}{t.count !== undefined && <span className="ml-1.5 text-xs text-dim">{t.count}</span>}
          {value === t.id && <motion.span layoutId="tab-underline" className="absolute inset-x-2 -bottom-px h-px bg-gold" />}
        </button>
      ))}
    </div>
  );
}

export function Disclaimer({ className = "" }: { className?: string }) {
  return (
    <p className={cx("text-[0.7rem] leading-relaxed text-dim", className)}>
      NyāyaMitra is a decision-support tool. AI output is not legal advice or a judicial determination. Verify every
      statement against the cited source pages.
    </p>
  );
}
