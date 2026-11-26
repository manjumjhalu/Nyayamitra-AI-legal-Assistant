"""ChromaDB evaluation. Production collections are NEVER modified.

A. Temporary, isolated ChromaDB (deleted afterwards): connection, collection creation, insertion with real
   InLegal-SBERT embeddings, vector search P@K / R@K / MRR, query latency, metadata filtering, persistence
   after closing and reopening the database.
B. Production knowledge base, read-only: collection availability and sizes; document-level retrieval quality
   on REAL Supreme Court judgments (hybrid search + reranker through the AI service); private-collection
   isolation (results for an organisation contain only that organisation's documents; a foreign
   organisation id gets nothing).
"""
from __future__ import annotations

import gc
import shutil
import time
import uuid

from metrics.metric_calculator import NOT_EVALUATED, latency_stats, mean, ndcg_at_k, precision_at_k, recall_at_k, reciprocal_rank

from .common import EVAL_DIR, ROOT, Result, env, http_json, load_dataset, port_open, say, select


def _temp_db(mode: str, r: Result) -> dict:
    import chromadb
    import numpy as np
    from chromadb.config import Settings

    from . import sbert_evaluator

    out: dict = {}
    path = EVAL_DIR / f".tmp_chroma_{uuid.uuid4().hex[:8]}"
    ds = load_dataset("semantic_search")
    corpus = ds["corpus"]
    queries = select(ds["queries"], ds.get("quick_ids"), mode)
    m = sbert_evaluator.load_model()
    emb = np.array(m.encode([c["text"] for c in corpus], normalize_embeddings=True)).tolist()
    orgs = ["org_A" if i % 2 == 0 else "org_B" for i in range(len(corpus))]
    try:
        t0 = time.perf_counter()
        client = chromadb.PersistentClient(path=str(path), settings=Settings(anonymized_telemetry=False, allow_reset=True))
        col = client.create_collection("eval_legal", metadata={"hnsw:space": "cosine"}, embedding_function=None)
        out["connect_create_ms"] = round((time.perf_counter() - t0) * 1000, 1)
        t0 = time.perf_counter()
        col.add(ids=[c["id"] for c in corpus], documents=[c["text"] for c in corpus], embeddings=emb,
                metadatas=[{"org_id": o, "kind": "provision"} for o in orgs])
        out["insert_ms"] = round((time.perf_counter() - t0) * 1000, 1)
        out["inserted"] = col.count()
        lat, p1, p3, r5, rr = [], [], [], [], []
        qv = np.array(m.encode([q["query"] for q in queries], normalize_embeddings=True)).tolist()
        for q, v in zip(queries, qv):
            t0 = time.perf_counter()
            res = col.query(query_embeddings=[v], n_results=5)
            lat.append((time.perf_counter() - t0) * 1000)
            ranked, rel = res["ids"][0], set(q["relevant"])
            p1.append(precision_at_k(ranked, rel, 1)), p3.append(precision_at_k(ranked, rel, 3))
            r5.append(recall_at_k(ranked, rel, 5)), rr.append(reciprocal_rank(ranked, rel))
        out.update({"precision_at_1": round(mean(p1), 3), "precision_at_3": round(mean(p3), 3), "recall_at_5": round(mean(r5), 3),
                    "mrr": round(mean(rr), 3), "query_latency": latency_stats(lat)})
        # metadata filtering: every result must satisfy the filter
        res = col.query(query_embeddings=[qv[0]], n_results=8, where={"org_id": "org_A"}, include=["metadatas"])
        metas = res["metadatas"][0]
        out["metadata_filter_ok"] = bool(metas) and all(x["org_id"] == "org_A" for x in metas)
        out["metadata_filter_results"] = len(metas)
        # persistence: drop the client, reopen the same directory, verify contents and search
        del col, client
        gc.collect()
        client2 = chromadb.PersistentClient(path=str(path), settings=Settings(anonymized_telemetry=False, allow_reset=True))
        col2 = client2.get_collection("eval_legal", embedding_function=None)
        again = col2.query(query_embeddings=[qv[0]], n_results=1)["ids"][0]
        out["persistence_ok"] = col2.count() == len(corpus) and bool(again)
        out["persisted_count"] = col2.count()
        client2.reset()
        del col2, client2
        gc.collect()
    except Exception as e:
        r.error(f"temporary ChromaDB test failed: {e}")
        out["error"] = str(e)
    finally:
        shutil.rmtree(path, ignore_errors=True)
        out["temp_db_removed"] = not path.exists()
        if path.exists():
            r.notes.append(f"Temporary test database {path.name} could not be fully removed (Windows file lock); safe to delete manually.")
    return out


