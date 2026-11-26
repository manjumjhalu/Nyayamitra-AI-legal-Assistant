import { AnimatePresence, motion } from "framer-motion";
import { Database, EyeOff, Languages, MessageSquareHeart, Share2, Brain, CalendarDays, FileText, Gavel, KeyRound, LayoutDashboard, NotebookPen, Scale, UsersRound, BadgeCheck, CalendarClock, Fingerprint, GitCompare, Activity, ArrowRightLeft, BarChart3, BookOpenText, Briefcase, Globe, Lightbulb, Network, Search, FileStack, Gauge, LogOut, Menu, MessagesSquare, Settings2, ShieldCheck, Sparkles, UserRound, X } from "lucide-react";
import { Suspense, useState } from "react";
import ErrorBoundary from "./ErrorBoundary";
import FeedbackWidget from "./FeedbackWidget";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { cx } from "../lib/format";
import { usePrefs } from "../lib/prefs";
import { Logo, Spinner } from "./ui";

type NavItem = { to: string; label: string; icon: typeof Gauge; end?: boolean; adminOnly?: boolean; roles?: string[]; children?: { to: string; label: string; icon: typeof Gauge }[] };
const NAV: NavItem[] = [
  { to: "/app", label: "Dashboard", icon: Gauge, end: true },
  { to: "/app/cases", label: "Cases", icon: Briefcase },
  { to: "/app/documents", label: "Document Intelligence", icon: FileStack },
  { to: "/app/workspace", label: "AI Workspace", icon: MessagesSquare },
  { to: "/app/research", label: "Legal Research", icon: BookOpenText, children: [
    { to: "/app/research/search", label: "Search", icon: Search },
    { to: "/app/research/ikanoon", label: "Indian Kanoon", icon: Globe },
    { to: "/app/research/multilingual", label: "Multilingual (ಕನ್ನಡ / हिन्दी)", icon: Languages },
    { to: "/app/research/citation-graph", label: "Citation graph", icon: Network },
    { to: "/app/research/recommend", label: "Section recommender", icon: Lightbulb },
    { to: "/app/research/bridge", label: "BNS ⇄ IPC bridge", icon: ArrowRightLeft },
    { to: "/app/research/graph", label: "Knowledge graph", icon: Network },
    { to: "/app/research/analytics", label: "Outcome analytics", icon: BarChart3 },
  ] },
  { to: "/app/drafting", label: "Drafting", icon: Sparkles },
  { to: "/app/case-timeline", label: "Case Timeline", icon: CalendarClock },
  { to: "/app/document-comparison", label: "Document Comparison", icon: GitCompare },
  { to: "/app/citation-verification", label: "Citation Verification", icon: BadgeCheck },
  { to: "/app/evidence-management", label: "Evidence Management", icon: Fingerprint },
  { to: "/app/advocate/knowledge-exchange", label: "Knowledge exchange", icon: Share2, roles: ["advocate", "researcher", "admin"] },
  { to: "/app/advocate/document-anonymization", label: "Document anonymisation", icon: EyeOff, roles: ["advocate", "admin"] },
  { to: "/app/advocate/conflict-check", label: "Conflict check", icon: Scale, roles: ["advocate"] },
  { to: "/app/restricted-access", label: "Restricted access", icon: KeyRound, roles: ["advocate", "admin"] },
  { to: "/app/corpus", label: "Judgment corpus", icon: Database, adminOnly: true },
  { to: "/app/conflict-reviews", label: "Conflict reviews", icon: Scale, adminOnly: true },
  { to: "/app/feedback", label: "User feedback", icon: MessageSquareHeart, adminOnly: true },
  { to: "/app/judge-assignments", label: "Judge assignments", icon: UsersRound, adminOnly: true },
  { to: "/app/status", label: "AI Model Status", icon: Activity, adminOnly: true },
];
/** Judges get a dedicated workspace; access is limited to their assigned cases by the API. */
const JUDGE_NAV: NavItem[] = [
  { to: "/app/judge/dashboard", label: "Judicial dashboard", icon: LayoutDashboard },
  { to: "/app/judge/assigned-cases", label: "Assigned cases", icon: Briefcase },
  { to: "/app/judge/case-intelligence", label: "Case intelligence", icon: Brain },
  { to: "/app/judge/document-review", label: "Document review", icon: FileText },
  { to: "/app/judge/evidence-review", label: "Evidence review", icon: Fingerprint },
  { to: "/app/judge/legal-research", label: "Legal research", icon: BookOpenText },
  { to: "/app/judge/citation-verification", label: "Citation verification", icon: BadgeCheck },
  { to: "/app/judge/argument-analysis", label: "Argument analysis", icon: Scale },
  { to: "/app/judge/hearings", label: "Hearings", icon: CalendarDays },
  { to: "/app/judge/drafting", label: "Orders & judgments", icon: Gavel },
  { to: "/app/judge/knowledge-graph", label: "Knowledge graph", icon: Network },
  { to: "/app/judge/research-notes", label: "Research notes", icon: NotebookPen },
];

