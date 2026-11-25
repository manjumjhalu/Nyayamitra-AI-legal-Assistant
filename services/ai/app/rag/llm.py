"""LLM adapter layer. OllamaProvider is the default (local Llama 3.1 8B Q4_K_M). New providers implement
`LLMProvider` (chat + stream) and register in PROVIDERS. No other module talks to Ollama directly."""
from __future__ import annotations

import json
import time
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator

import httpx

from ..config import get_settings


class LLMProvider(ABC):
    name: str

    @abstractmethod
    async def chat(self, messages: list[dict], *, max_tokens: int | None = None, temperature: float = 0.1,
                   json_mode: bool = False) -> dict: ...

    @abstractmethod
    def stream(self, messages: list[dict], *, max_tokens: int | None = None,
               temperature: float = 0.1) -> AsyncIterator[dict]: ...


class OllamaProvider(LLMProvider):
    name = "ollama"

    def __init__(self, model: str | None = None):
        s = get_settings()
        self.model = model or s.llm_model
        self.url = s.ollama_url.rstrip("/")

    def _payload(self, messages, max_tokens, temperature, stream, json_mode=False):
        s = get_settings()
        p = {
            "model": self.model,
            "messages": messages,
            "stream": stream,
            "keep_alive": s.llm_keep_alive,
            "options": {
                "num_ctx": s.llm_num_ctx,
                "temperature": temperature,
                "num_predict": max_tokens or s.llm_max_answer_tokens,
                "repeat_penalty": 1.1,
            },
        }
        if json_mode:
            p["format"] = "json"
        if self.model.startswith("qwen3"):
            p["think"] = False  # thinking tokens would eat the small context budget
        return p

    async def chat(self, messages, *, max_tokens=None, temperature=0.1, json_mode=False) -> dict:
        t0 = time.perf_counter()
        async with httpx.AsyncClient(timeout=httpx.Timeout(600, connect=5)) as c:
            r = await c.post(f"{self.url}/api/chat", json=self._payload(messages, max_tokens, temperature, False, json_mode))
            r.raise_for_status()
            d = r.json()
        return {
            "text": d.get("message", {}).get("content", ""),
            "model": self.model,
            "prompt_tokens": d.get("prompt_eval_count"),
            "completion_tokens": d.get("eval_count"),
            "latency_ms": int((time.perf_counter() - t0) * 1000),
            "tokens_per_s": round(d["eval_count"] / (d["eval_duration"] / 1e9), 1) if d.get("eval_duration") else None,
        }

    async def stream(self, messages, *, max_tokens=None, temperature=0.1):
        t0 = time.perf_counter()
        async with httpx.AsyncClient(timeout=httpx.Timeout(600, connect=5)) as c:
            async with c.stream("POST", f"{self.url}/api/chat", json=self._payload(messages, max_tokens, temperature, True)) as r:
                r.raise_for_status()
                async for line in r.aiter_lines():
                    if not line:
                        continue
                    d = json.loads(line)
                    if d.get("done"):
                        yield {"type": "done", "model": self.model, "prompt_tokens": d.get("prompt_eval_count"),
                               "completion_tokens": d.get("eval_count"),
                               "latency_ms": int((time.perf_counter() - t0) * 1000)}
                    else:
                        tok = d.get("message", {}).get("content", "")
                        if tok:
                            yield {"type": "token", "text": tok}


async def ollama_status() -> dict:
    s = get_settings()
    try:
        async with httpx.AsyncClient(timeout=3) as c:
            tags = (await c.get(f"{s.ollama_url}/api/tags")).json()
            ps = (await c.get(f"{s.ollama_url}/api/ps")).json()
        names = [m["name"] for m in tags.get("models", [])]
        return {"ok": True, "models": names, "loaded": [m["name"] for m in ps.get("models", [])],
                "primary_available": s.llm_model in names, "fallback_available": s.llm_fallback_model in names}
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200]}


def get_llm(model: str | None = None) -> LLMProvider:
    return OllamaProvider(model)


def approx_tokens(text: str) -> int:
    # Llama-3 tokenizer averages ~4 chars/token on English legal prose; be conservative.
    return int(len(text) / 3.6) + 1
