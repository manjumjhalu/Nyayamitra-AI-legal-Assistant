"""Dataset preparation: collect → clean → PII-strip → deduplicate → build instruction tasks → split.

Sources (and ONLY these):
  1. Admin-APPROVED documents in the PUBLIC repository (MongoDB `documents`, repo="public",
     approval="approved"). Private advocate uploads are never read: the query is hard-coded and asserted.
  2. Curated JSONL files in training/data/curated/*.jsonl, one object per line:
       {"prompt": "...", "completion": "...", "source": "...", "license": "..."}
     Rows without `source` and `license` are rejected (provenance is mandatory).

Tasks built from public documents have deterministic, verifiable labels:
  * provisions — "list statutory provisions cited in this passage" (labels from the rule extractor)
  * doctype    — "which kind of document is this passage from" (admin-approved metadata)

Usage:  python -m nm_train.prepare --out data/processed/v1 [--min-words 40]
"""
from __future__ import annotations

import argparse
import json
import random
import re
import time
from pathlib import Path

from .common import DATA_DIR, legal_refs, mongo_db, pii, sha, write_jsonl

DOC_TYPES = ["fir", "charge_sheet", "judgment", "bail_application", "petition", "legal_notice", "order", "other"]
SYSTEM = "You are a precise Indian legal analysis assistant."

PUBLIC_ONLY = {"repo": "public", "approval": "approved", "deletedAt": None, "status": "processed"}


