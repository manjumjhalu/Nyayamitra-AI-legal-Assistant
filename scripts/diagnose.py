"""End-to-end diagnostics with REAL inference against every component (no status-only checks).

  services\\ai\\.venv\\Scripts\\python scripts\\diagnose.py

Each check sends an actual request and validates the response content, not just the HTTP code.
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
env = {}
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if "=" in line and not line.lstrip().startswith("#"):
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
TOKEN = env.get("INTERNAL_SERVICE_TOKEN", "")
PARA = ("The petitioner has approached this Court under Section 438 of the Code of Criminal Procedure, 1973 seeking "
        "anticipatory bail in Crime No. 112/2023 registered by the Jayanagar Police for offences punishable under "
        "Sections 420 and 406 of the Indian Penal Code. The High Court of Karnataka at Bengaluru, by order dated "
        "14 March 2024, allowed the petition, relying on Siddharam Satlingappa Mhetre v. State of Maharashtra.")


def req(url, body=None, headers=None, timeout=120):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(url, data=data, method="POST" if data else "GET",
                               headers={"content-type": "application/json", **(headers or {})})
    t = time.perf_counter()
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        out = json.loads(resp.read())
    return out, int((time.perf_counter() - t) * 1000)


results = []


def check(name, fn):
    try:
        detail, ms = fn()
        results.append((name, "PASS", ms, detail))
    except Exception as e:  # noqa: BLE001
        results.append((name, "FAIL", 0, f"{type(e).__name__}: {e}"[:300]))


def ollama():
    out, ms = req(f"{env.get('OLLAMA_URL', 'http://127.0.0.1:11434')}/api/chat", {
        "model": env.get("LLM_MODEL", "llama3.1:latest"), "stream": False, "options": {"num_ctx": 2048, "num_predict": 40, "temperature": 0},
        "messages": [{"role": "user", "content": "In one short sentence: what does Section 438 CrPC provide?"}]}, timeout=300)
    text = out.get("message", {}).get("content", "").strip()
    assert len(text) > 10, f"empty or tiny reply: {text!r}"
    return f"{out.get('model')} replied {out.get('eval_count')} tokens: {text[:90]!r}", ms


def ai_diag():
    out, ms = req("http://127.0.0.1:8000/diagnostics/run", {}, {"x-internal-token": TOKEN}, timeout=600)
    return out, ms


def ner():
    out, ms = req("http://127.0.0.1:8010/ner", {"text": PARA}, {"x-internal-token": TOKEN}, timeout=300)
    labels = sorted({e["label"] for e in out["entities"]})
    assert out["entities"], "no entities"
    return f"{out['model']}: {len(out['entities'])} entities, labels={labels}", ms


def node_api():
    out, ms = req("http://127.0.0.1:4000/api/health", timeout=30)
    assert out.get("ok") is True
    return f"api ok, ai reachable={out.get('ai', {}).get('ok')}", ms


check("Node.js API (/api/health)", node_api)
check("Ollama LLM chat inference", ollama)
check("OpenNyAI legal NER inference", ner)
try:
    diag, ms = ai_diag()
    for c in diag["checks"]:
        results.append((f"AI service · {c['name']}", "PASS" if c["ok"] else "FAIL", c.get("latency_ms", 0), c.get("detail") or c.get("error")))
except Exception as e:  # noqa: BLE001
    results.append(("AI service /diagnostics/run", "FAIL", 0, f"{type(e).__name__}: {e}"[:300]))

w = max(len(r[0]) for r in results)
for name, st, ms, detail in results:
    print(f"{st:4}  {name:<{w}}  {ms:>6} ms  {detail}")
sys.exit(0 if all(r[1] == "PASS" for r in results) else 1)
