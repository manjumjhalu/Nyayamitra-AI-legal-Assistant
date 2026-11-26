import { MessageSquareHeart } from "lucide-react";
import { useState } from "react";
import { useLocation } from "react-router-dom";
import { api } from "../lib/api";
import { cx } from "../lib/format";
import { ErrorNote, Modal } from "./ui";

const AREAS: Record<string, string> = { search: "Search usefulness", judgment_discovery: "Finding relevant judgments", answer: "AI answer quality", citation: "Citation correctness",
  document_processing: "Document processing", error_report: "Report an error", general: "Other" };

/** Floating feedback button for the user study. Stores ratings and comments with the page path — no document text. */
export default function FeedbackWidget() {
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<any>({ area: "search", rating: 0, foundRelevant: "", minutesSpent: "", citationsCorrect: "", comment: "" });
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  async function send() {
    setErr(null);
    try {
      const r = await api("/feedback", { json: { area: f.area, rating: f.rating || undefined, foundRelevant: f.foundRelevant === "" ? undefined : f.foundRelevant === "yes",
        minutesSpent: f.minutesSpent === "" ? undefined : Number(f.minutesSpent), citationsCorrect: f.citationsCorrect || undefined, comment: f.comment || undefined, context: { path: loc.pathname } } });
      setDone(r.note); setF({ ...f, rating: 0, comment: "", foundRelevant: "", minutesSpent: "", citationsCorrect: "" });
    } catch (e) { setErr(e); }
  }
  return (
    <>
      <button onClick={() => { setOpen(true); setDone(null); }} className="fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full border border-gold/30 bg-graphite/90 px-4 py-2 text-sm text-gold-soft shadow-lg backdrop-blur hover:bg-slate" aria-label="Give feedback">
        <MessageSquareHeart className="h-4 w-4" /> Feedback
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Feedback">
        {done ? <p className="text-sm text-verdict">{done}</p> : (
          <div className="grid gap-3 text-sm">
            <div><label className="label">About</label><select className="field" value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })}>{Object.entries(AREAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            {f.area !== "error_report" && <div><label className="label">Usefulness</label><div className="flex gap-1">{[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" onClick={() => setF({ ...f, rating: n })} className={cx("h-9 w-9 rounded-lg border hairline", f.rating >= n ? "bg-gold/20 text-gold" : "text-dim")} aria-label={`${n} of 5`}>{n}</button>)}</div></div>}
            {["search", "judgment_discovery"].includes(f.area) && <div className="grid gap-3 sm:grid-cols-2">
              <div><label className="label">Found a relevant judgment?</label><select className="field" value={f.foundRelevant} onChange={(e) => setF({ ...f, foundRelevant: e.target.value })}><option value="">—</option><option value="yes">Yes</option><option value="no">No</option></select></div>
              <div><label className="label">Time spent (minutes)</label><input type="number" min={0} className="field" value={f.minutesSpent} onChange={(e) => setF({ ...f, minutesSpent: e.target.value })} /></div></div>}
            {["answer", "citation"].includes(f.area) && <div><label className="label">Were the citations correct?</label><select className="field" value={f.citationsCorrect} onChange={(e) => setF({ ...f, citationsCorrect: e.target.value })}><option value="">—</option><option value="all">All correct</option><option value="some">Some wrong</option><option value="none">None correct</option><option value="not_checked">Did not check</option></select></div>}
            <div><label className="label">{f.area === "error_report" ? "What went wrong?" : "Comment"}</label><textarea className="field min-h-20" value={f.comment} onChange={(e) => setF({ ...f, comment: e.target.value })} placeholder="Please do not paste confidential case details." /></div>
            <p className="text-[0.7rem] text-dim">Sent with the page you are on ({loc.pathname}). Feedback is used to improve search and usability, never to train models on case documents.</p>
            <ErrorNote error={err} />
            <div className="flex justify-end"><button className="btn btn-gold" onClick={send}>Send</button></div>
          </div>
        )}
      </Modal>
    </>
  );
}
