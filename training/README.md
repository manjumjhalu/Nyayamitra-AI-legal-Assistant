# Fine-tuning pipeline (Phase 11)

Separate Python 3.11 environment (CUDA torch, transformers 5, TRL 1.x, PEFT, bitsandbytes), so training
dependencies can never break the AI service.

```powershell
uv sync --project training --extra dev
```

## Rules enforced in code

- **Never trains on private advocate uploads.** `prepare.py` queries only `repo="public", approval="approved"`
  (asserted, and re-checked per document). The manifest records `private_documents_used: 0`.
- Curated JSONL rows must carry `source` and `license`, or they are rejected.
- All text is PII-masked with the production masker before it enters a dataset.
- Exact and near-duplicate (MinHash, 5-gram, Jaccard ≥ 0.85) removal.
- Group-aware train/val/test split by source document (no passage leakage). With fewer than 10 groups the
  split falls back to per-example and the manifest says `leakage_risk: true`.
- `train.py` refuses to start while Ollama holds a model in VRAM (`--unload-ollama` evicts it).

## Steps

```powershell
cd training
.venv\Scripts\python -m nm_train.synth --n 400            # optional: project-owned synthetic provision data
.venv\Scripts\python -m nm_train.prepare                  # → data/processed/v1/{train,val,test}.jsonl + manifest.json
.venv\Scripts\python -m nm_train.train --config configs/smoke_qwen05b.yaml --unload-ollama
.venv\Scripts\python -m nm_train.evaluate --config configs/smoke_qwen05b.yaml --register
```

`evaluate.py` compares the base model with base+adapter on the held-out test split and writes
`outputs/<run>/eval_report.json` with a **worthwhile / not worthwhile** verdict (F1 gain ≥ 0.05, no doctype
regression). With `--register` it writes the run to `training_jobs` and the adapter to `model_versions`
(inactive, so an admin must activate it).

## Smoke run on this laptop (2026-11-25)

| | |
|---|---|
| Base | `Qwen/Qwen2.5-0.5B-Instruct` (Apache-2.0), QLoRA 4-bit NF4, LoRA r=16 on all linear layers |
| Data | 308 train / 50 val / 50 test (2 approved public docs + 400 synthetic template sentences) |
| Trainable | 8.8 M params (2.7%) |
| Time / VRAM | 414 s, **peak 1.37 GB** |
| Val loss | 0.017 (token accuracy 99.4%) |
| Test F1 (provisions) | base **0.00** → adapter **0.98** (P 0.99 / R 0.97) |

**How to read this.** The pipeline works end to end on a 6 GB GPU. The test set comes from the same
template generator as the training data, so 0.98 reflects in-distribution performance, not real documents.
The production rule extractor already does this task deterministically, so the adapter stays **inactive**.
Fine-tuning is only worth its GPU time for a task where RAG plus rules measurably falls short, on a
curated, authorised dataset.

## Production-size config

`configs/qlora_3b.yaml` (Qwen2.5-3B-Instruct, QLoRA) is sized for about 3.5–4.5 GB VRAM at sequence length 1024.
It hasn't been run yet: there's no authorised dataset that justifies it.
