# NyāyaMitra 2.0 — Advanced module API

All endpoints are under `http://localhost:4000/api`, require `Authorization: Bearer <access token>`, and are
authorised on the server: every case, document and evidence record is resolved through the caller's organisation
and case membership (other organisations get `404`, non-members `403`). Validation errors return `400` with
`details: [{path, message}]`. AI-dependent endpoints return `503` when the AI service is unavailable — they never
return simulated results.

Roles: `timeline:write` and `evidence:write` = advocate, admin. Reading = advocate (own/member cases), judge,
researcher and admin (organisation-wide, as for cases). `compare:run`, `citation:verify` = all roles.

## Case Timeline & Hearings — `/api/timeline`

| Method | Path | Purpose |
|---|---|---|
| GET | `/overview` | Progress counts (pending, active, completed, upcoming hearings, delayed) with their definitions, lists, open reminders |
| GET | `/cases/:caseId/events?includeProposed=true` | Verified (and proposed) events plus all hearings of the case |
| POST | `/cases/:caseId/events` | Manual event `{date, type, title, description?}` (stored as verified) |
| PATCH | `/events/:id` | Edit an event |
| POST | `/events/:id/verify` | `{action: "accept"\|"reject", edits?}` for AI-proposed events |
| DELETE | `/events/:id` | Creator or admin |
| POST | `/cases/:caseId/extract` | `{documentId, useLlm}` — AI extraction from a processed case document → proposed events with page + excerpt |
| GET | `/cases/:caseId/export?format=pdf\|docx` | Verified chronology report |
| GET | `/hearings?from&to&caseId&court&status` | Hearings across accessible cases |
| POST | `/cases/:caseId/hearings` | `{court, scheduledAt, purpose, caseNumber?, courtHall?, judge?, notes?, remindBeforeHours}` (creates a reminder, updates the case's next hearing) |
| PATCH | `/hearings/:id` | Update / record outcome `{status, outcome, nextDate?, nextPurpose?}` — outcome required for held/adjourned; next hearing is created and chained |
| GET/POST/PATCH | `/reminders`, `/reminders/:id` | Personal reminders (hearing, deadline, filing, custom) |
| GET | `/calendar?from&to&caseId&court` | Hearings, reminders and verified events in a range (≤120 days) |

Event types: filing, fir, incident, investigation, arrest, charge_sheet, hearing, interim_order, judgment, deadline, other.

## Document Comparison — `/api/comparisons`

| Method | Path | Purpose |
|---|---|---|
| POST | `/` | `{documentIds:[a,b], caseId?, title?, useNer, useLlm}` → `202`, queued for the background worker |
| GET | `/?caseId` | List |
| GET | `/:id` | Status + result (`modified`, `added`, `removed`, `similar`, `repeated`, `entity_diffs`, `contradictions` (AI-inferred), `explanation` (AI-generated, grounded by difference IDs)) |
| PATCH | `/:id` | Save to a case `{caseId}` / rename |
| POST | `/:id/observations` | Advocate note `{text, ref?}` |
| POST | `/:id/retry` | Retry a failed run |
| GET | `/:id/export?format=pdf\|docx` | Report |
| DELETE | `/:id` | Creator or admin |

## Citation & Precedent Verification — `/api/citations`

| Method | Path | Purpose |
|---|---|---|
| POST | `/extract` | `{documentId}` — rule-based extraction of citations, treatment sentences, court/date/case numbers, statutes |
| GET | `/documents/:documentId` | Citations, judgment metadata, Indian Kanoon cost/usage |
| POST | `/:id/verify` | `{allowPaid}` — local public repository; Indian Kanoon only when `allowPaid` (₹0.50/search, cached, daily cap) |
| POST | `/verify-batch` | `{documentId, allowPaid, maxPaidCalls, onlyUnverified}` |
| POST | `/:id/manual` | Manual review `{status, note, sourceUrl?}` |
| GET | `/:id/logs` | Verification history (`citation_verification_logs`) |
| POST | `/:id/precedents` | Indian Kanoon citation index (cites / cited-by, ₹0.20) for a verified citation |
| POST | `/similar` | Similar judgments from the local repositories (InLegal-SBERT) |
| GET | `/graph?documentId` | Nodes and relationships for the citation graph |
| GET | `/documents/:documentId/report?format=pdf\|docx` | Citation verification report |

Statuses: `VERIFIED`, `PARTIALLY_VERIFIED`, `NOT_FOUND`, `CONFLICTING_SOURCES`, `MANUAL_REVIEW_REQUIRED` (and `UNVERIFIED` before a check).
Treatments: followed, distinguished, referred, overruled, reversed, modified, cited_by_counsel — read only from explicit words
in the citing sentence; negative treatments are always flagged for review.

## Evidence Management — `/api/evidence`

| Method | Path | Purpose |
|---|---|---|
| GET | `/?q&caseId&category&from&to&status` | Search by evidence ID / title / filename / tag, category, case, upload date |
| POST | `/search/semantic` | `{query, caseId?}` — InLegal-SBERT over extracted text (only accessible cases) |
| POST | `/` | multipart `files[]` (≤10, ≤`EVIDENCE_MAX_MB`, default 200) + `caseId, category?, description?, sourceInfo?, tags?, describe, transcribe, analyzeFrames, ocrLang, analyze` |
| GET | `/:id` | Metadata, versions, links (id may be the Mongo id or `EV-YYYY-NNNNNN`) |
| GET | `/:id/file?version&download=1` | Decrypted file; hash re-checked, access logged and recorded in custody |
| GET | `/:id/text` | Extracted text |
| PATCH | `/:id` | Metadata (changes recorded old → new in custody) |
| POST | `/:id/versions` | New version (multipart `file`, mandatory `reason`); originals are never replaced |
| POST | `/:id/verify-integrity` | Re-hash every version and verify the custody chain |
| POST | `/:id/transfer` | `{toEmail, reason}` — to an active member of the case |
| POST/DELETE | `/:id/links`, `/:id/links/:linkId` | Link to FIR / charge sheet / statement / judgment / document of the same case |
| GET | `/:id/related-documents` | Similarity-ranked suggestions (confirm before linking) |
| POST | `/:id/reanalyze` | Re-run AI analysis |
| GET | `/:id/custody`, `/:id/access-logs` | Chain of custody (with verification) and access log |
| GET | `/:id/custody/export?format=pdf\|docx` | Custody report |
| GET | `/graph?caseId` | Evidence ↔ document relationships |

There is intentionally no delete endpoint. `chain_of_custody` is append-only (update/delete operations are blocked in
the model) and each entry stores the SHA-256 of the previous entry.

## Collections

`case_events`, `hearings`, `case_reminders`, `document_comparisons`, `comparison_results`, `citations` (shared with
document ingestion; engine records have `engine: "verification"` and are organisation-scoped), `precedent_relationships`,
`citation_verification_logs`, `evidence`, `evidence_versions`, `evidence_access_logs`, `chain_of_custody`, plus
`counters` for evidence IDs. Evidence text is indexed in the org-scoped Chroma collection `evidence_private`.

## AI service (internal, `x-internal-token`) — `/modules/*`

`/timeline/extract`, `/compare`, `/citations/extract`, `/citations/treatment`, `/evidence/analyze`, `/evidence/search`,
`/evidence/related`, `/evidence/tools`, `/report`. Only the Node API calls these, after authorisation.
