"""OCR engines for scanned FIRs, charge sheets and photocopied orders.

Primary: PaddleOCR 3.x (pip-installable, no admin rights; `uv sync --extra paddle`).
  * English: PP-OCRv5_mobile_det + en_PP-OCRv5_mobile_rec
  * Kannada: PP-OCRv5_mobile_det + ka_PP-OCRv3_mobile_rec
  Model names must be passed explicitly: PaddleOCR ignores `lang` once any model name is set.
  oneDNN is disabled because paddle 3.3 on Windows CPU fails in the oneDNN executor
  ("ConvertPirAttribute2RuntimeAttribute not support").
Fallback: Tesseract (eng + kan) if installed.

Language selection (`lang`): "en", "kn", or "auto". Auto runs English first and re-runs with the
Kannada recogniser when English confidence is low, keeping whichever result scores better.
Measured on this laptop (CPU): ~4 s per A4 page for English, <1 s per Kannada line.
"""
from __future__ import annotations

import os
import shutil
import threading
from dataclasses import dataclass
from functools import lru_cache
from typing import BinaryIO

import numpy as np
from PIL import Image, ImageOps

from ..config import get_settings

os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")

PADDLE_MODELS = {
    "en": ("PP-OCRv5_mobile_det", "en_PP-OCRv5_mobile_rec"),
    "kn": ("PP-OCRv5_mobile_det", "ka_PP-OCRv3_mobile_rec"),
}
AUTO_RETRY_BELOW = 0.85  # mean English confidence under which we also try Kannada


@dataclass
class OcrOutput:
    text: str
    confidence: float | None  # 0–100 scale for both engines
    engine: str
    languages: str


# ------------------------------------------------------------------ PaddleOCR
_paddle_lock = threading.Lock()  # paddle predictors are not thread-safe
_paddle: dict[str, object] = {}


@lru_cache
def paddle_available() -> bool:
    try:
        import paddleocr  # noqa: F401

        return True
    except Exception:
        return False


def _paddle_pipeline(lang: str):
    if lang not in _paddle:
        from paddleocr import PaddleOCR

        det, rec = PADDLE_MODELS[lang]
        _paddle[lang] = PaddleOCR(
            text_detection_model_name=det, text_recognition_model_name=rec,
            use_doc_orientation_classify=False, use_doc_unwarping=False, use_textline_orientation=False,
            device="cpu", enable_mkldnn=False,
        )
    return _paddle[lang]


def _lines_from_polys(texts: list[str], scores: list[float], polys) -> list[tuple[float, float, float, str, float]]:
    rows = []
    for t, s, p in zip(texts, scores, polys):
        p = np.asarray(p)
        rows.append((float(p[:, 1].min()), float(p[:, 1].max()), float(p[:, 0].min()), t, float(s)))
    return rows


