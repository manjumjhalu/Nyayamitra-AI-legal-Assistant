import { AlertTriangle, BookOpenText, FileText, Globe2, MessageSquarePlus, Send, ShieldCheck, Square, ThumbsDown, ThumbsUp, Trash2 } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import PdfViewer from "../components/PdfViewer";
import { Disclaimer, Empty, ErrorNote, Modal, Spinner } from "../components/ui";
import { api, streamSSE } from "../lib/api";
import { DOC_TYPE_LABEL, cx, fmtDateTime, pages } from "../lib/format";

interface Source { ref: string; doc_id: string; title: string; repo: string; page_start: number; page_end: number; section?: string; text: string; doc_type?: string; scores?: any; source?: string; source_url?: string; decision_date?: string; case_number?: string; court?: string; year?: number; para_start?: number; para_end?: number }
const loc = (s: Source) => (s.doc_type === "statute" ? s.section ?? "" : pages(s.page_start, s.page_end));
const isIk = (s: Source) => (s.source ?? "").startsWith("Indian Kanoon");
const paras = (s: Source) => (s.para_start ? ` · para ${s.para_start}${s.para_end && s.para_end !== s.para_start ? `–${s.para_end}` : ""}` : "");
function SourceMeta({ s }: { s: Source }) {
  const bits = [s.court, s.decision_date ?? (s.year ? String(s.year) : undefined), s.case_number].filter(Boolean);
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.68rem] text-mist">
      {bits.length > 0 && <span>{bits.join(" · ")}</span>}
      {s.source_url && <a href={s.source_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="text-gold hover:underline">Original source ↗</a>}
    </div>
  );
}
interface Msg { _id?: string; role: "user" | "assistant"; content: string; sources?: Source[]; verification?: any; llm?: any; streaming?: boolean; feedback?: string | null }

/** Minimal, safe rich-text: paragraphs, bullets, **bold**, and clickable [S#] citation chips. */
function RichAnswer({ text, onCite }: { text: string; onCite: (ref: string) => void }) {
  const inline = (s: string, key: string): ReactNode[] =>
    s.split(/(\[S\d+\]|\*\*[^*]+\*\*)/g).map((part, i) => {
      if (/^\[S\d+\]$/.test(part)) {
        const ref = part.slice(1, -1);
        return <button key={key + i} onClick={() => onCite(ref)} className="mx-0.5 rounded border border-gold/40 bg-gold/10 px-1 font-mono text-[0.68rem] text-gold align-[1px] hover:bg-gold/25">{ref}</button>;
      }
      if (part.startsWith("**")) return <strong key={key + i}>{part.slice(2, -2)}</strong>;
      return <Fragment key={key + i}>{part}</Fragment>;
    });
  const blocks = text.split(/\n{2,}/);
  return (
    <div className="prose-legal text-[0.92rem] text-ivory/90">
      {blocks.map((b, bi) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^\s*([-*•]|\d+\.)\s+/.test(l) || !l.trim())) {
          return <ul key={bi}>{lines.filter((l) => l.trim()).map((l, li) => <li key={li}>{inline(l.replace(/^\s*([-*•]|\d+\.)\s+/, ""), `${bi}-${li}-`)}</li>)}</ul>;
        }
        return <p key={bi}>{lines.map((l, li) => <Fragment key={li}>{li > 0 && <br />}{inline(l, `${bi}-${li}-`)}</Fragment>)}</p>;
      })}
    </div>
  );
}

function Verification({ v }: { v: any }) {
  if (!v || v.confidence === "conversational") return null;
  if (v.confidence === "abstained")
    return <div className="mt-3"><span className="chip"><ShieldCheck className="h-3 w-3 text-verdict" /> No relevant evidence in scope: declined to answer rather than guess</span></div>;
  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-[0.7rem]">
        {v.general && <span className="chip text-caution border-caution/40">{v.cited_sources?.length ? "partly general knowledge" : "general answer · not from your documents"}</span>}
        {v.cited_sources?.length > 0 && <span className="chip">cites {v.cited_sources.map((s: number) => `S${s}`).join(", ")}</span>}
        {v.refused && <span className="chip">insufficient evidence declared</span>}
      </div>
      {v.warnings?.map((w: string) => <div key={w} className="flex items-start gap-1.5 text-xs text-caution"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{w}</div>)}
    </div>
  );
}

