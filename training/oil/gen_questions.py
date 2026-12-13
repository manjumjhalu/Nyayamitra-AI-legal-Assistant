"""Step 2: generate one legal-research question per passage with the local LLM (Ollama, qwen3.5:4b).
Input : training/oil/work/passages_masked.jsonl  ({pid, case_id, title, year, text})
Output: training/oil/work/pairs.jsonl            ({pid, case_id, query})  -- appended, resumable.
Run with the AI-service venv:  services\\ai\\.venv\\Scripts\\python training\\oil\\gen_questions.py
"""
import json, os, sys, time, urllib.request

WORK = os.path.join(os.path.dirname(__file__), "work")
SRC, OUT = os.path.join(WORK, "passages_masked.jsonl"), os.path.join(WORK, "pairs.jsonl")
MODEL = os.environ.get("OIL_QGEN_MODEL", "qwen3.5:4b")
PROMPT = (
    "You help build a search benchmark for Indian lawyers.\n"
    "Read the passage from a Supreme Court of India judgment and write ONE question that a lawyer might type into a "
    "legal research tool, which this passage answers.\n"
    "Rules: at most 25 words; use plain legal language; do not copy sentences from the passage; do not name the parties "
    "or the case; mention a statute or section only if the passage is about it. Output only the question.\n\nPASSAGE:\n{p}\n\nQUESTION:"
)


def ask(passage: str) -> str:
    body = json.dumps({"model": MODEL, "prompt": PROMPT.format(p=passage[:2400]), "stream": False, "think": False,
                       "options": {"temperature": 0.3, "num_predict": 60, "seed": 7}}).encode()
    req = urllib.request.Request("http://127.0.0.1:11434/api/generate", data=body, headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=180) as r:
        txt = json.loads(r.read())["response"].strip()
    txt = txt.splitlines()[0].strip().strip('"').strip()
    return txt


def main():
    done = set()
    if os.path.exists(OUT):
        done = {json.loads(l)["pid"] for l in open(OUT, encoding="utf-8")}
    rows = [json.loads(l) for l in open(SRC, encoding="utf-8")]
    todo = [r for r in rows if r["pid"] not in done]
    print(f"{len(done)} done, {len(todo)} to go", flush=True)
    t0 = time.time()
    with open(OUT, "a", encoding="utf-8") as f:
        for i, r in enumerate(todo, 1):
            try:
                q = ask(r["text"])
            except Exception as e:
                print("error", r["pid"], e, flush=True); time.sleep(2); continue
            if not (15 <= len(q) <= 260) or not q.endswith("?"):
                q = q if q.endswith("?") and len(q) >= 15 else ""
            if q:
                f.write(json.dumps({"pid": r["pid"], "case_id": r["case_id"], "query": q}, ensure_ascii=False) + "\n"); f.flush()
            if i % 100 == 0:
                rate = i / (time.time() - t0)
                print(f"{i}/{len(todo)}  {rate:.2f}/s  eta {(len(todo) - i) / rate / 60:.0f} min", flush=True)
    print("finished", flush=True)


if __name__ == "__main__":
    main()
