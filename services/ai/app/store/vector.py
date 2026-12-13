"""ChromaDB persistence: two physically separate collections.

* public_legal  — admin-approved public judgments / statutes. Readable by every authenticated user.
* private_legal — advocate case files. EVERY read is filtered server-side by org_id (mandatory) and,
                  optionally, case_id / doc_ids. A query without org_id raises instead of falling back.
"""
from __future__ import annotations

import threading
from typing import Any

import chromadb
from chromadb.config import Settings as ChromaSettings

from ..config import get_settings

PUBLIC = "public_legal"
PRIVATE = "private_legal"
EVIDENCE = "evidence_private"  # case evidence text (Evidence Management); org-scoped exactly like PRIVATE
STATUTES = "statutes_public"  # bare-act sections (BNS/BNSS/BSA, repealed IPC/IEA) from India Code; public, read-only
_lock = threading.Lock()
_client = None


class ScopeError(ValueError):
    pass


def client():
    global _client
    with _lock:
        if _client is None:
            path = get_settings().chroma_path
            path.mkdir(parents=True, exist_ok=True)
            _client = chromadb.PersistentClient(path=str(path), settings=ChromaSettings(anonymized_telemetry=False))
        return _client


def collection(name: str):
    if name not in (PUBLIC, PRIVATE, EVIDENCE, STATUTES):
        raise ValueError(f"unknown collection {name}")
    return client().get_or_create_collection(name=name, metadata={"hnsw:space": "cosine"}, embedding_function=None)


def _clean_meta(m: dict) -> dict:
    out = {}
    for k, v in m.items():
        if v is None:
            continue
        if isinstance(v, (str, int, float, bool)):
            out[k] = v
        else:
            out[k] = str(v)
    return out


def upsert_chunks(coll: str, ids: list[str], texts: list[str], embeddings: list[list[float]], metas: list[dict]):
    c = collection(coll)
    B = 256
    for i in range(0, len(ids), B):
        c.upsert(
            ids=ids[i : i + B],
            documents=texts[i : i + B],
            embeddings=embeddings[i : i + B],
            metadatas=[_clean_meta(m) for m in metas[i : i + B]],
        )


def build_where(coll: str, org_id: str | None, case_id: str | None = None, doc_ids: list[str] | None = None,
                extra: dict | None = None) -> dict | None:
    clauses: list[dict] = []
    if coll in (PRIVATE, EVIDENCE):
        if not org_id:
            raise ScopeError(f"{coll} queries require org_id")
        clauses.append({"org_id": {"$eq": org_id}})
    if case_id:
        clauses.append({"case_id": {"$eq": case_id}})
    if doc_ids:
        clauses.append({"doc_id": {"$in": list(doc_ids)}} if len(doc_ids) > 1 else {"doc_id": {"$eq": doc_ids[0]}})
    for k, v in (extra or {}).items():
        if v is None or v == "":
            continue
        if isinstance(v, dict):
            clauses.append({k: v})
        elif isinstance(v, list):
            clauses.append({k: {"$in": v}})
        else:
            clauses.append({k: {"$eq": v}})
    if not clauses:
        return None
    return clauses[0] if len(clauses) == 1 else {"$and": clauses}


def query(coll: str, embedding: list[float], k: int, where: dict | None) -> list[dict]:
    c = collection(coll)
    if c.count() == 0:
        return []
    res = c.query(query_embeddings=[embedding], n_results=k, where=where, include=["documents", "metadatas", "distances"])
    out = []
    for i, cid in enumerate(res["ids"][0]):
        out.append({
            "id": cid,
            "text": res["documents"][0][i],
            "meta": res["metadatas"][0][i],
            "dense_score": 1.0 - float(res["distances"][0][i]),
            "collection": coll,
        })
    return out


def get_scoped(coll: str, where: dict | None, limit: int = 20000, include_embeddings: bool = False) -> dict[str, Any]:
    inc = ["documents", "metadatas"] + (["embeddings"] if include_embeddings else [])
    return collection(coll).get(where=where, limit=limit, include=inc)


def delete_document(coll: str, doc_id: str, org_id: str | None):
    where = build_where(coll, org_id, doc_ids=[doc_id])
    collection(coll).delete(where=where)


def update_document_meta(coll: str, doc_id: str, org_id: str | None, patch: dict):
    got = get_scoped(coll, build_where(coll, org_id, doc_ids=[doc_id]))
    if not got["ids"]:
        return 0
    metas = [{**m, **patch} for m in got["metadatas"]]
    collection(coll).update(ids=got["ids"], metadatas=[_clean_meta(m) for m in metas])
    return len(got["ids"])


def stats() -> dict:
    return {name: collection(name).count() for name in (PUBLIC, PRIVATE, STATUTES)}
