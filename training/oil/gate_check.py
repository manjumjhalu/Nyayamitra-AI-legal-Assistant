"""Compare the evidence gate (retriever.filter_relevant) under the base and the fine-tuned re-ranker.

Runs the production retrieve() on every benchmark query (answerable and unanswerable) over the public
collection, read-only, and prints per query: best re-rank score, how many passages pass the gate, and
whether the gate abstains. Used to decide whether RERANK_FLOOR / RERANK_WINDOW still fit the new model.
"""
import json, os, sys

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "services", "ai"))

from sentence_transformers import CrossEncoder  # noqa: E402
from app.models import reranker  # noqa: E402
from app.rag import retriever  # noqa: E402

TUNED = os.path.join(ROOT, "training", "outputs", "oil", "msmarco-minilm-oil")
bench = json.load(open(os.path.join(ROOT, "evaluation", "datasets", "retrieval_ground_truth.json"), encoding="utf-8"))
scope = retriever.Scope(include_public=True)

out = {}
for name, path in [("base", "cross-encoder/ms-marco-MiniLM-L-6-v2"), ("tuned", TUNED)]:
    reranker._model = CrossEncoder(path, device="cpu", max_length=512)
    rows = []
    for it in bench["items"]:
        r = retriever.retrieve(it["query"], scope, top_k=6, candidate_k=30)
        hits = r["results"]
        kept = retriever.filter_relevant(hits)
        scores = [round(h["rerank"], 2) for h in hits]
        rows.append({"id": it["id"], "answerable": bool(it.get("relevant_urls")), "best": scores[0] if scores else None,
                     "sixth": scores[-1] if scores else None, "kept": len(kept)})
    out[name] = rows

print(f"{'id':6} {'ans':4} | {'base best':>9} {'6th':>6} {'kept':>4} | {'tuned best':>10} {'6th':>6} {'kept':>4}")
for b, t in zip(out["base"], out["tuned"]):
    print(f"{b['id']:6} {str(b['answerable'])[0]:4} | {b['best']:>9} {b['sixth']:>6} {b['kept']:>4} | {t['best']:>10} {t['sixth']:>6} {t['kept']:>4}")
json.dump(out, open(os.path.join(ROOT, "training", "outputs", "oil", "gate_check.json"), "w"), indent=1)
