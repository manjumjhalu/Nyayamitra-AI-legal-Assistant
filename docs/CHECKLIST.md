# Development Checklist

Legend: ✅ implemented & tested · 🟡 implemented, partially verified · ⬜ not started · ⚠️ blocked

## Phases

| # | Phase | Status | Notes |
|---|---|---|---|
| 1 | Hardware inspection, architecture, environment | ✅ | [ENVIRONMENT_REPORT.md](ENVIRONMENT_REPORT.md), [ARCHITECTURE.md](ARCHITECTURE.md) |
| 2 | Folder structure, frontend foundation, 3D design | ✅ | Landing knowledge network, dashboard towers, 3D graph, low-power/reduced-motion fallbacks |
| 3 | Backend API, auth, MongoDB | ✅ | JWT + rotating refresh, bcrypt, RBAC matrix, org isolation; 18 API tests |
| 4 | Case management & upload | ✅ | Magic-byte sniffing, active-content rejection, SHA-256 dedupe, versioning, AES-GCM at rest |
| 5 | PDF extraction, OCR | 🟡 | PyMuPDF verified. Tesseract code path is written but **Tesseract isn't installed yet** (needs admin) |
| 6 | Legal NER, PII masking, classification | ✅ | OpenNyAI trf live; Verhoeff-checked Aadhaar; rules+prototype classifier |
| 7 | InLegal-SBERT + ChromaDB | ✅ | Separate public/private collections, server-side org filter, tested isolation |
| 8 | Llama 3 local inference | ✅ | llama3.1 8B Q4_K_M, 22 tok/s, 4K ctx, provider adapter |
| 9 | Complete legal RAG | ✅ | Hybrid dense+BM25 → RRF → cross-encoder → relative evidence gate → cited answer → verifier |
| 10 | Research & advanced intelligence | 🟡 | Search, similar cases, section recommender, bridge, graph, timeline, analytics, drafting. Needs a real public corpus to evaluate |
| 11 | Dataset prep & LoRA/QLoRA | ⬜ | Plan below |
| 12 | Frontend–backend integration | ✅ | All screens wired to real endpoints; verified in browser |
| 13 | Security, evaluation, optimisation | 🟡 | Security baseline done; retrieval metrics (Recall@K/MRR) dashboard pending a labelled set |
| 14 | Deployment & final docs | ⬜ | |

## First working milestone — ✅ achieved (2026-11-25)

`scripts/e2e-milestone.mjs` via the real HTTP API: an advocate registers → creates a case → uploads a PDF → extraction,
PII masking (Aadhaar caught), OpenNyAI NER, section + citation extraction, classification ("judgment"), InLegal-SBERT
embeddings, ChromaDB indexing → question → Llama 3.1 answer citing [S1]–[S3] with correct page numbers, verifier
reports 0 unsupported sections. Warm run: ingest 4.4 s for 3 pages, answer 5 s.
⚠️ Verified on a **synthetic** test judgment. Still to do: run it on a real published judgment (see "Next").

## 36 features

| # | Feature | Status |
|---|---|---|
| 1–3 | Advocate registration/login; judge & admin login | ✅ (judges/researchers start *pending*, admin verifies) |
| 4 | RBAC | ✅ permission matrix + tests |
| 5 | Profile management | ✅ |
| 6 | Case creation & management | ✅ members, stages, outcomes, hearings |
| 7 | PDF upload & processing | ✅ |
| 8–10 | FIR / charge sheet / judgment analysis | 🟡 judgment verified; FIR & charge-sheet prompts untested on real docs |
| 11 | OCR for scans | ⚠️ needs Tesseract installed |
| 12 | Automatic summarisation | ✅ structured JSON with page links |
| 13–15 | Legal chatbot, document chat, QA | ✅ streaming SSE, history, feedback |
| 16 | IPC/BNS/CrPC/BNSS extraction | ✅ 18 statutes, regression-tested |
| 17 | Legal NER | ✅ OpenNyAI + rules fallback |
| 18 | PII masking | ✅ including entity texts |
| 19 | Judgment repository | ✅ admin upload → approval → searchable |
| 20 | Semantic search | ✅ hybrid + filters |
| 21 | Similar case retrieval | ✅ centroid similarity |
| 22 | Citation extraction & linking | 🟡 extraction ✅; linking only when the cited judgment's citation is known |
| 23 | Precedent recommendation | 🟡 via similar-case + graph |
| 24 | Source-grounded RAG | ✅ |
| 25 | BNS–IPC bridge | 🟡 42-row seed table, marked unverified until an admin verifies each row |
| 26 | Case timeline | ✅ rule-based dated events with pages |
| 27 | Document classification | ✅ |
| 28 | Section recommendation | ✅ evidence-based (no LLM guessing) |
| 29 | Outcome analytics | ✅ descriptive; warns when n < 10 |
| 30 | Kannada + English | 🟡 script detection ✅; Kannada OCR needs Tesseract `kan` |
| 31–33 | Admin upload, approval, document management | ✅ |
| 34 | Case report generation | 🟡 via Drafting ("Case report for client") |
| 35 | Draft assistance | ✅ placeholders instead of invented facts |
| 36 | Usage monitoring & audit logs | ✅ |

## Decisions & findings from testing

- **InLegal-SBERT cosine scores are compressed** (0.6–0.85 for both relevant and irrelevant chunks). An absolute
  threshold let everything through. Replaced with a gate relative to the best cross-encoder score (window 3.0, floor −8).
- **OpenNyAI tagged an Aadhaar number as OTHER_PERSON**, so it leaked into stored entities. Entity texts are now PII-masked
  before persistence (regression test added).
- **Cold model loads dominated latency** (NER 29 s, embedder 49 s, reranker 14 s on first use). Background warm-up at
  service start cut a full ingest+answer from 111 s to 9.5 s.
- `en_legal_ner_trf` pins spaCy 3.2 and has a non-standard wheel filename. It's isolated in its own Python 3.10 service
  and installed by `scripts/setup-ner.ps1`.

## Next

1. Install Tesseract (`winget install UB-Mannheim.TesseractOCR`, approve UAC) and add `kan.traineddata`; verify a scanned FIR.
2. Run the milestone on a **real** published judgment (e.g. a Supreme Court judgment PDF you're permitted to use).
3. Build a small labelled QA set (questions → expected pages) and add Recall@K / MRR / groundedness to an evaluation dashboard.
4. Phase 11 plan: curate an authorised instruction set (e.g. public judgments → summary/issue pairs), dedupe + PII-strip,
   evaluate RAG-only first. QLoRA a ≤4B model with Ollama stopped (6 GB VRAM), seq ≤1024, gradient checkpointing.
   Register adapters in `model_versions`. **Never trained on private uploads.**
