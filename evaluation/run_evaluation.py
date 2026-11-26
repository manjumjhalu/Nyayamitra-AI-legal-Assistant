"""NyāyaMitra 2.0 — one-click AI model evaluation.

    python evaluation/run_evaluation.py --mode quick|full [--only qwen,ner,...] [--no-open]

Every component is evaluated against the models actually installed on this machine. A component that fails is
logged and the run continues. Reports: evaluation/reports/ (JSON, Excel, HTML dashboard, PDF); log:
evaluation/logs/evaluation.log.
"""
from __future__ import annotations

import argparse
import importlib
import os
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path

EVAL_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(EVAL_DIR))
os.environ.setdefault("PYTHONIOENCODING", "utf-8")
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass
if os.name == "nt":
    os.system("")  # enable ANSI colours in cmd.exe

from evaluators.common import REPORTS, Result, log, say, setup_logging  # noqa: E402
from metrics.metric_calculator import NOT_EVALUATED  # noqa: E402

STEPS = [  # (cli key, module, title)
    ("hardware", "hardware_evaluator", "Collecting hardware information"),
    ("qwen", "qwen_evaluator", "Qwen3 LLM evaluation (Ollama)"),
    ("inlegalbert", "inlegalbert_evaluator", "InLegalBERT evaluation (encoder)"),
    ("sbert", "sbert_evaluator", "InLegal-SBERT evaluation (embeddings / retrieval)"),
    ("ner", "ner_evaluator", "OpenNyAI Legal NER evaluation"),
    ("ocr", "ocr_evaluator", "PaddleOCR evaluation"),
    ("chroma", "chroma_evaluator", "ChromaDB evaluation"),
]
STATUS_LEVEL = {"WORKING": "ok", "PARTIAL": "warn", "FAILED": "err", "NOT INSTALLED": "warn", "NOT EVALUATED": "warn"}


def run_step(key: str, module: str, title: str, mode: str, n: int, total: int) -> list[dict]:
    say(f"\n[{n}/{total}] {title}", "head")
    t0 = time.perf_counter()
    try:
        mod = importlib.import_module(f"evaluators.{module}")
        out = mod.evaluate(mode)
        results = out if isinstance(out, list) else [out]
    except Exception as e:  # log and continue with the remaining components
        log.error("step %s crashed:\n%s", key, traceback.format_exc())
        r = Result(key=key, name=title.split(" evaluation")[0], role=title, status="FAILED")
        r.errors.append(f"evaluator crashed: {type(e).__name__}: {e}")
        results = [r]
    dt = time.perf_counter() - t0
    dicts = []
    for r in results:
        if not r.seconds:
            r.seconds = round(dt / len(results), 1)
        d = r.to_dict()
        dicts.append(d)
        if r.key != "hardware":
            lat = d["matrix"].get("latency_ms")
            lat_s = f"{lat:,.0f} ms" if isinstance(lat, (int, float)) else str(lat)
            say(f"   -> {r.name}: {r.status}  | {d['matrix'].get('quality')} | latency {lat_s}", STATUS_LEVEL.get(r.status, "info"))
            for e in r.errors[:3]:
                say(f"      error: {e}", "err")
    say(f"   done in {dt:.1f} s", "dim")
    return dicts


def _val(r: dict, metric: str):
    return (r["metrics"].get(metric) or {}).get("value")


