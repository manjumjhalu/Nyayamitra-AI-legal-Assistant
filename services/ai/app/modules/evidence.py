"""Evidence analysis: text extraction, OCR, image description, audio transcription, video metadata and
(authorised, opt-in) frame description, followed by entity/date extraction and indexing into the
org-scoped `evidence_private` Chroma collection.

Engines (all local, all pre-installed):
  * PDF text / scanned pages  -> existing PyMuPDF + PaddleOCR pipeline (pipeline.extract)
  * image description         -> vision-capable Ollama model (default qwen3.5:4b)
  * audio transcription       -> faster-whisper large-v3 from the local Hugging Face cache (never downloaded)
  * audio/video metadata      -> ffprobe; frames -> ffmpeg
  * entities                  -> OpenNyAI NER service (rule fallback is reported as such)
This is evidence MANAGEMENT support. It does not authenticate evidence or decide admissibility."""
from __future__ import annotations

import asyncio
import base64
import glob
import io
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import httpx

from ..config import get_settings
from ..models import embedder
from ..pipeline import legal_refs
from ..pipeline.extract import extract_image, extract_pdf
from ..pipeline.ner_client import extract_entities, group_entities
from ..rag.analysis import timeline as rule_timeline
from ..store import vector

VISION_PROMPT = (
    "Describe objectively what is visible in this image for an evidence register: objects, setting, any visible text, "
    "dates or timestamps, vehicles, documents and visible damage. Do not identify any person by name, do not guess "
    "identity, age, caste or religion, and do not draw conclusions about guilt or events. Use 3-6 short sentences."
)


def _ffbin(name: str) -> str | None:
    p = shutil.which(name)
    if p:
        return p
    local = os.environ.get("LOCALAPPDATA", "")
    hits = glob.glob(os.path.join(local, "Microsoft", "WinGet", "Packages", "*FFmpeg*", "*", "bin", f"{name}.exe"))
    return hits[0] if hits else None


def tools_status() -> dict:
    whisper_cached = bool(glob.glob(str(Path.home() / ".cache" / "huggingface" / "hub" / "models--Systran--faster-whisper-large-v3" / "snapshots" / "*" / "model.bin")))
    try:
        import faster_whisper  # noqa: F401

        fw = True
    except Exception:
        fw = False
    return {"ffmpeg": _ffbin("ffmpeg"), "ffprobe": _ffbin("ffprobe"), "faster_whisper": fw, "whisper_model_cached": whisper_cached,
            "vision_model": get_settings().llm_fallback_model}


# ------------------------------------------------------------------ whisper
_wlock = threading.Lock()
_whisper = None


def _whisper_model():
    global _whisper
    if _whisper is None:
        from faster_whisper import WhisperModel

        dev = os.environ.get("WHISPER_DEVICE", "cpu")
        compute = "int8" if dev == "cpu" else "float16"
        # local_files_only: never download weights during evidence processing
        _whisper = WhisperModel("large-v3", device=dev, compute_type=compute, local_files_only=True)
    return _whisper


def transcribe(path: str, language: str | None = None) -> dict:
    t0 = time.perf_counter()
    with _wlock:
        global _whisper
        try:
            m = _whisper_model()
            segs, info = m.transcribe(path, language=language, vad_filter=True, beam_size=1)
            segments = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segs]
        finally:
            _whisper = None  # release ~3 GB RAM between jobs on a 16 GB laptop
    return {"engine": "faster-whisper large-v3 (local)", "language": info.language, "language_probability": round(info.language_probability, 3),
            "duration_s": round(info.duration, 2), "segments": segments, "text": " ".join(s["text"] for s in segments),
            "ms": int((time.perf_counter() - t0) * 1000)}


