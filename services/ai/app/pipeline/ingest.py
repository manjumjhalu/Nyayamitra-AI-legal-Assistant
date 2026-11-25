"""End-to-end ingestion orchestrator with per-stage processing logs.

Jobs run one at a time in a background worker thread (RAM/CPU friendly on a 16 GB laptop). Job state
lives in memory here. The Node API keeps the durable record in MongoDB and re-submits on failure.
"""
from __future__ import annotations

import asyncio
import re
import queue
import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field

from ..models import embedder
from ..store import vector
from . import classify, legal_refs, metadata, ner_client, pii
from .chunking import chunk_paragraphs
from .extract import Paragraph, extract_image, extract_pdf, is_pdf

STAGES = ["validate", "extract", "ocr", "language", "ner", "pii", "legal_refs", "classify", "chunk", "embed", "index"]


@dataclass
class IngestRequest:
    doc_id: str
    repo: str  # "public" | "private"
    org_id: str | None
    owner_id: str | None
    case_id: str | None
    title: str
    filename: str
    data: bytes
    source: str = "upload"
    court: str | None = None
    year: int | None = None
    mask_names: bool = False
    force_ocr: bool = False
    approved: bool = False
    ocr_lang: str = "auto"
    source_url: str | None = None
    decision_date: str | None = None  # YYYY-MM-DD
    case_number: str | None = None


@dataclass
class Job:
    id: str
    doc_id: str
    status: str = "queued"  # queued | running | done | failed
    stage: str = "queued"
    progress: float = 0.0
    logs: list[dict] = field(default_factory=list)
    result: dict | None = None
    error: str | None = None
    created: float = field(default_factory=time.time)

    def log(self, stage: str, status: str, ms: int = 0, detail: str = ""):
        self.stage = stage
        self.logs.append({"stage": stage, "status": status, "ms": ms, "detail": detail, "at": time.time()})
        if stage in STAGES:
            self.progress = round((STAGES.index(stage) + (1 if status == "ok" else 0.5)) / len(STAGES), 3)

    def public(self, include_result: bool = True) -> dict:
        d = {"id": self.id, "doc_id": self.doc_id, "status": self.status, "stage": self.stage,
             "progress": self.progress, "logs": self.logs, "error": self.error}
        if include_result:
            d["result"] = self.result
        return d


JOBS: dict[str, Job] = {}
_q: "queue.Queue[tuple[Job, IngestRequest]]" = queue.Queue()
_worker_started = False


def submit(req: IngestRequest) -> Job:
    global _worker_started
    job = Job(id=uuid.uuid4().hex, doc_id=req.doc_id)
    JOBS[job.id] = job
    _q.put((job, req))
    if not _worker_started:
        threading.Thread(target=_worker, daemon=True, name="ingest-worker").start()
        _worker_started = True
    # prune old finished jobs
    cutoff = time.time() - 6 * 3600
    for jid in [j for j, v in JOBS.items() if v.status in ("done", "failed") and v.created < cutoff]:
        JOBS.pop(jid, None)
    return job


def _worker():
    loop = asyncio.new_event_loop()
    while True:
        job, req = _q.get()
        job.status = "running"
        try:
            job.result = loop.run_until_complete(_run(job, req))
            job.status = "done"
            job.progress = 1.0
            job.stage = "done"
        except Exception as exc:
            job.status = "failed"
            job.error = f"{type(exc).__name__}: {exc}"
            job.log(job.stage, "error", detail=traceback.format_exc(limit=3)[-600:])
        finally:
            req.data = b""  # release memory


def _t():
    return time.perf_counter()


def _ms(t0):
    return int((time.perf_counter() - t0) * 1000)


