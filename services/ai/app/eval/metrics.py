"""Evaluation metrics and runners for retrieval and grounded generation.

A dataset item: {"q": str, "pages": [int], "answerable": bool, "doc_id": str (optional)}
A retrieved hit counts as relevant when it comes from the expected document and its page range
overlaps the expected pages.
"""
from __future__ import annotations

import shutil
import statistics
import subprocess
import time

from ..rag.answer import answer
from ..rag.retriever import Scope, retrieve


def is_relevant(hit: dict, item: dict) -> bool:
    m = hit["meta"]
    if item.get("doc_id") and m.get("doc_id") != item["doc_id"]:
        return False
    span = set(range(int(m.get("page_start", 0)), int(m.get("page_end", 0)) + 1))
    return bool(span & set(item.get("pages", [])))


def recall_at_k(rels: list[bool], k: int) -> float:
    return 1.0 if any(rels[:k]) else 0.0


def precision_at_k(rels: list[bool], k: int) -> float:
    top = rels[:k]
    return sum(top) / k if k else 0.0


def reciprocal_rank(rels: list[bool]) -> float:
    for i, r in enumerate(rels, 1):
        if r:
            return 1.0 / i
    return 0.0


def cer(ref: str, hyp: str) -> float:
    r, h = "".join(ref.split()), "".join(hyp.split())
    prev = list(range(len(h) + 1))
    for i, rc in enumerate(r, 1):
        cur = [i]
        for j, hc in enumerate(h, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (rc != hc)))
        prev = cur
    return prev[-1] / max(1, len(r))


def gpu_memory_mb() -> dict | None:
    if not shutil.which("nvidia-smi"):
        return None
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=5).stdout.strip().splitlines()[0]
        used, total = (int(x) for x in out.split(","))
        return {"used": used, "total": total}
    except Exception:
        return None


def _pct(xs: list[float], p: float) -> float:
    if not xs:
        return 0.0
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(round(p * (len(xs) - 1))))]


def run_retrieval(items: list[dict], scope: Scope, ks=(1, 3, 5), use_rerank: bool = True) -> dict:
    rows, lat = [], []
    answerable = [it for it in items if it.get("answerable", True)]
    for it in answerable:
        t0 = time.perf_counter()
        ret = retrieve(it["q"], scope, top_k=max(ks), candidate_k=30, use_rerank=use_rerank)
        lat.append((time.perf_counter() - t0) * 1000)
        rels = [is_relevant(h, it) for h in ret["results"]]
        first = next((i + 1 for i, r in enumerate(rels) if r), None)
        rows.append({"q": it["q"], "expected_pages": it.get("pages"), "first_relevant_rank": first,
                     "retrieved": [{"page_start": h["meta"].get("page_start"), "page_end": h["meta"].get("page_end"),
                                    "doc_id": h["meta"].get("doc_id"), "relevant": r} for h, r in zip(ret["results"], rels)],
                     "rr": reciprocal_rank(rels), **{f"recall@{k}": recall_at_k(rels, k) for k in ks},
                     **{f"precision@{k}": precision_at_k(rels, k) for k in ks}})
    n = max(1, len(rows))
    summary = {"questions": len(rows), "mrr": round(sum(r["rr"] for r in rows) / n, 4),
               "latency_ms_p50": round(_pct(lat, 0.5), 1), "latency_ms_p95": round(_pct(lat, 0.95), 1), "reranked": use_rerank}
    for k in ks:
        summary[f"recall@{k}"] = round(sum(r[f"recall@{k}"] for r in rows) / n, 4)
        summary[f"precision@{k}"] = round(sum(r[f"precision@{k}"] for r in rows) / n, 4)
    return {"summary": summary, "rows": rows}


async def run_rag(items: list[dict], scope: Scope, model: str | None = None) -> dict:
    rows, lat, gpu_peak = [], [], 0
    for it in items:
        t0 = time.perf_counter()
        out = await answer(it["q"], scope, None, model, allow_general=False)  # benchmarks stay strict
        lat.append((time.perf_counter() - t0) * 1000)
        g = gpu_memory_mb()
        if g:
            gpu_peak = max(gpu_peak, g["used"])
        v = out["verification"]
        cited_pages = sorted({p for i in v.get("cited_sources", []) for p in
                              range(out["sources"][i - 1]["page_start"], out["sources"][i - 1]["page_end"] + 1)})
        expected = set(it.get("pages", []))
        hallucinated = bool(v.get("invalid_citations") or v.get("unsupported_sections") or v.get("unsupported_citations"))
        answerable = it.get("answerable", True)
        rows.append({
            "q": it["q"], "answerable": answerable, "answer": out["answer"], "expected_pages": sorted(expected),
            "cited_pages": cited_pages, "groundedness": v.get("groundedness"), "refused": v.get("refused"),
            "hallucination_flag": hallucinated, "warnings": v.get("warnings", []),
            # citation accuracy: answerable question, cited pages hit the expected pages
            "citation_correct": (bool(expected & set(cited_pages)) if answerable else None),
            # abstention correctness: unanswerable → must refuse; answerable → must not refuse
            "abstention_correct": (bool(v.get("refused")) if not answerable else not v.get("refused")),
            "latency_ms": round(lat[-1]),
            "tokens": (out.get("llm") or {}).get("completion_tokens"),
        })
    ans = [r for r in rows if r["answerable"]]
    unans = [r for r in rows if not r["answerable"]]
    g_vals = [r["groundedness"] for r in ans if r["groundedness"] is not None]
    n = max(1, len(rows))
    summary = {
        "questions": len(rows),
        "groundedness_mean": round(statistics.mean(g_vals), 4) if g_vals else None,
        "hallucination_rate": round(sum(r["hallucination_flag"] for r in rows) / n, 4),
        "citation_accuracy": round(sum(bool(r["citation_correct"]) for r in ans) / max(1, len(ans)), 4) if ans else None,
        "abstention_accuracy": round(sum(r["abstention_correct"] for r in rows) / n, 4),
        "unanswerable_refused": f"{sum(r['refused'] for r in unans)}/{len(unans)}",
        "latency_ms_p50": round(_pct(lat, 0.5)),
        "latency_ms_p95": round(_pct(lat, 0.95)),
        "gpu_memory_peak_mb": gpu_peak or None,
        "gpu_memory_total_mb": (gpu_memory_mb() or {}).get("total"),
    }
    return {"summary": summary, "rows": rows}
