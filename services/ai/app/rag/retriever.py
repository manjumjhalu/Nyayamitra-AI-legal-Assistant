"""Hybrid retrieval: dense (InLegal-SBERT / Chroma) + sparse (BM25), fused with Reciprocal Rank
Fusion, then cross-encoder reranking. Scope filters are applied inside the store, never client-side."""
from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass

from rank_bm25 import BM25Okapi

from ..models import embedder, reranker
from ..store import vector

_TOKEN = re.compile(r"[a-z0-9]+(?:\([a-z0-9]+\))*|[ಀ-೿]+", re.I)
_STOP = set("the of and to in a is that for on by with as be was or this it at are from which an has have not been".split())


def tokenize(text: str) -> list[str]:
    return [t.lower() for t in _TOKEN.findall(text) if t.lower() not in _STOP]


@dataclass
class Scope:
    include_public: bool = True
    include_private: bool = True
    org_id: str | None = None
    case_id: str | None = None
    doc_ids: list[str] | None = None
    filters: dict | None = None
    private_doc_ids: list[str] | None = None  # restricts ONLY the private collection (per-user access list)
    include_unapproved_public: bool = False   # admin evaluation only: lets benchmarks target unapproved public docs  # e.g. {"court": "...", "year": {"$gte": 2015}, "doc_type": "judgment"}


_bm25_cache: dict[str, tuple[float, BM25Okapi, list[str], list[str], list[dict]]] = {}
_bm25_lock = threading.Lock()
_BM25_TTL = 120.0
_BM25_MAX_DOCS = 20000


def invalidate_bm25():
    with _bm25_lock:
        _bm25_cache.clear()


def _bm25_for(coll: str, where: dict | None):
    key = f"{coll}|{where}"
    now = time.time()
    with _bm25_lock:
        hit = _bm25_cache.get(key)
        if hit and now - hit[0] < _BM25_TTL:
            return hit[1:]
    got = vector.get_scoped(coll, where, limit=_BM25_MAX_DOCS)
    if not got["ids"]:
        return None
    corpus = [tokenize(t) for t in got["documents"]]
    bm = BM25Okapi(corpus)
    entry = (now, bm, got["ids"], got["documents"], got["metadatas"])
    with _bm25_lock:
        _bm25_cache[key] = entry
    return entry[1:]


def _targets(scope: Scope) -> list[tuple[str, dict | None]]:
    t = []
    if scope.include_private and scope.org_id:
        ids = scope.doc_ids
        if scope.private_doc_ids is not None:
            ids = [d for d in (scope.doc_ids or scope.private_doc_ids) if d in set(scope.private_doc_ids)]
            if not ids:
                ids = None
        if ids is not None or scope.private_doc_ids is None:
            t.append((vector.PRIVATE, vector.build_where(vector.PRIVATE, scope.org_id, scope.case_id, ids, scope.filters)))
    if scope.include_public:
        pf = dict(scope.filters or {})
        if not scope.include_unapproved_public:
            pf["approved"] = True
        t.append((vector.PUBLIC, vector.build_where(vector.PUBLIC, None, None, scope.doc_ids, pf)))
    return t


def retrieve(query: str, scope: Scope, top_k: int = 6, candidate_k: int = 30, use_rerank: bool = True) -> dict:
    t0 = time.perf_counter()
    qvec = embedder.embed_query(query)
    t_embed = time.perf_counter()
    pool: dict[str, dict] = {}
    dense_ranks: dict[str, int] = {}
    sparse_ranks: dict[str, int] = {}
    q_tokens = tokenize(query)
    for coll, where in _targets(scope):
        dense = vector.query(coll, qvec, candidate_k, where)
        for r, hit in enumerate(dense):
            key = f"{coll}|{hit['id']}"
            pool[key] = hit
            dense_ranks[key] = r
        bm = _bm25_for(coll, where) if q_tokens else None
        if bm:
            model, ids, docs, metas = bm
            scores = model.get_scores(q_tokens)
            order = sorted(range(len(ids)), key=lambda i: -scores[i])[:candidate_k]
            for r, i in enumerate(order):
                if scores[i] <= 0:
                    break
                key = f"{coll}|{ids[i]}"
                sparse_ranks[key] = r
                pool.setdefault(key, {"id": ids[i], "text": docs[i], "meta": metas[i], "dense_score": None, "collection": coll})
                pool[key]["bm25"] = float(scores[i])
    t_retrieve = time.perf_counter()
    # Reciprocal Rank Fusion (k=60)
    for key, hit in pool.items():
        rrf = 0.0
        if key in dense_ranks:
            rrf += 1 / (60 + dense_ranks[key])
        if key in sparse_ranks:
            rrf += 1 / (60 + sparse_ranks[key])
        hit["rrf"] = rrf
    cands = sorted(pool.values(), key=lambda h: -h["rrf"])[: max(candidate_k, top_k)]
    rr = reranker.rerank(query, [c["text"] for c in cands]) if (use_rerank and cands) else None
    if rr is not None:
        for c, s in zip(cands, rr):
            c["rerank"] = s
        cands.sort(key=lambda h: -h["rerank"])
    t_rerank = time.perf_counter()
    results = cands[:top_k]
    return {
        "results": results,
        "diagnostics": {
            "candidates": len(pool),
            "reranked": rr is not None,
            "reranker": reranker.status(),
            "ms": {"embed": int((t_embed - t0) * 1000), "retrieve": int((t_retrieve - t_embed) * 1000),
                   "rerank": int((t_rerank - t_retrieve) * 1000)},
        },
    }


# Evaluation (docs/TESTING.md) showed ms-marco logits on legal text do NOT separate answerable from
# unanswerable questions (an unanswerable query scored -5.5, an answerable one -9.6). So the floor only
# removes extreme irrelevance; abstention is enforced by the prompt + post-generation verifier.
RERANK_FLOOR = -11.5     # best passage below this → treat as "no relevant evidence"
RERANK_WINDOW = 4.0      # keep passages within this many logits of the best one (3.0 dropped a key passage in a real 85-page judgment)


def filter_relevant(hits: list[dict]) -> list[dict]:
    """Evidence gate before generation.

    Measured on this stack: InLegal-SBERT cosine scores are compressed (≈0.6–0.85 for related AND
    unrelated passages of the same document) so they cannot gate relevance on their own. The MS-MARCO
    cross-encoder discriminates well, but its absolute scale shifts with question length/complexity,
    so we gate *relatively* to the best passage, with an absolute floor for "nothing relevant".
    """
    if not hits:
        return []
    if hits[0].get("rerank") is not None:
        best = hits[0]["rerank"]
        if best < RERANK_FLOOR:
            return []
        return [h for h in hits if h["rerank"] >= best - RERANK_WINDOW]
    # no reranker available: fall back to fused rank, require some lexical or strong dense support
    return [h for h in hits if (h.get("bm25") or 0) > 0 or (h.get("dense_score") or 0) > 0.6]