def narrative(results: list[dict], summary: dict, mode: str) -> dict:
    """Methodology / analysis / limitations / conclusion written from the measured values only."""
    by = {r["key"]: r for r in results}
    methodology = [
        "All models were tested in place on the local machine with their installed weights; nothing was downloaded, fine-tuned or modified "
        "(Hugging Face offline mode was enforced). Production ChromaDB collections were accessed read-only; write tests used a temporary database that was deleted afterwards.",
        "LLMs (Ollama): fixed legal benchmark questions answered at temperature 0.1 with a fixed seed; latency and tokens/second from Ollama timings; "
        "factual correctness = share of developer-verified key facts (statute sections, case holdings) found in the answer; consistency = mean pairwise "
        "InLegal-SBERT cosine similarity of repeated answers at temperature 0.7 with a different sampling seed per run; GPU memory sampled with nvidia-smi during generation.",
        "RAG citation correctness: real questions about Supreme Court judgments in the knowledge base; an answer is correct when it cites the expected "
        "judgment (matched by its Indian Kanoon URL); an unanswerable question checks that the system declines.",
        "InLegalBERT is an encoder, so it was not scored with chatbot metrics: masked-token prediction on legal cloze sentences, and a linear probe "
        "(logistic regression with leave-one-out cross-validation on frozen mean-pooled embeddings) over a small labelled set of legal document types.",
        "InLegal-SBERT and ChromaDB: ranked retrieval against labelled relevance judgments; Precision@K, Recall@K and Mean Reciprocal Rank. Production retrieval "
        "was measured at document level on real judgments through the application's hybrid search and cross-encoder reranker.",
        "OpenNyAI NER: entity-level precision, recall and F1 against hand-annotated legal sentences, strict (exact span and label) and lenient (overlapping span, same label).",
        "PaddleOCR: the application's own OCR wrapper on rendered pages with known text (clean, scan-degraded, rotated, Kannada) and a page of a real court PDF "
        "using its embedded text layer as reference; CER and WER via edit distance.",
        f"Run mode: {mode.upper()} ({'subset of each benchmark for a fast check' if mode == 'quick' else 'complete benchmark sets'}).",
    ]
    analysis, limitations = [], []
    llms = [r for r in results if r["key"].startswith("llm_") and r["status"] in ("WORKING", "PARTIAL")]
    for r in llms:
        analysis.append(f"{r['name']}: average answer latency {_fmt_ms(_val(r, 'latency_avg_ms'))}, {_val(r, 'tokens_per_second') or NOT_EVALUATED} tokens/s, "
                        f"factual correctness {_pct(_val(r, 'factual_correctness'))}, consistency {_val(r, 'response_consistency') or NOT_EVALUATED}; "
                        f"peak GPU memory {_val(r, 'gpu_peak_vram_mb') or NOT_EVALUATED} MB.")
        if isinstance(_val(r, "rag_citation_accuracy"), (int, float)):
            analysis.append(f"Production RAG pipeline ({r['name']}): citation correctness {_pct(_val(r, 'rag_citation_accuracy'))}, "
                            f"abstention on unanswerable questions {_pct(_val(r, 'rag_abstention_accuracy'))}.")
    for k, label in (("inlegalbert", "InLegalBERT"), ("inlegal_sbert", "InLegal-SBERT"), ("opennyai_ner", "OpenNyAI NER"), ("paddleocr", "PaddleOCR"), ("chromadb", "ChromaDB")):
        r = by.get(k)
        if r and r["status"] in ("WORKING", "PARTIAL"):
            analysis.append(f"{label}: {r['matrix'].get('quality')}; latency {_fmt_ms(r['matrix'].get('latency_ms'))}.")
        elif r:
            analysis.append(f"{label}: {r['status']}" + (f" ({r['errors'][0]})" if r["errors"] else ""))
    missing = [r["name"] for r in results if r["status"] == "NOT INSTALLED"]
    if missing:
        limitations.append(f"Not installed on this machine and therefore not evaluated: {', '.join(missing)}. No scores are reported for them.")
    limitations += [
        "Benchmark sets are small and developer-written (provenance recorded in each dataset file); results indicate behaviour on this project's tasks, not general benchmark rankings.",
        "LLM factual correctness is a key-fact match, not a full expert grading; human-rated relevance stays NOT EVALUATED until a reviewer fills the rating sheet in the Excel report.",
        "The InLegalBERT probe uses frozen embeddings and a tiny labelled set; it measures how separable document types are, not a production classifier (none is deployed).",
        "OCR references for rendered samples are exact; the real-PDF reference is its embedded text layer, which may differ slightly from the printed page in layout and spacing.",
        "Latency was measured on one consumer laptop (shared GPU, other services running) and varies with load and model warm-up.",
    ]
    working = [r["name"] for r in results if r["key"] != "hardware" and r["status"] == "WORKING"]
    problems = [f"{r['name']} ({r['status']})" for r in results if r["key"] != "hardware" and r["status"] in ("FAILED", "PARTIAL")]
    conclusion = (f"Of {summary['total']} AI components, {summary['working']} were verified working with real inference on local hardware"
                  + (f" ({', '.join(working)})" if working else "") + ". "
                  + (f"Components needing attention: {', '.join(problems)}. " if problems else "No component failed. ")
                  + (f"Not installed: {', '.join(missing)}. " if missing else "")
                  + "All reported numbers come from this run; metrics without valid ground truth are marked NOT EVALUATED and no combined accuracy score is reported.")
    return {"methodology": methodology, "analysis": analysis, "limitations": limitations, "conclusion": conclusion}


def _pct(v):
    return f"{v:.0%}" if isinstance(v, (int, float)) else NOT_EVALUATED


def _fmt_ms(v):
    return f"{v:,.0f} ms" if isinstance(v, (int, float)) else NOT_EVALUATED


