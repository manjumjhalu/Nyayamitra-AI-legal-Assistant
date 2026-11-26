# Module implementation report — four advanced modules

Date: 26 November 2026 · Machine: Windows 11, RTX 4050 6 GB, 16 GB RAM · LLM: `llama3.1:latest` (configured), vision: `qwen3.5:4b`

Everything below was built into the existing application (no rebuild). A feature is marked **Passed** only where it
was exercised by an automated test or by the live end-to-end run described at the end; anything not exercised is
listed under limitations.

Legend: **Passed** = tested and working · **Partial** = works with a stated restriction · **Not done**.

## Test evidence

| Suite | Result |
|---|---|
| AI service unit tests (`services/ai/tests`, incl. new `test_modules.py`) | **35 / 35 passed** |
| API integration tests (`apps/api/tests`, incl. new `modules.test.ts`, 27 tests) | **55 / 55 passed** |
| API and web TypeScript checks, production web build | passed |
| Live end-to-end run against the running stack and real models (details below) | passed, after fixes listed below |
| Browser check of the four pages (advocate login, 1440×900) | rendered with live data, no console errors |

---

## 1. Case Timeline & Hearing Management — `/app/case-timeline`

| Feature | Frontend | Backend | Database | AI integration | Testing |
|---|---|---|---|---|---|
| Interactive timeline (filing, FIR, investigation, charge sheet, hearings, interim orders, judgments), manual create/edit/delete | Done | `/api/timeline/cases/:id/events` | `case_events` (indexes: caseId+status+date, orgId) | — | **Passed** (API tests: create, validate, edit, org/non-member isolation) |
| AI timeline generation from uploaded FIR / charge sheet / judgment, page reference for every event, verify before saving | Done (proposals panel: accept / correct & accept / reject, link to the page) | `/extract`, `/events/:id/verify` | proposed → verified/rejected status | Rule-based date extraction + llama3.1 labelling (`/modules/timeline/extract`) | **Passed** live: 6-page real bail order → 22 dated events in 44 s, each with page and excerpt; dates never come from the LLM; ambiguous DD/MM, two-digit years, low confidence and LLM/keyword disagreement are flagged |
| Hearing management (court, case number, date/time, purpose, outcome, history, chained next hearing) | Done | `/cases/:id/hearings`, `PATCH /hearings/:id` | `hearings` | — | **Passed** (outcome required for held/adjourned; next hearing chained; case `nextHearing` kept in sync) |
| Reminders (hearing, deadline, filing) + notification dashboard | Done (Reminders tab with due/overdue, badge count) | `/reminders` | `case_reminders` | — | **Passed** (auto reminder on hearing creation; reminders are personal) |
| Progress tracking (pending, active, completed, upcoming, delayed) | Done (stat cards + lists, definitions shown) | `/overview` | aggregates | — | **Passed** |
| Calendar (month / week / day, filter by case and court) | Done | `/calendar` | — | — | **Passed** (API test); rendered in browser |
| Export | PDF / DOCX buttons | `/cases/:id/export` | — | report renderer | **Passed** live (PDF 74 KB) |