export default function AppShell() {
  const { user, logout } = useAuth();
  const { reducedMotion, setReducedMotion, lowPower3d, setLowPower3d, webgl } = usePrefs();
  const [open, setOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const loc = useLocation();

  const nav = (
    <nav className="scroll-thin -mr-2 flex flex-1 flex-col gap-1 overflow-y-auto pr-2">
      {user?.role === "judge" && <div className="eyebrow mb-1 px-3">Judge workspace</div>}
      {(user?.role === "judge" ? JUDGE_NAV : NAV).filter((n) => (!n.adminOnly || user?.role === "admin") && (!n.roles || n.roles.includes(user?.role ?? ""))).map(({ to, label, icon: Icon, end, children }) => children ? (
        <div key={to}>
          <div className={cx("flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm", loc.pathname.startsWith(to) ? "text-gold-soft" : "text-mist")}>
            <Icon className="h-[18px] w-[18px]" strokeWidth={1.6} />
            {label}
          </div>
          <div className="ml-[21px] flex flex-col gap-0.5 border-l hairline pl-2">
            {children.map((c) => (
              <NavLink key={c.to} to={c.to} onClick={() => setOpen(false)}
                className={({ isActive }) => cx("relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[0.82rem] transition-colors",
                  isActive ? "bg-gold/[0.08] text-gold-soft" : "text-mist hover:bg-white/[0.03] hover:text-ivory")}>
                {({ isActive }) => (
                  <>
                    {isActive && <motion.span layoutId="nav-active" className="absolute -left-[9px] top-1.5 bottom-1.5 w-[2px] rounded-full bg-gold" />}
                    <c.icon className="h-4 w-4" strokeWidth={1.6} />
                    {c.label}
                  </>
                )}
              </NavLink>
            ))}
          </div>
        </div>
      ) : (
        <NavLink key={to} to={to} end={end} onClick={() => setOpen(false)}
          className={({ isActive }) => cx("group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors",
            isActive ? "bg-gold/[0.08] text-gold-soft" : "text-mist hover:bg-white/[0.03] hover:text-ivory")}>
          {({ isActive }) => (
            <>
              {isActive && <motion.span layoutId="nav-active" className="absolute left-0 top-2 bottom-2 w-[2px] rounded-full bg-gold" />}
              <Icon className="h-[18px] w-[18px]" strokeWidth={1.6} />
              {label}
            </>
          )}
        </NavLink>
      ))}
      {user?.role === "admin" && (
        <NavLink to="/app/admin" onClick={() => setOpen(false)}
          className={({ isActive }) => cx("mt-2 flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm", isActive ? "bg-gold/[0.08] text-gold-soft" : "text-mist hover:text-ivory")}>
          <ShieldCheck className="h-[18px] w-[18px]" strokeWidth={1.6} /> Administration
        </NavLink>
      )}
    </nav>
  );

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col gap-6 border-r hairline bg-graphite/60 px-4 py-6 backdrop-blur-xl lg:flex">
        <Logo className="px-2" />
        {nav}
        <UserCard onPrefs={() => setPrefsOpen(true)} onLogout={logout} />
      </aside>

      <AnimatePresence>
        {open && (
          <motion.div className="fixed inset-0 z-40 bg-black/60 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setOpen(false)}>
            <motion.aside initial={{ x: -280 }} animate={{ x: 0 }} exit={{ x: -280 }} transition={{ type: "spring", damping: 30, stiffness: 300 }}
              className="flex h-full w-72 flex-col gap-6 bg-graphite px-4 py-6" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between"><Logo /><button onClick={() => setOpen(false)} aria-label="Close menu"><X className="h-5 w-5 text-mist" /></button></div>
              {nav}
              <UserCard onPrefs={() => setPrefsOpen(true)} onLogout={logout} />
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b hairline bg-obsidian/70 px-4 py-3 backdrop-blur-xl lg:hidden">
          <button onClick={() => setOpen(true)} aria-label="Open menu"><Menu className="h-5 w-5" /></button>
          <Logo />
          <span className="w-5" />
        </header>
        <main className="mx-auto w-full max-w-[1500px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <AnimatePresence mode="wait">
            <motion.div key={loc.pathname.split("/").slice(0, 3).join("/")} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.25 }}>
              <ErrorBoundary resetKey={loc.pathname}><Suspense fallback={<div className="grid min-h-[40vh] place-items-center"><Spinner className="h-6 w-6" /></div>}><Outlet /></Suspense></ErrorBoundary>
              <FeedbackWidget />
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      <AnimatePresence>
        {prefsOpen && (
          <motion.div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setPrefsOpen(false)}>
            <motion.div className="glass w-full max-w-sm rounded-2xl p-6" initial={{ scale: 0.96 }} animate={{ scale: 1 }} onClick={(e) => e.stopPropagation()}>
              <h3 className="font-display text-2xl">Display preferences</h3>
              <p className="mt-1 text-sm text-mist">Tune motion and 3D rendering for your device.</p>
              <Toggle label="Reduce motion" hint="Stops ambient animation and transitions." value={reducedMotion} onChange={setReducedMotion} />
              <Toggle label="Low-power mode" hint={webgl ? "Replaces 3D scenes with lightweight 2D views." : "WebGL is unavailable, so 2D views are always used."} value={lowPower3d || !webgl} onChange={setLowPower3d} disabled={!webgl} />
              <button className="btn btn-gold mt-6 w-full" onClick={() => setPrefsOpen(false)}>Done</button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function Toggle({ label, hint, value, onChange, disabled }: { label: string; hint: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cx("mt-5 flex cursor-pointer items-start justify-between gap-4", disabled && "opacity-50")}>
      <span><span className="block text-sm font-semibold">{label}</span><span className="text-xs text-mist">{hint}</span></span>
      <button type="button" role="switch" aria-checked={value} disabled={disabled} onClick={() => onChange(!value)}
        className={cx("relative mt-1 h-6 w-11 shrink-0 rounded-full border transition-colors", value ? "border-gold/60 bg-gold/30" : "border-white/15 bg-white/5")}>
        <span className={cx("absolute top-0.5 h-4.5 w-4.5 rounded-full transition-all", value ? "left-[22px] bg-gold" : "left-0.5 bg-mist")} style={{ height: 18, width: 18 }} />
      </button>
    </label>
  );
}

function UserCard({ onPrefs, onLogout }: { onPrefs: () => void; onLogout: () => void }) {
  const { user } = useAuth();
  return (
    <div className="rounded-xl border hairline bg-white/[0.02] p-3">
      <NavLink to="/app/profile" className="flex items-center gap-3">
        <div className="grid h-9 w-9 place-items-center rounded-full border border-gold/30 bg-gold/10 font-display text-lg text-gold">{user?.name?.[0] ?? <UserRound className="h-4 w-4" />}</div>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">{user?.name}</div>
          <div className="eyebrow !text-[0.58rem]">{user?.role}</div>
        </div>
      </NavLink>
      <div className="mt-3 flex gap-2">
        <button onClick={onPrefs} className="btn btn-ghost flex-1 !px-2 !py-1.5 text-xs"><Settings2 className="h-3.5 w-3.5" /> Display</button>
        <button onClick={onLogout} className="btn btn-ghost flex-1 !px-2 !py-1.5 text-xs"><LogOut className="h-3.5 w-3.5" /> Sign out</button>
      </div>
    </div>
  );
}
