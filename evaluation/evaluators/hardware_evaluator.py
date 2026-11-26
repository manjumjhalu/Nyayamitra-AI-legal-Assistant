"""Hardware and runtime inventory: GPU (nvidia-smi), CPU, RAM, Python, PyTorch, CUDA, Ollama."""
from __future__ import annotations

import platform
import sys

from .common import Result, env, http_json, nvidia_smi, port_open


def evaluate(mode: str) -> Result:
    r = Result(key="hardware", name="Hardware & runtime", role="System environment")
    info: dict = {"os": f"{platform.system()} {platform.release()} ({platform.version()})", "machine": platform.machine(),
                  "python": sys.version.split()[0], "python_executable": sys.executable}
    try:
        import psutil

        vm = psutil.virtual_memory()
        info.update({"cpu": platform.processor() or "unknown", "cpu_cores": psutil.cpu_count(logical=False), "cpu_threads": psutil.cpu_count(),
                     "cpu_usage_pct": psutil.cpu_percent(interval=1.0), "ram_total_gb": round(vm.total / 2**30, 1),
                     "ram_used_gb": round(vm.used / 2**30, 1), "ram_used_pct": vm.percent})
    except Exception as e:
        r.error(f"psutil unavailable: {e}")
    try:
        import torch

        info.update({"torch": torch.__version__, "cuda_available": torch.cuda.is_available(), "cuda_runtime": torch.version.cuda,
                     "cudnn": torch.backends.cudnn.version() if torch.cuda.is_available() else None})
        if torch.cuda.is_available():
            info["torch_gpu"] = torch.cuda.get_device_name(0)
    except Exception as e:
        r.error(f"PyTorch unavailable: {e}")
    g = nvidia_smi()
    if g:
        info["gpu"] = g
    else:
        r.notes.append("nvidia-smi not available: GPU metrics not collected")
    e = env()
    ollama_url = e.get("OLLAMA_URL", "http://127.0.0.1:11434")
    if port_open(11434):
        try:
            info["ollama_version"] = http_json(f"{ollama_url}/api/version", timeout=5).get("version")
            info["ollama_models"] = [m["name"] for m in http_json(f"{ollama_url}/api/tags", timeout=5).get("models", [])]
        except Exception as ex:
            r.error(f"Ollama API error: {ex}")
    else:
        info["ollama_version"] = None
        r.notes.append("Ollama is not running on port 11434")
    info["services"] = {name: port_open(p) for name, p in
                        {"mongodb:27017": 27017, "ollama:11434": 11434, "ner:8010": 8010, "ai_service:8000": 8000, "api:4000": 4000}.items()}
    r.details = info
    r.status = "WORKING"
    for k, unit in (("ram_total_gb", "GB"), ("ram_used_pct", "%"), ("cpu_usage_pct", "%")):
        if k in info:
            r.metric(k, info[k], unit)
    if g:
        r.metric("gpu_vram_used_mb", g["vram_used_mb"], "MB")
        r.metric("gpu_vram_total_mb", g["vram_total_mb"], "MB")
        r.metric("gpu_utilisation_pct", g["util_pct"], "%")
    return r
