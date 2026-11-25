"""OpenNyAI legal NER worker. CPU-only so the GPU stays free for the LLM.

Long documents are split on paragraph boundaries into ~2,500-character windows (the roberta-base
transformer works on 512-token spans) and entity offsets are mapped back to the full text.
"""
from __future__ import annotations

import hmac
import os
import threading
import time
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

load_dotenv(Path(__file__).resolve().parents[2] / ".env")
TOKEN = os.getenv("INTERNAL_SERVICE_TOKEN", "")
MODEL_NAME = os.getenv("NER_MODEL", "en_legal_ner_trf")
WINDOW = 2500

app = FastAPI(title="NyayaMitra Legal NER")
_nlp = None
_lock = threading.Lock()
_load_error: str | None = None


def nlp():
    global _nlp, _load_error
    with _lock:
        if _nlp is None:
            try:
                import spacy

                _nlp = spacy.load(MODEL_NAME)
            except Exception as exc:
                _load_error = str(exc)[:300]
                raise
        return _nlp


class NerIn(BaseModel):
    text: str


def windows(text: str):
    start = 0
    n = len(text)
    while start < n:
        end = min(n, start + WINDOW)
        if end < n:
            cut = text.rfind("\n", start + WINDOW // 2, end)
            if cut == -1:
                cut = text.rfind(". ", start + WINDOW // 2, end)
            if cut != -1:
                end = cut + 1
        yield start, text[start:end]
        start = end


@app.on_event("startup")
def _warmup():
    threading.Thread(target=lambda: (nlp(), None), daemon=True).start()


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL_NAME, "loaded": _nlp is not None, "error": _load_error}


@app.post("/ner")
def ner(body: NerIn, x_internal_token: str = Header(default="")):
    if not TOKEN or not hmac.compare_digest(x_internal_token.encode(), TOKEN.encode()):
        raise HTTPException(401, "invalid internal token")
    t0 = time.perf_counter()
    model = nlp()
    parts = list(windows(body.text))
    ents = []
    for (offset, _), doc in zip(parts, model.pipe([p for _, p in parts], batch_size=4)):
        for e in doc.ents:
            ents.append({"label": e.label_, "text": e.text, "start": offset + e.start_char, "end": offset + e.end_char})
    return {"model": MODEL_NAME, "entities": ents, "windows": len(parts), "ms": int((time.perf_counter() - t0) * 1000)}
