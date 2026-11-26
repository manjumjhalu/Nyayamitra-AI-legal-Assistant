# NyāyaMitra 2.0 — One-click AI Model Evaluation

Double-click **`evaluation\RUN_EVALUATION.bat`** (or the root shortcut `RUN_EVALUATION.bat`).
Choose `1` QUICK (default after 10 s) or `2` FULL. You can also pass the mode directly: `RUN_EVALUATION.bat FULL`.

The BAT activates `services\ai\.venv`, checks the report/metric libraries (and installs only small Python packages if any
are missing — **never models**), starts the NyāyaMitra stack if the AI service is down, lists the installed Ollama
models, runs every evaluator, writes the reports and opens the dashboard.

| Output | Path |
|---|---|
| Raw results | `evaluation/reports/evaluation_results.json` (+ timestamped copy in `reports/history/`) |
| Evaluation matrix | `evaluation/reports/evaluation_matrix.xlsx` (matrix, all metrics, LLM answers, human rating sheet, NER/OCR/probe detail) |
| Dashboard | `evaluation/reports/evaluation_dashboard.html` (self-contained, works offline) |
| Report | `evaluation/reports/evaluation_report.pdf` (hardware, models, methodology, metrics, analysis, limitations, conclusion) |
| Log | `evaluation/logs/evaluation.log` |

## What is evaluated, and how

| Component | Model actually tested | Metrics | Ground truth |
|---|---|---|---|
| Qwen LLM | every `qwen3*` / `qwen3.5*` model installed in Ollama (missing 4B/8B sizes reported **NOT INSTALLED**) | success rate, latency, tokens/s, factual correctness (verified key facts), response consistency, GPU VRAM/utilisation | `datasets/legal_questions.json` |
| Production LLM (baseline) | `LLM_MODEL` from `.env` | same as above + RAG citation correctness and abstention on real judgments | `datasets/legal_questions.json`, `retrieval_ground_truth.json` |
| InLegalBERT | `law-ai/InLegalBERT` (encoder — no chatbot metrics) | MLM cloze top-1/top-5, linear-probe accuracy / macro P/R/F1 (leave-one-out), latency, memory | `datasets/legal_classification.json` |
| InLegal-SBERT | `bhavyagiri/InLegal-Sbert` | Precision@1/3/5, Recall@5, MRR, cosine separation, latency | `datasets/semantic_search.json` |
| OpenNyAI NER | `en_legal_ner_trf` (service on :8010 or its own venv) | entity P/R/F1 strict and lenient, per label / category, latency | `datasets/ner_ground_truth.json` |
| PaddleOCR | production OCR wrapper (PP-OCRv5 en, PP-OCRv3 Kannada) | CER, WER, completeness, time per page | `datasets/ocr_ground_truth.json` (exact rendered text + real PDF text layer) |
| ChromaDB | temp DB (deleted after) + production KB read-only | insert, P@1/R@5/MRR, query latency, metadata filter, persistence, real-judgment retrieval, private isolation | `semantic_search.json`, `retrieval_ground_truth.json` |

## Honesty rules built in

* Metrics without valid ground truth are written **NOT EVALUATED**, never 0 and never estimated. Human-rated relevance stays
  NOT EVALUATED until someone fills the *LLM rating sheet* in the Excel file and saves it as `datasets/human_ratings.json`
  (`[{"model": "...", "id": "q1", "rating": 4}, ...]`).
* No combined "overall accuracy": each model type keeps its own metrics. In the matrix, retrieval Precision/Recall are
  Precision@1 / Recall@5 and NER uses lenient matching (strict scores are in the details).
* Hugging Face offline mode is forced — nothing is downloaded. No weights are modified, nothing is fine-tuned, `.env` is only read.
* Production ChromaDB collections are only queried through the AI service; write tests use a throw-away database.
* Every failure is logged and the run continues with the remaining components.

## Command line

```powershell
services\ai\.venv\Scripts\python.exe evaluation\run_evaluation.py --mode quick
services\ai\.venv\Scripts\python.exe evaluation\run_evaluation.py --mode full --only qwen,ner --no-open
```
