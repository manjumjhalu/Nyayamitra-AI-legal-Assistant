"""PaddleOCR through the production OCR wrapper (services/ai/app/pipeline/ocr.py), so the exact engine and
models the app uses are tested. CER / WER / completeness only where reference text exists."""
from __future__ import annotations

import io
import sys
import time

from metrics.metric_calculator import NOT_EVALUATED, cer, completeness, latency_stats, mean, wer

from .common import ROOT, Result, load_dataset, say, select

FONTS = {"en": "C:/Windows/Fonts/arial.ttf", "kn": "C:/Windows/Fonts/tunga.ttf"}


def _render(text: str, lang: str, degrade: str):
    from PIL import Image, ImageDraw, ImageFilter, ImageFont

    font = ImageFont.truetype(FONTS[lang], 34 if lang == "en" else 40)
    lines = text.split("\n")
    img = Image.new("RGB", (1654, 140 + 70 * len(lines)), "white")
    d = ImageDraw.Draw(img)
    for i, line in enumerate(lines):
        d.text((80, 70 + i * 70), line, fill="black", font=font)
    if degrade == "scan":
        import random

        rnd = random.Random(7)  # deterministic "photocopy" noise
        px = img.load()
        for _ in range(int(img.width * img.height * 0.01)):
            x, y = rnd.randrange(img.width), rnd.randrange(img.height)
            px[x, y] = (110, 110, 110)
        img = img.filter(ImageFilter.GaussianBlur(0.8)).convert("L").point(lambda v: 255 if v > 175 else int(v * 0.6)).convert("RGB")
    elif degrade == "rotate":
        img = img.rotate(1.5, expand=True, fillcolor="white")
    return img


def evaluate(mode: str) -> Result:
    r = Result(key="paddleocr", name="PaddleOCR", role="Optical character recognition (scanned legal documents)")
    sys.path.insert(0, str(ROOT / "services" / "ai"))
    try:
        from app.pipeline import ocr  # production wrapper
    except Exception as e:
        r.status = "FAILED"
        r.error(f"cannot import the production OCR module: {e}")
        return r
    st = ocr.status()
    r.details["engine_status"] = st
    if not st.get("paddleocr"):
        r.status = "NOT INSTALLED"
        r.notes.append("paddleocr is not installed in the AI environment (uv sync --extra paddle).")
        return r
    r.model = "PaddleOCR 3.x: " + ", ".join(f"{k}: {'+'.join(v)}" for k, v in st["paddle_models"].items())
    r.location = "services/ai (production OCR wrapper)"
    ds = load_dataset("ocr_ground_truth")
    items = select(ds["items"], ds.get("quick_ids"), mode)
    rows, lat, cers, wers, comps, ok = [], [], [], [], [], 0
    for it in items:
        try:
            if it["kind"] == "rendered":
                img = _render(it["text"], it["lang"], it["degrade"])
                ref = it["text"]
                label = f"rendered ({it['lang']}, {it['degrade']})"
            else:
                import pymupdf

                path = ROOT / it["path"]
                if not path.exists():
                    rows.append({"id": it["id"], "skipped": f"{it['path']} not found"})
                    r.notes.append(f"{it['id']}: real PDF sample not found; skipped")
                    continue
                doc = pymupdf.open(path)
                page = doc[it["page"] - 1]
                ref = page.get_text()
                from PIL import Image

                pix = page.get_pixmap(dpi=200)
                img = Image.open(io.BytesIO(pix.tobytes("png"))).convert("RGB")
                label = f"real court PDF page {it['page']} (200 dpi), text layer as reference"
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            buf.seek(0)
            t0 = time.perf_counter()
            out = ocr.ocr_image(buf, it["lang"])
            ms = (time.perf_counter() - t0) * 1000
            ok += 1 if out.text.strip() else 0
            lat.append(ms)
            row = {"id": it["id"], "sample": label, "latency_ms": round(ms), "confidence": out.confidence, "engine": out.engine,
                   "languages": out.languages, "ocr_text": out.text[:1500]}
            if ref and ref.strip():
                c, w, cp = cer(ref, out.text), wer(ref, out.text), completeness(ref, out.text)
                cers.append(c), wers.append(w), comps.append(cp)
                row.update({"cer": round(c, 4), "wer": round(w, 4), "completeness": round(cp, 4), "reference": ref[:1500]})
            else:
                row.update({"cer": NOT_EVALUATED, "wer": NOT_EVALUATED})
            if isinstance(row.get("wer"), float) and row["wer"] >= 0.5 and row["cer"] < 0.2:
                n_ref, n_out = len(ref.split()), len(out.text.split())
                r.notes.append(f"{it['id']} ({label}): characters mostly correct (CER {row['cer']:.1%}) but word boundaries lost "
                               f"({n_ref} reference words -> {n_out} OCR tokens), hence the high WER.")
            rows.append(row)
            say(f"      {it['id']} {label}: {ms/1000:4.1f}s  CER {row.get('cer')}  WER {row.get('wer')}", "dim")
        except Exception as e:
            rows.append({"id": it["id"], "error": str(e)})
            r.error(f"{it['id']}: {e}")
    attempted = len([x for x in rows if "skipped" not in x])
    s = latency_stats(lat)
    r.metric("ocr_success_rate", round(ok / attempted, 3) if attempted else None, "0-1", f"{ok}/{attempted} samples produced text")
    r.metric("mean_cer", round(mean(cers), 4) if cers else NOT_EVALUATED, "0-1 (lower is better)")
    r.metric("mean_wer", round(mean(wers), 4) if wers else NOT_EVALUATED, "0-1 (lower is better)")
    r.metric("mean_completeness", round(mean(comps), 4) if comps else NOT_EVALUATED, "0-1", "share of reference words recovered")
    r.metric("extraction_time_avg_ms", s.get("avg_ms"), "ms", "per image, CPU")
    r.details.update({"samples": rows, "device": "cpu", "dataset_provenance": ds["provenance"]})
    r.matrix = {"quality": f"CER {mean(cers):.1%} / WER {mean(wers):.1%}" if cers else NOT_EVALUATED, "precision": "N/A", "recall": "N/A",
                "f1": "N/A", "latency_ms": s.get("avg_ms", NOT_EVALUATED)}
    r.status = "WORKING" if ok == attempted and attempted else ("PARTIAL" if ok else "FAILED")
    return r
