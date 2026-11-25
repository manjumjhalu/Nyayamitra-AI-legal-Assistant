# Test & Evaluation Results — 2026-11-25

## Automated suites — 51 tests passing

| Suite | Command | Result |
|---|---|---|
| AI service (real InLegal-SBERT, temp ChromaDB, real PaddleOCR) | `services\ai\.venv\Scripts\python -m pytest services\ai\tests -q` | **24 passed** |
| API (vitest + supertest, real MongoDB test DB) | `npm --prefix apps\api test` | **19 passed** |
| Training pipeline | `training\.venv\Scripts\python -m pytest training\tests -q` | **8 passed** |
| Frontend typecheck + production build | `npx tsc -b; npx vite build` (apps/web) | clean |
| API typecheck + build | `npm --prefix apps\api run build` | clean |

## OCR accuracy (PaddleOCR on image-only scanned PDFs)

| Script | Engine / models | CER | Confidence | Notes |
|---|---|---|---|---|
| English FIR page | PP-OCRv5 mobile det + en rec | **0.0%** | 99.2 | line order preserved; `BNS 103(1)` still extracted from OCR text |
| Kannada page | PP-OCRv5 mobile det + `ka_PP-OCRv3_mobile_rec` | **2.9%** | 97.2 | language auto-detected as `kn`; word spaces are dropped (known limitation) |

Speed on CPU: ~4 s per page for English, <1 s per Kannada line. Two pitfalls were found and handled: PaddleOCR
ignores `lang` once any model name is set (the Kannada model must be named explicitly), and oneDNN must be
disabled on Windows (paddle 3.3 executor bug).

## Retrieval quality (labelled sets, `Admin → AI evaluation` / `scripts/run-eval.mjs`)

Retrieval runs over the whole public repository (other documents act as distractors).

| Dataset | Reranker | Recall@1 | Recall@3 | Precision@1 | MRR | p50 latency |
|---|---|---|---|---|---|---|
| synthetic_judgment (10 q) | off | 0.50 | 1.00 | 0.50 | 0.72 | 45 ms |
| synthetic_judgment (10 q) | **on** | **0.90** | 1.00 | **0.90** | **0.95** | 123 ms |
| synthetic_fir (5 q) | off | 0.40 | 1.00 | 0.40 | 0.67 | 43 ms |
| synthetic_fir (5 q) | **on** | **1.00** | 1.00 | **1.00** | **1.00** | 119 ms |

The cross-encoder reranker is worth its ~80 ms.

## Grounded generation (Llama 3.1 8B Q4_K_M, full RAG)

| Dataset | Groundedness* | Hallucination rate | Citation accuracy | Abstention accuracy | p50 / p95 latency | GPU peak |
|---|---|---|---|---|---|---|
| synthetic_judgment (12 q, 2 unanswerable) — before fixes | 0.39 | 16.7% | 70% | 83% | 2.6 / 4.4 s | 5.07 GB |
| synthetic_judgment — **after fixes** | **0.77** | **0%** | **100%** | **100%** | 2.3 / 4.5 s | 5.06 / 6.14 GB |
| synthetic_fir (7 q, 2 unanswerable) — before | 0.67 | 0% | 60% | 57% | — | — |
| synthetic_fir — **after** | 0.60 | **0%** | **100%** | **100%** | 2.0 / 5.0 s | 5.06 GB |

\*Groundedness is a lexical heuristic (share of cited sentences whose words appear in the cited passage).
It under-scores faithful paraphrase, so read it as a floor, not an exact measure.

What the evaluation changed:
1. **Relevance gate.** Measured cross-encoder logits don't separate answerable from unanswerable questions on
   legal text (an unanswerable question scored −5.5, an answerable one −9.6). The −8 floor was discarding real
   evidence, so it's now −11.5 (extreme irrelevance only). Abstention relies on the prompt and verifier,
   which refused 4/4 unanswerable questions.
2. **Partial refusals** ("answer part A; the sources don't cover B") are no longer scored as full refusals.
3. **Source-id hint** ("there are exactly N sources") eliminated invented `[S#]` references.

## Document analysis (Llama 3.1, structured JSON)

| Document | Result |
|---|---|
| Synthetic FIR | all fields correct; `accused: null` (the FIR names none), so nothing was invented; 22 s |
| Synthetic charge sheet | accused, charges, evidence and witnesses correct; flagged the real defence weakness (no independent witness for A2) |
| Synthetic judgment summary | key points with correct page links; 15 s |

A grounding pass now locates every extracted item in the source passages, corrects or fills its page
numbers, and marks items it can't find as **unverified**.

## Bug found by real runs

`"Section 103(1) and Section 3(5) of the BNS"` extracted only 3(5): a repeated "Section" word inside a list.
Fixed, with a regression test.

## Fine-tuning smoke test

See [training/README.md](../training/README.md): QLoRA on Qwen2.5-0.5B, 414 s, peak 1.37 GB VRAM, provision F1
0.00 → 0.98 on in-distribution synthetic test data. The pipeline is verified; the adapter isn't deployed.

## Production mode

`scripts/start-prod.ps1` started all five services and served the web build on :4000. The 3D landing page
and pdf.js document viewer worked under the strict CSP with zero console errors. `scripts/backup.ps1 -Restart`
produced a consistent archive (db, storage, chroma, .env) and restarted with all data intact.

## Real-corpus readiness (Phase 15), on a generated synthetic corpus

| Check | Result |
|---|---|
| Bulk import of 7 files (4 text judgments, 1 image-only scan, 1 exact duplicate, 1 unlicensed) | 5 imported, duplicate detected by SHA-256, unlicensed file **skipped** |
| Re-run of the importer | idempotent: 5 duplicates, previously failed file re-queued and processed |
| Scanned order through the importer | OCR'd in 16 s, classified, approved |
| Suggested court + year vs. truth | **9/10** correct (the miss was fixed: ", Mysuru" suffix now kept) |
| Custom labelled set via API (8 q, 2 unanswerable) | validation rejects answerable questions without pages, and pages beyond the document |
| Retrieval on it (6 public documents as distractors) | Recall@1 1.00, MRR 1.00, p50 231 ms |
| Full RAG on it | groundedness 0.83, hallucination 0%, citation accuracy 100%, abstention accuracy 100% |

Bugs found and fixed in this phase:
- **Cited precedent proposed as case title.** For a Delhi judgment the title suggestion was "Gian Singh v.
  State of Punjab", a case cited in paragraph 3. Titles now come only from the caption, and a name followed
  by a reporter citation is rejected (regression test added).
- **Scanned ingestion failing 3/3 with "fetch failed".** While OCR loaded the CPU, uvicorn closed an idle
  keep-alive connection exactly as Node reused it. The ingest worker treated one failed status poll as a
  failed job and redid the OCR. Fixes: GETs retry once on transient socket errors (the real cause is now
  logged), the worker tolerates up to ~1 min of poll failures, and uvicorn keep-alive is raised to 30 s.

## Not yet measured

- **A real published judgment.** The court websites refused automated downloads from this machine
  (HTTP 404 to scripted requests). Add one manually to `data/samples` and run `scripts/e2e-milestone.mjs`.
- NER precision/recall on a labelled Indian legal set; larger, real-document QA benchmarks.
