import { motion, useScroll, useTransform } from "framer-motion";
import { ArrowRight, BookOpenText, Cpu, FileSearch, Fingerprint, Gavel, Languages, Network, ScanText, ShieldCheck, Sparkles, Waypoints } from "lucide-react";
import { lazy, Suspense, useRef } from "react";
import { Link } from "react-router-dom";
import { Logo } from "../components/ui";
import { useAuth } from "../lib/auth";
import { StaticNetworkFallback } from "../three/KnowledgeNetwork";

const KnowledgeNetwork = lazy(() => import("../three/KnowledgeNetwork"));

const PIPELINE = [
  { icon: ScanText, title: "Extract & OCR", body: "PyMuPDF text layers, with Tesseract OCR (English + Kannada) for scanned FIRs and photocopied orders. Page numbers are kept throughout." },
  { icon: Fingerprint, title: "Mask PII", body: "Aadhaar (checksum-verified), PAN, phone, bank and vehicle numbers are masked before anything is indexed or sent to the model." },
  { icon: Network, title: "Legal NER", body: "OpenNyAI's Indian legal NER finds courts, judges, parties, witnesses, statutes, provisions and precedents." },
  { icon: Waypoints, title: "Embed & index", body: "InLegal-SBERT turns section- and paragraph-aware chunks into embeddings stored in ChromaDB. Public and private documents live in isolated collections." },
  { icon: FileSearch, title: "Hybrid retrieval", body: "Dense and BM25 search fused by reciprocal rank, then a cross-encoder reranks the passages. Scope filters are enforced on the server." },
  { icon: Cpu, title: "Grounded generation", body: "Llama 3.1 runs locally and answers only from the retrieved passages. Every claim is cited [S#] and checked for unsupported sections." },
];

const FEATURES = [
  { icon: Gavel, title: "Judgment & FIR analysis", body: "Structured breakdowns of FIRs, charge sheets and judgments. Every point links to the page it came from." },
  { icon: BookOpenText, title: "Precedent research", body: "Semantic search across approved judgments, similar-case retrieval and a 3D citation knowledge graph." },
  { icon: Sparkles, title: "BNS ⇄ IPC bridge", body: "Look up corresponding provisions across IPC/BNS, CrPC/BNSS and IEA/BSA. Administrators verify every mapping." },
  { icon: Languages, title: "Kannada & English", body: "Script-aware language detection and Kannada OCR for documents from Karnataka courts and police stations." },
  { icon: ShieldCheck, title: "Built for confidentiality", body: "Encrypted originals, organisation isolation, role-based access and a full audit trail. Runs entirely on your own machine." },
];

