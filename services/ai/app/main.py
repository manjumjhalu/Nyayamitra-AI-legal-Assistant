"""NyayaMitra AI service (internal). Bound to 127.0.0.1 and protected by the internal service token;
only the Node API calls it, after authenticating the user and authorizing the org/case/document scope."""
from __future__ import annotations

import json
import time
from typing import Literal

import numpy as np
from fastapi import Depends, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from .bridge import bns_ipc
from .config import get_settings
from .models import embedder, reranker
from .pipeline import ingest, legal_refs, ner_client, ocr, pii
from .pipeline.classify import classify
from .rag import analysis
from .rag.answer import answer, answer_stream, pack_context
from .rag.llm import ollama_status
from .rag.retriever import Scope, invalidate_bm25, retrieve
from .security import require_internal_token
from .store import vector

app = FastAPI(title="NyayaMitra AI Service", version="0.1.0")

from .modules.routes import router as modules_router  # noqa: E402  (timeline, comparison, citations, evidence, reports)

app.include_router(modules_router)


@app.on_event("startup")
async def _warmup():
    """Load the CPU models in the background so the first upload/query doesn't pay the cold-load cost.
    (The LLM is NOT preloaded: it only occupies VRAM when actually used.)"""
    import threading

    def work():
        t0 = time.time()
        try:
            for name, fn in (("embedder", lambda: embedder.embed(["warmup"])),
                             ("reranker", lambda: reranker.rerank("warmup", ["warmup"])),
                             ("ocr", ocr.paddle_available),
                             ("statutes", lambda: __import__("app.rag.retriever", fromlist=["warm_statutes"]).warm_statutes())):
                fn()
                WARMUP["loaded"].append(name)
            WARMUP["state"] = "ready"
        except Exception as exc:  # never block startup; surface the error in /health
            WARMUP.update(state="failed", error=f"{type(exc).__name__}: {exc}"[:300])
        WARMUP["seconds"] = round(time.time() - t0, 1)

    threading.Thread(target=work, daemon=True, name="warmup").start()


WARMUP: dict = {"state": "warming", "loaded": [], "error": None, "seconds": None}
_GPU_CACHE: dict = {"at": 0.0, "data": {}}


def _gpu_snapshot() -> dict:
    """nvidia-smi instead of importing torch: /health must never wait on the import lock held by warm-up."""
    import shutil
    import subprocess

    if time.time() - _GPU_CACHE["at"] < 10:
        return _GPU_CACHE["data"]
    data: dict = {}
    if shutil.which("nvidia-smi"):
        try:
            out = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
                                 capture_output=True, text=True, timeout=3).stdout.strip().splitlines()[0]
            name, used, total, util = [x.strip() for x in out.split(",")]
            data = {"name": name, "vram_used_mb": int(used), "vram_free_mb": int(total) - int(used), "vram_total_mb": int(total), "util_pct": int(util)}
        except Exception:
            data = {}
    _GPU_CACHE.update(at=time.time(), data=data)
    return data
auth = [Depends(require_internal_token)]
STARTED = time.time()


# ------------------------------------------------------------------ health
@app.get("/health")
async def health():
    """Cheap liveness + readiness summary. Real inference checks live at /diagnostics/run."""
    s = get_settings()
    ready = WARMUP["state"] == "ready"
    return {
        "ok": True,
        "ready": ready,
        "warmup": WARMUP,
        "uptime_s": int(time.time() - STARTED),
        "llm": {"model": s.llm_model, "fallback": s.llm_fallback_model, "num_ctx": s.llm_num_ctx, **(await ollama_status())},
        "embedder": {"model": s.embed_model, "device": s.embed_device, "loaded": embedder.is_loaded()},
        "reranker": {"model": s.rerank_model, **reranker.status()},
        "ner": {"url": s.ner_service_url, **(await ner_client.ner_health())},
        # ocr.status() imports paddleocr; only call it once warm-up has imported it
        "ocr": ocr.status() if ready else {"available": None, "primary": None, "state": WARMUP["state"]},
        "vectors": vector.stats(),
        "gpu": _gpu_snapshot(),
        "jobs": {"queued_or_running": sum(1 for j in ingest.JOBS.values() if j.status in ("queued", "running"))},
    }


