# Phase 1 — Development Environment Report

Inspected: 2026-11-25 on the target laptop.

## Hardware

| Component | Detected | Implication |
|---|---|---|
| CPU | AMD Ryzen 7 7735HS, 8 cores / 16 threads | Good for CPU-side NER, OCR and embedding batches |
| RAM | 15.2 GB visible (≈5 GB free at idle) | Never load every model at once; on-demand loading + idle unload |
| GPU | NVIDIA GeForce RTX 4050 Laptop, 6141 MiB VRAM (≈870 MiB used by display) | ≈5.2 GB usable; reserved for the LLM during chat |
| Driver | 616.92, CUDA UMD 13.4 | PyTorch CUDA wheels (cu12x) are compatible with this driver |
| CUDA toolkit (nvcc) | Not installed | Not needed: PyTorch / Ollama ship their own CUDA runtime |
| Disk | C: 158 GB free | Enough for models, ChromaDB and document storage |

## Software

| Tool | Version | Status |
|---|---|---|
| Python (system) | 3.15.2 | Too new for PyTorch / spaCy wheels → **not used** |
| Python (uv-managed) | 3.11.16, 3.10.21 | 3.11 → AI service + training; 3.10 → isolated legal-NER worker |
| uv | 0.12.15 | Used for all Python venvs |
| Node.js / npm | 24.19.0 / 11.17.0 | OK |
| Git | 2.55.0 | OK |
| Ollama | 0.40.2 | Installed; server started on demand |
| Docker | 29.9.2 (daemon off) | Not required |
| MongoDB | 9.0.8 portable (`tools/mongodb`) | The winget install hung on UAC; the official zip runs without admin |
| OCR | PaddleOCR 3.4 / paddlepaddle 3.3 (pip) | Primary engine, no admin rights. Tesseract not installed (its winget installer needs UAC) |

## Models already on disk

| Model | Location | Size | Verified |
|---|---|---|---|
| `llama3.1:latest` (8B Instruct, Q4_K_M, 128K ctx max) | Ollama | 4.9 GB | ✅ `ollama show` |
| `qwen3.5:4b` (Q4_K_M) | Ollama | 3.3 GB | ✅ low-VRAM fallback LLM |
| `bhavyagiri/InLegal-Sbert` | HF cache | 421 MB | ✅ model card read locally (see below) |
| `law-ai/InLegalBERT` | HF cache | 510 MB | ✅ base encoder (MLM, not a sentence model) |
| `sentence-transformers/all-MiniLM-L6-v2` | HF cache | 88 MB | ✅ generic fallback embedder |

## Model verification

### InLegal-SBERT — `bhavyagiri/InLegal-Sbert`
- Model card (license **MIT**): sentence-transformers model built on `law-ai/InLegalBERT`, trained on Indian court judgments.
- Architecture (from `modules.json` + configs): `BertModel` (max_seq_length 512) → mean pooling (768) → Dense 768→768 with Tanh.
- Loading interface: `SentenceTransformer("bhavyagiri/InLegal-Sbert")`. **Output dimension 768.**
- Footprint: ≈110M params, ≈440 MB fp32. Runs on CPU by default (keeps VRAM for the LLM); GPU fp16 is optional during bulk ingest.

### OpenNyAI Legal NER — `opennyaiorg/en_legal_ner_trf`
- Install: `pip install https://huggingface.co/opennyaiorg/en_legal_ner_trf/resolve/main/en_legal_ner_trf-any-py3-none-any.whl` (≈447 MB wheel, version 3.2.0).
- `meta.json`: `spacy_version ">=3.2.2,<3.3.0"`, requires `spacy-transformers>=1.1.4,<1.2.0`; transformer = `roberta-base`; pipeline `["transformer","ner"]`.
- 14 labels: CASE_NUMBER, COURT, DATE, GPE, JUDGE, LAWYER, ORG, OTHER_PERSON, PETITIONER, PRECEDENT, PROVISION, RESPONDENT, STATUTE, WITNESS.
- Reported strict F1 ≈ 90.7–91.1.
- **Constraint:** spaCy 3.2.x is old and pins old `transformers`/`torch`. It cannot share a venv with the main AI service, so it runs as a **separate Python 3.10 microservice** (`services/ner`), CPU-only.
- A smaller `en_legal_ner_sm` exists (F1 74.87, no transformer). It's the fallback if the trf model is too slow.

### Llama 3 Instruct (main LLM)
- Using `llama3.1:latest` (Llama 3.1 8B Instruct, Q4_K_M) through Ollama. This is the same Llama 3 family, with a longer context.
- **Benchmark on this laptop** (num_ctx 4096, temperature 0.1):
  - Cold load 9.2 s, generation **22.5 tokens/s**.
  - `ollama ps`: 5.6 GB resident, **25% CPU / 75% GPU** split; GPU memory 4.9 / 6.1 GB.
- The benchmark question about Sec. 438 CrPC got a partly made-up answer without retrieval (it called it the "Bail Bond" provision). This confirms the design rule: **every legal answer must be grounded in retrieved passages.**
- Context budget: 4096 tokens by default (configurable to 6144). A larger context pushes more layers to CPU and halves the speed.

## Hardware strategy (applied everywhere)

1. **GPU is reserved for the LLM.** Embeddings, NER, OCR and classification run on CPU by default.
2. **On-demand model loading** with idle unload (Python services lazy-load; Ollama `keep_alive` of 5 min).
3. **Controlled context:** RAG packs ≤ ~2,800 tokens of evidence, plus the prompt and a 700-token answer, into 4K.
4. **Batching:** embeddings in batches of 16–32 on CPU; ingestion runs in a background queue, one document at a time.
5. **Fine-tuning** (QLoRA, 4-bit) runs **only when Ollama is stopped**. Recommended base for 6 GB is a ≤4B model. 8B QLoRA is possible but tight (seq len ≤ 1024, batch 1, gradient checkpointing).