export default function Workspace() {
  const { id } = useParams();
  const nav = useNavigate();
  const [convs, setConvs] = useState<any[]>([]);
  const [conv, setConv] = useState<any>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [active, setActive] = useState<{ msg: number; ref: string } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const loadConvs = () => api("/chat/conversations").then((r) => setConvs(r.conversations));
  useEffect(() => { loadConvs(); }, []);
  useEffect(() => {
    setActive(null);
    if (!id) { setConv(null); setMsgs([]); return; }
    api(`/chat/conversations/${id}`).then((r) => { setConv(r.conversation); setMsgs(r.messages); }).catch(setErr);
  }, [id]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs.length, msgs.at(-1)?.content.length]);

  async function ask(e?: React.FormEvent) {
    e?.preventDefault();
    const question = q.trim();
    if (!question || !id || busy) return;
    setQ(""); setErr(null); setBusy(true);
    setMsgs((m) => [...m, { role: "user", content: question }, { role: "assistant", content: "", streaming: true }]);
    const update = (fn: (m: Msg) => Msg) => setMsgs((all) => all.map((m, i) => (i === all.length - 1 ? fn(m) : m)));
    abort.current = new AbortController();
    try {
      await streamSSE(`/chat/conversations/${id}/ask`, { question }, (event, data) => {
        if (event === "sources") update((m) => ({ ...m, sources: data.sources }));
        else if (event === "token") update((m) => ({ ...m, content: m.content + data.text }));
        else if (event === "verification") update((m) => ({ ...m, verification: data.verification }));
        else if (event === "done") update((m) => ({ ...m, llm: data }));
        else if (event === "saved") update((m) => ({ ...m, _id: data.messageId, streaming: false }));
        else if (event === "error") throw new Error(data.error);
      }, abort.current.signal);
      update((m) => ({ ...m, streaming: false }));
      loadConvs();
    } catch (e) {
      if ((e as Error).name !== "AbortError") setErr(e);
      setMsgs((all) => {
        const last = all[all.length - 1];
        if (last?.role === "assistant" && !last.content) {
          // nothing was answered: drop the empty reply bubble and the unsent question, give the text back
          setQ(question);
          return all.slice(0, -2);
        }
        return all.map((m, i) => (i === all.length - 1 ? { ...m, streaming: false } : m));
      });
    } finally {
      setBusy(false);
    }
  }

  async function feedback(m: Msg, f: "up" | "down") {
    if (!m._id) return;
    await api(`/chat/messages/${m._id}/feedback`, { json: { feedback: m.feedback === f ? null : f } });
    setMsgs((all) => all.map((x) => (x._id === m._id ? { ...x, feedback: x.feedback === f ? null : f } : x)));
  }

  const activeSource = active ? msgs[active.msg]?.sources?.find((s) => s.ref === active.ref) : null;
  const lastWithSources = [...msgs].reverse().find((m) => m.sources?.length);
  const panelSources = active ? msgs[active.msg]?.sources ?? [] : lastWithSources?.sources ?? [];

  return (
    <div className="grid gap-4 lg:h-[calc(100vh-4rem)] lg:grid-cols-[250px_minmax(0,1fr)] 2xl:grid-cols-[250px_minmax(0,1fr)_minmax(0,0.95fr)]">
      {/* history */}
      <aside className="glass flex max-h-72 flex-col overflow-hidden rounded-2xl lg:max-h-none">
        <div className="flex items-center justify-between border-b hairline p-3">
          <span className="eyebrow">Conversations</span>
          <button className="btn btn-gold !px-2.5 !py-1.5 text-xs" onClick={() => setNewOpen(true)}><MessageSquarePlus className="h-3.5 w-3.5" /> New</button>
        </div>
        <ul className="scroll-thin flex-1 overflow-auto p-2">
          {convs.map((c) => (
            <li key={c._id} className="group relative">
              <Link to={`/app/workspace/${c._id}`} className={cx("block rounded-lg px-3 py-2 pr-8 text-sm", c._id === id ? "bg-gold/10 text-gold-soft" : "text-mist hover:bg-white/[0.03] hover:text-ivory")}>
                <div className="truncate">{c.title}</div>
                <div className="text-[0.65rem] text-dim">{c.mode} · {fmtDateTime(c.updatedAt)}</div>
              </Link>
              <button className="absolute right-2 top-2.5 hidden text-dim hover:text-alarm group-hover:block" aria-label="Delete conversation"
                onClick={async () => { await api(`/chat/conversations/${c._id}`, { method: "DELETE" }); loadConvs(); if (c._id === id) nav("/app/workspace"); }}>
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
          {convs.length === 0 && <li className="px-3 py-4 text-xs text-dim">No conversations yet.</li>}
        </ul>
      </aside>

      {/* chat */}
      <section className="glass flex min-h-[70vh] flex-col overflow-hidden rounded-2xl">
        {!id ? (
          <div className="grid flex-1 place-items-center"><Empty icon={<BookOpenText className="h-7 w-7" />} title="Start a research conversation">
            Ask about one document, a whole case file, or across your files and the approved public repository.
            <button className="btn btn-gold mx-auto mt-4" onClick={() => setNewOpen(true)}><MessageSquarePlus className="h-4 w-4" /> New conversation</button>
          </Empty></div>
        ) : (
          <>
            <header className="flex items-center justify-between gap-3 border-b hairline px-5 py-3">
              <div className="min-w-0"><div className="eyebrow">{conv?.mode === "document" ? "Document chat" : conv?.mode === "case" ? "Case chat" : "Legal research"}</div>
                <div className="truncate font-display text-xl">{conv?.title}</div></div>
              <span className="chip">{conv?.includePublic ? <><Globe2 className="h-3 w-3" /> incl. public</> : "private only"}</span>
            </header>
            <div className="scroll-thin flex-1 space-y-6 overflow-auto px-5 py-6">
              {msgs.length === 0 && <div className="text-center text-sm text-mist">Ask a precise question. For example: “What are the allegations against accused no. 2, and on which pages?”</div>}
              {msgs.map((m, i) => m.role === "user" ? (
                <div key={i} className="ml-auto max-w-[85%] rounded-2xl rounded-tr-sm border border-gold/20 bg-gold/[0.07] px-4 py-3 text-sm">{m.content}</div>
              ) : (
                <div key={i} className="max-w-[95%]">
                  <div className="mb-1.5 flex items-center gap-2 text-[0.65rem] text-dim"><span className="eyebrow !text-[0.6rem]">NyāyaMitra</span>{m.llm?.model && <span>{m.llm.model} · {m.llm.latency_ms ? `${(m.llm.latency_ms / 1000).toFixed(1)} s` : ""}</span>}</div>
                  {m.streaming && !m.content ? (
                    <div className="flex items-center gap-2 text-sm text-mist"><Spinner /> {m.sources ? `Reading ${m.sources.length} retrieved passages…` : "Retrieving relevant passages…"}</div>
                  ) : (
                    <div className={cx(m.streaming && "caret")}><RichAnswer text={m.content} onCite={(ref) => setActive({ msg: i, ref })} /></div>
                  )}
                  {!m.streaming && <Verification v={m.verification} />}
                  {!m.streaming && m.sources?.some(isIk) && (
                    <a href="https://indiankanoon.org" target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-[0.7rem] text-mist hover:text-ivory">
                      Sources include judgments powered by <strong className="text-ivory">IndianKanoon</strong>
                    </a>
                  )}
                  {!m.streaming && m.sources && m.sources.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {m.sources.map((s) => (
                        <button key={s.ref} onClick={() => setActive({ msg: i, ref: s.ref })}
                          className={cx("chip hover:border-gold/50", active?.msg === i && active.ref === s.ref && "chip-gold")}>
                          <span className="font-mono text-gold">{s.ref}</span> {s.title.slice(0, 28)} · {loc(s)}{paras(s)}
                        </button>
                      ))}
                    </div>
                  )}
                  {!m.streaming && m._id && (
                    <div className="mt-2 flex gap-1 text-dim">
                      <button onClick={() => feedback(m, "up")} className={cx("rounded p-1 hover:text-verdict", m.feedback === "up" && "text-verdict")} aria-label="Helpful"><ThumbsUp className="h-3.5 w-3.5" /></button>
                      <button onClick={() => feedback(m, "down")} className={cx("rounded p-1 hover:text-alarm", m.feedback === "down" && "text-alarm")} aria-label="Not helpful"><ThumbsDown className="h-3.5 w-3.5" /></button>
                    </div>
                  )}
                </div>
              ))}
              <div ref={bottom} />
            </div>
            <div className="px-5"><ErrorNote error={err} /></div>
            <form onSubmit={ask} className="border-t hairline p-4">
              <div className="flex items-end gap-2 rounded-2xl border border-white/10 bg-black/30 p-2 focus-within:border-gold/50">
                <textarea value={q} onChange={(e) => setQ(e.target.value)} rows={2} maxLength={2000}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } }}
                  placeholder="Ask a question about the record…" className="scroll-thin max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-dim" />
                {busy ? <button type="button" className="btn btn-ghost !p-2.5" onClick={() => abort.current?.abort()} aria-label="Stop"><Square className="h-4 w-4" /></button>
                  : <button className="btn btn-gold !p-2.5" disabled={!q.trim()} aria-label="Send"><Send className="h-4 w-4" /></button>}
              </div>
              <Disclaimer className="mt-2" />
            </form>
          </>
        )}
      </section>

      {/* evidence panel */}
      <aside className="glass flex min-h-[60vh] flex-col overflow-hidden rounded-2xl lg:col-span-2 2xl:col-span-1">
        {activeSource ? (
          <>
            <div className="flex items-center justify-between gap-3 border-b hairline px-4 py-2.5">
              <div className="min-w-0"><div className="eyebrow">{activeSource.ref} · {loc(activeSource)}{paras(activeSource)}</div>
                {activeSource.doc_type === "statute"
                  ? <div className="truncate text-sm">{activeSource.title}</div>
                  : <Link to={`/app/documents/${activeSource.doc_id}`} className="block truncate text-sm hover:text-gold-soft">{activeSource.title}</Link>}
                <SourceMeta s={activeSource} /></div>
              <button className="text-xs text-mist hover:text-ivory" onClick={() => setActive(null)}>All sources</button>
            </div>
            {activeSource.doc_type === "statute" ? (
              <div className="flex-1 overflow-auto whitespace-pre-wrap px-4 py-3 text-[0.85rem] leading-relaxed text-ivory/90 scroll-thin">{activeSource.text}</div>
            ) : (<>
            <div className="max-h-48 overflow-auto border-b hairline bg-gold/[0.04] px-4 py-3 text-[0.8rem] leading-relaxed text-ivory/85 scroll-thin">{activeSource.text}</div>
            <div className="min-h-[420px] flex-1"><PdfViewer key={activeSource.doc_id} docId={activeSource.doc_id} mime="application/pdf" page={activeSource.page_start} highlight={activeSource.text} /></div>
            </>)}
          </>
        ) : (
          <>
            <div className="border-b hairline px-4 py-3"><div className="eyebrow">Retrieved evidence</div><div className="text-xs text-dim">Passages the answer is allowed to use, ranked by hybrid search + reranker.</div></div>
            <ul className="scroll-thin flex-1 space-y-3 overflow-auto p-4">
              {panelSources.length === 0 && <li className="text-sm text-mist">Sources appear here once you ask a question.</li>}
              {panelSources.map((s) => (
                <li key={s.ref}>
                  <button onClick={() => setActive({ msg: msgs.indexOf(lastWithSources!), ref: s.ref })} className="w-full rounded-xl border hairline p-3 text-left transition-colors hover:border-gold/40">
                    <div className="flex items-center justify-between gap-2 text-xs"><span className="font-mono text-gold">{s.ref}</span><span className="text-dim">{loc(s)}{s.scores?.rerank != null ? ` · rr ${Number(s.scores.rerank).toFixed(2)}` : ""}</span></div>
                    <div className="mt-1 flex items-center gap-1.5 truncate text-sm"><FileText className="h-3.5 w-3.5 shrink-0 text-gold/60" />{s.title}</div>
                    <SourceMeta s={s} />
                    <div className="text-[0.65rem] text-dim">{isIk(s) ? "via IndianKanoon · " : ""}{s.repo === "public" ? "Public repository" : "Case file"}{s.doc_type ? ` · ${DOC_TYPE_LABEL[s.doc_type] ?? s.doc_type}` : ""}{s.section && s.section !== "BODY" ? ` · ${s.section}` : ""}</div>
                    <p className="mt-1.5 line-clamp-4 text-xs leading-relaxed text-mist">{s.text}</p>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>

      <NewConversation open={newOpen} onClose={() => setNewOpen(false)} onCreated={(c) => { setNewOpen(false); loadConvs(); nav(`/app/workspace/${c._id}`); }} />
    </div>
  );
}

function NewConversation({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (c: any) => void }) {
  const [mode, setMode] = useState<"research" | "case" | "document">("research");
  const [cases, setCases] = useState<any[]>([]);
  const [docs, setDocs] = useState<any[]>([]);
  const [caseId, setCaseId] = useState("");
  const [docId, setDocId] = useState("");
  const [includePublic, setIncludePublic] = useState(true);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    if (!open) return;
    api("/cases").then((r) => setCases(r.cases));
    api("/documents?status=processed&limit=200").then((r) => setDocs(r.documents));
  }, [open]);
  async function create() {
    setErr(null);
    try {
      const body: any = { mode, includePublic: mode === "document" ? false : includePublic };
      if (mode === "case") body.caseId = caseId;
      if (mode === "document") body.documentIds = [docId];
      onCreated((await api("/chat/conversations", { json: body })).conversation);
    } catch (e) { setErr(e); }
  }
  return (
    <Modal open={open} onClose={onClose} title="New conversation">
      <div className="grid grid-cols-3 gap-2">
        {([["research", "Research", "All your files + public"], ["case", "Case", "One case file"], ["document", "Document", "A single document"]] as const).map(([m, l, h]) => (
          <button key={m} onClick={() => setMode(m)} className={cx("rounded-xl border p-3 text-left", mode === m ? "border-gold/60 bg-gold/10" : "border-white/10 hover:border-white/20")}>
            <div className="text-sm font-semibold">{l}</div><div className="text-[0.68rem] text-dim">{h}</div>
          </button>
        ))}
      </div>
      {mode === "case" && <select className="field mt-4" value={caseId} onChange={(e) => setCaseId(e.target.value)}><option value="">Select a case…</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>}
      {mode === "document" && <select className="field mt-4" value={docId} onChange={(e) => setDocId(e.target.value)}><option value="">Select a processed document…</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select>}
      {mode !== "document" && <label className="mt-4 flex items-center gap-2 text-sm text-mist"><input type="checkbox" className="accent-[#d4b77c]" checked={includePublic} onChange={(e) => setIncludePublic(e.target.checked)} /> Include approved public judgments</label>}
      <div className="mt-4"><ErrorNote error={err} /></div>
      <button className="btn btn-gold mt-4 w-full" disabled={(mode === "case" && !caseId) || (mode === "document" && !docId)} onClick={create}>Start</button>
    </Modal>
  );
}