export default function Landing() {
  const { user } = useAuth();
  const heroRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: heroRef, offset: ["start start", "end start"] });
  const y = useTransform(scrollYProgress, [0, 1], [0, 160]);
  const fade = useTransform(scrollYProgress, [0, 0.8], [1, 0]);

  return (
    <div className="relative overflow-x-hidden">
      <header className="fixed inset-x-0 top-0 z-40 border-b border-white/[0.04] bg-obsidian/55 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3.5 sm:px-6">
          <Logo />
          <nav className="hidden items-center gap-8 text-sm text-mist md:flex">
            <a href="#pipeline" className="hover:text-ivory">Intelligence pipeline</a>
            <a href="#features" className="hover:text-ivory">Capabilities</a>
            <a href="#trust" className="hover:text-ivory">Reliability</a>
          </nav>
          <div className="flex items-center gap-2">
            {user ? (
              <Link to="/app" className="btn btn-gold">Open workspace <ArrowRight className="h-4 w-4" /></Link>
            ) : (
              <>
                <Link to="/login" className="btn btn-ghost hidden sm:inline-flex">Sign in</Link>
                <Link to="/register" className="btn btn-gold">Request access</Link>
              </>
            )}
          </div>
        </div>
      </header>

      {/* HERO */}
      <section ref={heroRef} className="relative min-h-[100svh] pt-24">
        <motion.div style={{ y }} className="absolute inset-0 -z-0">
          <div className="absolute inset-0 lg:left-[30%]">
            <Suspense fallback={<StaticNetworkFallback />}>
              <KnowledgeNetwork />
            </Suspense>
          </div>
          <div className="absolute inset-0 bg-gradient-to-r from-obsidian via-obsidian/70 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-obsidian to-transparent" />
        </motion.div>

        <motion.div style={{ opacity: fade }} className="relative z-10 mx-auto flex min-h-[calc(100svh-6rem)] max-w-7xl flex-col justify-center px-4 sm:px-6">
          <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, ease: [0.2, 0.7, 0.2, 1] }} className="max-w-2xl">
            <div className="eyebrow mb-6 flex items-center gap-3"><span className="h-px w-10 bg-gold/60" /> For advocates, judges & legal researchers</div>
            <h1 className="font-display text-[clamp(2.8rem,7vw,5.6rem)] font-medium leading-[0.95] tracking-tight">
              Intelligent legal research.
              <span className="mt-2 block italic text-gold-soft">Evidence you can cite.</span>
            </h1>
            <p className="mt-7 max-w-xl text-base leading-relaxed text-mist sm:text-lg">
              NyāyaMitra reads Indian judgments, FIRs and charge sheets the way a meticulous junior would. It extracts provisions,
              parties and precedents, then answers your questions <em className="text-ivory not-italic">only</em> from the passages it retrieves, with page-level citations.
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <Link to={user ? "/app" : "/register"} className="btn btn-gold !px-6 !py-3 text-[0.95rem]">Begin a case <ArrowRight className="h-4 w-4" /></Link>
              <a href="#pipeline" className="btn btn-ghost !px-6 !py-3 text-[0.95rem]">See how it reasons</a>
            </div>
            <dl className="mt-14 grid max-w-lg grid-cols-3 gap-6 border-t hairline pt-6">
              {[["100%", "local inference"], ["[S#]", "cited claims"], ["0", "invented citations tolerated"]].map(([v, l]) => (
                <div key={l}><dt className="font-display text-3xl text-gold-soft">{v}</dt><dd className="mt-1 text-xs text-mist">{l}</dd></div>
              ))}
            </dl>
          </motion.div>
        </motion.div>
      </section>

      {/* PIPELINE */}
      <section id="pipeline" className="relative mx-auto max-w-7xl px-4 py-28 sm:px-6">
        <SectionHead eyebrow="The intelligence pipeline" title="From a scanned FIR to a cited answer" lede="Every upload goes through the same auditable chain. Each stage is logged, timed and shown to you in real time." />
        <div className="relative mt-16">
          <div className="absolute left-[19px] top-0 bottom-0 w-px bg-gradient-to-b from-gold/60 via-gold/20 to-transparent md:left-1/2" />
          {PIPELINE.map((s, i) => (
            <motion.div key={s.title} initial={{ opacity: 0, y: 30 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-80px" }} transition={{ duration: 0.6, delay: 0.05 }}
              className={`relative mb-10 flex gap-6 md:w-1/2 ${i % 2 ? "md:ml-auto md:pl-12" : "md:pr-12 md:flex-row-reverse md:text-right"}`}>
              <div className={`absolute top-1 grid h-10 w-10 place-items-center rounded-full border border-gold/40 bg-obsidian text-gold shadow-[0_0_30px_-5px_rgba(212,183,124,.5)] md:top-2 ${i % 2 ? "md:-left-5" : "md:-right-5"}`}>
                <s.icon className="h-4 w-4" />
              </div>
              <div className="ml-16 md:ml-0">
                <div className="eyebrow !text-dim">Stage {String(i + 1).padStart(2, "0")}</div>
                <h3 className="mt-1 font-display text-3xl">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-mist">{s.body}</p>
              </div>
            </motion.div>
          ))}
        </div>
      </section>

      {/* FEATURES */}
      <section id="features" className="relative mx-auto max-w-7xl px-4 py-24 sm:px-6">
        <SectionHead eyebrow="Capabilities" title="A complete research chamber" lede="One workspace for your cases, your evidence and the law. No prepared demo answers: every result comes from the documents you load." />
        <div className="mt-14 grid gap-px overflow-hidden rounded-3xl border hairline bg-white/[0.05] md:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f, i) => (
            <motion.div key={f.title} initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} transition={{ delay: i * 0.06 }}
              className={`group relative bg-graphite p-8 transition-colors hover:bg-slate ${i === 0 ? "lg:row-span-2 lg:flex lg:flex-col lg:justify-end" : ""}`}>
              <div className="absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-gold/0 to-transparent transition-all group-hover:via-gold/60" />
              <f.icon className="h-6 w-6 text-gold" strokeWidth={1.5} />
              <h3 className={`mt-5 font-display ${i === 0 ? "text-4xl" : "text-2xl"}`}>{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-mist">{f.body}</p>
            </motion.div>
          ))}
        </div>
      </section>

      {/* TRUST */}
      <section id="trust" className="mx-auto max-w-7xl px-4 py-24 sm:px-6">
        <div className="glass relative overflow-hidden rounded-3xl p-8 sm:p-14">
          <div className="pointer-events-none absolute -right-20 -top-20 h-80 w-80 rounded-full bg-gold/10 blur-3xl" />
          <div className="grid gap-10 lg:grid-cols-[1.1fr_1fr]">
            <div>
              <div className="eyebrow">Legal reliability</div>
              <h2 className="mt-3 font-display text-4xl sm:text-5xl">If it isn't in the record, NyāyaMitra won't say it.</h2>
              <p className="mt-5 text-mist">
                Every answer is checked after it's generated: citation IDs are validated, any section or reporter citation that isn't in
                the retrieved passages is flagged, and a groundedness score shows how much of the answer is supported. When the evidence
                isn't there, the assistant says so.
              </p>
            </div>
            <div className="space-y-3 font-mono text-[0.78rem]">
              <div className="rounded-xl border hairline bg-obsidian/70 p-4">
                <div className="text-dim">Q · Was the quashing petition under Section 482 allowed?</div>
                <div className="mt-2 text-ivory">The petition was dismissed. The Court held that disputed questions of fact cannot be decided under Section 482 Cr.P.C. <span className="text-gold">[S2]</span><span className="text-gold">[S3]</span></div>
              </div>
              <div className="flex flex-wrap gap-2">
                <span className="chip chip-gold">groundedness 1.00</span><span className="chip">2 sources · pp. 2–3</span><span className="chip">0 unsupported sections</span>
              </div>
              <p className="pt-2 font-sans text-xs text-dim">Illustration of the answer format. Real answers come from your own documents.</p>
            </div>
          </div>
        </div>
      </section>

      <footer className="border-t hairline">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 py-10 text-xs text-dim sm:flex-row sm:px-6">
          <Logo />
          <p className="max-w-xl text-center sm:text-right">Decision-support software. Output is not legal advice or a judicial decision. Public documents are used under their respective terms.</p>
        </div>
      </footer>
    </div>
  );
}

function SectionHead({ eyebrow, title, lede }: { eyebrow: string; title: string; lede: string }) {
  return (
    <motion.div initial={{ opacity: 0, y: 20 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.7 }} className="max-w-2xl">
      <div className="eyebrow">{eyebrow}</div>
      <h2 className="mt-3 font-display text-4xl leading-tight sm:text-5xl">{title}</h2>
      <p className="mt-4 text-mist">{lede}</p>
    </motion.div>
  );
}
