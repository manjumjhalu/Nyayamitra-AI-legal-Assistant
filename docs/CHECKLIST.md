# Development Checklist

Legend: ✅ implemented & tested · 🟡 implemented, partially verified · ⬜ not started · ⚠️ blocked on you

## Phases

| # | Phase | Status | Notes |
|---|---|---|---|
| 1 | Hardware inspection, architecture, environment | ✅ | [ENVIRONMENT_REPORT.md](ENVIRONMENT_REPORT.md), [ARCHITECTURE.md](ARCHITECTURE.md) |
| 2 | Folder structure, frontend foundation, 3D design | ✅ | 3D landing / dashboard / graph with reduced-motion and low-power fallbacks |
| 3 | Backend API, auth, MongoDB | ✅ | JWT + rotating refresh, RBAC, org isolation |
| 4 | Case management & upload | ✅ | magic bytes, active-content rejection, dedupe, versioning, AES-GCM |
| 5 | PDF extraction, OCR | ✅ | PaddleOCR (no admin needed): English CER 0.0%, Kannada CER 2.9%; Tesseract optional fallback |
| 6 | Legal NER, PII masking, classification | ✅ | OpenNyAI trf; entity texts PII-scrubbed |
| 7 | InLegal-SBERT + ChromaDB | ✅ | isolated public/private collections, tested org isolation |
| 8 | Llama 3 local inference | ✅ | llama3.1 8B Q4_K_M, 22 tok/s, 5.06/6.14 GB VRAM peak |
| 9 | Complete legal RAG | ✅ | 0% hallucination, 100% citation & abstention accuracy on labelled sets |
| 10 | Research & advanced intelligence | ✅ | FIR / charge-sheet / judgment analysis verified with a grounding pass |
| 11 | Dataset prep & LoRA/QLoRA | ✅ | full pipeline run on RTX 4050; adapter registered (inactive), see training/README.md |
| 12 | Frontend–backend integration | ✅ | verified in the browser, dev and production builds |
| 13 | Security, evaluation, optimisation | ✅ | evaluation harness + admin dashboard; CSP; warm-up; 49 tests |
| 14 | Deployment & docs | ✅ | `start-prod.ps1`, `stop.ps1`, `backup.ps1` (all run); [DEPLOYMENT.md](DEPLOYMENT.md) |
| 17 | Real-data acceptance + model health | ✅ | real-inference diagnostics, AI Model Status page, 5 real SC judgments, real PDF upload, synthetic data withdrawn; see TESTING.md |
| 16 | Indian Kanoon integration | ✅ | search / preview / import with cache, daily cap, cost audit, attribution; live-tested; [INDIAN_KANOON.md](INDIAN_KANOON.md) |
| 15 | Real-corpus readiness | ✅ | bulk importer with provenance manifest, batch approval with suggested metadata, in-app labelled question sets; [REAL_CORPUS.md](REAL_CORPUS.md) |

## Milestones

- ✅ **First working milestone**: login → case → upload → OCR/PII/NER/embeddings/ChromaDB → cited Llama answer.
- ⚠️ **Same milestone on a real published judgment.** Court sites returned 404 to automated downloads from
  this machine. Save a judgment PDF to `data/samples/` and run `node scripts/e2e-milestone.mjs data/samples/<file>.pdf`.

## 36 features

| # | Feature | Status |
|---|---|---|
| 1–5 | Registration/login (advocate, judge, admin), RBAC, profiles | ✅ |
| 6 | Case management | ✅ |
| 7 | PDF upload & processing | ✅ |
| 8–10 | FIR / charge sheet / judgment analysis | ✅ on synthetic documents (real-document check pending) |
| 11 | OCR for scans | ✅ PaddleOCR, en + kn |
| 12 | Summarisation | ✅ with page links + grounding verification |
| 13–15 | Chatbot, document chat, QA | ✅ |
| 16–18 | IPC/BNS/CrPC/BNSS extraction, NER, PII masking | ✅ |
| 19–24 | Repository, semantic search, similar cases, citations, precedents, grounded RAG | ✅ (citation linking requires the cited judgment to be in the repository) |
| 25 | BNS–IPC bridge | 🟡 41/42 rows cross-checked against government-hosted tables; admin Gazette verification pending |
| 26–29 | Timeline, classification, section recommendation, outcome analytics | ✅ |
| 30 | Kannada + English | ✅ detection + OCR (Kannada OCR drops word spaces) |
| 31–33 | Admin upload, approval, document management | ✅ |
| 34–35 | Case report, draft assistance | ✅ |
| 36 | Usage monitoring, audit logs, **AI evaluation dashboard** | ✅ |

## Remaining (needs you)

1. Real published judgments: import them from Indian Kanoon (Legal Research → Indian Kanoon), or download a few you're authorised to use and follow [REAL_CORPUS.md](REAL_CORPUS.md)
   (import → approve → label questions → benchmark).
2. An administrator verifying the 42 bridge rows against the Official Gazette (Admin → Bridge verification).
3. A git remote, if you want this pushed (none is configured).
4. Before real client data: the security checklist in [DEPLOYMENT.md](DEPLOYMENT.md) §2 (rotate secrets,
   BitLocker, ClamAV, retention, replace dev accounts).
