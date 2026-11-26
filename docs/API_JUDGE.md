# NyāyaMitra 2.0 — Judge Workspace & restricted-access API

Base URL `http://localhost:4000/api`, header `Authorization: Bearer <access token>`. Validation errors: `400` with
`details`. Unassigned or unknown cases/documents: `404` (existence is not revealed). Insufficient role or unauthorised
restricted category: `403`. AI endpoints return `503` if the AI service is down and store nothing.

## Judge endpoints — `/api/judge` (role `judge`, active assignment required for every case-scoped call)

| Method | Path | Purpose |
|---|---|---|
| GET | `/dashboard` | Counts, today's cause list, upcoming hearings, documents needing review, recent and priority cases, notifications |
| GET | `/cases?q&court&year&caseType&status&priority&hearingFrom&hearingTo` | Assigned cases (search by case number, CNR, party, FIR) |
| GET | `/cases/:id` | Case record, assignment, documents (restricted ones marked `locked`), hearings, verified events, evidence, connected proceedings |
| POST / GET | `/cases/:id/intelligence` | Generate / fetch the latest source-grounded case brief |
| POST / GET | `/cases/:id/arguments` | Generate / fetch argument analysis |
| POST | `/cases/:id/ask` | `{question}` — grounded RAG over this case's authorised documents only |
| GET | `/cases/:id/citations` | Citations in the case's authorised documents with verification status |
| GET | `/cases/:id/graph` | Knowledge graph built from recorded relationships |
| POST | `/documents/:id/page-summary` | `{page}` — AI summary of one page, checked against that page |
| GET | `/documents/:id/search?q` | Full-text search inside a document (page + snippet) |
| GET/POST/PATCH/DELETE | `/annotations`, `/annotations/:id` | Private highlights, notes, bookmarks `{documentId, kind, page, quote?, note?, color?}` |
| GET/POST/PATCH/DELETE | `/notes`, `/notes/:id` | Private research notes `{caseId?, hearingId?, kind, title, body, tags, link?, pinned?}`; `GET ?q&caseId&kind&tag` |
| GET | `/hearings?from&to&caseId` | Hearings of assigned cases with the judge's private hearing notes |
| GET / POST | `/drafts`, `/drafts` | List / create `{caseId, kind: order\|judgment\|procedural_directions, title}` |
| GET | `/drafts/:id`, `/drafts/:id/versions/:v` | Current version, version list / one version |
| PUT | `/drafts/:id` | Save `{sections, aiAssisted?, note?}` as a NEW version |
| POST | `/drafts/:id/status` | `{status: draft\|ready_for_review\|reviewed_by_judge}` (no signed/issued state exists) |
| POST | `/drafts/:id/assist` | `{section, instructions?}` — AI suggestion; analysis/findings/conclusion get a neutral scaffold only |
| GET | `/drafts/:id/export?format=pdf\|docx&version` | Export marked "UNSIGNED DRAFT" |

Brief items carry `kind` (`record_fact`, `allegation`, `argument`, `court_finding`, `ai_observation`), `support`
(`verified`, `weak`, `unsupported`, `observation`), `sources` (document id, title, pages) and an optional relabelling `note`.

Judges also use the shared modules, which apply the same assignment rule: `/api/documents/:id` (+ `/file`, `/text`),
`/api/evidence/*` (read), `/api/citations/*`, `/api/timeline/*` (read), `/api/research/search`, `/api/ikanoon/*`.

## Administration — `/api/admin/judges` (role `admin`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Judges, assignments, restricted categories |
| GET | `/cases?q` | Case picker (metadata only, all tenants) |
| POST | `/assignments` | `{judgeId, caseId, authorizationRef, role?, court?, authorizedCategories?, priority?, validUntil?}` |
| PATCH | `/assignments/:id` | Update categories, priority, validity |
| POST | `/assignments/:id/revoke` | `{reason}` — immediate |

Judge verification uses the existing `PATCH /api/admin/users/:id {status: "active"}`.

## Restricted documents — `/api/restricted-access`

Categories: `fir`, `police_investigation`, `charge_sheet`, `witness_statement`, `crime_scene_photo`, `forensic_report`.
A restricted document/evidence item opens for: its uploader; an administrator; a judge whose active assignment
authorises the category; or a user with an approved, unexpired, unrevoked permission for that case and category.

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/meta` | all | Category labels and legal notice |
| POST | `/requests` | advocate | `{caseId, categories[], reason, lawfulBasis}` (own cases only) |
| GET | `/requests?status` | advocate (own) / admin (all) | List |
| POST | `/requests/:id/start-review` | admin | → `under_review` |
| POST | `/requests/:id/review` | admin | `{decisions:[{category, decision, reason}], expiresAt?, note?}` → `approved` / `partially_approved` / `rejected` |
| GET | `/permissions?caseId` | advocate (own) / admin | Permissions with state active / expired / revoked |
| POST | `/permissions/:id/revoke` | admin | `{reason}` — effective on the next request |
| GET | `/audit?caseId&action` | admin | `restricted_document_audit_logs` |
| PATCH | `/api/documents/:id/restricted` | uploader / admin | `{category \| null}` set a document's category |

Statuses: `pending`, `under_review`, `approved`, `partially_approved`, `rejected`, `expired`, `revoked`.
Approval in NyāyaMitra is application-level only and does not create legal authority to obtain restricted material.

## AI service (internal) — `/modules/judge/*`

`/brief`, `/arguments`, `/page-summary`, `/draft-section`. Inputs are the case's tenant id and the list of authorised
document ids chosen by the Node API; retrieval reads only those chunks from the private ChromaDB collection.
