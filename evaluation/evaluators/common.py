"""Shared helpers: project paths, .env reading (read-only), logging, timing, GPU sampling, result objects."""
from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import Path

EVAL_DIR = Path(__file__).resolve().parents[1]
ROOT = EVAL_DIR.parent
DATASETS = EVAL_DIR / "datasets"
REPORTS = EVAL_DIR / "reports"
LOGS = EVAL_DIR / "logs"
sys.path.insert(0, str(EVAL_DIR))

from metrics.metric_calculator import NA, NOT_EVALUATED  # noqa: E402

log = logging.getLogger("nyayamitra.eval")


def setup_logging() -> Path:
    LOGS.mkdir(parents=True, exist_ok=True)
    path = LOGS / "evaluation.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(message)s",
                        handlers=[logging.FileHandler(path, mode="w", encoding="utf-8")])
    for noisy in ("httpx", "urllib3", "huggingface_hub", "sentence_transformers", "paddle", "ppocr", "paddlex", "chromadb", "transformers"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    return path


def env() -> dict:
    """Reads the project's .env without modifying it (production configuration stays untouched)."""
    out = {}
    p = ROOT / ".env"
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip()
    return out


def load_dataset(name: str) -> dict:
    return json.loads((DATASETS / f"{name}.json").read_text(encoding="utf-8"))


def select(items: list[dict], ids: list[str] | None, mode: str) -> list[dict]:
    if mode == "quick" and ids:
        return [i for i in items if i["id"] in ids]
    return items


def http_json(url: str, body: dict | None = None, headers: dict | None = None, timeout: float = 120.0) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method="POST" if data is not None else "GET",
                                 headers={"content-type": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def port_open(port: int) -> bool:
    import socket

    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def nvidia_smi() -> dict | None:
    if not shutil.which("nvidia-smi"):
        return None
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,driver_version",
                              "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=5).stdout.strip().splitlines()[0]
        name, used, total, util, temp, drv = [x.strip() for x in out.split(",")]
        return {"name": name, "vram_used_mb": int(used), "vram_total_mb": int(total), "util_pct": int(util), "temp_c": int(temp), "driver": drv}
    except Exception:
        return None


class GpuSampler:
    """Samples GPU VRAM/utilisation in the background while a workload runs (nvidia-smi, 0.5 s)."""

    def __init__(self, interval: float = 0.5):
        self.interval, self.samples, self._stop = interval, [], threading.Event()
        self._t = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        while not self._stop.is_set():
            s = nvidia_smi()
            if s:
                self.samples.append(s)
            self._stop.wait(self.interval)

    def __enter__(self):
        if shutil.which("nvidia-smi"):
            self._t.start()
        return self

    def __exit__(self, *exc):
        self._stop.set()
        if self._t.is_alive():
            self._t.join(timeout=3)

    def summary(self) -> dict:
        if not self.samples:
            return {"available": False}
        return {"available": True, "samples": len(self.samples),
                "peak_vram_mb": max(s["vram_used_mb"] for s in self.samples),
                "avg_util_pct": round(sum(s["util_pct"] for s in self.samples) / len(self.samples), 1),
                "peak_util_pct": max(s["util_pct"] for s in self.samples),
                "vram_total_mb": self.samples[0]["vram_total_mb"]}


def rss_mb() -> float:
    try:
        import psutil

        return round(psutil.Process().memory_info().rss / 2**20, 1)
    except Exception:
        return float("nan")


@dataclass
class Result:
    key: str
    name: str
    role: str
    status: str = "NOT EVALUATED"  # WORKING | PARTIAL | FAILED | NOT INSTALLED | NOT EVALUATED
    model: str = ""
    location: str = ""
    metrics: dict = field(default_factory=dict)   # name -> {"value", "unit", "note"}
    matrix: dict = field(default_factory=lambda: {"quality": NOT_EVALUATED, "precision": NOT_EVALUATED, "recall": NOT_EVALUATED,
                                                  "f1": NOT_EVALUATED, "latency_ms": NOT_EVALUATED})
    details: dict = field(default_factory=dict)
    errors: list = field(default_factory=list)
    notes: list = field(default_factory=list)
    seconds: float = 0.0

    def metric(self, name: str, value, unit: str = "", note: str = ""):
        self.metrics[name] = {"value": value, "unit": unit, "note": note}

    def error(self, msg: str):
        log.error("[%s] %s", self.key, msg)
        self.errors.append(msg)

    def to_dict(self) -> dict:
        return asdict(self)


def say(msg: str, level: str = "info"):
    colours = {"ok": "\033[92m", "warn": "\033[93m", "err": "\033[91m", "head": "\033[96m", "info": "\033[0m", "dim": "\033[90m"}
    print(f"{colours.get(level, '')}{msg}\033[0m", flush=True)
    log.info(msg)


__all__ = ["EVAL_DIR", "ROOT", "REPORTS", "LOGS", "NA", "NOT_EVALUATED", "Result", "GpuSampler", "env", "load_dataset", "select",
           "http_json", "port_open", "nvidia_smi", "rss_mb", "say", "log", "setup_logging"]
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
os.environ.setdefault("HF_HUB_OFFLINE", "1")  # never download models during evaluation
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
