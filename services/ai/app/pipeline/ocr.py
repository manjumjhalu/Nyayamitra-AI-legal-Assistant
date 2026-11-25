"""OCR engines. Tesseract is primary (eng + kan when the traineddata is present).
PaddleOCR is an optional extra (`uv sync --extra paddle`) used only if explicitly requested."""
from __future__ import annotations

import os
import shutil
from dataclasses import dataclass
from functools import lru_cache
from typing import BinaryIO

from PIL import Image, ImageOps

from ..config import get_settings


@dataclass
class OcrOutput:
    text: str
    confidence: float | None
    engine: str
    languages: str


@lru_cache
def _configure() -> str | None:
    import pytesseract

    s = get_settings()
    cmd = s.tesseract_cmd if s.tesseract_cmd and os.path.exists(s.tesseract_cmd) else shutil.which("tesseract")
    if not cmd:
        return None
    pytesseract.pytesseract.tesseract_cmd = cmd
    if s.tessdata_prefix:
        os.environ["TESSDATA_PREFIX"] = s.tessdata_prefix
    return cmd


def available() -> bool:
    return _configure() is not None


@lru_cache
def installed_languages() -> list[str]:
    if not available():
        return []
    import pytesseract

    try:
        return sorted(pytesseract.get_languages(config=""))
    except Exception:
        return []


def language_string() -> str:
    langs = installed_languages()
    chosen = [l for l in ("eng", "kan") if l in langs]
    return "+".join(chosen) if chosen else "eng"


def _prep(img: Image.Image) -> Image.Image:
    img = ImageOps.exif_transpose(img)
    img = img.convert("L")
    # upscale small scans; Tesseract works best around 300 DPI equivalent
    if min(img.size) < 1200:
        f = 1200 / min(img.size)
        img = img.resize((int(img.width * f), int(img.height * f)), Image.LANCZOS)
    return img


def ocr_image(fp: BinaryIO) -> OcrOutput:
    import pytesseract

    if not available():
        raise RuntimeError("Tesseract not available")
    img = _prep(Image.open(fp))
    lang = language_string()
    data = pytesseract.image_to_data(img, lang=lang, config="--psm 3", output_type=pytesseract.Output.DICT)
    confs = [float(c) for c, w in zip(data["conf"], data["text"]) if w.strip() and float(c) >= 0]
    # rebuild text with line structure
    lines: dict[tuple, list[str]] = {}
    for i, w in enumerate(data["text"]):
        if not w.strip():
            continue
        key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
        lines.setdefault(key, []).append(w)
    out, last_par = [], None
    for key in sorted(lines):
        par = key[:2]
        if last_par is not None and par != last_par:
            out.append("")
        out.append(" ".join(lines[key]))
        last_par = par
    return OcrOutput(
        text="\n".join(out),
        confidence=round(sum(confs) / len(confs), 2) if confs else None,
        engine="tesseract",
        languages=lang,
    )
