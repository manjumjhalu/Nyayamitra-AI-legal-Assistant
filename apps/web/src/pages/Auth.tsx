import { motion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { lazy, Suspense, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ErrorNote, Logo, Spinner } from "../components/ui";
import { useAuth } from "../lib/auth";
import { StaticNetworkFallback } from "../three/KnowledgeNetwork";

const KnowledgeNetwork = lazy(() => import("../three/KnowledgeNetwork"));

function Shell({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_1.1fr]">
      <div className="flex flex-col justify-center px-6 py-12 sm:px-12 lg:px-20">
        <Link to="/"><Logo /></Link>
        <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }} className="mt-14 w-full max-w-md">
          <h1 className="font-display text-5xl">{title}</h1>
          <p className="mt-2 text-mist">{sub}</p>
          <div className="mt-8">{children}</div>
        </motion.div>
      </div>
      <div className="relative hidden overflow-hidden border-l hairline lg:block">
        <Suspense fallback={<StaticNetworkFallback />}><KnowledgeNetwork /></Suspense>
        <div className="absolute inset-0 bg-gradient-to-t from-obsidian via-transparent to-obsidian/40" />
        <blockquote className="absolute bottom-14 left-14 right-14 font-display text-3xl italic leading-snug text-ivory/90">
          “Justice must not only be done, but must manifestly be seen to be done.”
          <footer className="mt-3 font-sans text-xs not-italic tracking-wide text-mist">Lord Hewart CJ, R v Sussex Justices (1924), often quoted by Indian courts</footer>
        </blockquote>
      </div>
    </div>
  );
}

export function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await login(email, password);
      nav(loc.state?.from ?? "/app", { replace: true });
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title="Welcome back" sub="Sign in to your chambers.">
      <form onSubmit={submit} className="space-y-4">
        <div><label className="label" htmlFor="email">Email</label><input id="email" className="field" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div><label className="label" htmlFor="pw">Password</label><input id="pw" className="field" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></div>
        <ErrorNote error={err} />
        <button className="btn btn-gold w-full !py-3" disabled={busy}>{busy ? <Spinner /> : <>Sign in <ArrowRight className="h-4 w-4" /></>}</button>
        <p className="text-center text-sm text-mist">New to NyāyaMitra? <Link to="/register" className="text-gold hover:underline">Create an account</Link></p>
      </form>
    </Shell>
  );
}

export function Register() {
  const { register } = useAuth();
  const nav = useNavigate();
  const [f, setF] = useState({ name: "", email: "", password: "", role: "advocate", organization: "", barCouncilId: "", court: "" });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const payload = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ""));
      const r = await register(payload);
      if (r.pending) setPending(r.message ?? "Awaiting verification.");
      else nav("/app", { replace: true });
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  if (pending)
    return (
      <Shell title="Almost there" sub={pending}>
        <p className="text-sm text-mist">An administrator will verify your judicial or research credentials. You'll be able to sign in once your account is approved.</p>
        <Link to="/login" className="btn btn-ghost mt-6">Back to sign in</Link>
      </Shell>
    );

  return (
    <Shell title="Create your chambers" sub="Advocates get immediate access. Judge and researcher accounts are verified by an administrator.">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><label className="label">Full name</label><input className="field" required value={f.name} onChange={set("name")} /></div>
          <div className="sm:col-span-2"><label className="label">Email</label><input className="field" type="email" required autoComplete="email" value={f.email} onChange={set("email")} /></div>
          <div className="sm:col-span-2"><label className="label">Password</label><input className="field" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={set("password")} placeholder="10+ characters, letters and digits" /></div>
          <div><label className="label">Role</label>
            <select className="field" value={f.role} onChange={set("role")}>
              <option value="advocate">Advocate</option><option value="judge">Judge</option><option value="researcher">Legal researcher</option>
            </select>
          </div>
          <div><label className="label">Bar Council / ID no.</label><input className="field" value={f.barCouncilId} onChange={set("barCouncilId")} /></div>
          <div><label className="label">Firm / chambers</label><input className="field" value={f.organization} onChange={set("organization")} placeholder="Optional" /></div>
          <div><label className="label">Primary court</label><input className="field" value={f.court} onChange={set("court")} placeholder="e.g. High Court of Karnataka" /></div>
        </div>
        <ErrorNote error={err} />
        <button className="btn btn-gold w-full !py-3" disabled={busy}>{busy ? <Spinner /> : <>Create account <ArrowRight className="h-4 w-4" /></>}</button>
        <p className="text-center text-sm text-mist">Already registered? <Link to="/login" className="text-gold hover:underline">Sign in</Link></p>
      </form>
    </Shell>
  );
}