def _assemble(rows: list[tuple[float, float, float, str, float]]) -> str:
    """Rebuild reading order: group boxes into lines by vertical overlap, sort left→right, and insert
    a blank line where the vertical gap suggests a new paragraph."""
    if not rows:
        return ""
    rows.sort(key=lambda r: (r[0], r[2]))
    heights = sorted(r[1] - r[0] for r in rows)
    med_h = heights[len(heights) // 2] or 1.0
    lines: list[list] = []
    for r in rows:
        if lines and abs(((r[0] + r[1]) / 2) - lines[-1][0]) < med_h * 0.55:
            lines[-1][1].append(r)
        else:
            lines.append([(r[0] + r[1]) / 2, [r], r[0], r[1]])
        lines[-1][3] = max(lines[-1][3], r[1])
    out, prev_bottom = [], None
    for _, items, top, bottom in lines:
        if prev_bottom is not None and top - prev_bottom > med_h * 1.2:
            out.append("")
        out.append(" ".join(i[3] for i in sorted(items, key=lambda i: i[2])))
        prev_bottom = bottom
    return "\n".join(out)


def _paddle_run(img: Image.Image, lang: str) -> OcrOutput:
    arr = np.array(img.convert("RGB"))[:, :, ::-1]  # PaddleOCR expects BGR like OpenCV
    with _paddle_lock:
        res = _paddle_pipeline(lang).predict(arr)[0]
    texts, scores = list(res["rec_texts"]), [float(s) for s in res["rec_scores"]]
    rows = _lines_from_polys(texts, scores, res["rec_polys"])
    conf = (sum(scores) / len(scores) * 100) if scores else None
    return OcrOutput(_assemble(rows), round(conf, 2) if conf is not None else None, "paddleocr", lang)


# ------------------------------------------------------------------ Tesseract
@lru_cache
def _tesseract_cmd() -> str | None:
    try:
        import pytesseract
    except Exception:
        return None
    s = get_settings()
    cmd = s.tesseract_cmd if s.tesseract_cmd and os.path.exists(s.tesseract_cmd) else shutil.which("tesseract")
    if not cmd:
        return None
    pytesseract.pytesseract.tesseract_cmd = cmd
    if s.tessdata_prefix:
        os.environ["TESSDATA_PREFIX"] = s.tessdata_prefix
    return cmd


def tesseract_available() -> bool:
    return _tesseract_cmd() is not None


@lru_cache
def tesseract_languages() -> list[str]:
    if not tesseract_available():
        return []
    import pytesseract

    try:
        return sorted(pytesseract.get_languages(config=""))
    except Exception:
        return []


def _tesseract_run(img: Image.Image, lang: str) -> OcrOutput:
    import pytesseract

    langs = tesseract_languages()
    want = {"en": ["eng"], "kn": ["kan"], "auto": ["eng", "kan"]}[lang]
    chosen = "+".join(l for l in want if l in langs) or "eng"
    data = pytesseract.image_to_data(img, lang=chosen, config="--psm 3", output_type=pytesseract.Output.DICT)
    confs = [float(c) for c, w in zip(data["conf"], data["text"]) if w.strip() and float(c) >= 0]
    lines: dict[tuple, list[str]] = {}
    for i, w in enumerate(data["text"]):
        if w.strip():
            lines.setdefault((data["block_num"][i], data["par_num"][i], data["line_num"][i]), []).append(w)
    out, last_par = [], None
    for key in sorted(lines):
        if last_par is not None and key[:2] != last_par:
            out.append("")
        out.append(" ".join(lines[key]))
        last_par = key[:2]
    return OcrOutput("\n".join(out), round(sum(confs) / len(confs), 2) if confs else None, "tesseract", chosen)


# ------------------------------------------------------------------ public API
def available() -> bool:
    return paddle_available() or tesseract_available()


def status() -> dict:
    return {
        "available": available(),
        "primary": "paddleocr" if paddle_available() else ("tesseract" if tesseract_available() else None),
        "paddleocr": paddle_available(),
        "paddle_models": {k: list(v) for k, v in PADDLE_MODELS.items()},
        "tesseract": tesseract_available(),
        "tesseract_languages": tesseract_languages(),
    }


def _prep(img: Image.Image) -> Image.Image:
    img = ImageOps.exif_transpose(img).convert("RGB")
    if min(img.size) < 1000:  # upscale small scans/photos
        f = 1000 / min(img.size)
        img = img.resize((int(img.width * f), int(img.height * f)), Image.LANCZOS)
    return img


def _score(o: OcrOutput) -> float:
    return (o.confidence or 0) * min(1.0, len(o.text.strip()) / 40)


def ocr_image(fp: BinaryIO, lang: str = "auto") -> OcrOutput:
    if lang not in ("en", "kn", "auto"):
        lang = "auto"
    img = _prep(Image.open(fp))
    if paddle_available():
        if lang in ("en", "kn"):
            return _paddle_run(img, lang)
        en = _paddle_run(img, "en")
        if (en.confidence or 0) >= AUTO_RETRY_BELOW * 100 and en.text.strip():
            return en
        kn = _paddle_run(img, "kn")
        return kn if _score(kn) > _score(en) else en
    if tesseract_available():
        return _tesseract_run(img, lang)
    raise RuntimeError("No OCR engine available: install the paddle extra or Tesseract")


# backwards-compatible names used by health checks
def installed_languages() -> list[str]:
    langs = []
    if paddle_available():
        langs += ["en (paddle)", "kn (paddle)"]
    return langs + tesseract_languages()
