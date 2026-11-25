# Indian Kanoon integration

Search Indian Kanoon's judgments from **Legal Research → Indian Kanoon**, preview them, and add a case file to
NyāyaMitra: into one of your cases, or (admins) into the public repository pending approval. Imported
judgments go through the normal pipeline (NER, PII masking, sections, embeddings) and become usable in RAG chat.

## Setup

`.env` (gitignored):

```
INDIANKANOON_API_TOKEN=<your token from api.indiankanoon.org>
INDIANKANOON_DAILY_CALL_LIMIT=200
```

Restart the API. **Legal Research → Indian Kanoon** shows whether it's enabled and today's usage.

## How it works (verified against the live API, 2026-11-25)

| Endpoint | Used for | Price | Cached |
|---|---|---|---|
| `/search/` | search results | ₹0.50 | 1 day |
| `/doc/<id>/` | preview + import text | ₹0.20 | 90 days |
| `/docmeta/<id>/` | case number, court, date | ₹0.02 | 90 days |
| `/origdoc/<id>/` | court's own copy (when `courtcopy` is true) | ₹0.50 | 90 days |

- Auth: `Authorization: Token …`, POST, `Accept: application/json`.
- Court and date filters must go **inside** the query (`doctypes:karnataka fromdate:1-1-2024`). A separate
  `doctypes=` URL parameter is silently ignored; NyāyaMitra builds the query correctly from the form.
- **Import pagination.** If the court copy is a real PDF, it's ingested as-is, so page citations match the
  official copy. If it's HTML (common), or there's none, the HTML is rendered to a PDF stamped on every page
  with its source URL and "page numbers refer to this rendering".
- **Cost control.** Responses are cached in MongoDB (`ik_cache`), repeat searches, previews and imports are
  free, re-importing the same judgment is detected, and paid calls stop at `INDIANKANOON_DAILY_CALL_LIMIT`
  per day (ledger in `ik_usage`). Every paid call is audit-logged with its cost.
- **Provenance.** Imported documents record `source = Indian Kanoon API (<basis>)`,
  `sourceUrl = https://indiankanoon.org/doc/<id>/` and the licence note.

## Search options

Keywords plus: court, **case category** (criminal, civil, constitutional, bail, property, cybercrime/IT Act,
IPC, BNS; each adds a required phrase, and the exact query sent is shown), **year** or a date range, and
**case name contains** (Indian Kanoon's `title:` filter, the reliable way to find a known judgment; free-text
search ranks recent cases first). **Save reference** keeps metadata-only bookmarks. Admins import straight
into the public knowledge base (then approve).

Seeding real judgments: `node scripts/seed-ikanoon.mjs` (admin credentials in env). Targets are matched by
title and skipped, never substituted, if not found.

## Attribution (required by the API terms)

The terms require clear "powered by IKanoon" attribution wherever its content is shown or used for answers.
NyāyaMitra shows "Powered by IndianKanoon" above search results and in previews, and under any chat answer
whose sources include Indian Kanoon documents. **The terms ask for the official logo:** save it as
`apps/web/public/ikanoon-logo.png` and it appears automatically, unaltered.

The terms say nothing on caching or local storage of documents; review them for your use case
(https://api.indiankanoon.org/terms/).

## Live test (2026-11-25)

Search "anticipatory bail cooperated with investigation" (Allahabad HC, July 2022) returned 492 results; the
repeat search was cached (₹0). Importing *Siddharth Kappor vs State of U.P.* into a case used its HTML court
copy (rendered, 6 pages) for ₹0.52; re-import cost ₹0. It processed in 14 s and extracted CrPC 438,
IPC 306 and CrPC 82. A document chat answered correctly (bail granted; no criminal history, no instigation,
§82 proclamation issued after the bail application) with citations to pp. 3–5 and no unsupported sections.
Total spent during development: ₹3.44 of the ₹500 free credit.
