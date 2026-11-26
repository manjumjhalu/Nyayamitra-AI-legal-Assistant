# NyāyaMitra 2.0 — Judge Workspace

Status as of 26 November 2026. Everything here is integrated into the existing application (React + Express +
FastAPI + MongoDB + ChromaDB + Ollama); nothing was rebuilt and the Advocate, Admin, Research, AI Workspace, Document
Intelligence, Timeline, Comparison, Citation and Evidence modules keep working (all existing tests pass).

## 1. Architecture report (Phase 1)

| Layer | What exists | How the Judge Workspace uses it |
|---|---|---|
| Frontend `apps/web` | React 19, Vite, Tailwind design tokens (graphite / champagne gold / ivory), Framer Motion, React Three Fiber, pdf.js | 12 judge pages under `src/pages/judge`, role-specific sidebar, shared `lib/judge.tsx` (fact/allegation labels, source chips) |
| API `apps/api` | Express 5, JWT + refresh cookie, RBAC permission matrix, `getCaseForUser` / `getDocForUser` access helpers, audit log | `routes/judge.ts`, `routes/judgeAdmin.ts`, `routes/restricted.ts`; access helpers changed so judges are assignment-based everywhere |
| AI service `services/ai` | Ingestion (PyMuPDF + PaddleOCR), InLegal-SBERT embeddings, ChromaDB (`public_legal`, `private_legal`, `evidence_private`), grounded RAG `/query`, OpenNyAI NER, citation engine, report renderer | `app/modules/judicial.py` (case brief, arguments, page summary, drafting) reading only authorised chunks |
| Data | MongoDB collections for users, cases, documents, evidence, custody, hearings, citations … | 9 new collections (below) + fields on `cases`, `documents`, `evidence` |

Findings that shaped the design:
- **Judges previously had organisation-wide read access** (`caseFilter`). Replaced by court assignment: `judge_assignments`
  is the record of truth and `cases.judges` mirrors active assignments so every module's case filter applies instantly.
- **Admin is platform-level** (own organisation), so administrators make cross-tenant assignments; they see case metadata
  only, never documents, notes, drafts or AI analyses.
- **Reused instead of duplicated** (suggested collection → existing): `case_documents` → `documents`,
  `evidence_records` → `evidence`, `evidence_chain_of_custody` → `chain_of_custody`, `hearing_records` → `hearings`,
  `citation_verifications` → `citations` + `citation_verification_logs`, `access_approvals` → decisions inside
  `restricted_access_requests`, `judge_profiles` → `users` (role `judge`, `court`, status = verification).
- Broken integration found and fixed: the "Similar judgments" panel read the wrong response field.

## 2. Database changes (Phase 2)

New collections (all indexed; created by `mongoose.syncIndexes()` at API start — no manual migration needed):

| Collection | Purpose | Key indexes |
|---|---|---|
| `judge_assignments` | judge ↔ case authorisation, role, authorisation reference, authorised restricted categories, priority, validity, revocation | judgeId+caseId+status |
| `document_annotations` | private highlights / notes / bookmarks per page | judgeId+documentId+page |
| `judicial_notes` | private research notes, observations, draft arguments, hearing notes | judgeId+updatedAt, text index |
| `judicial_drafts`, `judicial_draft_versions` | orders/judgments/directions; every save is a new version | draftId+version (unique) |
| `judicial_analyses` | the judge's cached AI case briefs, argument analyses, page summaries | judgeId+caseId+kind+createdAt |
| `restricted_access_requests` | advocate requests with per-category decisions, reasons, lawful basis, expiry | status, caseId |
| `restricted_document_permissions` | granted per user × case × category, expiry, revocation | userId+caseId+category |
| `restricted_document_audit_logs` | every request, review, revocation, category change, access granted/denied | at, userId, caseId |

New fields: `cases.judges`, `cases.cnr`, `cases.priority`; `documents.restrictedCategory`, `evidence.restrictedCategory`
(FIRs and charge sheets detected by the classifier are tagged automatically unless the uploader chose otherwise).

Local judge account (does not touch existing logins): `npm --prefix apps/api run seed:judge` — password appended to
`data/DEV_CREDENTIALS.local.md`. Assign cases under **Administration → Judge assignments**.

## 3. Authorization model

- Every `/api/judge/*` endpoint: authenticated + role `judge` + active, unexpired assignment for the case.
- Shared modules (documents, evidence, citations, timeline, comparisons) use the same helpers, so a judge reaches only
  assigned cases there too; judges never write case records.