def print_summary(run: dict):
    s = run["summary"]
    say("\n" + "=" * 96, "head")
    say(f" EVALUATION SUMMARY — NyāyaMitra 2.0 — {run['mode'].upper()} mode — {run['duration_s']:.0f} s", "head")
    say("=" * 96, "head")
    say(f" {'Model':<26}{'Status':<15}{'Accuracy / Quality':<34}{'P':>7}{'R':>7}{'F1':>7}{'Latency':>12}")
    say(" " + "-" * 95, "dim")
    from reporting.report_writer import matrix_rows

    def short(v):
        if isinstance(v, float):
            return f"{v:.2f}"
        return "n/e" if v == NOT_EVALUATED else str(v)

    for r in matrix_rows(run["results"]):
        lat = r["latency_ms"]
        lat_s = f"{lat:,.0f} ms" if isinstance(lat, (int, float)) else short(lat)
        say(f" {r['model'][:25]:<26}{r['status']:<15}{str(r['quality'])[:33]:<34}{short(r['precision']):>7}{short(r['recall']):>7}{short(r['f1']):>7}{lat_s:>12}",
            STATUS_LEVEL.get(r["status"], "info"))
    say(" " + "-" * 95, "dim")
    say(f" Total {s['total']} | working {s['working']} | partial {s['partial']} | failed {s['failed']} | not installed {s['missing']} | "
        f"avg latency {_fmt_ms(s['avg_latency_ms'])} | peak GPU {(str(s['gpu_peak_vram_mb']) + ' MB') if s['gpu_peak_vram_mb'] else NOT_EVALUATED} | errors logged {s['errors']}")
    say(" n/e = NOT EVALUATED (no valid ground truth or measurement); P/R for retrieval = Precision@1 / Recall@5", "dim")


def main() -> int:
    ap = argparse.ArgumentParser(description="NyāyaMitra 2.0 AI model evaluation")
    ap.add_argument("--mode", choices=["quick", "full"], default="quick")
    ap.add_argument("--only", default="", help="comma-separated subset: " + ",".join(k for k, _, _ in STEPS))
    ap.add_argument("--no-open", action="store_true", help="do not open the dashboard when finished")
    a = ap.parse_args()
    logp = setup_logging()
    started = datetime.now()
    say(f"NyāyaMitra 2.0 — AI model evaluation — {a.mode.upper()} mode — {started:%Y-%m-%d %H:%M:%S}", "head")
    say(f"Log: {logp}", "dim")
    import shutil

    for stale in EVAL_DIR.glob(".tmp_chroma_*"):  # throw-away test DBs from earlier runs (Windows may lock them until exit)
        shutil.rmtree(stale, ignore_errors=True)
    only = {x.strip() for x in a.only.split(",") if x.strip()}
    steps = [s for s in STEPS if not only or s[0] in only or s[0] == "hardware"]
    results: list[dict] = []
    for n, (key, module, title) in enumerate(steps, 1):
        results.extend(run_step(key, module, title, a.mode, n, len(steps)))

    say(f"\n[{len(steps) + 1}/{len(steps) + 2}] Calculating summary metrics", "head")
    from reporting import report_writer as rw

    summary = rw.summary(results)
    run = {"project": "NyāyaMitra 2.0", "mode": a.mode, "started": started.strftime("%Y-%m-%d %H:%M:%S"),
           "finished": datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "duration_s": round((datetime.now() - started).total_seconds(), 1),
           "summary": summary, "results": results}
    run.update(narrative(results, summary, a.mode))

    say(f"\n[{len(steps) + 2}/{len(steps) + 2}] Generating reports", "head")
    REPORTS.mkdir(parents=True, exist_ok=True)
    written, failed = [], []
    for name, fn in (("JSON", rw.write_json), ("Excel", rw.write_excel), ("HTML dashboard", rw.write_html), ("PDF", rw.write_pdf)):
        try:
            p = fn(run, REPORTS)
            written.append(p)
            say(f"   {name:<15} {p}", "ok")
        except Exception as e:
            log.error("report %s failed:\n%s", name, traceback.format_exc())
            failed.append(name)
            say(f"   {name:<15} FAILED: {e}", "err")
    print_summary(run)
    say(f"\nReports folder: {REPORTS}", "head")
    if not a.no_open and os.environ.get("NM_EVAL_NOOPEN") != "1":
        dash = REPORTS / "evaluation_dashboard.html"
        if dash.exists() and os.name == "nt":
            os.startfile(dash)  # noqa: S606
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