# ------------------------------------------------------------------ cleaning
def clean(text: str) -> str:
    text = text.replace(" ", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def passages_from_pages(page_texts: list[dict], min_words: int, max_words: int = 220) -> list[dict]:
    out = []
    for p in page_texts:
        paras = [clean(x) for x in re.split(r"\n\s*\n", p.get("text", "")) if x.strip()]
        buf: list[str] = []
        for para in paras + [""]:
            if para and len(" ".join(buf + [para]).split()) <= max_words:
                buf.append(para)
                continue
            joined = " ".join(" ".join(buf).split())
            if len(joined.split()) >= min_words:
                out.append({"page": p["page"], "text": joined})
            buf = [para] if para else []
    return out


# ------------------------------------------------------------------ dedupe
def _shingles(text: str, n: int = 5) -> set[str]:
    w = re.findall(r"\w+", text.lower())
    return {" ".join(w[i : i + n]) for i in range(max(1, len(w) - n + 1))}


def minhash(text: str, perms: int = 64) -> tuple[int, ...]:
    sh = _shingles(text)
    import hashlib

    return tuple(min(int.from_bytes(hashlib.blake2b(f"{i}:{s}".encode(), digest_size=8).digest(), "big") for s in sh)
                 for i in range(perms))


def dedupe(rows: list[dict], key: str = "text", threshold: float = 0.85) -> tuple[list[dict], dict]:
    seen_exact: set[str] = set()
    sigs: list[tuple[int, ...]] = []
    kept, exact, near = [], 0, 0
    for r in rows:
        norm = " ".join(r[key].lower().split())
        h = sha(norm)
        if h in seen_exact:
            exact += 1
            continue
        sig = minhash(norm)
        if any(sum(a == b for a, b in zip(sig, s)) / len(sig) >= threshold for s in sigs):
            near += 1
            continue
        seen_exact.add(h)
        sigs.append(sig)
        kept.append(r)
    return kept, {"exact_duplicates": exact, "near_duplicates": near}


# ------------------------------------------------------------------ PII
def strip_pii(text: str) -> tuple[str, int]:
    masked, findings = pii.mask_text(text)
    return masked, len(findings)


# ------------------------------------------------------------------ tasks
def provision_example(passage: str) -> dict:
    keys = sorted({r.key() for r in legal_refs.extract_sections(passage)})
    return {
        "task": "provisions",
        "prompt": [{"role": "system", "content": SYSTEM},
                   {"role": "user", "content": "List every statutory provision cited in the passage below, one per line, "
                    "formatted as '<ACT> <SECTION>' (e.g. 'IPC 302', 'BNS 103(1)', 'CrPC 438'). If none are cited, answer NONE.\n\n"
                    f"PASSAGE:\n{passage}"}],
        "completion": [{"role": "assistant", "content": "\n".join(keys) if keys else "NONE"}],
        "gold": keys,
    }


def doctype_example(passage: str, label: str) -> dict:
    return {
        "task": "doctype",
        "prompt": [{"role": "system", "content": SYSTEM},
                   {"role": "user", "content": f"Classify the document this passage comes from. Answer with exactly one of: {', '.join(DOC_TYPES)}.\n\n"
                    f"PASSAGE:\n{passage}"}],
        "completion": [{"role": "assistant", "content": label}],
        "gold": label,
    }


def load_public_documents() -> list[dict]:
    db = mongo_db()
    q = dict(PUBLIC_ONLY)
    assert q["repo"] == "public" and q["approval"] == "approved", "training must only read approved public documents"
    docs = list(db.documents.find(q, {"title": 1, "docType": 1, "pageTexts": 1, "source": 1, "sourceUrl": 1, "sha256": 1, "repo": 1}))
    for d in docs:  # defence in depth
        if d.get("repo") != "public":
            raise RuntimeError("non-public document reached the training pipeline")
    return docs


def load_curated(dirpath: Path) -> tuple[list[dict], int]:
    rows, rejected = [], 0
    for f in sorted(dirpath.glob("*.jsonl")):
        for line in f.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            if not (r.get("prompt") and r.get("completion") and r.get("source") and r.get("license")):
                rejected += 1
                continue
            if r.get("task") == "provisions":
                # labels are always recomputed with the production extractor
                rows.append({**provision_example(strip_pii(r["prompt"])[0]), "source": r["source"], "license": r["license"]})
                continue
            rows.append({"task": "curated", "source": r["source"], "license": r["license"],
                         "prompt": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": r["prompt"]}],
                         "completion": [{"role": "assistant", "content": r["completion"]}], "gold": r["completion"]})
    return rows, rejected


def split(examples: list[dict], seed: int = 13, ratios=(0.8, 0.1, 0.1)) -> tuple[dict[str, list[dict]], bool]:
    """Group-aware split by source document (prevents passage leakage across splits). With fewer than
    10 documents a group split is impossible, so we split by example and flag `leakage_risk`."""
    groups = sorted({e["group"] for e in examples})
    rnd = random.Random(seed)
    if len(groups) >= 10:
        rnd.shuffle(groups)
        n = len(groups)
        a, b = int(n * ratios[0]), int(n * (ratios[0] + ratios[1]))
        gs = {"train": set(groups[:a]), "val": set(groups[a:b]), "test": set(groups[b:])}
        return {k: [e for e in examples if e["group"] in v] for k, v in gs.items()}, False
    ex = examples[:]
    rnd.shuffle(ex)
    n = len(ex)
    a, b = max(1, int(n * ratios[0])), max(1, int(n * (ratios[0] + ratios[1])))
    return {"train": ex[:a], "val": ex[a:b], "test": ex[b:] or ex[-1:]}, True


def build(out: Path, min_words: int, none_ratio: float = 0.3, seed: int = 13) -> dict:
    t0 = time.time()
    docs = load_public_documents()
    passages, pii_masked = [], 0
    for d in docs:
        for p in passages_from_pages(d.get("pageTexts") or [], min_words):
            text, n = strip_pii(p["text"])
            pii_masked += n
            passages.append({"text": text, "page": p["page"], "group": str(d["_id"]), "docType": d.get("docType") or "other",
                             "title": d.get("title")})
    passages, dd = dedupe(passages)
    rnd = random.Random(seed)
    examples = []
    for p in passages:
        prov = provision_example(p["text"])
        if prov["gold"] or rnd.random() < none_ratio:
            examples.append({**prov, "group": p["group"], "page": p["page"]})
        if p["docType"] in DOC_TYPES:
            examples.append({**doctype_example(p["text"], p["docType"]), "group": p["group"], "page": p["page"]})
    curated, rejected = load_curated(DATA_DIR / "curated")
    for i, c in enumerate(curated):
        examples.append({**c, "group": f"curated:{c['source']}:{i // 50}"})
    splits, leakage = split(examples, seed)
    for name, rows in splits.items():
        write_jsonl(out / f"{name}.jsonl", rows)
    manifest = {
        "created": time.strftime("%Y-%m-%dT%H:%M:%S"), "sources": {"public_documents": len(docs), "curated_rows": len(curated),
                                                                    "curated_rejected_missing_provenance": rejected},
        "documents": [{"id": str(d["_id"]), "title": d.get("title"), "source": d.get("source"), "sourceUrl": d.get("sourceUrl"),
                       "sha256": d.get("sha256")} for d in docs],
        "passages": len(passages), "dedupe": dd, "pii_spans_masked": pii_masked,
        "examples": {k: len(v) for k, v in splits.items()},
        "tasks": {t: sum(1 for e in examples if e["task"] == t) for t in ("provisions", "doctype", "curated")},
        "curated_sources": sorted({c["source"] for c in curated}),
        "leakage_risk": leakage, "private_documents_used": 0, "seconds": round(time.time() - t0, 1),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DATA_DIR / "processed" / "v1"))
    ap.add_argument("--min-words", type=int, default=40)
    a = ap.parse_args()
    print(json.dumps(build(Path(a.out), a.min_words), indent=2))


if __name__ == "__main__":
    main()
