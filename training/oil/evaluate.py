"""Step 4: compare base vs fine-tuned models.
 A) held-out Supreme Court questions (judgments never seen in training), passage level, 4,000+ distractors;
 B) the project's own benchmark (evaluation/datasets/retrieval_ground_truth.json, test split only) over the real
    public collection, read-only, with the production-style pipeline (dense + BM25 -> RRF(k=60) -> cross-encoder).
Run with the AI-service venv:  services\\ai\\.venv\\Scripts\\python training\\oil\\evaluate.py
"""
import json, os, random, re, sys, time
sys.stdout.reconfigure(encoding="utf-8")
import numpy as np
from rank_bm25 import BM25Okapi
from sentence_transformers import SentenceTransformer, CrossEncoder

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
WORK = os.path.join(os.path.dirname(__file__), "work")
OUT = os.path.join(ROOT, "training", "outputs", "oil")
BASE_E, BASE_R = "bhavyagiri/InLegal-Sbert", "cross-encoder/ms-marco-MiniLM-L-6-v2"
TUNED_E, TUNED_R = os.path.join(OUT, "inlegal-sbert-oil"), os.path.join(OUT, "msmarco-minilm-oil")
random.seed(7)
tok = lambda s: re.findall(r"[a-z0-9]+", s.lower())
dev = "cuda" if __import__("torch").cuda.is_available() else "cpu"


def metrics(ranks, n):
    rr = [1 / r if r and r <= 10 else 0 for r in ranks]
    return {"n": n, "MRR@10": round(sum(rr) / n, 3), "R@1": round(sum(1 for r in ranks if r == 1) / n, 3),
            "R@5": round(sum(1 for r in ranks if r and r <= 5) / n, 3), "R@10": round(sum(1 for r in ranks if r and r <= 10) / n, 3)}


def encode(model, texts, q=False):
    return model.encode(texts, batch_size=32, normalize_embeddings=True, show_progress_bar=False, convert_to_numpy=True)


results = {}
# ------------------------------------------------------------------ A: held-out generated questions
P = {json.loads(l)["pid"]: json.loads(l) for l in open(os.path.join(WORK, "passages_masked.jsonl"), encoding="utf-8")}
pairs = {json.loads(l)["pid"]: json.loads(l) for l in open(os.path.join(WORK, "pairs.jsonl"), encoding="utf-8")}
split = json.load(open(os.path.join(WORK, "split.json")))
test = [pairs[p] for p in split["test"]]
test_cases = {x["case_id"] for x in test}
distract = [p for p in P.values() if p["case_id"] not in test_cases]
random.shuffle(distract)
pool = [P[x["pid"]] for x in test] + distract[:4000]
ptext = [p["text"] for p in pool]
pid_idx = {p["pid"]: i for i, p in enumerate(pool)}
bm = BM25Okapi([tok(t) for t in ptext])
queries = [x["query"] for x in test]
gold = [pid_idx[x["pid"]] for x in test]
bm_rank = [np.argsort(-bm.get_scores(tok(q)))[:30] for q in queries]

for ename, epath in (("base", BASE_E), ("tuned", TUNED_E)):
    if not os.path.exists(epath) and ename == "tuned":
        continue
    em = SentenceTransformer(epath, device=dev)
    D, Q = encode(em, ptext), encode(em, queries, True)
    S = Q @ D.T
    dense_rank = [np.argsort(-S[i])[:30] for i in range(len(queries))]
    ranks = [int(np.where(np.argsort(-S[i]) == gold[i])[0][0]) + 1 for i in range(len(queries))]
    results[f"A_dense_{ename}"] = metrics(ranks, len(queries))
    # hybrid RRF then rerank
    for rname, rpath in (("base", BASE_R), ("tuned", TUNED_R)):
        if not os.path.exists(rpath) and rname == "tuned":
            continue
        ce = CrossEncoder(rpath, device=dev, max_length=384)
        rks = []
        for i, q in enumerate(queries):
            rrf = {}
            for r, j in enumerate(dense_rank[i]): rrf[j] = rrf.get(j, 0) + 1 / (60 + r)
            for r, j in enumerate(bm_rank[i]): rrf[j] = rrf.get(j, 0) + 1 / (60 + r)
            cand = sorted(rrf, key=lambda j: -rrf[j])[:30]
            sc = ce.predict([(q, ptext[j]) for j in cand], batch_size=32, show_progress_bar=False)
            order = [cand[k] for k in np.argsort(-sc)]
            rks.append(order.index(gold[i]) + 1 if gold[i] in order else None)
        results[f"A_hybrid_{ename}emb_{rname}rerank"] = metrics(rks, len(queries))
        del ce
    print(json.dumps({k: v for k, v in results.items() if ename in k}, indent=0), flush=True)
    del em

# ------------------------------------------------------------------ B: project benchmark on real judgments
import chromadb
col = chromadb.PersistentClient(path=os.path.join(ROOT, "data", "chroma")).get_collection("public_legal")
g = col.get(include=["documents", "metadatas"])
docs, metas = g["documents"], g["metadatas"]
bench = json.load(open(os.path.join(ROOT, "evaluation", "datasets", "retrieval_ground_truth.json"), encoding="utf-8"))
items = [it for it in bench["items"] if it.get("split") == "test" and it.get("relevant_urls")]
key = lambda case: case.split()[0].lower()  # first party name, e.g. "arnesh"
bmB = BM25Okapi([tok(t) for t in docs])


def doc_rank(order, it):
    seen, k = [], 0
    for j in order:
        title = (metas[j].get("title") or "").lower()
        d = metas[j].get("doc_id")
        if d in seen: continue
        seen.append(d); k += 1
        if key(it["case"]) in title: return k
    return None

for ename, epath in (("base", BASE_E), ("tuned", TUNED_E)):
    if not os.path.exists(epath) and ename == "tuned":
        continue
    em = SentenceTransformer(epath, device=dev)
    D = encode(em, docs)
    for rname, rpath in (("base", BASE_R), ("tuned", TUNED_R)):
        if not os.path.exists(rpath) and rname == "tuned":
            continue
        ce = CrossEncoder(rpath, device=dev, max_length=512)
        dense_r, full_r = [], []
        for it in items:
            q = encode(em, [it["query"]], True)[0]
            s = D @ q
            dense_order = list(np.argsort(-s))
            dense_r.append(doc_rank(dense_order, it))
            bmo = list(np.argsort(-bmB.get_scores(tok(it["query"]))))
            rrf = {}
            for r, j in enumerate(dense_order[:30]): rrf[j] = rrf.get(j, 0) + 1 / (60 + r)
            for r, j in enumerate(bmo[:30]): rrf[j] = rrf.get(j, 0) + 1 / (60 + r)
            cand = sorted(rrf, key=lambda j: -rrf[j])[:30]
            sc = ce.predict([(it["query"], docs[j]) for j in cand], batch_size=16, show_progress_bar=False)
            full_r.append(doc_rank([cand[k] for k in np.argsort(-sc)], it))
        results[f"B_dense_{ename}"] = metrics(dense_r, len(items))
        results[f"B_hybrid_{ename}emb_{rname}rerank"] = metrics(full_r, len(items))
        del ce
    del em

json.dump(results, open(os.path.join(OUT, "eval_results.json"), "w"), indent=1)
print(json.dumps(results, indent=1))
