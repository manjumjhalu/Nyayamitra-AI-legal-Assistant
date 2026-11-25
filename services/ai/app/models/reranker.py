"""Cross-encoder reranker (cross-encoder/ms-marco-MiniLM-L-6-v2, ~90 MB, CPU). Optional: if it can't be
loaded, retrieval falls back to fused hybrid scores and says so in the response diagnostics."""
from __future__ import annotations

import threading

from ..config import get_settings

_lock = threading.Lock()
_model = None
_failed: str | None = None


def get_model():
    global _model, _failed
    with _lock:
        if _model is None and _failed is None:
            try:
                from sentence_transformers import CrossEncoder

                _model = CrossEncoder(get_settings().rerank_model, device="cpu", max_length=512)
            except Exception as exc:
                _failed = str(exc)[:200]
        return _model


def status() -> dict:
    return {"loaded": _model is not None, "error": _failed}


def rerank(query: str, passages: list[str]) -> list[float] | None:
    if not get_settings().rerank_enabled or not passages:
        return None
    m = get_model()
    if m is None:
        return None
    scores = m.predict([(query, p) for p in passages], batch_size=16, show_progress_bar=False)
    return [float(x) for x in scores]