async def _run(job: Job, req: IngestRequest) -> dict:
    # ---- validate
    t0 = _t()
    if req.repo not in ("public", "private"):
        raise ValueError("repo must be public|private")
    if req.repo == "private" and not req.org_id:
        raise ValueError("private documents require org_id")
    pdf = is_pdf(req.data)
    if not pdf and req.data[:3] not in (b"\xff\xd8\xff",) and req.data[:8] != b"\x89PNG\r\n\x1a\n" and req.data[:4] not in (b"II*\x00", b"MM\x00*"):
        raise ValueError("unsupported file content (expected PDF, JPEG, PNG or TIFF)")
    job.log("validate", "ok", _ms(t0), f"{len(req.data)} bytes, {'pdf' if pdf else 'image'}")

    # ---- extract (+ OCR inside)
    t0 = _t()
    ex = (await asyncio.to_thread(extract_pdf, req.data, req.force_ocr, req.ocr_lang) if pdf
          else await asyncio.to_thread(extract_image, req.data, req.ocr_lang))
    job.log("extract", "ok", _ms(t0), f"{ex.page_count} pages")
    ocr_conf = [p.ocr_confidence for p in ex.pages if p.ocr_confidence is not None]
    job.log("ocr", "ok", 0, f"{ex.ocr_pages} page(s) OCR'd" + (f", mean conf {sum(ocr_conf)/len(ocr_conf):.1f}" if ocr_conf else ""))
    # join ALL pages (even empty ones) so character offsets map back to pages exactly
    full_text = "\n\n".join(p.text for p in ex.pages)
    if len(full_text.strip()) < 30:
        raise ValueError("no extractable text (and OCR produced nothing)")

    # ---- language
    langs: dict[str, int] = {}
    for p in ex.pages:
        langs[p.language] = langs.get(p.language, 0) + 1
    primary_lang = max(langs, key=langs.get)
    job.log("language", "ok", 0, ", ".join(f"{k}:{v}" for k, v in langs.items()))

    # ---- NER on original text (needs real names to find them)
    t0 = _t()
    ner = await ner_client.extract_entities(full_text)
    job.log("ner", "ok" if not ner["fallback"] else "degraded", _ms(t0),
            f"{len(ner['entities'])} entities via {ner['engine']}" + (f" (fallback: {ner.get('error','')[:80]})" if ner["fallback"] else ""))

    # ---- PII masking (page by page, so page numbers stay intact)
    t0 = _t()
    page_offsets, off = [], 0
    for p in ex.pages:
        page_offsets.append(off)
        off += len(p.text) + 2
    findings_all: list[dict] = []
    masked_pages: list[str] = []
    for p, base in zip(ex.pages, page_offsets):
        ents = [
            {**e, "start": e["start"] - base, "end": e["end"] - base}
            for e in ner["entities"]
            if base <= e["start"] and e["end"] <= base + len(p.text)
        ]
        masked, findings = pii.mask_text(p.text, ents, mask_names=req.mask_names)
        masked_pages.append(masked)
        findings_all.extend({**f, "page": p.page} for f in findings)
    pii_counts: dict[str, int] = {}
    for f in findings_all:
        pii_counts[f["kind"]] = pii_counts.get(f["kind"], 0) + 1
    job.log("pii", "ok", _ms(t0), ", ".join(f"{k}:{v}" for k, v in pii_counts.items()) or "none found")

    # ---- legal references & citations
    t0 = _t()
    sec_refs = legal_refs.extract_sections(full_text)
    sections = legal_refs.summarize_sections(sec_refs)
    citations = legal_refs.extract_citations(full_text)
    case_numbers = legal_refs.extract_case_numbers(full_text)
    job.log("legal_refs", "ok", _ms(t0), f"{len(sections)} sections, {len(citations)} citations")

    # ---- chunk (on masked text)
    t0 = _t()
    # Keep the layout-derived paragraphs (needed for heading detection) and mask each one; person names
    # found by NER on that page are masked by string match so paragraph boundaries are never lost.
    paragraphs: list[Paragraph] = []
    name_labels = pii.NAME_LABELS_DEFAULT
    for p, base in zip(ex.pages, page_offsets):
        names = sorted({e["text"] for e in ner["entities"]
                        if req.mask_names and e["label"] in name_labels and base <= e["start"] < base + len(p.text)
                        and len(e["text"]) > 2}, key=len, reverse=True)
        for para in (p.paragraphs or [Paragraph(p.page, x) for x in p.text.split("\n\n") if x.strip()]):
            t, _ = pii.mask_text(para.text)
            for nm in names:
                t = t.replace(nm, "[PERSON]")
            paragraphs.append(Paragraph(p.page, t))
    chunks = chunk_paragraphs(paragraphs)
    job.log("chunk", "ok", _ms(t0), f"{len(chunks)} chunks")

    # ---- embed
    t0 = _t()
    vecs = await asyncio.to_thread(embedder.embed, [c.text for c in chunks])
    job.log("embed", "ok", _ms(t0), f"{len(vecs)} x {len(vecs[0]) if vecs else 0}d")

    # ---- classify (re-uses the first chunk embeddings' mean as the document vector)
    t0 = _t()
    import numpy as np

    doc_vec = np.mean(np.array(vecs[: min(6, len(vecs))]), axis=0) if vecs else None
    if doc_vec is not None:
        doc_vec = (doc_vec / (np.linalg.norm(doc_vec) + 1e-9)).tolist()
    cls = await asyncio.to_thread(classify.classify, full_text, doc_vec)
    job.log("classify", "ok", _ms(t0), f"{cls['label']} ({cls['confidence']})")

    # ---- index
    t0 = _t()
    coll = vector.PUBLIC if req.repo == "public" else vector.PRIVATE
    vector.delete_document(coll, req.doc_id, req.org_id)  # idempotent re-ingest
    ids = [f"{req.doc_id}:{c.index}" for c in chunks]
    metas = [{
        "doc_id": req.doc_id, "repo": req.repo, "org_id": req.org_id or "public", "owner_id": req.owner_id,
        "case_id": req.case_id, "title": req.title[:200], "filename": req.filename[:200], "doc_type": cls["label"],
        "page_start": c.page_start, "page_end": c.page_end, "section": c.section, "chunk_index": c.index,
        "para_start": c.para_start, "para_end": c.para_end, "language": primary_lang, "court": req.court,
        "year": req.year, "source": req.source, "approved": req.approved,
        "source_url": req.source_url, "decision_date": req.decision_date, "case_number": req.case_number,
    } for c in chunks]
    vector.upsert_chunks(coll, ids, [c.text for c in chunks], vecs, metas)
    job.log("index", "ok", _ms(t0), f"{len(ids)} vectors → {coll}")

    # Entity texts are persisted and displayed, so they must never carry raw identifiers (NER can tag an
    # Aadhaar or phone number as a person/other span). Mask each entity text and drop pure-identifier spans.
    safe_entities = []
    for e in ner["entities"]:
        masked_txt, f = pii.mask_text(e["text"])
        if f and not re.sub(r"\[[A-Z_]+\]|[\s,.;:-]", "", masked_txt):
            continue  # entity was nothing but an identifier
        safe_entities.append({**e, "text": masked_txt})
    ner["entities"] = safe_entities
    grouped = ner_client.group_entities(safe_entities)
    return {
        "doc_id": req.doc_id,
        "page_count": ex.page_count,
        "ocr_pages": ex.ocr_pages,
        "pdf_metadata": ex.metadata,
        "languages": langs,
        "language": primary_lang,
        "pages": [{"page": p.page, "method": p.method, "language": p.language, "chars": len(p.text),
                   "ocr_confidence": p.ocr_confidence} for p in ex.pages],
        "text": full_text,
        "masked_text": "\n\n".join(masked_pages),
        "page_texts": [{"page": p.page, "text": m} for p, m in zip(ex.pages, masked_pages)],
        "pii": {"counts": pii_counts, "findings": findings_all[:500]},
        "ner": {"engine": ner["engine"], "fallback": ner["fallback"], "grouped": grouped,
                "entities": ner["entities"][:2000]},
        "sections": sections,
        "citations": citations,
        "case_numbers": case_numbers,
        "suggested_metadata": metadata.suggest(full_text, grouped, case_numbers),
        "classification": cls,
        "chunks": [{"index": c.index, "page_start": c.page_start, "page_end": c.page_end, "section": c.section,
                    "words": c.word_count} for c in chunks],
        "collection": coll,
        "vector_count": len(ids),
    }
