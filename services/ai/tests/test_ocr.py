"""OCR on image-only (scanned) PDFs, with character error rate (CER) as the accuracy metric."""
import io
import os

import pytest
from PIL import Image, ImageDraw, ImageFont

from app.pipeline import ocr
from app.pipeline.extract import extract_pdf

pytestmark = pytest.mark.skipif(not ocr.available(), reason="no OCR engine installed")

EN_LINES = [
    "FIRST INFORMATION REPORT",
    "FIR No. 112/2024 Police Station: Test Nagar",
    "Offence under Section 103(1) of the Bharatiya Nyaya Sanhita, 2023",
    "Date of occurrence: 13/08/2024 at about 10:30 PM near the bus stand.",
]
KN_LINES = ["ಪ್ರಥಮ ವರ್ತಮಾನ ವರದಿ", "ಪೊಲೀಸ್ ಠಾಣೆ ಬೆಂಗಳೂರು"]


def cer(ref: str, hyp: str) -> float:
    """Levenshtein distance / len(ref), whitespace-insensitive."""
    r, h = "".join(ref.split()), "".join(hyp.split())
    prev = list(range(len(h) + 1))
    for i, rc in enumerate(r, 1):
        cur = [i]
        for j, hc in enumerate(h, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (rc != hc)))
        prev = cur
    return prev[-1] / max(1, len(r))


def _page(lines, font_path, size=34) -> bytes:
    img = Image.new("RGB", (1654, 1100), "white")  # ~A4 width at 200 DPI
    d = ImageDraw.Draw(img)
    f = ImageFont.truetype(font_path, size)
    for i, line in enumerate(lines):
        d.text((90, 90 + i * 90), line, fill="black", font=f)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _scanned_pdf(pngs: list[bytes]) -> bytes:
    import pymupdf

    doc = pymupdf.open()
    for png in pngs:
        page = doc.new_page(width=595, height=396)
        page.insert_image(page.rect, stream=png)
    return doc.tobytes()


def test_scanned_english_pdf_is_ocrd_with_low_cer():
    pdf = _scanned_pdf([_page(EN_LINES, "C:/Windows/Fonts/arial.ttf")])
    ex = extract_pdf(pdf, ocr_lang="en")
    assert ex.ocr_pages == 1 and ex.pages[0].method == "ocr"
    err = cer("\n".join(EN_LINES), ex.pages[0].text)
    print(f"English OCR CER = {err:.3f}, conf = {ex.pages[0].ocr_confidence}")
    assert err < 0.05
    # line order is preserved, so legal reference extraction still works on OCR output
    from app.pipeline.legal_refs import extract_sections

    assert "BNS 103(1)" in {r.key() for r in extract_sections(ex.pages[0].text)}


@pytest.mark.skipif(not os.path.exists("C:/Windows/Fonts/tunga.ttf"), reason="Kannada font not installed")
def test_scanned_kannada_page_auto_detects_kannada():
    pdf = _scanned_pdf([_page(KN_LINES, "C:/Windows/Fonts/tunga.ttf", 40)])
    ex = extract_pdf(pdf, ocr_lang="auto")
    p = ex.pages[0]
    err = cer("\n".join(KN_LINES), p.text)
    print(f"Kannada OCR CER = {err:.3f}, conf = {p.ocr_confidence}, lang = {p.language}")
    assert p.language == "kn"
    assert err < 0.15
