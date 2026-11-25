# Test Results — 2026-11-25

## Automated

| Suite | Command | Result |
|---|---|---|
| AI service (pytest, real InLegal-SBERT + temp ChromaDB) | `services\ai\.venv\Scripts\python -m pytest services\ai\tests -q` | **17 passed** |
| API (vitest + supertest, real MongoDB test DB) | `npm --prefix apps\api test` | **18 passed** |
| Frontend typecheck + production build | `npx tsc -b; npx vite build` (apps/web) | clean |
| API typecheck | `npx tsc --noEmit` (apps/api) | clean |

AI coverage: page preservation, section/citation extraction (incl. BNS vs BNSS), PII masking + Aadhaar checksum,
Kannada detection, section-aware chunking, full ingest, **cross-org isolation**, unapproved-public hiding,
relevance gate, verifier (hallucinated sections, citations, invalid [S#]), entity PII scrubbing.

API coverage: password policy, duplicate email, refresh cookie, no admin self-registration, pending judges,
cross-org case/document access (404 rather than 403, so existence isn't leaked), magic-byte rejection, PDF JavaScript rejection,
public-upload RBAC, duplicate detection, encrypted round-trip download, admin-only routes, audit log without content.

## End-to-end (real services, synthetic judgment PDF)

| Metric | Cold | Warm |
|---|---|---|
| Ingest 3-page PDF (all 11 stages) | 81 s | 4.4 s |
| Retrieval (embed + hybrid + rerank) | 14.3 s | ~100 ms |
| Llama 3.1 answer (≈100 tokens) | 15.7 s | 5.0 s (22 tok/s) |
| Structured summary (JSON, 4 passages) | — | 15.4 s |
| VRAM in use with LLM loaded | 4.9 / 6.1 GB | |

Grounding checks observed:
- In-record question → correct answer citing the right pages, 0 unsupported sections.
- Compound question (in-record part + "punishment under Section 302 IPC") → answered the first part from p. 3,
  explicitly declined the second rather than answering from model memory.
- Without retrieval (raw benchmark), Llama 3.1 mislabelled Sec. 438 CrPC. This is why answers are gated on evidence.

## Not yet measured

OCR accuracy (Tesseract not installed), NER precision/recall on a labelled set, Recall@K / Precision@K / MRR,
hallucination rate over a question bank. These need a labelled evaluation set (CHECKLIST → Next).