# ------------------------------------------------------------------ ffprobe / frames
def probe(path: str) -> dict:
    exe = _ffbin("ffprobe")
    if not exe:
        raise RuntimeError("ffprobe not found (install FFmpeg)")
    out = subprocess.run([exe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
                         capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(f"ffprobe failed: {out.stderr[:200]}")
    d = json.loads(out.stdout or "{}")
    fmt = d.get("format", {})
    streams = [{k: s.get(k) for k in ("codec_type", "codec_name", "width", "height", "sample_rate", "channels", "r_frame_rate", "duration")}
               for s in d.get("streams", [])]
    tags = {k: v for k, v in (fmt.get("tags") or {}).items() if k.lower() in ("creation_time", "encoder", "com.apple.quicktime.make",
                                                                                 "com.apple.quicktime.model", "location", "com.android.version")}
    return {"format": fmt.get("format_long_name"), "duration_s": float(fmt["duration"]) if fmt.get("duration") else None,
            "bit_rate": fmt.get("bit_rate"), "size": fmt.get("size"), "streams": streams, "tags": tags}


def frames(path: str, duration: float | None, n: int = 4) -> list[tuple[float, bytes]]:
    exe = _ffbin("ffmpeg")
    if not exe:
        raise RuntimeError("ffmpeg not found")
    dur = duration or 0
    times = [round(dur * (i + 1) / (n + 1), 2) for i in range(n)] if dur > 0 else [0.0]
    out = []
    with tempfile.TemporaryDirectory() as td:
        for i, ts in enumerate(times):
            fp = os.path.join(td, f"f{i}.jpg")
            subprocess.run([exe, "-v", "error", "-ss", str(ts), "-i", path, "-frames:v", "1", "-vf", "scale='min(1024,iw)':-2", "-y", fp],
                           capture_output=True, timeout=60)
            if os.path.exists(fp):
                out.append((ts, Path(fp).read_bytes()))
    return out


# ------------------------------------------------------------------ vision
async def describe_image(img: bytes) -> dict:
    s = get_settings()
    model = os.environ.get("VISION_MODEL", s.llm_fallback_model)
    t0 = time.perf_counter()
    payload = {"model": model, "stream": False, "think": False, "keep_alive": s.llm_keep_alive,
               "options": {"temperature": 0.1, "num_predict": 300, "num_ctx": 4096},
               "messages": [{"role": "user", "content": VISION_PROMPT, "images": [base64.b64encode(img).decode()]}]}
    async with httpx.AsyncClient(timeout=httpx.Timeout(300, connect=5)) as c:
        r = await c.post(f"{s.ollama_url.rstrip('/')}/api/chat", json=payload)
        r.raise_for_status()
        d = r.json()
    text = (d.get("message") or {}).get("content", "").strip()
    if not text:
        raise RuntimeError(f"vision model {model} returned no description")
    return {"engine": f"{model} (vision, local)", "text": text, "ms": int((time.perf_counter() - t0) * 1000)}


def exif(img: bytes) -> dict:
    try:
        from PIL import ExifTags, Image

        im = Image.open(io.BytesIO(img))
        raw = im.getexif()
        named = {ExifTags.TAGS.get(k, str(k)): v for k, v in raw.items()}
        keep = {k: str(named[k])[:100] for k in ("DateTime", "DateTimeOriginal", "Make", "Model", "Software") if k in named}
        keep["width"], keep["height"] = im.size
        keep["has_gps"] = 34853 in raw
        return keep
    except Exception as exc:
        return {"error": str(exc)[:120]}


# ------------------------------------------------------------------ main entry
async def analyze(data: bytes, mime: str, filename: str, *, evidence_id: str, org_id: str, case_id: str,
                  ocr_lang: str = "auto", describe: bool = True, transcribe_audio: bool = True, analyze_frames: bool = False) -> dict:
    t0 = time.perf_counter()
    steps: list[dict] = []
    res: dict = {"kind": None, "text": "", "pages": [], "description": None, "transcript": None, "media": None, "frames": [], "exif": None}

    def step(name: str, ok: bool, ms: int, detail: str = ""):
        steps.append({"step": name, "ok": ok, "ms": ms, "detail": detail[:300]})

    ext = Path(filename).suffix.lower() or ".bin"
    if mime == "application/pdf":
        res["kind"] = "document"
        t = time.perf_counter()
        ex = await asyncio.to_thread(extract_pdf, data, False, ocr_lang)
        res["pages"] = [{"page": p.page, "text": p.text, "method": p.method} for p in ex.pages]
        res["text"] = ex.full_text
        step("pdf_text_extraction", True, int((time.perf_counter() - t) * 1000), f"{ex.page_count} pages, {ex.ocr_pages} via OCR")
    elif mime.startswith("image/"):
        res["kind"] = "image"
        res["exif"] = exif(data)
        t = time.perf_counter()
        try:
            ex = await asyncio.to_thread(extract_image, data, ocr_lang)
            res["text"] = ex.full_text
            res["pages"] = [{"page": 1, "text": ex.full_text, "method": "ocr"}]
            step("ocr", True, int((time.perf_counter() - t) * 1000), f"{len(ex.full_text)} characters")
        except Exception as exc:
            step("ocr", False, int((time.perf_counter() - t) * 1000), f"{type(exc).__name__}: {exc}")
        if describe:
            t = time.perf_counter()
            try:
                res["description"] = await describe_image(data)
                step("image_description", True, int((time.perf_counter() - t) * 1000), res["description"]["engine"])
            except Exception as exc:
                step("image_description", False, int((time.perf_counter() - t) * 1000), f"{type(exc).__name__}: {exc}")
    elif mime.startswith("audio/") or mime.startswith("video/"):
        res["kind"] = "audio" if mime.startswith("audio/") else "video"
        with tempfile.TemporaryDirectory() as td:
            fp = os.path.join(td, "media" + ext)
            Path(fp).write_bytes(data)
            t = time.perf_counter()
            try:
                res["media"] = await asyncio.to_thread(probe, fp)
                step("media_metadata", True, int((time.perf_counter() - t) * 1000), f"duration {res['media'].get('duration_s')} s")
            except Exception as exc:
                step("media_metadata", False, int((time.perf_counter() - t) * 1000), str(exc))
            has_audio = any(s.get("codec_type") == "audio" for s in (res["media"] or {}).get("streams", [])) if res["media"] else True
            if transcribe_audio and has_audio:
                t = time.perf_counter()
                try:
                    res["transcript"] = await asyncio.to_thread(transcribe, fp)
                    res["text"] = res["transcript"]["text"]
                    res["pages"] = [{"page": 1, "text": res["text"], "method": "transcript"}]
                    step("audio_transcription", True, int((time.perf_counter() - t) * 1000), f"{len(res['transcript']['segments'])} segments, language {res['transcript']['language']}")
                except Exception as exc:
                    step("audio_transcription", False, int((time.perf_counter() - t) * 1000), f"{type(exc).__name__}: {exc}")
            elif not has_audio:
                step("audio_transcription", False, 0, "no audio stream")
            if res["kind"] == "video" and analyze_frames:
                t = time.perf_counter()
                try:
                    shots = await asyncio.to_thread(frames, fp, (res["media"] or {}).get("duration_s"))
                    for ts, img in shots:
                        try:
                            dsc = await describe_image(img)
                            res["frames"].append({"t": ts, "description": dsc["text"], "engine": dsc["engine"]})
                        except Exception as exc:
                            res["frames"].append({"t": ts, "error": f"{type(exc).__name__}: {exc}"[:200]})
                    step("frame_analysis", any("description" in f for f in res["frames"]), int((time.perf_counter() - t) * 1000), f"{len(shots)} frames sampled")
                except Exception as exc:
                    step("frame_analysis", False, int((time.perf_counter() - t) * 1000), str(exc))
    else:
        raise ValueError(f"unsupported evidence type {mime}")

    # entities, dates and sections from whatever text we have
    text = res["text"] or ""
    analysis_text = "\n\n".join(x for x in [text, (res["description"] or {}).get("text", ""),
                                             " ".join(f.get("description", "") for f in res["frames"])] if x)
    ents, dates, sections = {}, [], []
    if text.strip():
        t = time.perf_counter()
        ner = await extract_entities(text[:300_000])
        ents = {k: v[:30] for k, v in group_entities(ner["entities"]).items()}
        step("entity_extraction", True, int((time.perf_counter() - t) * 1000), ner["engine"] + (" (fallback)" if ner.get("fallback") else ""))
        dates = rule_timeline(res["pages"] or [{"page": 1, "text": text}])[:100]
        sections = legal_refs.summarize_sections(legal_refs.extract_sections(text))[:40]

    # index for semantic search (org + case scoped)
    vectors = 0
    if analysis_text.strip():
        t = time.perf_counter()
        try:
            words = analysis_text.split()
            chunks = [" ".join(words[i : i + 220]) for i in range(0, len(words), 200)][:400]
            embs = embedder.embed(chunks)
            vector.collection(vector.EVIDENCE).delete(where={"$and": [{"org_id": {"$eq": org_id}}, {"evidence_id": {"$eq": evidence_id}}]})
            vector.upsert_chunks(vector.EVIDENCE, [f"{evidence_id}:{i}" for i in range(len(chunks))], chunks, embs,
                                 [{"org_id": org_id, "case_id": case_id, "evidence_id": evidence_id, "chunk": i} for i in range(len(chunks))])
            vectors = len(chunks)
            step("semantic_index", True, int((time.perf_counter() - t) * 1000), f"{vectors} chunks (InLegal-SBERT)")
        except Exception as exc:
            step("semantic_index", False, int((time.perf_counter() - t) * 1000), f"{type(exc).__name__}: {exc}")

    res.update(entities=ents, dates=dates, sections=sections, vectors=vectors, steps=steps,
               total_ms=int((time.perf_counter() - t0) * 1000),
               disclaimer="Automated extraction for evidence management. It does not authenticate the evidence or establish admissibility.")
    return res


def search(query: str, org_id: str, case_ids: list[str] | None, k: int = 20) -> list[dict]:
    where = vector.build_where(vector.EVIDENCE, org_id, extra={"case_id": case_ids} if case_ids else None)
    hits = vector.query(vector.EVIDENCE, embedder.embed_query(query), k, where)
    return [{"evidence_id": h["meta"].get("evidence_id"), "case_id": h["meta"].get("case_id"), "score": round(h["dense_score"], 4), "text": h["text"][:500]} for h in hits]


def related_documents(text: str, org_id: str, doc_ids: list[str], k: int = 8) -> list[dict]:
    if not doc_ids or not text.strip():
        return []
    where = vector.build_where(vector.PRIVATE, org_id, doc_ids=doc_ids)
    hits = vector.query(vector.PRIVATE, embedder.embed_query(text[:3000]), max(k * 3, 10), where)
    best: dict[str, dict] = {}
    for h in hits:
        d = h["meta"].get("doc_id")
        if d and (d not in best or h["dense_score"] > best[d]["score"]):
            best[d] = {"document_id": d, "score": round(h["dense_score"], 4), "page": h["meta"].get("page_start"), "passage": h["text"][:300]}
    return sorted(best.values(), key=lambda x: -x["score"])[:k]