def _production(mode: str, r: Result) -> dict:
    out: dict = {"mode": "read-only via AI service"}
    if not port_open(8000):
        out["status"] = NOT_EVALUATED
        out["reason"] = "AI service not running: production retrieval and isolation checks skipped (start-nyayamitra.bat starts it)"
        return out
    tok = {"x-internal-token": env().get("INTERNAL_SERVICE_TOKEN", "")}
    h = http_json("http://127.0.0.1:8000/health", timeout=15)
    out["collections"] = h.get("vectors")
    ds = load_dataset("retrieval_ground_truth")
    # reported metrics use the TEST split only (dev queries are reserved for tuning)
    items = [i for i in select(ds["items"], ds.get("quick_ids"), mode) if i["relevant_urls"] and i.get("split", "test") == "test"]
    lat, p1, p3, p5, r5, r10, nd, rr, rows = [], [], [], [], [], [], [], [], []
    for it in items:
        t0 = time.perf_counter()
        res = http_json("http://127.0.0.1:8000/search", {"query": it["query"], "scope": {"include_public": True, "include_private": False},
                                                          "top_k": 20, "group_by_doc": True}, tok, timeout=120)
        lat.append((time.perf_counter() - t0) * 1000)
        ranked = [d.get("source_url") for d in res["documents"]]
        rel = set(it["relevant_urls"])
        p1.append(precision_at_k(ranked, rel, 1)), p3.append(precision_at_k(ranked, rel, 3)), p5.append(precision_at_k(ranked, rel, 5))
        r5.append(recall_at_k(ranked, rel, 5)), r10.append(recall_at_k(ranked, rel, 10)), nd.append(ndcg_at_k(ranked, rel, 10)), rr.append(reciprocal_rank(ranked, rel))
        rows.append({"id": it["id"], "split": it.get("split", "test"), "query": it["query"], "expected": it["case"],
                     "ranked": [f"{d.get('title', '')[:60]}" for d in res["documents"][:5]],
                     "rank_of_expected": next((k + 1 for k, u in enumerate(ranked) if u in rel), None)})
    if items:
        out.update({"precision_at_1": round(mean(p1), 3), "precision_at_3": round(mean(p3), 3), "precision_at_5": round(mean(p5), 3), "recall_at_5": round(mean(r5), 3),
                    "recall_at_10": round(mean(r10), 3), "ndcg_at_10": round(mean(nd), 3), "split": "test", "test_queries": len(items),
                    "mrr": round(mean(rr), 3), "query_latency": latency_stats(lat), "queries": rows,
                    "note": "document-level; hybrid dense+BM25 retrieval with cross-encoder reranking over the public knowledge base"})
    # private isolation, checked against document ownership in MongoDB
    try:
        from pymongo import MongoClient

        db = MongoClient(env().get("MONGO_URI", "mongodb://127.0.0.1:27017/nyayamitra"), serverSelectionTimeoutMS=3000).get_default_database()
        orgs = db.documents.distinct("orgId", {"repo": "private", "status": "processed", "deletedAt": None})
        checks = []
        for org in orgs[:3]:
            org = str(org)
            res = http_json("http://127.0.0.1:8000/search", {"query": "bail application court order", "scope": {"include_public": False, "include_private": True, "org_id": org},
                                                              "top_k": 20, "group_by_doc": True}, tok, timeout=120)
            ids = [d["doc_id"] for d in res["documents"]]
            from bson import ObjectId

            owners = {str(d["_id"]): str(d.get("orgId")) for d in db.documents.find({"_id": {"$in": [ObjectId(i) for i in ids if ObjectId.is_valid(i)]}}, {"orgId": 1})}
            foreign = [i for i in ids if owners.get(i) != org]
            checks.append({"org": org[-6:], "results": len(ids), "foreign_documents": len(foreign)})
        fake = http_json("http://127.0.0.1:8000/search", {"query": "bail application court order", "scope": {"include_public": False, "include_private": True, "org_id": "000000000000000000000000"},
                                                           "top_k": 20, "group_by_doc": True}, tok, timeout=120)
        out["isolation"] = {"orgs_checked": checks, "unknown_org_results": len(fake["documents"]),
                            "pass": bool(checks) and all(c["foreign_documents"] == 0 for c in checks) and not fake["documents"]}
        if not checks:
            out["isolation"]["note"] = "no private documents exist; isolation not exercised"
    except Exception as e:
        r.error(f"private isolation check failed: {e}")
        out["isolation"] = {"pass": None, "error": str(e)}
    return out


