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
        # the statutes collection is read-only reference text: its index never goes stale
        if hit and (coll == vector.STATUTES or now - hit[0] < _BM25_TTL):
            return hit[1:]
    if coll == vector.STATUTES:  # ~60k rows: page through (one large get exceeds SQLite's variable limit)
        got = {"ids": [], "documents": [], "metadatas": []}
        c, off, page = vector.collection(coll), 0, 5000
        while True:
            part = c.get(where=where, limit=page, offset=off, include=["documents", "metadatas"])
            for k in got:
                got[k] += part[k]
            if len(part["ids"]) < page:
                break
            off += page
    else:
        got = vector.get_scoped(coll, where, limit=_BM25_MAX_DOCS)
    if not got["ids"]:
        return None
    corpus = [tokenize(t) for t in got["documents"]]
    bm = BM25Okapi(corpus)
    entry = (now, bm, got["ids"], got["documents"], got["metadatas"])
    with _bm25_lock:
        _bm25_cache[key] = entry
    return entry[1:]


def warm_statutes() -> int:
    """Build the keyword index of the statutes collection (about 60k sections) once at start-up."""
    n = 0
    for coll, where in _targets(Scope(include_public=True, include_private=False)):
        if coll == vector.STATUTES:
            got = _bm25_for(coll, where)
            n = len(got[1]) if got else 0
    return n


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
        if not scope.doc_ids:  # statute sections answer "which section / what punishment" questions
            t.append((vector.STATUTES, vector.build_where(vector.STATUTES, None, None, None, pf)))
    return t


_SEC = re.compile(r"^(IPC|CrPC|IEA|BNS|BNSS|BSA)\s+([0-9]+[A-Z]*)", re.I)


def statute_lookup(query: str, where: dict | None, per_section: int = 2, cap: int = 12) -> list[dict]:
    """Fetch the exact statute sections a question is about, so they are verified against the bare-act text instead
    of depending on search ranking. Sections come from (a) section numbers named in the question and (b) the curated
    BNS-IPC bridge rows whose subject matches the question (e.g. 'murder' -> IPC 302 / BNS 103), both old and new code.
    Measured: for 'punishment for murder under the new criminal law', BM25 ranked BNS 103 11th among statutes and the
    dense model not in the top 60, so it never reached the re-ranker."""
    from ..bridge import bns_ipc
    from ..pipeline.legal_refs import extract_sections

    keys = [r.key() for r in extract_sections(query)]
    for row in bns_ipc.rows_for_question(query, limit=3):
        keys += [k for k in (row.get("old"), row.get("new")) if k]
    out, seen = [], set()
    for k in keys:
        m = _SEC.match(k)
        if not m or (m.group(1).upper(), m.group(2)) in seen:
            continue
        act = {"CRPC": "CrPC"}.get(m.group(1).upper(), m.group(1).upper())
        seen.add((m.group(1).upper(), m.group(2)))
        clauses = [{"act": {"$eq": act}}, {"section_no": {"$eq": m.group(2)}}] + ([where] if where else [])
        got = vector.get_scoped(vector.STATUTES, {"$and": clauses}, limit=per_section)
        for cid, doc, meta in zip(got["ids"], got["documents"], got["metadatas"]):
            out.append({"id": cid, "text": doc, "meta": meta, "dense_score": None, "collection": vector.STATUTES,
                        "rrf": 0.0, "lookup": True})
        if len(out) >= cap:
            break
    have = {h["id"] for h in out}
    out += [h for h in act_scoped_search(query, where) if h["id"] not in have]
    return out[: cap + 4]


_GENERIC = set("""punishment punishments penalty penalties section sections act acts law laws india indian under what which
tell about that this there with from code ipc bns bnss crpc evidence sanhita offence offences provision provisions new
old rules rule give explain amendment amended state central government""".split())


def act_scoped_search(query: str, where: dict | None, top: int = 4) -> list[dict]:
    """When the question names the subject of an Act ('land acquisition', 'motor vehicles', 'consumer protection'),
    search inside that Act for the rest of the question, so its operative sections (e.g. the penalty chapter) are found.
    Measured: for 'land acquisition ... punishment', the whole-corpus search returned general and state land-ceiling
    sections but not Sections 84-85 (penalties) of the 2013 Land Acquisition Act."""
    words = {w for w in re.findall(r"[a-z]{4,}", query.lower()) if w not in _GENERIC}
    if not words:
        return []
    got = _bm25_for(vector.STATUTES, where)
    if not got:
        return []
    model, ids, docs, metas = got
    acts: dict[str, tuple[int, str]] = {}
    for m in metas:
        name = m.get("act_name") or ""
        if name in acts:
            continue
        tw = set(re.findall(r"[a-z]{4,}", name.lower()))
        hit = len(words & tw)
        if hit:
            acts[name] = (hit, name)
    if not acts:
        return []
    best = max(h for h, _ in acts.values())
    if best < 2 and len(words) > 1:
        return []  # one shared word ("land") is too weak to pick an Act
    size: dict[str, int] = {}
    for m in metas:
        n = m.get("act_name")
        if n in acts and acts[n][0] == best:
            size[n] = size.get(n, 0) + 1
    # the principal Act (most sections) before small amending Acts with the same words in their title
    chosen = sorted(size, key=lambda n: -size[n])[:1]
    scores = model.get_scores(tokenize(query))
    wants_penalty = bool(re.search(r"punish|penalt|offen|fine|imprison|jail|sentence", query, re.I))
    pen = re.compile(r"punish|penalt|offen", re.I)

    def score(i):
        m = metas[i]
        bonus = 6.0 if wants_penalty and (pen.search(m.get("heading", "")) or pen.search(m.get("chapter", ""))) else 0.0
        return scores[i] + bonus

    idx = [i for i, m in enumerate(metas) if m.get("act_name") in chosen]
    idx.sort(key=lambda i: -score(i))
    return [{"id": ids[i], "text": docs[i], "meta": metas[i], "dense_score": None, "collection": vector.STATUTES,
             "rrf": 0.0, "lookup": True} for i in idx[:top]]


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
    statute_where = next((w for c, w in _targets(scope) if c == vector.STATUTES), "none")
    if statute_where != "none":
        have = {h["id"] for h in cands}
        cands += [h for h in statute_lookup(query, statute_where) if h["id"] not in have]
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
