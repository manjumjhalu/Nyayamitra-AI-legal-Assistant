# NyāyaMitra 2.0 — Knowledge exchange, anonymisation, sharing, conflicts, research extensions, feedback

All endpoints: `http://localhost:4000/api`, `Authorization: Bearer <token>`, validated input (`400` with `details`),
AI-dependent steps return `503` when the AI service is down and store nothing.

## Document anonymisation — `/api/anonymization` (advocate, admin)

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Your anonymisations |
| POST | `/` | `{documentId, maskTypes?, customTerms?}` — extracts the ORIGINAL text from the stored file, detects and masks; the original is never modified |
| GET | `/:id` | Original pages, anonymised pages, entities (type, detector, confidence, placeholder, occurrences), history |
| PATCH | `/:id` | Manual correction `{keepValues?, extraValues?:[{text,type}], maskTypes?, customTerms?}` — re-runs and returns to draft |
| POST | `/:id/approve` | `{confirm: true}` — refused while structured identifiers remain or if the source document changed |
| GET | `/:id/export` | Anonymised PDF |

Entity types: PERSON, WITNESS, PETITIONER, RESPONDENT, LAWYER, JUDGE, ORG, GPE, ADDRESS, PHONE, EMAIL, AADHAAR, PAN,
UPI, IFSC, BANK_ACCOUNT, PASSPORT, VEHICLE, CUSTOM. Placeholders: `[PERSON_1]`, `[WITNESS_1]`, `[ADDRESS_1]`,
`[PHONE_REDACTED]` … (one placeholder per distinct value). The confidence score is detector reliability, not proof
that all personal information was removed.

## Knowledge exchange — `/api/knowledge` (advocate; researcher/admin may browse)

| Method | Path | Purpose |
|---|---|---|
| POST | `/` | Draft `{kind, title, summary, body, legalIssues, statutes, citations, court, caseType, year, sourceCaseId?, anonymizationId?, visibility, synthetic}`; case summaries need a concluded case you act in; documents need an anonymisation |
| PATCH | `/:id` | Edit (a published item returns to draft) |
| POST | `/:id/screen` | Personal-information screen; returns findings and an anonymised version |
| POST | `/:id/publish` | `{confirmation, keepValues?}` — refused (409 with findings) while personal information is detected; attached documents must be approved anonymisations |
| POST | `/:id/withdraw` | Withdraw and revoke all shares |
| GET | `/?q&issue&statute&court&caseType&kind&mine` | Search published contributions (restricted bodies hidden) |
| GET | `/:id`, `/:id/related` | Detail (source matter never returned to others), related materials |
| POST | `/:id/request-access` | `{reason}` — runs the conflict check → `pending` / `needs_conflict_review` / `blocked_conflict` |
| GET | `/requests/incoming`, `/requests/outgoing` | Requests to you / yours |
| POST | `/requests/:id/decide` | `{decision, expiresAt (≤ 90 days), allowDownload, note?, acknowledgeConflictReview?}` |
| GET | `/shares/mine` | Shares granted / received |
| POST | `/shares/:id/token` | Grantee: signed token (≤ 1 h, never beyond the share's expiry) |
| GET | `/shares/open?token=` | View — token signature, share record (not revoked/expired), grantee and publication re-checked; logged |
| GET | `/shares/download?token=` | PDF, only when download was allowed; logged |
| POST | `/shares/:id/revoke` | Owner/admin `{reason}` — immediate |
| GET | `/shares/:id/logs` | Access history (owner, grantee, admin) |

## Conflict of interest — `/api/conflicts`

| Method | Path | Purpose |
|---|---|---|
| POST | `/check` | Advocate self-check `{client?, opposingParty?, firNumber?, caseNumber?}` against own matters |
| GET | `/mine` | Your checks (self and share requests) |
| POST | `/:id/request-review` | `{note}` ask for an authorised review of a wrong match |
| GET | `/reviews?status` | Admin queue |
| POST | `/:id/review` | Admin `{decision: confirmed\|dismissed, note}`; dismissal returns the request to the owner |

Rules: `conflict` = exact (≥ 2-token) adverse name match in a related matter (same FIR/case number) → blocked;
`possible` = other exact/similar matches or related matter → human review; generic government parties ignored.

## Research extensions — `/api/research`

| Method | Path | Purpose |
|---|---|---|
| POST | `/multilingual-search` | `{query, english?, includePrivate?, useCitationSignal?}` — detects kn/hi/en, translates (shown, editable), searches, citation-ranked |
| POST | `/multilingual-summary` | `{documentId, language: kn\|hi\|en}` — summary in the language with English alongside and page citations |
| GET | `/citation-graph` | Corpus graph over approved public judgments (edges from citations in the text; treatment only from the citing sentence) |
| GET | `/corpus/stats` | Provenance: court, decision date, citation, source, version, retrieval time |
| POST | `/corpus/import-batch` | Admin `{tids[] ≤ 20}` — Indian Kanoon import into the public repository, pending approval |
| POST | `/bridge` (existing) | Now returns `relation`: one_to_one, partial, modified, many_to_one, one_to_many, new_provision, removed |

## Feedback — `/api/feedback`

`POST /` `{area, rating?, foundRelevant?, minutesSpent?, citationsCorrect?, comment?, context}`; `GET /mine`;
`GET /summary` (admin; rates only where answered, otherwise NOT EVALUATED); `PATCH /:id` (admin triage).

## AI service (internal) — `/modules/*`

`/anonymize`, `/extract-pages`, `/multilingual/translate-query`, `/multilingual/summary`.
