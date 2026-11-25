"""Base vs. adapter evaluation on the held-out test split, plus model registration.

  python -m nm_train.evaluate --config configs/smoke_qwen05b.yaml [--register]

Metrics
  provisions: micro precision / recall / F1 over the set of '<ACT> <SECTION>' keys, plus format validity
  doctype:    accuracy
The report states whether fine-tuning is worthwhile: the adapter must beat the base model by
>= `min_gain` F1 (default 0.05) on provisions without hurting doctype accuracy.
"""
from __future__ import annotations

import argparse
import json
import re
import time
from pathlib import Path

from .common import OUT_DIR, TRAIN_DIR, mongo_db, read_jsonl
from .train import load_cfg

KEY_RE = re.compile(r"^[A-Za-z]{2,6} [0-9A-Za-z()./ ]{1,20}$")


def parse_provisions(text: str) -> tuple[set[str], bool]:
    lines = [l.strip(" -•*\t") for l in text.strip().splitlines() if l.strip()]
    if not lines or (len(lines) == 1 and lines[0].upper() == "NONE"):
        return set(), True
    ok = all(KEY_RE.match(l) for l in lines)
    return {" ".join(l.split()) for l in lines}, ok


def prf(gold: list[set[str]], pred: list[set[str]]) -> dict:
    tp = sum(len(g & p) for g, p in zip(gold, pred))
    fp = sum(len(p - g) for g, p in zip(gold, pred))
    fn = sum(len(g - p) for g, p in zip(gold, pred))
    pr = tp / (tp + fp) if tp + fp else (1.0 if not fn else 0.0)
    rc = tp / (tp + fn) if tp + fn else 1.0
    f1 = 2 * pr * rc / (pr + rc) if pr + rc else 0.0
    return {"precision": round(pr, 4), "recall": round(rc, 4), "f1": round(f1, 4)}


def generate(model, tok, rows: list[dict], max_new_tokens: int = 96) -> list[str]:
    import torch

    outs = []
    for r in rows:
        ids = tok.apply_chat_template(r["prompt"], add_generation_prompt=True, return_tensors="pt", return_dict=True).to(model.device)
        with torch.no_grad():
            g = model.generate(**ids, max_new_tokens=max_new_tokens, do_sample=False, pad_token_id=tok.pad_token_id)
        outs.append(tok.decode(g[0, ids["input_ids"].shape[1]:], skip_special_tokens=True))
    return outs


def score(rows: list[dict], outs: list[str]) -> dict:
    prov = [(r, o) for r, o in zip(rows, outs) if r["task"] == "provisions"]
    dt = [(r, o) for r, o in zip(rows, outs) if r["task"] == "doctype"]
    res: dict = {"n": len(rows)}
    if prov:
        parsed = [parse_provisions(o) for _, o in prov]
        res["provisions"] = {**prf([set(r["gold"]) for r, _ in prov], [p for p, _ in parsed]),
                             "format_valid": round(sum(ok for _, ok in parsed) / len(parsed), 4), "n": len(prov)}
    if dt:
        res["doctype"] = {"accuracy": round(sum(o.strip().lower().split()[0:1] == [r["gold"]] for r, o in dt) / len(dt), 4), "n": len(dt)}
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--register", action="store_true")
    ap.add_argument("--min-gain", type=float, default=0.05)
    a = ap.parse_args()
    cfg = load_cfg(a.config)

    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    out = OUT_DIR / cfg["run_name"]
    rows = read_jsonl(TRAIN_DIR / cfg["data_dir"] / "test.jsonl")
    tok = AutoTokenizer.from_pretrained(out / "adapter")
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    t0 = time.time()
    base = AutoModelForCausalLM.from_pretrained(cfg["base_model"], dtype=torch.bfloat16, device_map={"": 0})
    base_outs = generate(base, tok, rows)
    base_scores = score(rows, base_outs)
    tuned = PeftModel.from_pretrained(base, str(out / "adapter"))
    tuned_outs = generate(tuned, tok, rows)
    tuned_scores = score(rows, tuned_outs)

    gain = (tuned_scores.get("provisions", {}).get("f1", 0) - base_scores.get("provisions", {}).get("f1", 0))
    dt_drop = (base_scores.get("doctype", {}).get("accuracy", 0) - tuned_scores.get("doctype", {}).get("accuracy", 0))
    worthwhile = gain >= a.min_gain and dt_drop <= 0.02
    train_report = json.loads((out / "train_report.json").read_text(encoding="utf-8"))
    report = {
        "run": cfg["run_name"], "base_model": cfg["base_model"], "test_examples": len(rows),
        "base": base_scores, "adapter": tuned_scores, "provisions_f1_gain": round(gain, 4), "doctype_accuracy_drop": round(dt_drop, 4),
        "worthwhile": worthwhile,
        "verdict": ("Adapter improves the task enough to justify deployment." if worthwhile else
                    "Not worthwhile: the adapter does not beat the base model by the required margin. Keep RAG-only."),
        "samples": [{"task": r["task"], "gold": r["gold"], "base": b[:200], "adapter": t[:200]} for r, b, t in list(zip(rows, base_outs, tuned_outs))[:8]],
        "seconds": round(time.time() - t0, 1),
    }
    (out / "eval_report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "samples"}, indent=2))

    if a.register:
        db = mongo_db()
        now = time.strftime("%Y-%m-%dT%H:%M:%S")
        from datetime import datetime

        db.training_jobs.insert_one({
            "name": cfg["run_name"], "baseModel": cfg["base_model"], "method": cfg.get("method", "qlora"), "dataset": cfg["data_dir"],
            "config": cfg, "status": "completed", "metrics": {"train": train_report["metrics"], "eval": {"base": base_scores, "adapter": tuned_scores}},
            "outputPath": str(out / "adapter"), "finishedAt": datetime.now(), "createdAt": datetime.now(), "updatedAt": datetime.now(),
        })
        db.model_versions.insert_one({
            "name": f"{cfg['run_name']}-adapter", "kind": "lora_adapter", "baseModel": cfg["base_model"], "version": now,
            "path": str(out / "adapter"), "metrics": {"provisions_f1": tuned_scores.get("provisions", {}).get("f1"),
                                                      "doctype_accuracy": tuned_scores.get("doctype", {}).get("accuracy"),
                                                      "provisions_f1_gain": round(gain, 4), "peak_vram_mb": train_report["peak_vram_mb"]},
            "active": False, "notes": report["verdict"], "createdAt": datetime.now(), "updatedAt": datetime.now(),
        })
        print("registered in training_jobs + model_versions (inactive)")


if __name__ == "__main__":
    main()
