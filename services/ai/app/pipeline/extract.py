"""PDF text extraction with page-level OCR fallback.

Each page is first read with PyMuPDF. Pages whose text layer is missing or too thin (scanned FIRs,
photocopied judgments) are rasterised and passed to Tesseract (eng + kan when installed).
Page numbers are always preserved (1-based).
"""
from __future__ import annotations

import io
import re
import time
from dataclasses import dataclass, field

import pymupdf as fitz

from ..config import get_settings
from . import ocr
from .language import detect_language


@dataclass
class Paragraph:
    page: int
    text: str


@dataclass
class PageResult:
    page: int
    text: str
    method: str  # "text" | "ocr" | "empty"
    language: str
    ocr_confidence: float | None = None
    paragraphs: list[Paragraph] = field(default_factory=list)


@dataclass
class ExtractionResult:
    pages: list[PageResult]
    page_count: int
    ocr_pages: int
    metadata: dict
    ms: int

    @property
    def full_text(self) -> str:
        return "\n\n".join(p.text for p in self.pages if p.text)


_WS = re.compile(r"[ \t ]+")
_HYPHEN_BREAK = re.compile(r"(\w)-\n(\w)")


def _clean(text: str) -> str:
    text = text.replace("\r", "")
    text = _HYPHEN_BREAK.sub(r"\1\2", text)
    text = _WS.sub(" ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _paragraphs_from_blocks(page: "fitz.Page", page_no: int) -> list[Paragraph]:
    paras: list[Paragraph] = []
    # blocks: (x0, y0, x1, y1, text, block_no, block_type); type 0 = text
    for b in sorted(page.get_text("blocks"), key=lambda b: (round(b[1], 1), b[0])):
        if b[6] != 0:
            continue
        t = _clean(b[4]).replace("\n", " ")
        if t:
            paras.append(Paragraph(page=page_no, text=t))
    return paras


def _paragraphs_from_text(text: str, page_no: int) -> list[Paragraph]:
    parts = re.split(r"\n\s*\n", text)
    out = []
    for p in parts:
        t = " ".join(p.split())
        if t:
            out.append(Paragraph(page=page_no, text=t))
    return out


def is_pdf(data: bytes) -> bool:
    return data[:5] == b"%PDF-"


def extract_pdf(data: bytes, force_ocr: bool = False, ocr_lang: str = "auto") -> ExtractionResult:
    s = get_settings()
    t0 = time.perf_counter()
    doc = fitz.open(stream=data, filetype="pdf")
    if doc.needs_pass:
        raise ValueError("PDF is password protected")
    pages: list[PageResult] = []
    ocr_pages = 0
    for i, page in enumerate(doc):
        page_no = i + 1
        raw = page.get_text("text") or ""
        text = _clean(raw)
        needs_ocr = force_ocr or len(text) < s.ocr_min_chars_per_page
        if needs_ocr and ocr.available():
            pix = page.get_pixmap(dpi=s.ocr_dpi)
            img_bytes = pix.tobytes("png")
            o = ocr.ocr_image(io.BytesIO(img_bytes), ocr_lang)
            if len(o.text.strip()) > len(text):
                ocr_pages += 1
                ocr_text = _clean(o.text)
                pages.append(
                    PageResult(
                        page=page_no,
                        text=ocr_text,
                        method="ocr",
                        language=detect_language(ocr_text),
                        ocr_confidence=o.confidence,
                        paragraphs=_paragraphs_from_text(ocr_text, page_no),
                    )
                )
                continue
        pages.append(
            PageResult(
                page=page_no,
                text=text,
                method="text" if text else "empty",
                language=detect_language(text),
                paragraphs=_paragraphs_from_blocks(page, page_no) if text else [],
            )
        )
    meta = {k: v for k, v in (doc.metadata or {}).items() if v}
    result = ExtractionResult(
        pages=pages,
        page_count=doc.page_count,
        ocr_pages=ocr_pages,
        metadata=meta,
        ms=int((time.perf_counter() - t0) * 1000),
    )
    doc.close()
    return result


def extract_image(data: bytes, ocr_lang: str = "auto") -> ExtractionResult:
    """Single scanned image (JPG/PNG/TIFF) → one OCR page."""
    t0 = time.perf_counter()
    if not ocr.available():
        raise RuntimeError("OCR engine not available; install the paddle extra or Tesseract")
    o = ocr.ocr_image(io.BytesIO(data), ocr_lang)
    text = _clean(o.text)
    page = PageResult(
        page=1,
        text=text,
        method="ocr",
        language=detect_language(text),
        ocr_confidence=o.confidence,
        paragraphs=_paragraphs_from_text(text, 1),
    )
    return ExtractionResult([page], 1, 1, {}, int((time.perf_counter() - t0) * 1000))
