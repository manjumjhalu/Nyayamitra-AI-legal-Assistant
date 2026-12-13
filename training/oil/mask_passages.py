"""Step 1b: apply NyayaMitra's production PII masker to the sampled passages (the dataset is already partly redacted
by its publisher; this is the project's own rule for every training text).
Run with the AI-service venv from the repository root:
  services\\ai\\.venv\\Scripts\\python training\\oil\\mask_passages.py
"""
import json, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "services", "ai"))
from app.pipeline.pii import mask_text  # noqa: E402

WORK = os.path.join(os.path.dirname(__file__), "work")
n = masked = 0
with open(os.path.join(WORK, "passages.jsonl"), encoding="utf-8") as fi, open(os.path.join(WORK, "passages_masked.jsonl"), "w", encoding="utf-8") as fo:
    for line in fi:
        r = json.loads(line)
        res = mask_text(r["text"])
        new = res[0] if isinstance(res, tuple) else (res.get("text") if isinstance(res, dict) else res)
        if new != r["text"]:
            masked += 1
        r["text"] = new
        fo.write(json.dumps(r, ensure_ascii=False) + "\n"); n += 1
print(f"{n} passages, {masked} changed by the masker")
