"""Internal endpoints for the advanced modules. Only the Node API calls these (internal token), after it has
authenticated the user and authorised the case / document / evidence scope."""
from __future__ import annotations

import base64
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from ..security import require_internal_token
from . import citations, compare, evidence, reports, timeline_ai

router = APIRouter(prefix="/modules", dependencies=[Depends(require_internal_token)])


class PagesIn(BaseModel):
    page_texts: list[dict] = Field(max_length=5000)
    title: str = ""
    doc_type: str = ""
    use_llm: bool = True


@router.post("/timeline/extract")
async def timeline_extract(body: PagesIn):
    if not body.page_texts:
        raise HTTPException(422, "document has no text")
    return await timeline_ai.extract(body.page_texts, body.title, body.doc_type, body.use_llm)


class CompareDoc(BaseModel):
    title: str = ""
    page_texts: list[dict] = Field(max_length=5000)


class CompareIn(BaseModel):
    a: CompareDoc
    b: CompareDoc
    use_ner: bool = True
    use_llm: bool = True


@router.post("/compare")
async def compare_docs(body: CompareIn):
    try:
        return await compare.compare(body.a.model_dump(), body.b.model_dump(), body.use_ner, body.use_llm)
    except ValueError as e:
        raise HTTPException(422, str(e))


@router.post("/citations/extract")
async def citations_extract(body: PagesIn):
    return citations.extract(body.page_texts)


class TreatIn(BaseModel):
    sentence: str = Field(min_length=1, max_length=5000)


@router.post("/citations/treatment")
async def citation_treatment(body: TreatIn):
    return citations.treatment_from_sentence(body.sentence)


@router.get("/evidence/tools")
async def evidence_tools():
    return evidence.tools_status()


@router.post("/evidence/analyze")
async def evidence_analyze(
    file: UploadFile = File(...),
    mime: str = Form(...),
    evidence_id: str = Form(...),
    org_id: str = Form(...),
    case_id: str = Form(...),
    ocr_lang: Literal["auto", "en", "kn"] = Form("auto"),
    describe: bool = Form(True),
    transcribe: bool = Form(True),
    analyze_frames: bool = Form(False),
):
    data = await file.read()
    try:
        return await evidence.analyze(data, mime, file.filename or "evidence", evidence_id=evidence_id, org_id=org_id, case_id=case_id,
                                      ocr_lang=ocr_lang, describe=describe, transcribe_audio=transcribe, analyze_frames=analyze_frames)
    except ValueError as e:
        raise HTTPException(422, str(e))


class EvSearchIn(BaseModel):
    query: str = Field(min_length=2, max_length=1000)
    org_id: str
    case_ids: list[str] | None = None
    k: int = Field(default=20, ge=1, le=50)


@router.post("/evidence/search")
async def evidence_search(body: EvSearchIn):
    return {"hits": evidence.search(body.query, body.org_id, body.case_ids, body.k)}


class RelatedIn(BaseModel):
    text: str = Field(max_length=200_000)
    org_id: str
    doc_ids: list[str]


@router.post("/evidence/related")
async def evidence_related(body: RelatedIn):
    return {"documents": evidence.related_documents(body.text, body.org_id, body.doc_ids)}


class JudgeDoc(BaseModel):
    doc_id: str
    title: str = ""
    doc_type: str | None = None


class JudgeCaseIn(BaseModel):
    org_id: str
    docs: list[JudgeDoc] = Field(min_length=1, max_length=200)
    case: dict = Field(default_factory=dict)


@router.post("/judge/brief")
async def judge_brief(body: JudgeCaseIn):
    from . import judicial
    try:
        return await judicial.case_brief(body.org_id, [d.model_dump() for d in body.docs], body.case)
    except LookupError as e:
        raise HTTPException(409, str(e))


@router.post("/judge/arguments")
async def judge_arguments(body: JudgeCaseIn):
    from . import judicial
    try:
        return await judicial.argument_analysis(body.org_id, [d.model_dump() for d in body.docs], body.case)
    except LookupError as e:
        raise HTTPException(409, str(e))


class PageIn(BaseModel):
    text: str = Field(max_length=200_000)
    page: int = Field(ge=1)
    title: str = ""


@router.post("/judge/page-summary")
async def judge_page_summary(body: PageIn):
    from . import judicial
    return await judicial.page_summary(body.text, body.page, body.title)


class DraftAssistIn(JudgeCaseIn):
    section: Literal["case_details", "background", "procedural_history", "issues", "submissions", "evidence_considered",
                     "legal_provisions", "analysis", "findings", "conclusion"]
    kind: Literal["order", "judgment", "procedural_directions"] = "order"
    instructions: str = Field(default="", max_length=2000)
    verified_citations: list[dict] = Field(default_factory=list, max_length=50)


@router.post("/judge/draft-section")
async def judge_draft_section(body: DraftAssistIn):
    from . import judicial
    try:
        return await judicial.draft_section(body.section, body.kind, body.org_id, [d.model_dump() for d in body.docs], body.case,
                                            body.instructions, body.verified_citations)
    except LookupError as e:
        raise HTTPException(409, str(e))


class AnonIn(BaseModel):
    page_texts: list[dict] = Field(max_length=5000)
    mask_types: list[str] | None = None
    custom_terms: list[str] = Field(default_factory=list, max_length=200)
    keep_values: list[str] = Field(default_factory=list, max_length=2000)
    extra_values: list[dict] = Field(default_factory=list, max_length=500)
    use_ner: bool = True


@router.post("/anonymize")
async def anonymize_doc(body: AnonIn):
    from . import anonymize
    return await anonymize.anonymize(body.page_texts, body.mask_types, body.custom_terms, body.keep_values, body.extra_values, body.use_ner)


@router.post("/extract-pages")
async def extract_pages(file: UploadFile = File(...), mime: str = Form(...), ocr_lang: Literal["auto", "en", "kn"] = Form("auto")):
    """Original (unmasked) per-page text of a stored file, for anonymisation. Nothing is persisted here."""
    import asyncio

    from ..pipeline.extract import extract_image, extract_pdf
    data = await file.read()
    ex = await asyncio.to_thread(extract_pdf, data, False, ocr_lang) if mime == "application/pdf" else await asyncio.to_thread(extract_image, data, ocr_lang)
    return {"pages": [{"page": p.page, "text": p.text, "method": p.method} for p in ex.pages], "page_count": ex.page_count, "ocr_pages": ex.ocr_pages}


class TranslateIn(BaseModel):
    text: str = Field(min_length=2, max_length=1000)


@router.post("/multilingual/translate-query")
async def ml_translate(body: TranslateIn):
    from . import multilingual
    return await multilingual.translate_query(body.text)


class MlSummaryIn(BaseModel):
    page_texts: list[dict] = Field(max_length=5000)
    language: Literal["en", "kn", "hi"]
    title: str = ""


@router.post("/multilingual/summary")
async def ml_summary(body: MlSummaryIn):
    from . import multilingual
    try:
        return await multilingual.summarize(body.page_texts, body.language, body.title)
    except ValueError as e:
        raise HTTPException(422, str(e))


class ReportIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    subtitle: str = Field(default="", max_length=600)
    sections: list[dict] = Field(max_length=200)
    format: Literal["pdf", "docx"] = "pdf"
    footer: str = Field(default="", max_length=300)


@router.post("/report")
async def report(body: ReportIn):
    data = reports.render(body.title, body.subtitle, body.sections, body.format, body.footer)
    return {"base64": base64.b64encode(data).decode(), "format": body.format, "bytes": len(data)}
