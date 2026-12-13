"""Step 1: sample passages from the open-india-law Supreme Court judgments (CC BY 4.0).
One or two mid-judgment passages from each of N randomly chosen judgments (headers and cause titles skipped).
Run with the training venv:  training\\.venv\\Scripts\\python training\\oil\\sample.py [N_CASES]
"""
import json, os, random, re, sys
import pyarrow.parquet as pq

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC = os.path.join(ROOT, "data", "open-india-law", "in_supreme-court_judgments.parquet")
WORK = os.path.join(os.path.dirname(__file__), "work"); os.makedirs(WORK, exist_ok=True)
N_CASES = int(sys.argv[1]) if len(sys.argv) > 1 else 2200
random.seed(7)
STOP = {"the", "of", "and", "to", "in", "that", "is", "a", "by", "was", "be", "for", "on", "it", "as", "which", "with", "not"}
def english(t):
    w = re.findall(r"[a-z]+", t.lower())
    return len(w) > 0 and sum(x in STOP for x in w) / len(w) >= 0.2
PREFIX = re.compile(r"^Case:.*?Section:\s*(PARAGRAPH\s*[\d.]*|\S+)\s*")

pf = pq.ParquetFile(SRC)
names = pf.schema_arrow.names
TEXT = next(c for c in ("text", "chunk_text", "content", "chunk") if c in names)
want = [c for c in ("case_id", "chunk_index", TEXT, "title", "year", "decision_date", "citation") if c in names]
print("columns used:", want, "rows:", pf.metadata.num_rows, flush=True)

# pass 1: case ids and chunk counts
counts = {}
for b in pf.iter_batches(columns=["case_id"], batch_size=200_000):
    for c in b.column(0).to_pylist():
        counts[c] = counts.get(c, 0) + 1
eligible = [c for c, n in counts.items() if n >= 6]
chosen = set(random.sample(eligible, min(N_CASES, len(eligible))))
print(f"{len(counts)} judgments, {len(eligible)} with >=6 chunks, sampling {len(chosen)}", flush=True)

# pass 2: collect chunks of chosen cases
by_case = {}
for b in pf.iter_batches(columns=want, batch_size=100_000):
    d = b.to_pydict()
    for i, cid in enumerate(d["case_id"]):
        if cid in chosen:
            by_case.setdefault(cid, []).append({k: d[k][i] for k in want})

out = open(os.path.join(WORK, "passages.jsonl"), "w", encoding="utf-8")
n = 0
for cid, chunks in by_case.items():
    chunks.sort(key=lambda r: r.get("chunk_index") or 0)
    mid = []
    for c in chunks[2:-1]:
        t = PREFIX.sub("", " ".join((c[TEXT] or "").split()), count=1)
        letters = [ch for ch in t if ch.isalpha()]
        if 700 <= len(t) <= 2600 and letters and sum(ch.isascii() for ch in letters) / len(letters) >= 0.97 and len(letters) / len(t) >= 0.7 and len(t.split()) >= 100 and english(t):
            c[TEXT] = t; mid.append(c)
    for c in random.sample(mid, min(2, len(mid))):
        out.write(json.dumps({"pid": f"{cid}:{c.get('chunk_index')}", "case_id": cid, "title": c.get("title"),
                              "year": c.get("year"), "text": " ".join(c[TEXT].split())}, ensure_ascii=False) + "\n")
        n += 1
print(f"wrote {n} passages from {len(by_case)} judgments", flush=True)
