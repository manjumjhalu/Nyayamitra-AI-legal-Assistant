"""Step 3: split by judgment, mine BM25 hard negatives, fine-tune InLegal-SBERT (bi-encoder) and the
MS-MARCO MiniLM cross-encoder on Supreme Court question->passage pairs from open-india-law (CC BY 4.0).
Run with the training venv:  training\\.venv\\Scripts\\python training\\oil\\train.py [--skip-embedder] [--skip-reranker]
Production models are NOT replaced; outputs go to training/outputs/oil/.
"""
import argparse, json, os, random, re, time
import torch
from datasets import Dataset
from rank_bm25 import BM25Okapi

HERE = os.path.dirname(__file__)
WORK = os.path.join(HERE, "work")
OUT = os.path.abspath(os.path.join(HERE, "..", "outputs", "oil"))
os.makedirs(OUT, exist_ok=True)
random.seed(7)
tok = lambda s: re.findall(r"[a-z0-9]+", s.lower())

ap = argparse.ArgumentParser()
ap.add_argument("--skip-embedder", action="store_true")
ap.add_argument("--skip-reranker", action="store_true")
ap.add_argument("--epochs", type=int, default=1)
args = ap.parse_args()

P = {json.loads(l)["pid"]: json.loads(l) for l in open(os.path.join(WORK, "passages_masked.jsonl"), encoding="utf-8")}
pairs = [json.loads(l) for l in open(os.path.join(WORK, "pairs.jsonl"), encoding="utf-8")]
pairs = [x for x in pairs if x["pid"] in P]

# ---- split by judgment (no case appears in two splits)
cases = sorted({x["case_id"] for x in pairs}); random.shuffle(cases)
n_test, n_val = max(1, int(len(cases) * 0.12)), max(1, int(len(cases) * 0.05))
test_c, val_c = set(cases[:n_test]), set(cases[n_test:n_test + n_val])
split = {"test": [x for x in pairs if x["case_id"] in test_c], "val": [x for x in pairs if x["case_id"] in val_c],
         "train": [x for x in pairs if x["case_id"] not in test_c | val_c]}
json.dump({k: [x["pid"] for x in v] for k, v in split.items()}, open(os.path.join(WORK, "split.json"), "w"))
print({k: len(v) for k, v in split.items()}, "cases", len(cases), flush=True)

# ---- BM25 hard negatives from passages of OTHER judgments (test passages excluded from the pool)
pool = [p for p in P.values() if p["case_id"] not in test_c]
bm = BM25Okapi([tok(p["text"]) for p in pool])
def hard_negs(x, k=2):
    sc = bm.get_scores(tok(x["query"]))
    order = sorted(range(len(pool)), key=lambda i: -sc[i])
    out = [pool[i]["text"] for i in order[:40] if pool[i]["case_id"] != x["case_id"]][:k]
    while len(out) < k:
        out.append(random.choice(pool)["text"])
    return out

t0 = time.time()
train_rows = []
for x in split["train"]:
    negs = hard_negs(x)
    train_rows.append({"anchor": x["query"], "positive": P[x["pid"]]["text"], "negative": negs[0], "negative2": negs[1]})
print(f"hard negatives mined in {time.time() - t0:.0f}s", flush=True)
json.dump(train_rows[:3], open(os.path.join(WORK, "train_examples_preview.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

dev = torch.cuda.is_available()
# ---------------------------------------------------------------- bi-encoder
if not args.skip_embedder:
    from sentence_transformers import SentenceTransformer, SentenceTransformerTrainer, SentenceTransformerTrainingArguments, losses
    from sentence_transformers.training_args import BatchSamplers
    m = SentenceTransformer("bhavyagiri/InLegal-Sbert", device="cuda" if dev else "cpu")
    m.max_seq_length = 320
    ds = Dataset.from_list([{"anchor": r["anchor"], "positive": r["positive"], "negative": r["negative"]} for r in train_rows])
    vds = Dataset.from_list([{"anchor": x["query"], "positive": P[x["pid"]]["text"], "negative": hard_negs(x, 1)[0]} for x in split["val"]])
    targs = SentenceTransformerTrainingArguments(
        output_dir=os.path.join(OUT, "embedder_ckpt"), num_train_epochs=args.epochs, per_device_train_batch_size=16,
        per_device_eval_batch_size=16, learning_rate=2e-5, warmup_ratio=0.1, fp16=dev, batch_sampler=BatchSamplers.NO_DUPLICATES,
        eval_strategy="epoch", save_strategy="no", logging_steps=25, report_to=[], seed=7)
    tr = SentenceTransformerTrainer(model=m, args=targs, train_dataset=ds, eval_dataset=vds, loss=losses.MultipleNegativesRankingLoss(m))
    t0 = time.time(); tr.train()
    m.save(os.path.join(OUT, "inlegal-sbert-oil"))
    print(f"embedder trained in {time.time() - t0:.0f}s, peak VRAM {torch.cuda.max_memory_allocated() / 2**20:.0f} MB" if dev else "embedder trained", flush=True)
    del m, tr; torch.cuda.empty_cache()

# ---------------------------------------------------------------- cross-encoder
if not args.skip_reranker:
    from sentence_transformers.cross_encoder import CrossEncoder, CrossEncoderTrainer, CrossEncoderTrainingArguments
    from sentence_transformers.cross_encoder.losses import BinaryCrossEntropyLoss
    ce = CrossEncoder("cross-encoder/ms-marco-MiniLM-L-6-v2", num_labels=1, max_length=384, device="cuda" if dev else "cpu")
    rows = []
    for r in train_rows:
        rows += [{"query": r["anchor"], "passage": r["positive"], "label": 1.0},
                 {"query": r["anchor"], "passage": r["negative"], "label": 0.0},
                 {"query": r["anchor"], "passage": r["negative2"], "label": 0.0}]
    random.shuffle(rows)
    cargs = CrossEncoderTrainingArguments(
        output_dir=os.path.join(OUT, "reranker_ckpt"), num_train_epochs=args.epochs, per_device_train_batch_size=32,
        learning_rate=2e-5, warmup_ratio=0.1, fp16=dev, save_strategy="no", logging_steps=50, report_to=[], seed=7)
    ctr = CrossEncoderTrainer(model=ce, args=cargs, train_dataset=Dataset.from_list(rows), loss=BinaryCrossEntropyLoss(ce))
    t0 = time.time(); ctr.train()
    ce.save(os.path.join(OUT, "msmarco-minilm-oil"))
    print(f"reranker trained in {time.time() - t0:.0f}s", flush=True)

json.dump({"source": "open-india-law v2026.08.1 (Vaquill), Supreme Court judgments, CC BY 4.0",
           "pairs": {k: len(v) for k, v in split.items()}, "cases": len(cases), "epochs": args.epochs,
           "query_generator": "qwen3.5:4b (local, Ollama)", "pii_masking": "NyayaMitra production masker",
           "private_documents_used": 0}, open(os.path.join(OUT, "manifest.json"), "w"), indent=1)
print("done", flush=True)