# ------------------------------------------------------------------ ingestion
@app.post("/ingest", dependencies=auth)
async def ingest_document(
    file: UploadFile = File(...),
    doc_id: str = Form(...),
    repo: Literal["public", "private"] = Form(...),
    title: str = Form(...),
    org_id: str | None = Form(None),
    owner_id: str | None = Form(None),
    case_id: str | None = Form(None),
    source: str = Form("upload"),
    court: str | None = Form(None),
    year: int | None = Form(None),
    mask_names: bool = Form(False),
    force_ocr: bool = Form(False),
    approved: bool = Form(False),
    ocr_lang: Literal["auto", "en", "kn"] = Form("auto"),
    source_url: str | None = Form(None),
    decision_date: str | None = Form(None),
    case_number: str | None = Form(None),
):
    data = await file.read()
    job = ingest.submit(ingest.IngestRequest(
        doc_id=doc_id, repo=repo, org_id=org_id, owner_id=owner_id, case_id=case_id, title=title,
        filename=file.filename or "document", data=data, source=source, court=court, year=year,
        mask_names=mask_names, force_ocr=force_ocr, approved=approved, ocr_lang=ocr_lang,
        source_url=source_url, decision_date=decision_date, case_number=(case_number or None),
    ))
    invalidate_bm25()
    return {"job_id": job.id, "status": job.status}


@app.get("/jobs/{job_id}", dependencies=auth)
async def job_status(job_id: str, include_result: bool = True):
    job = ingest.JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "job not found (service may have restarted)")
    if job.status == "done":
        invalidate_bm25()
    return job.public(include_result=include_result and job.status == "done")


class DocRef(BaseModel):
    doc_id: str
    repo: Literal["public", "private"]
    org_id: str | None = None


@app.post("/documents/delete", dependencies=auth)
async def delete_doc(ref: DocRef):
    coll = vector.PUBLIC if ref.repo == "public" else vector.PRIVATE
    vector.delete_document(coll, ref.doc_id, ref.org_id)
    invalidate_bm25()
    return {"ok": True}


class MetaPatch(DocRef):
    patch: dict


@app.post("/documents/meta", dependencies=auth)
async def patch_meta(body: MetaPatch):
    allowed = {"approved", "title", "court", "year", "doc_type", "case_id", "source_url", "decision_date", "case_number"}
    patch = {k: v for k, v in body.patch.items() if k in allowed}
    coll = vector.PUBLIC if body.repo == "public" else vector.PRIVATE
    n = vector.update_document_meta(coll, body.doc_id, body.org_id, patch)
    invalidate_bm25()
    return {"updated_chunks": n}


# ------------------------------------------------------------------ retrieval / RAG
class ScopeIn(BaseModel):
    include_public: bool = True
    include_private: bool = True
    org_id: str | None = None
    case_id: str | None = None
    doc_ids: list[str] | None = None
    private_doc_ids: list[str] | None = None
    include_unapproved_public: bool = False
    court: str | None = None
    doc_type: str | None = None
    year_from: int | None = None
    year_to: int | None = None

    def to_scope(self) -> Scope:
        f: dict = {}
        if self.court:
            f["court"] = self.court
        if self.doc_type:
            f["doc_type"] = self.doc_type
        if self.year_from or self.year_to:
            rng = {}
            if self.year_from:
                rng["$gte"] = self.year_from
            if self.year_to:
                rng["$lte"] = self.year_to
            f["year"] = rng
        return Scope(self.include_public, self.include_private and bool(self.org_id), self.org_id, self.case_id,
                     self.doc_ids, f or None, self.private_doc_ids, self.include_unapproved_public)


