"""Live model diagnostics: every check performs REAL inference and validates the output content.

A component is only reported healthy after its probe succeeds; failures carry the actual error.
Results (with last-success timestamps) are kept in memory so the dashboard can show history
without re-running expensive probes on every page load.
"""
from __future__ import annotations

import asyncio
import io
import math
import time
import traceback
import uuid

import numpy as np

from .config import get_settings

LEGAL_A = "The High Court granted anticipatory bail under Section 438 of the Code of Criminal Procedure, 1973."
LEGAL_B = "Pre-arrest bail was allowed by the court in exercise of its power under Section 438 CrPC."
UNRELATED = "The recipe requires two cups of flour, sugar and three eggs baked for forty minutes."
NER_TEXT = ("The petitioner Ramesh Kumar approached the High Court of Karnataka at Bengaluru under Section 438 of the "
            "Code of Criminal Procedure, 1973 in Criminal Petition No. 812 of 2024. The State of Karnataka was represented "
            "by the Public Prosecutor. The court relied on Arnesh Kumar v. State of Bihar and decided the matter on 9 July 2024.")

LAST: dict[str, dict] = {}


def _record(name: str, ok: bool, t0: float, detail: str | None = None, error: str | None = None, extra: dict | None = None) -> dict:
    now = time.time()
    prev = LAST.get(name, {})
    entry = {
        "name": name, "ok": ok, "latency_ms": int((time.perf_counter() - t0) * 1000), "checked_at": now,
        "last_success_at": now if ok else prev.get("last_success_at"), "detail": detail, "error": error, **(extra or {}),
    }
    LAST[name] = entry
    return entry


async def check_llm() -> dict:
    from .rag.llm import get_llm, ollama_status

    s, t0 = get_settings(), time.perf_counter()
    try:
        st = await ollama_status()
        if not st.get("ok"):
            raise RuntimeError(f"Ollama not reachable: {st.get('error')}")
        if not st.get("primary_available"):
            raise RuntimeError(f"model {s.llm_model} is not pulled (available: {st.get('models')}); run: ollama pull {s.llm_model}")
        out = await get_llm().chat([{"role": "user", "content": "Reply with one short sentence: what is anticipatory bail in Indian law?"}],
                                   max_tokens=48, temperature=0)
        text = (out.get("text") or "").strip()
        if len(text) < 10:
            raise RuntimeError(f"LLM returned an empty/too short reply: {text!r}")
        st2 = await ollama_status()
        return _record("llm", True, t0, f"{s.llm_model}: “{text[:110]}”",
                       extra={"model": s.llm_model, "tokens_per_s": out.get("tokens_per_s"), "loaded": st2.get("loaded"),
                              "device": "GPU (Ollama CUDA)" if st2.get("loaded") else "unloaded"})
    except Exception as e:
        return _record("llm", False, t0, error=f"{type(e).__name__}: {e}"[:400], extra={"model": s.llm_model})


def check_embedder() -> dict:
    from .models import embedder

    s, t0 = get_settings(), time.perf_counter()
    try:
        v = np.array(embedder.embed([LEGAL_A, LEGAL_B, UNRELATED]), dtype=np.float32)
        if v.shape != (3, 768):
            raise RuntimeError(f"unexpected embedding shape {v.shape}, expected (3, 768)")
        if not np.isfinite(v).all():
            raise RuntimeError("embedding contains NaN/Inf")
        norms = np.linalg.norm(v, axis=1)
        if not np.allclose(norms, 1.0, atol=1e-3):
            raise RuntimeError(f"embeddings not normalised: {norms}")
        if np.allclose(v[0], v[2]):
            raise RuntimeError("different texts produced identical vectors")
        sim_related, sim_unrelated = float(v[0] @ v[1]), float(v[0] @ v[2])
        if sim_related <= sim_unrelated:
            raise RuntimeError(f"semantic sanity failed: related={sim_related:.3f} <= unrelated={sim_unrelated:.3f}")
        again = np.array(embedder.embed([LEGAL_A]), dtype=np.float32)[0]
        if not np.allclose(again, v[0], atol=1e-4):
            raise RuntimeError("embedding is not deterministic")
        m = embedder.get_model()
        return _record("embedder", True, t0, f"dim=768, cos(related)={sim_related:.3f} > cos(unrelated)={sim_unrelated:.3f}",
                       extra={"model": s.embed_model, "device": str(m.device)})
    except Exception as e:
        return _record("embedder", False, t0, error=f"{type(e).__name__}: {e}"[:400], extra={"model": s.embed_model})


def check_reranker() -> dict:
    from .models import reranker

    s, t0 = get_settings(), time.perf_counter()
    try:
        scores = reranker.rerank("anticipatory bail under section 438", [LEGAL_A, UNRELATED])
        if scores is None:
            raise RuntimeError(f"reranker unavailable: {reranker.status().get('error')}")
        if not scores[0] > scores[1]:
            raise RuntimeError(f"relevant passage not ranked first: {scores}")
        return _record("reranker", True, t0, f"relevant={scores[0]:.2f} > irrelevant={scores[1]:.2f}", extra={"model": s.rerank_model, "device": "cpu"})
    except Exception as e:
        return _record("reranker", False, t0, error=f"{type(e).__name__}: {e}"[:400], extra={"model": s.rerank_model})


