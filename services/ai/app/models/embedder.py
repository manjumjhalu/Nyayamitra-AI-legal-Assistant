"""InLegal-SBERT embedder (bhavyagiri/InLegal-Sbert, 768-d), lazily loaded, CPU by default."""
from __future__ import annotations

import threading
import time

import numpy as np

from ..config import get_settings

_lock = threading.Lock()
_model = None
_last_used = 0.0


def get_model():
    global _model, _last_used
    with _lock:
        if _model is None:
            from sentence_transformers import SentenceTransformer

            s = get_settings()
            device = s.embed_device
            if device == "cuda":
                import torch

                if not torch.cuda.is_available():
                    device = "cpu"
            _model = SentenceTransformer(s.embed_model, device=device)
            if device == "cuda":
                _model.half()
        _last_used = time.time()
        return _model


def is_loaded() -> bool:
    return _model is not None


def unload():
    global _model
    with _lock:
        _model = None
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def embed(texts: list[str]) -> list[list[float]]:
    if not texts:
        return []
    m = get_model()
    vecs = m.encode(
        texts,
        batch_size=get_settings().embed_batch_size,
        normalize_embeddings=True,
        show_progress_bar=False,
        convert_to_numpy=True,
    )
    return np.asarray(vecs, dtype=np.float32).tolist()


def embed_query(text: str) -> list[float]:
    return embed([text])[0]


def dimension() -> int:
    return get_model().get_sentence_embedding_dimension()