Limitations: reminders are shown in the app only (no e-mail/SMS/push). Event labels from an 8B local model are
sometimes imperfect (e.g. a cited case's decision date labelled "other" instead of "not an event"); every AI event
stays a proposal until an advocate verifies it.

## 2. Legal Document Comparison — `/app/document-comparison`

| Feature | Frontend | Backend | Database | AI integration | Testing |
|---|---|---|---|---|---|
| Dual PDF viewer: side by side, synchronised scrolling (toggle), page navigation, zoom, text selection, metadata | Done (pdf.js canvas + text layer, lazy page rendering) | uses authorised `/documents/:id/file` | — | — | **Passed** in browser (both documents rendered with selectable text) |
| Added / removed / modified paragraphs, word-level changes | Done (tabs) | background queue `/api/comparisons` | `document_comparisons`, `comparison_results` | InLegal-SBERT alignment + difflib | **Passed** (unit test with known differences; live runs) |
| Differences in dates, names, legal sections, case numbers | Done | | | rules + OpenNyAI `en_legal_ner_trf` | **Passed** live: FIR vs charge sheet → dates 13–14/08 vs 16/08 & 30/10/2024, BNSS 173 vs 193, accused names only in charge sheet |
| Semantic similarity, reworded passages, repeated content | Done | | | InLegal-SBERT | **Passed** |
| Potential contradictions (AI-inferred, labelled) | Done (separate tab, warning banner) | | | llama3.1, with grounding (both quoted statements must be in the passages) and a second "can both be true?" check | **Passed** live: real conflicting occurrence date detected; false positives from the first run (different events, omissions) eliminated |
| AI explanation with references and page numbers | Done (clickable references jump both viewers) | | | llama3.1; points not referring to a computed difference are discarded | **Passed** live |
| User observations | Done | `/:id/observations` | | | **Passed** |
| Export PDF / DOCX, save to case | Done | `/:id/export`, `PATCH /:id` | | | **Passed** live (PDF export) |

Limitations: exactly two documents per comparison (compare further documents as additional pairs). Text comes from
the processed copy of each document, so values masked for PII (phone, e-mail) are compared as placeholders and
scanned pages depend on OCR quality. NER on very long documents uses the first 400 000 characters. A comparison of a
6-page and a 3-page document took 46–88 s on this laptop.

## 3. Citation & Precedent Verification — `/app/citation-verification`

| Feature | Frontend | Backend | Database | AI integration | Testing |
|---|---|---|---|---|---|
| Citation extraction (case citations, court, judgment date, case numbers, reporter citations, statutes) | Done | `/api/citations/extract` | `citations` (engine `verification`, org-scoped; ingest citations untouched) | rule-based, literal spans only | **Passed** live: real 85-page SC judgment (Satender Kumar Antil) → 90 citations, court, date, case number, 28 statutes in 0.2 s |
| Verification (title, court, date) with the five statuses | Done (per citation and batch, cost confirmation) | `/:id/verify`, `/verify-batch`, `/:id/manual` | `citation_verification_logs` | local public repository + Indian Kanoon API | **Passed** live: Arnesh Kumar verified locally; Sanjay Chandra v. CBI (2012) 1 SCC 40 → VERIFIED via Indian Kanoon (names 100 %, court, year) for ₹0.50 |
| Precedent research: cited by / citing (where available), similar judgments, passages | Done | `/:id/precedents`, `/similar` | `precedent_relationships` | Indian Kanoon citation index; InLegal-SBERT | **Passed** live: 14 cited and 25 citing judgments (of 20 107) for Sanjay Chandra (₹0.20) |
| Treatment analysis (followed / distinguished / referred / overruled / reversed / modified) | Done (chip + quoted sentence + basis) | | | explicit words in the citing sentence only; counsel's reliance kept separate; negative treatments always "needs review" | **Passed** (unit tests incl. "disagree" ≠ overruled); live: 79 referred, 11 followed |
| Citation relationship graph (nodes, court, date, relationship type, open original) | Done (3D graph + details panel) | `/graph` | | | **Passed** live: 130 nodes / 129 links |
| Verification report (citation, result, source URL, court, date, supporting passage, confidence & limitations) | PDF / DOCX | `/documents/:id/report` | | | **Passed** live (DOCX) |

Limitations: verification uses Indian Kanoon and the local repository only — the Supreme Court website and eCourts
portal are not queried automatically (no public API suited to this; their terms restrict scraping). Reporter page
numbers and quoted passages are not verified. Indian Kanoon lists at most 25 cited/citing documents and does not say
how a judgment was treated, so those links show treatment "unknown". Treatment comes from the uploaded judgment's own
text. Paid calls are capped per day (`INDIANKANOON_DAILY_CALL_LIMIT`); this test run used ₹0.70.

## 4. Evidence Management — `/app/evidence-management`

| Feature | Frontend | Backend | Database | AI integration | Testing |
|---|---|---|---|---|---|
| Drag-and-drop, multi-file upload, categorisation, preview, metadata | Done (image / audio / video / PDF preview) | `POST /api/evidence` (≤10 files, ≤200 MB each, magic-byte check) | `evidence` (unique `EV-YYYY-NNNNNN`) | — | **Passed** (API tests: rejected disguised file, duplicates, categories) |
| Classification (documentary, digital, photographic, audio, video, supporting) | Done | | | auto from content type, editable | **Passed** |
| Metadata (ID, case, category, filename, format, upload date/by, description, source) | Done | | | EXIF / ffprobe | **Passed** |
| AI analysis: text, OCR, image description, audio transcription, video metadata, authorised frame analysis, dates & entities, link suggestions | Done (frame analysis opt-in with authorisation checkbox) | background worker | `analysis`, `evidence_private` Chroma collection | PyMuPDF/PaddleOCR, qwen3.5:4b vision, faster-whisper large-v3 (local cache), ffprobe/ffmpeg, OpenNyAI NER, InLegal-SBERT | **Passed** live on synthetic media: WAV transcribed correctly (78 s CPU); image OCR + accurate description; MP4 metadata, transcript and 4 frame descriptions; entities (person, date, police station, BNS 103(1)) |
| Relationship mapping (FIR, charge sheet, statements, judgments) + visual graph | Done (2D map with labelled links) | `/:id/links`, `/graph` | links in `evidence` | similarity suggestions (confirmation required) | **Passed** |
| Search: ID, category, case, upload date, semantic | Done | `GET /`, `/search/semantic` | | InLegal-SBERT over ChromaDB, case-scoped | **Passed** live (semantic query ranked the matching items) |
| Integrity: SHA-256, timestamps, preserved originals, versions, access log, no silent replacement | Done | `/versions`, `/verify-integrity`, `/access-logs`; no delete endpoint | `evidence_versions` (unique evidence+version), `evidence_access_logs` | — | **Passed** (tampered file detected; original still retrievable after v2; exclusive-create file writes) |
| Chain of custody (upload, access, transfers, timestamps, integrity results, append-only) | Done (timeline + PDF/DOCX export) | `/custody`, `/transfer` | `chain_of_custody`, hash-chained, update/delete blocked in the model | — | **Passed** (tampering below the app layer detected; update/delete rejected) |

Limitations: the app does not authenticate evidence or establish admissibility (stated on the page and in every
report). Transcription runs on the CPU (about 6× real time for large-v3); set `WHISPER_DEVICE=cuda` only when the GPU
is free. Files up to 200 MB are held in memory during upload. Synthetic test evidence `EV-2026-000001…000003` remains in
the "Milestone case" test case, because evidence cannot be deleted by design.

---

## Cross-cutting

- **Authorisation**: every endpoint authenticates and resolves the case/document/evidence through the caller's
  organisation and membership (`getCaseForUser` / `getDocForUser`); other organisations receive `404`, non-members
  `403`; judges/researchers read but cannot write. Covered by API tests for all four modules.
- **Audit**: actions are written to `audit_logs` (identifiers and counts only); evidence additionally has its own
  access log and custody chain.
- **Background processing**: comparisons and evidence analysis run in durable Mongo-backed queues that resume after
  a restart.
- **No simulated output**: with the AI service unreachable, AI endpoints return `503` and create nothing (tested).
- **API documentation**: `docs/API_MODULES.md`, served at `/api/docs/modules`.
- **New AI-service packages** (small, no model downloads): `faster-whisper`, `python-docx`; `reportlab` moved to main
  dependencies. Whisper weights were already in the local Hugging Face cache and are loaded with `local_files_only`.

## Problems found during live testing and fixed

1. Custody hash did not cover the actor's name → included (test detected the gap).
2. "State of Bihar" made unrelated cases share a matching word → government place names excluded from title scoring.
3. Indian Kanoon's citation lists are named `cites` / `citedby` (not `citeList`) and mix statutes with cases → parser fixed, statutes separated, dates read from titles.
4. Court not detected for capitalised cause titles ("IN THE SUPREME COURT OF INDIA") → case-insensitive detection.
5. Timeline excerpts were cut at abbreviations ("U.P.", "v.") and could miss the date in long sentences → abbreviation-aware splitter, window centred on the date.
6. Line-wrapped PDF text produced one "paragraph" per line (199 for a 6-page order) → paragraphs rebuilt from wrapped lines (46).
7. LLM reported omissions / different events as contradictions → grounding of quoted statements plus a second compatibility check; a genuine conflicting date is still detected.
8. Existing test called the (now admin-only) AI Model Status page as an advocate → updated to assert 403 for advocates.