async def check_ner() -> dict:
    from .pipeline import ner_client

    t0 = time.perf_counter()
    try:
        out = await ner_client.extract_entities(NER_TEXT)
        if out["fallback"]:
            # never report the rule-based fallback as the OpenNyAI model working
            raise RuntimeError(f"OpenNyAI NER service unavailable; pipeline is using rules fallback ({out.get('error', '')[:160]})")
        labels = sorted({e["label"] for e in out["entities"]})
        expected = {"COURT", "PROVISION"}
        if not expected & set(labels):
            raise RuntimeError(f"model returned no COURT/PROVISION entities: {labels}")
        return _record("ner", True, t0, f"{len(out['entities'])} entities: {', '.join(labels)}", extra={"model": out["engine"], "device": "cpu"})
    except Exception as e:
        return _record("ner", False, t0, error=f"{type(e).__name__}: {e}"[:400], extra={"model": "en_legal_ner_trf"})


def check_ocr() -> dict:
    from PIL import Image, ImageDraw, ImageFont

    from .pipeline import ocr

    t0 = time.perf_counter()
    truth = "Section 438 Code of Criminal Procedure"
    try:
        if not ocr.available():
            raise RuntimeError("no OCR engine installed (install the paddle extra or Tesseract)")
        img = Image.new("RGB", (1300, 200), "white")
        try:
            font = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", 44)
        except OSError:
            font = ImageFont.load_default()
        ImageDraw.Draw(img).text((40, 60), truth, fill="black", font=font)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        buf.seek(0)
        o = ocr.ocr_image(buf, "en")
        a, b = "".join(truth.lower().split()), "".join(o.text.lower().split())
        prev = list(range(len(b) + 1))
        for i, ca in enumerate(a, 1):
            cur = [i]
            for j, cb in enumerate(b, 1):
                cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
            prev = cur
        cer = prev[-1] / max(1, len(a))
        if cer > 0.1:
            raise RuntimeError(f"OCR inaccurate: CER={cer:.2f}, read {o.text!r}")
        return _record("ocr", True, t0, f"read “{o.text.strip()[:60]}” CER={cer:.3f}", extra={"model": f"{o.engine} ({o.languages})", "device": "cpu"})
    except Exception as e:
        return _record("ocr", False, t0, error=f"{type(e).__name__}: {e}"[:400], extra={"model": ocr.status().get("primary")})


def check_chroma() -> dict:
    from .store import vector

    t0 = time.perf_counter()
    name = f"nm_healthcheck_{uuid.uuid4().hex[:8]}"
    try:
        c = vector.client().create_collection(name=name, metadata={"hnsw:space": "cosine"}, embedding_function=None)
        try:
            c.add(ids=["a", "b"], documents=["x", "y"], embeddings=[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
            got = c.query(query_embeddings=[[0.9, 0.1, 0.0]], n_results=1)
            if got["ids"][0] != ["a"]:
                raise RuntimeError(f"nearest-neighbour query returned {got['ids']}")
        finally:
            vector.client().delete_collection(name)
        stats = vector.stats()
        return _record("chroma", True, t0, f"write/query/delete OK; public={stats['public_legal']} private={stats['private_legal']} vectors",
                       extra={"model": f"ChromaDB persistent ({get_settings().chroma_path.name})", "vectors": stats})
    except Exception as e:
        return _record("chroma", False, t0, error=f"{type(e).__name__}: {e}"[:400], extra={"model": "ChromaDB"})


def gpu_info() -> dict:
    try:
        import torch

        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info()
            return {"cuda": True, "name": torch.cuda.get_device_name(0), "torch": torch.__version__, "cuda_runtime": torch.version.cuda,
                    "vram_used_mb": (total - free) // 2**20, "vram_total_mb": total // 2**20}
        return {"cuda": False, "torch": torch.__version__}
    except Exception as e:
        return {"cuda": False, "error": str(e)[:200]}


async def run_all(only: str | None = None) -> dict:
    sync_checks = {"embedder": check_embedder, "reranker": check_reranker, "ocr": check_ocr, "chroma": check_chroma}
    async_checks = {"llm": check_llm, "ner": check_ner}
    out = []
    for name, fn in sync_checks.items():
        if only in (None, name):
            try:
                out.append(await asyncio.to_thread(fn))
            except Exception:
                out.append(_record(name, False, time.perf_counter(), error=traceback.format_exc(limit=2)[-400:]))
    for name, fn in async_checks.items():
        if only in (None, name):
            out.append(await fn())
    return {"checks": out, "gpu": gpu_info(), "ran_at": time.time()}


def last() -> dict:
    return {"checks": list(LAST.values()), "gpu": gpu_info()}