def _multilingual() -> dict:
    """Hindi/Kannada queries → translation (AI service) → production retrieval; compared with the English query's expected judgment."""
    if not port_open(8000):
        return {"status": NOT_EVALUATED, "reason": "AI service not running"}
    try:
        ds = load_dataset("multilingual_queries")
    except Exception as e:  # dataset missing
        return {"status": NOT_EVALUATED, "reason": str(e)}
    tok = {"x-internal-token": env().get("INTERNAL_SERVICE_TOKEN", "")}
    hits, kept, rows = [], [], []
    for it in ds["items"]:
        tr = http_json("http://127.0.0.1:8000/modules/multilingual/translate-query", {"text": it["query"]}, tok, timeout=300)
        eng = tr.get("english")
        if not eng:
            rows.append({"id": it["id"], "lang": it["lang"], "error": tr.get("warnings")}); hits.append(0.0); kept.append(0.0); continue
        res = http_json("http://127.0.0.1:8000/search", {"query": eng, "scope": {"include_public": True, "include_private": False}, "top_k": 10, "group_by_doc": True}, tok, timeout=120)
        ranked = [d.get("source_url") for d in res["documents"]]
        rel = set(it["relevant_urls"])
        hits.append(1.0 if any(u in rel for u in ranked[:10]) else 0.0)
        kept.append(0.0 if tr.get("warnings") else 1.0)
        rows.append({"id": it["id"], "lang": it["lang"], "query": it["query"], "english": eng, "warnings": tr.get("warnings"),
                     "rank_of_expected": next((k + 1 for k, u in enumerate(ranked) if u in rel), None)})
    return {"status": "EVALUATED", "hit_at_10": round(mean(hits), 3), "references_preserved": round(mean(kept), 3), "rows": rows,
            "note": f"{len(rows)} developer-written hi/kn queries (smoke test, not a validated benchmark)"}