- Restricted categories (FIR, police investigation records, charge sheet, witness statements, crime-scene photographs,
  forensic reports) open only for: the uploader, an administrator, a judge whose assignment authorises that category,
  or a user with an approved, unexpired, unrevoked permission. Lists show such items as `locked` so access can be requested.
- Revocation and expiry are re-checked on every request (plus a 60-second sweep that also updates statuses).
- Notes, annotations, drafts and AI analyses are filtered by `judgeId` on every query; administrators and advocates get `403`
  on every judge route, other judges get `404`.
- RAG for judges: the API selects the authorised, processed documents of ONE case and passes `org_id` + `doc_ids`;
  ChromaDB is filtered by both, so other cases and tenants cannot enter a prompt.
- Approval in NyāyaMitra is application-level only; the UI and API state that it creates no legal authority to obtain
  restricted police/court material.

## 4. Modules (Phases 3–9)

| # | Route | Status | Notes |
|---|---|---|---|
| 1 | `/app/judge/dashboard` | Working | Counts, today's cause list, upcoming hearings, documents needing review (new since your last brief), recent & priority cases, notifications — all from the database |
| 2 | `/app/judge/assigned-cases` | Working | Search by case number / CNR / party / FIR, filters (court, year, type, status, priority, hearing date), full record, history, connected proceedings (same FIR / case numbers), links to every tool |
| 3 | `/app/judge/case-intelligence` | Working | 4 RAG passes (overview, issues & provisions, submissions, evidence & questions) + rule-based dates/provisions/missing-document check; every statement labelled record fact / allegation / argument / court finding / AI observation and checked against its cited page; "Ask about this case" uses the grounded RAG pipeline |
| 4 | `/app/judge/document-review` | Working | pdf.js viewer with original pagination, page jump, in-document search, text selection → private highlights/notes, bookmarks, page-level AI summary, OCR indicator, metadata, side-by-side view, download |
| 5 | `/app/judge/evidence-review` | Working | Evidence module read-only: classification, metadata, SHA-256, custody chain, links, OCR/transcription/frame analysis results, restricted locking |
| 6 | `/app/judge/legal-research` | Working (two sources) | Approved public repository (InLegal-SBERT) and Indian Kanoon API with court, date, extract, source URL and paid-call notice |
| 7 | `/app/judge/citation-verification` | Working | Citation engine on authorised documents; judge's verification records kept separate from the parties' |
| 8 | `/app/judge/argument-analysis` | Working | Each side's submissions with sources, literal provisions & precedents in the cited passage, clarification questions, competing propositions paired by similarity — never a winner |
| 9 | `/app/judge/hearings` | Working | Cause list by day, upcoming, proceedings history, month calendar, private hearing notes; dates only from hearing records |
| 10 | `/app/judge/drafting` | Working | 10 structured sections, AI assist for factual sections with page references, neutral scaffolds for analysis/findings/conclusion, verified citations only, versioning, line diff between versions, PDF/DOCX marked "UNSIGNED DRAFT"; statuses draft / ready for review / reviewed by judge — no signed/issued state exists |
| 11 | `/app/judge/knowledge-graph` | Working | 3D graph from recorded relationships (case record, membership, assignments, NER, citations with verification status, evidence links, connected proceedings, your AI-identified issues marked as such); opens sources |
| 12 | `/app/judge/research-notes` | Working | Private notes with case, kind, tags, links, pinning and search |
| — | `/app/judge-assignments` (admin) | Working | Verify judges, assign/revoke, categories, validity |
| — | `/app/restricted-access` (advocate, admin) | Working | Requests, per-category review, expiry, permissions, revocation, audit log |

## 5. AI model status (verified on this machine)

| Component | Status | Used for |
|---|---|---|
| `llama3.1:latest` (Ollama, configured `LLM_MODEL`) | Working — brief 67 s (4 calls), arguments 17 s, page summary 14 s, draft section ~19 s | Summaries, extraction, drafting |
| `qwen3.5:4b` (Ollama) | Working | Fallback LLM; image/frame description (evidence) |
| Qwen3 8B | **Not installed** — not used, not downloaded | — |
| InLegal-SBERT | Working (CPU) | Retrieval, chunk selection, competing-argument pairing, repository search |
| InLegalBERT | Installed; not used by the Judge Workspace (evaluated separately; it is an encoder, not a generator) | — |
| OpenNyAI Legal NER (`en_legal_ner_trf`) | Working | Entities in the knowledge graph (from ingestion) |
| PaddleOCR | Working | Scanned pages (ingestion); OCR pages are flagged in the viewer |
| faster-whisper large-v3 | Working (CPU, local cache) | Evidence transcription (spec mentioned Whisper Small; large-v3 was already installed, so no download) |
| ChromaDB | Working — `private_legal` filtered by `org_id` + `doc_ids` | Vector store (not a model) |
| LangChain | Used only for text splitting at ingestion; retrieval/RAG orchestration is the project's own pipeline (no duplicate stack added) | — |

