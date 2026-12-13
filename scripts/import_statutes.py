"""Index data/statutes/statutes.jsonl (from extract_statutes.py) into the separate ChromaDB collection
"statutes_public". Judgments (public_legal) and case files (private_legal) are not touched. Re-running replaces the
statute passages (upsert by id). Stop the AI service first: two processes must not write the Chroma store at once.

    services\\ai\\.venv\\Scripts\\python -I scripts\\import_statutes.py
To remove the statutes again: delete the collection "statutes_public" (or restore the Chroma backup).
"""
import json, os, sys, time

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "services", "ai"))
os.chdir(os.path.join(ROOT, "services", "ai"))  # chroma_dir in config is relative to the service folder

from app.models import embedder  # noqa: E402
from app.store import vector  # noqa: E402

rows = [json.loads(l) for l in open(os.path.join(ROOT, "data", "statutes", "statutes.jsonl"), encoding="utf-8")]
print(f"{len(rows)} passages; before: {vector.stats()}", flush=True)
t0, B = time.time(), 128
for i in range(0, len(rows), B):
    part = rows[i : i + B]
    vecs = embedder.embed([r["text"] for r in part])
    vector.upsert_chunks(vector.STATUTES, [r["id"] for r in part], [r["text"] for r in part], vecs, [r["meta"] for r in part])
    print(f"  {i + len(part)}/{len(rows)}  {time.time() - t0:.0f}s", flush=True)
print(f"after: {vector.stats()}")