def evaluate(mode: str) -> Result:
    r = Result(key="chromadb", name="ChromaDB", role="Legal vector database and retrieval")
    try:
        import chromadb

        r.model = f"ChromaDB {chromadb.__version__} (persistent, HNSW cosine)"
    except Exception as e:
        r.status = "NOT INSTALLED"
        r.error(f"chromadb not importable: {e}")
        return r
    r.location = str(ROOT / "data" / "chroma")
    say("      A. temporary database: insert / search / filter / persistence", "dim")
    temp = _temp_db(mode, r)
    say("      B. production knowledge base (read-only): real judgments + private isolation", "dim")
    prod = _production(mode, r)
    r.details = {"temporary_db": temp, "production": prod}
    r.metric("connection_and_collection", "PASS" if "connect_create_ms" in temp else "FAIL", "", f"{temp.get('connect_create_ms', '?')} ms")
    r.metric("document_insertion", f"{temp.get('inserted', 0)} vectors", "", f"{temp.get('insert_ms', '?')} ms")
    r.metric("vector_search_precision_at_1", temp.get("precision_at_1", NOT_EVALUATED), "0-1", "temporary DB, provision corpus")
    r.metric("vector_search_recall_at_5", temp.get("recall_at_5", NOT_EVALUATED), "0-1")
    r.metric("vector_search_mrr", temp.get("mrr", NOT_EVALUATED), "0-1")
    r.metric("query_latency_ms", (temp.get("query_latency") or {}).get("avg_ms", NOT_EVALUATED), "ms", "raw ChromaDB vector query (embedding excluded)")
    r.metric("metadata_filtering", "PASS" if temp.get("metadata_filter_ok") else "FAIL", "")
    r.metric("persistence_after_reopen", "PASS" if temp.get("persistence_ok") else "FAIL", "")
    if prod.get("status") == NOT_EVALUATED:
        r.metric("production_retrieval_mrr", NOT_EVALUATED, "", prod["reason"])
    else:
        r.metric("production_collections", f"public {prod['collections']['public_legal']} / private {prod['collections']['private_legal']} vectors", "")
        r.metric("production_retrieval_precision_at_1", prod.get("precision_at_1", NOT_EVALUATED), "0-1", "real Supreme Court judgments, document level")
        r.metric("production_retrieval_recall_at_5", prod.get("recall_at_5", NOT_EVALUATED), "0-1")
        r.metric("production_retrieval_mrr", prod.get("mrr", NOT_EVALUATED), "0-1")
        r.metric("production_retrieval_recall_at_10", prod.get("recall_at_10", NOT_EVALUATED), "0-1", f"test split, {prod.get('test_queries', '?')} queries")
        r.metric("production_retrieval_ndcg_at_10", prod.get("ndcg_at_10", NOT_EVALUATED), "0-1", "binary relevance, test split")
        r.metric("production_retrieval_precision_at_5", prod.get("precision_at_5", NOT_EVALUATED), "0-1", "one relevant judgment per query, so the maximum is 0.2")
        ml = _multilingual()
        r.details["multilingual"] = ml
        r.metric("multilingual_hit_at_10", ml.get("hit_at_10", NOT_EVALUATED), "0-1", ml.get("note", ml.get("reason", "")))
        r.metric("multilingual_reference_preservation", ml.get("references_preserved", NOT_EVALUATED), "0-1", "share of translations that kept every section/number")
        r.metric("production_search_latency_ms", (prod.get("query_latency") or {}).get("avg_ms", NOT_EVALUATED), "ms", "hybrid search + reranker, via HTTP")
        iso = prod.get("isolation", {})
        r.metric("private_isolation", "PASS" if iso.get("pass") else ("NOT EVALUATED" if iso.get("pass") is None else "FAIL"), "",
                 f"{len(iso.get('orgs_checked', []))} organisations checked; unknown org got {iso.get('unknown_org_results', '?')} results")
    p_src = prod if prod.get("precision_at_1") is not None else temp
    r.matrix = {"quality": f"MRR {p_src.get('mrr', 0):.2f} ({'real judgments' if p_src is prod else 'temp DB'})" if p_src.get("mrr") is not None else NOT_EVALUATED,
                "precision": p_src.get("precision_at_1", NOT_EVALUATED), "recall": p_src.get("recall_at_5", NOT_EVALUATED), "f1": "N/A",
                "latency_ms": (temp.get("query_latency") or {}).get("avg_ms", NOT_EVALUATED)}
    r.notes.append("Matrix precision = Precision@1, recall = Recall@5 (production knowledge base when the AI service is running); latency = raw vector query.")
    checks = [temp.get("metadata_filter_ok"), temp.get("persistence_ok"), "connect_create_ms" in temp]
    iso_ok = prod.get("isolation", {}).get("pass")
    r.status = "WORKING" if all(checks) and iso_ok is not False else ("PARTIAL" if any(checks) else "FAILED")
    return r