Models load on demand; only one Ollama model is resident at a time on the 6 GB GPU (Ollama swaps); embeddings run on CPU.

## 6. Testing (Phase 10)

Automated:
- `npm --prefix apps/api test` — 72 tests, all passing; `tests/judge.test.ts` (17) covers role separation, assignment-only
  access (incl. cross-tenant), restricted categories for judges and advocates, AI scope limited to one case's authorised
  documents, clean AI failure, immediate revocation and expiry, note/annotation/draft privacy, draft versioning and the
  absence of a signed state, the full request → partial approval → revocation → expiry workflow, and audit logging.
- `services/ai/.venv/Scripts/python -m pytest services/ai/tests -q` — 36 tests, all passing (incl. allegation relabelling and
  unsupported-statement marking).

Live milestone run (real models, judge account, "Milestone case"):
1. Judge logs in ✔ 2. Sees only the assigned case (unassigned case and its document → 404) ✔ 3. Opens it; sees only authorised
documents ✔ 4. Source-grounded brief: 22 statements, 13 match their cited page, 3 partly, 3 not found (struck through, not
hidden) ✔; an unsupported question ("forensic report on fingerprints") is declined ✔ 5. Precedent search returns real
judgments with source URLs ✔ 6. Citation references inspected; unverifiable citation reported NOT FOUND, not verified ✔
7. Argument analysis with sources, provisions and precedents ✔ 8. AI draft section with page references; findings section
returned as a neutral scaffold with placeholders ✔ 9. Draft saved as version 2, status remains *draft*; a "signed" status is
rejected (400) ✔ 10. Advocate and administrator receive 403 on judge notes, dashboard and drafts ✔.

## 7. Limitations (honest)

- **Sources**: Supreme Court of India and eCourts are not queried automatically (no suitable public API; CAPTCHA and terms
  restrict automated access). The research page links to them. Indian Kanoon calls are paid and capped per day.
- **Cause list / hearings** reflect NyāyaMitra's hearing records only; there is no live court-system feed.
- **AI quality** is bounded by an 8B local model with a 4 096-token context: briefs are built from the most relevant
  passages, not every page; some statements come back "weak" or "unsupported" and are shown as such. When a case file mixes
  unrelated documents, drafts may refer across them — every draft must be reviewed.
- **Treatment of precedents** is shown only from explicit words in the citing sentence; Indian Kanoon's lists give
  relationships without treatment.
- **Missing-document check** is rule-based by case type (e.g. criminal → FIR, charge sheet).
- **Highlights** are matched to pdf.js text spans; on scanned pages without a text layer, use notes and bookmarks.
- Browser verification of the judge pages was not performed in this session (the judge account's password is in the
  local credentials file, which the session was not permitted to read); all judge flows were verified through the API
  milestone run and automated tests, and the pages build and type-check.

## 8. Files

API: `src/routes/judge.ts`, `routes/judgeAdmin.ts`, `routes/restricted.ts`, `services/access.ts` (rewritten),
`models/index.ts` (new schemas/fields), `scripts/seed-judge.ts`, `tests/judge.test.ts`; adjustments in `app.ts`, `server.ts`,
`routes/documents.ts`, `routes/cases.ts`, `routes/evidence.ts`, `routes/citations.ts`, `services/ingestWorker.ts`.
AI: `app/modules/judicial.py`, `app/modules/routes.py`, tests in `tests/test_modules.py`.
Web: `src/pages/judge/*` (12 pages), `pages/JudgeAssignments.tsx`, `pages/AccessRequests.tsx`, `lib/judge.tsx`,
`components/DualPdfViewer.tsx` (exported pane with highlights), `three/Graph3D.tsx` (node types), `App.tsx`, `AppShell.tsx`.
Docs: this file, `docs/API_JUDGE.md` (also at `/api/docs/judge`), `.env.example`.
