"""Shared helpers: paragraph segmentation with page references and a JSON-mode LLM call."""
from __future__ import annotations

import json
import re

from ..rag.llm import get_llm

_PARA_SPLIT = re.compile(r"\n\s*\n+")
_SENT_SPLIT = re.compile(r"(?<=[.?!;])\s+(?=[A-Z0-9(\"'])")


_PARA_START = re.compile(r"^\s*(?:\d{1,3}[.)]\s|\(\w{1,4}\)\s|[ivx]{1,5}[.)]\s|[A-Z][A-Z .]{6,}$)")


def _blocks(text: str) -> list[str]:
    """Rebuild paragraphs from line-wrapped text: PDF renderings put each printed line on its own line, so a
    new paragraph starts only after a blank line, after a line ending a sentence that is followed by a
    numbered/capitalised start, or at a heading."""
    paras, cur = [], []
    for raw in text.split("\n"):
        line = raw.strip()
        if not line:
            if cur:
                paras.append(" ".join(cur)); cur = []
            continue
        if cur and (_PARA_START.match(line) or (cur[-1].endswith((".", ":", "?", "!")) and len(cur[-1]) < 60)):
            paras.append(" ".join(cur)); cur = []
        cur.append(line)
    if cur:
        paras.append(" ".join(cur))
    return paras


def paragraphs(page_texts: list[dict], min_chars: int = 25, max_chars: int = 1200) -> list[dict]:
    """Split page texts into paragraphs, each carrying its page number. Long blocks are cut at sentence
    boundaries so a single paragraph never dominates an embedding."""
    out: list[dict] = []
    for pt in page_texts:
        page = int(pt.get("page") or 0)
        text = str(pt.get("text") or "")
        blocks = _blocks(text)
        for b in blocks:
            b = " ".join(b.split())
            if len(b) < min_chars:
                continue
            if len(b) <= max_chars:
                out.append({"page": page, "text": b})
                continue
            buf = ""
            for s in _SENT_SPLIT.split(b):
                if buf and len(buf) + len(s) > max_chars * 0.6:
                    out.append({"page": page, "text": buf.strip()})
                    buf = ""
                buf += " " + s
            if len(buf.strip()) >= min_chars:
                out.append({"page": page, "text": buf.strip()})
    for i, p in enumerate(out):
        p["idx"] = i
    return out


def parse_json(text: str) -> dict:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", text, re.S)
        if m:
            return json.loads(m.group(0))
        raise


async def llm_json(system: str, prompt: str, max_tokens: int = 900, model: str | None = None) -> tuple[dict | None, dict]:
    """Returns (parsed JSON or None, llm metadata incl. error). Never raises: callers fall back to
    deterministic output and report that the LLM step failed."""
    try:
        out = await get_llm(model).chat([{"role": "system", "content": system}, {"role": "user", "content": prompt}],
                                        max_tokens=max_tokens, temperature=0.1, json_mode=True)
    except Exception as exc:  # Ollama down / model missing
        return None, {"error": f"{type(exc).__name__}: {exc}"[:300]}
    meta = {k: v for k, v in out.items() if k != "text"}
    try:
        return parse_json(out["text"]), meta
    except Exception:
        meta["error"] = "LLM returned invalid JSON"
        return None, meta


_TOK = re.compile(r"[a-z0-9]{3,}")


def token_overlap(claim: str, source: str) -> float:
    """Share of the claim's words that occur in the source (used to reject invented text)."""
    a = set(_TOK.findall(claim.lower()))
    if not a:
        return 0.0
    return len(a & set(_TOK.findall(source.lower()))) / len(a)
