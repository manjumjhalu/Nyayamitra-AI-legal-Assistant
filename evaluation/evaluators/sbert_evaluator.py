"""InLegal-SBERT (bhavyagiri/InLegal-Sbert): legal semantic embeddings.

Retrieval benchmark: each query is embedded and the corpus is ranked by cosine similarity.
Metrics: Precision@1/3/5, Recall@5, MRR, mean cosine of relevant vs irrelevant pairs, latency, dimension, memory.
"""
from __future__ import annotations

import time
from pathlib import Path

from metrics.metric_calculator import NOT_EVALUATED, latency_stats, mean, precision_at_k, recall_at_k, reciprocal_rank

from .common import Result, env, load_dataset, rss_mb, say, select

_MODEL = None


def model_id() -> str:
    return env().get("EMBED_MODEL", "bhavyagiri/InLegal-Sbert")


def load_model():
    global _MODEL
    if _MODEL is None:
        from sentence_transformers import SentenceTransformer

        _MODEL = SentenceTransformer(model_id(), device="cpu")
    return _MODEL


def is_cached() -> Path | None:
    p = Path.home() / ".cache" / "huggingface" / "hub" / ("models--" + model_id().replace("/", "--"))
    return p if p.exists() else None


def evaluate(mode: str) -> Result:
    mid = model_id()
    r = Result(key="inlegal_sbert", name="InLegal-SBERT", role="Legal embedding model (retrieval)", model=mid)
    loc = is_cached()
    if not loc:
        r.status = "NOT INSTALLED"
        r.notes.append(f"{mid} is not in the local Hugging Face cache; not downloaded during evaluation.")
        return r
    r.location = str(loc)
    import numpy as np

    rss0 = rss_mb()
    t0 = time.perf_counter()
    try:
        m = load_model()
    except Exception as e:
        r.status = "FAILED"
        r.error(f"load failed: {e}")
        return r
    r.metric("load_time_ms", round((time.perf_counter() - t0) * 1000), "ms")
    ds = load_dataset("semantic_search")
    corpus = ds["corpus"]
    queries = select(ds["queries"], ds.get("quick_ids"), mode)
    t = time.perf_counter()
    C = np.array(m.encode([c["text"] for c in corpus], normalize_embeddings=True, batch_size=16))
    corpus_ms = (time.perf_counter() - t) * 1000
    dim = int(C.shape[1])
    if not np.isfinite(C).all():
        r.error("embeddings contain NaN/Inf")
    lat, p1, p3, p5, r5, rr, rel_sims, irr_sims, rows = [], [], [], [], [], [], [], [], []
    ids = [c["id"] for c in corpus]
    for q in queries:
        t = time.perf_counter()
        v = np.array(m.encode([q["query"]], normalize_embeddings=True))[0]
        lat.append((time.perf_counter() - t) * 1000)
        sims = C @ v
        order = [ids[i] for i in np.argsort(-sims)]
        rel = set(q["relevant"])
        p1.append(precision_at_k(order, rel, 1))
        p3.append(precision_at_k(order, rel, 3))
        p5.append(precision_at_k(order, rel, 5))
        r5.append(recall_at_k(order, rel, 5))
        rr.append(reciprocal_rank(order, rel))
        for i, cid in enumerate(ids):
            (rel_sims if cid in rel else irr_sims).append(float(sims[i]))
        rows.append({"id": q["id"], "query": q["query"], "relevant": q["relevant"], "top5": order[:5],
                     "rank_of_relevant": next((k + 1 for k, x in enumerate(order) if x in rel), None)})
    st = latency_stats(lat)
    for name, vals, note in (("precision_at_1", p1, ""), ("precision_at_3", p3, "max 1/3 when one document is relevant"),
                             ("precision_at_5", p5, "max 1/5 when one document is relevant"), ("recall_at_5", r5, ""),
                             ("mrr", rr, "mean reciprocal rank")):
        r.metric(name, round(mean(vals), 3), "0-1", note)
    r.metric("mean_cosine_relevant", round(mean(rel_sims), 3), "cosine")
    r.metric("mean_cosine_irrelevant", round(mean(irr_sims), 3), "cosine", "separation = relevant - irrelevant")
    r.metric("embedding_dimension", dim, "")
    r.metric("query_latency_ms", st.get("avg_ms"), "ms", "single query embedding, CPU")
    r.metric("corpus_embedding_ms_per_text", round(corpus_ms / len(corpus), 1), "ms", f"batch of {len(corpus)}")
    r.metric("process_memory_delta_mb", round(rss_mb() - rss0, 1), "MB", "RSS increase after loading the model")
    r.details.update({"queries": rows, "corpus_size": len(corpus), "device": "cpu", "dataset_provenance": ds["provenance"]})
    r.matrix = {"quality": f"MRR {mean(rr):.2f}", "precision": round(mean(p1), 3), "recall": round(mean(r5), 3), "f1": "N/A",
                "latency_ms": st.get("avg_ms", NOT_EVALUATED)}
    r.notes.append("Matrix precision = Precision@1, recall = Recall@5.")
    say(f"      P@1 {mean(p1):.2f}  R@5 {mean(r5):.2f}  MRR {mean(rr):.2f}  dim {dim}", "dim")
    r.status = "WORKING" if dim == 768 else "PARTIAL"
    return r
