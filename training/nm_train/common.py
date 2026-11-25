"""Shared paths, settings and guards for the training pipeline."""
from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

TRAIN_DIR = Path(__file__).resolve().parent.parent
ROOT = TRAIN_DIR.parent
DATA_DIR = TRAIN_DIR / "data"
OUT_DIR = TRAIN_DIR / "outputs"
load_dotenv(ROOT / ".env")

# Re-use the AI service's PII masker and legal reference extractor (single source of truth).
sys.path.insert(0, str(ROOT / "services" / "ai"))
from app.pipeline import legal_refs, pii  # noqa: E402

MONGO_URI = os.getenv("MONGO_URI", "mongodb://127.0.0.1:27017/nyayamitra")
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434")


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def write_jsonl(path: Path, rows: list[dict]):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def read_jsonl(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]


def mongo_db():
    from pymongo import MongoClient

    return MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000).get_default_database()


def ollama_loaded_models() -> list[dict]:
    import urllib.request

    try:
        with urllib.request.urlopen(f"{OLLAMA_URL}/api/ps", timeout=3) as r:
            return json.load(r).get("models", [])
    except Exception:
        return []


def unload_ollama():
    """Ask Ollama to evict every loaded model from VRAM (keep_alive=0)."""
    import urllib.request

    for m in ollama_loaded_models():
        req = urllib.request.Request(f"{OLLAMA_URL}/api/generate", method="POST",
                                     data=json.dumps({"model": m["name"], "keep_alive": 0}).encode(),
                                     headers={"content-type": "application/json"})
        try:
            urllib.request.urlopen(req, timeout=30).read()
        except Exception:
            pass