class QueryIn(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    scope: ScopeIn
    history: list[dict] | None = None
    stream: bool = False
    model: str | None = None


@app.post("/query", dependencies=auth)
async def query(body: QueryIn):
    scope = body.scope.to_scope()
    if body.stream:
        async def gen():
            try:
                async for evt in answer_stream(body.question, scope, body.history, body.model):
                    yield json.dumps(evt) + "\n"
            except Exception as exc:
                yield json.dumps({"type": "error", "error": f"{type(exc).__name__}: {exc}"[:300]}) + "\n"
        return StreamingResponse(gen(), media_type="application/x-ndjson")
    return await answer(body.question, scope, body.history, body.model)


class SearchIn(BaseModel):
    query: str = Field(min_length=2, max_length=1000)
    scope: ScopeIn
    top_k: int = Field(20, ge=1, le=100)
    group_by_doc: bool = True
    rerank: bool = True


@app.post("/search", dependencies=auth)
async def search(body: SearchIn):
    ret = retrieve(body.query, body.scope.to_scope(), top_k=body.top_k, candidate_k=max(40, body.top_k * 2),
                   use_rerank=body.rerank)
    hits = [{
        "chunk_id": h["id"], "doc_id": h["meta"].get("doc_id"), "title": h["meta"].get("title"),
        "repo": h["meta"].get("repo"), "doc_type": h["meta"].get("doc_type"), "court": h["meta"].get("court"),
        "year": h["meta"].get("year"), "page_start": h["meta"].get("page_start"), "page_end": h["meta"].get("page_end"),
        "section": h["meta"].get("section"), "text": h["text"], "source_url": h["meta"].get("source_url"),
        "decision_date": h["meta"].get("decision_date"), "case_number": h["meta"].get("case_number"),
        "score": h.get("rerank", h.get("rrf")), "dense_score": h.get("dense_score"), "bm25": h.get("bm25"),
    } for h in ret["results"]]
    if body.group_by_doc:
        docs: dict[str, dict] = {}
        for h in hits:
            d = docs.setdefault(h["doc_id"], {k: h[k] for k in ("doc_id", "title", "repo", "doc_type", "court", "year", "source_url", "decision_date", "case_number")}
                                | {"best_score": h["score"], "passages": []})
            d["passages"].append({k: h[k] for k in ("chunk_id", "page_start", "page_end", "section", "text", "score")})
        return {"documents": list(docs.values()), "diagnostics": ret["diagnostics"]}
    return {"hits": hits, "diagnostics": ret["diagnostics"]}


class SimilarIn(BaseModel):
    doc: DocRef
    target_scope: ScopeIn
    top_k: int = Field(10, ge=1, le=50)


@app.post("/similar", dependencies=auth)
async def similar(body: SimilarIn):
    coll = vector.PUBLIC if body.doc.repo == "public" else vector.PRIVATE
    got = vector.get_scoped(coll, vector.build_where(coll, body.doc.org_id, doc_ids=[body.doc.doc_id]), include_embeddings=True)
    if not got["ids"]:
        raise HTTPException(404, "document not indexed or not in scope")
    emb = np.array(got["embeddings"], dtype=np.float32)
    centroid = emb.mean(axis=0)
    centroid = (centroid / (np.linalg.norm(centroid) + 1e-9)).tolist()
    scope = body.target_scope.to_scope()
    agg: dict[str, dict] = {}
    targets = []
    if scope.include_public:
        targets.append((vector.PUBLIC, vector.build_where(vector.PUBLIC, None, extra={"approved": True, **(scope.filters or {})})))
    if scope.include_private and scope.org_id:
        targets.append((vector.PRIVATE, vector.build_where(vector.PRIVATE, scope.org_id, scope.case_id, extra=scope.filters)))
    for c, where in targets:
        for h in vector.query(c, centroid, body.top_k * 6, where):
            did = h["meta"].get("doc_id")
            if did == body.doc.doc_id:
                continue
            a = agg.setdefault(did, {"doc_id": did, "title": h["meta"].get("title"), "repo": h["meta"].get("repo"),
                                     "doc_type": h["meta"].get("doc_type"), "court": h["meta"].get("court"),
                                     "year": h["meta"].get("year"), "scores": [], "passages": []})
            a["scores"].append(h["dense_score"])
            if len(a["passages"]) < 2:
                a["passages"].append({"page_start": h["meta"].get("page_start"), "text": h["text"][:500]})
    for a in agg.values():
        top = sorted(a.pop("scores"), reverse=True)[:3]
        a["similarity"] = round(float(np.mean(top)), 4)
    ranked = sorted(agg.values(), key=lambda a: -a["similarity"])[: body.top_k]
    return {"similar": ranked}


# ------------------------------------------------------------------ analysis
class AnalyzeIn(DocRef):
    kind: Literal["summary", "fir", "charge_sheet", "judgment"] = "summary"
    model: str | None = None


@app.post("/analyze", dependencies=auth)
async def analyze_doc(body: AnalyzeIn):
    try:
        return await analysis.analyze(body.doc_id, body.repo, body.org_id, body.kind, body.model)
    except LookupError as e:
        raise HTTPException(404, str(e))


class TextIn(BaseModel):
    text: str = Field(min_length=1, max_length=2_000_000)


@app.post("/extract/legal-refs", dependencies=auth)
async def extract_refs(body: TextIn):
    refs = legal_refs.extract_sections(body.text)
    return {"sections": legal_refs.summarize_sections(refs), "citations": legal_refs.extract_citations(body.text),
            "case_numbers": legal_refs.extract_case_numbers(body.text)}


@app.post("/extract/pii", dependencies=auth)
async def extract_pii(body: TextIn):
    masked, findings = pii.mask_text(body.text)
    return {"masked": masked, "findings": findings}


@app.post("/extract/classify", dependencies=auth)
async def classify_text(body: TextIn):
    return classify(body.text)


class TimelineIn(BaseModel):
    page_texts: list[dict]


@app.post("/timeline", dependencies=auth)
async def timeline(body: TimelineIn):
    return {"events": analysis.timeline(body.page_texts), "method": "rule-based date extraction"}


class BridgeIn(BaseModel):
    ref: str | None = None
    overrides: list[dict] | None = None


@app.post("/bridge", dependencies=auth)
async def bridge(body: BridgeIn):
    if body.ref:
        return {"query": body.ref, "results": bns_ipc.lookup(body.ref, body.overrides)}
    return bns_ipc.all_mappings(body.overrides)


class RecommendIn(BaseModel):
    facts: str = Field(min_length=20, max_length=8000)
    scope: ScopeIn
    top_k: int = 12


@app.post("/recommend/sections", dependencies=auth)
async def recommend_sections(body: RecommendIn):
    """Evidence-based section recommendation: retrieve passages similar to the facts and aggregate the
    statutory provisions that actually appear in them, weighted by retrieval rank. No LLM guessing."""
    ret = retrieve(body.facts, body.scope.to_scope(), top_k=body.top_k, candidate_k=40)
    agg: dict[str, dict] = {}
    for rank, h in enumerate(ret["results"]):
        w = 1 / (1 + rank)
        for r in legal_refs.extract_sections(h["text"]):
            a = agg.setdefault(r.key(), {"provision": r.key(), "statute_name": r.statute_name, "score": 0.0, "evidence": []})
            a["score"] += w
            if len(a["evidence"]) < 3 and h["meta"].get("doc_id") not in [e["doc_id"] for e in a["evidence"]]:
                a["evidence"].append({"doc_id": h["meta"].get("doc_id"), "title": h["meta"].get("title"),
                                      "page": h["meta"].get("page_start"), "snippet": r.raw})
    recs = sorted(agg.values(), key=lambda a: -a["score"])[:15]
    for r in recs:
        r["score"] = round(r["score"], 3)
        r["bridge"] = bns_ipc.lookup(r["provision"])
    return {"recommendations": recs, "basis": f"{len(ret['results'])} retrieved passages",
            "disclaimer": "Provisions are those cited in similar documents; applicability must be assessed by counsel."}


class DraftIn(BaseModel):
    kind: str = Field(min_length=3, max_length=100)
    instructions: str = Field(min_length=10, max_length=6000)
    scope: ScopeIn | None = None
    model: str | None = None


@app.post("/draft", dependencies=auth)
async def draft(body: DraftIn):
    context, sources = "", []
    if body.scope:
        ret = retrieve(f"{body.kind}: {body.instructions}", body.scope.to_scope(), top_k=6)
        context, kept = pack_context(ret["results"], 1800)
        sources = [{"ref": f"S{i+1}", "doc_id": h["meta"].get("doc_id"), "title": h["meta"].get("title"),
                    "page_start": h["meta"].get("page_start")} for i, h in enumerate(kept)]
    out = await analysis.draft(body.kind, body.instructions, context, body.model)
    return {**out, "sources": sources}


# ------------------------------------------------------------------ evaluation
EVAL_DIR = __import__("pathlib").Path(__file__).resolve().parent.parent / "eval" / "datasets"


@app.get("/eval/datasets", dependencies=auth)
async def eval_datasets():
    out = []
    for p in sorted(EVAL_DIR.glob("*.json")):
        d = json.loads(p.read_text(encoding="utf-8"))
        out.append({"name": d["name"], "description": d.get("description"), "document_hint": d.get("document_hint"),
                    "items": len(d["items"]), "unanswerable": sum(1 for i in d["items"] if not i.get("answerable", True))})
    return {"datasets": out}


class EvalIn(BaseModel):
    dataset: str | None = None
    items: list[dict] | None = None
    doc_id: str
    scope: ScopeIn
    mode: Literal["retrieval", "rag"] = "retrieval"
    rerank: bool = True
    model: str | None = None


@app.post("/eval/run", dependencies=auth)
async def eval_run(body: EvalIn):
    from .eval import metrics

    items = body.items
    if body.dataset:
        p = EVAL_DIR / f"{body.dataset}.json"
        if not p.exists() or p.parent != EVAL_DIR:
            raise HTTPException(404, "dataset not found")
        items = json.loads(p.read_text(encoding="utf-8"))["items"]
    if not items:
        raise HTTPException(400, "no evaluation items")
    items = [{**it, "doc_id": it.get("doc_id") or body.doc_id} for it in items]
    scope = body.scope.to_scope()
    t0 = time.time()
    if body.mode == "retrieval":
        res = metrics.run_retrieval(items, scope, use_rerank=body.rerank)
    else:
        res = await metrics.run_rag(items, scope, body.model)
    res["summary"]["duration_s"] = round(time.time() - t0, 1)
    return {"mode": body.mode, "dataset": body.dataset, **res}


class RenderIn(BaseModel):
    html: str = Field(min_length=1, max_length=5_000_000)
    header: str = Field(default="", max_length=300)
    footer_note: str = Field(default="", max_length=300)
    as_text: bool = False


@app.post("/render/html", dependencies=auth)
async def render_html(body: RenderIn):
    """HTML → stamped PDF (base64) for ingestion, or → plain text for previews."""
    import base64

    from .pipeline import render

    if body.as_text:
        return {"text": render.html_to_text(body.html)}
    pdf, pages, chk = render.html_to_pdf_checked(body.html, body.header, body.footer_note)
    return {"pdf_base64": base64.b64encode(pdf).decode(), "pages": pages, **chk}


class DiagIn(BaseModel):
    only: Literal["llm", "embedder", "reranker", "ner", "ocr", "chroma"] | None = None


@app.post("/diagnostics/run", dependencies=auth)
async def diagnostics_run(body: DiagIn):
    """Runs REAL inference probes (all, or one component) and returns validated results."""
    from . import diagnostics

    return await diagnostics.run_all(body.only)


@app.get("/diagnostics", dependencies=auth)
async def diagnostics_last():
    from . import diagnostics

    return diagnostics.last()


@app.post("/models/unload", dependencies=auth)
async def unload_models():
    embedder.unload()
    return {"ok": True}
