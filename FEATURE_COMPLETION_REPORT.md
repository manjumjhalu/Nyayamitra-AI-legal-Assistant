# Feature completion report — missing Phase-I / future-scope features

Date: 26 November 2026. Status values: **Done** (implemented and verified by automated tests and/or a live run on the
real local models), **Partial** (works with a stated restriction), **Not done**. Nothing below is a mock or front-end-only demo.

Verification: API integration tests **89/89** (17 new in `tests/knowledge.test.ts`), AI-service tests **38/38** (3 new),
live run against the running stack (results quoted below), full `RUN_EVALUATION.bat FULL` run (481 s, 0 errors),
browser check of every new page (no error screens).

| # | Feature | Status | Where | Verified by |
|---|---|---|---|---|
| 1 | Advocate Knowledge Exchange | **Done** | `/app/advocate/knowledge-exchange`, `/api/knowledge` | tests + live |
| 2 | Automatic document anonymisation | **Done** | `/app/advocate/document-anonymization`, `/api/anonymization`, AI `/modules/anonymize` | tests + live |
| 3 | Time-limited document sharing | **Done** | `/api/knowledge/shares/*` (Shares tab) | tests |
| 4 | Conflict-of-interest detection | **Done** | `/app/advocate/conflict-check`, `/api/conflicts`, admin `/app/conflict-reviews` | tests |
| 5 | Fuller statutory bridge | **Partial** | `bns_ipc_seed.json`, Research → BNS⇄IPC bridge | live |
| 6 | Wider judgment corpus | **Partial** | `/app/corpus`, `/api/research/corpus/*` | live (stats); batch import not run live (paid) |
| 7 | Citation graph & precedent relationships | **Done** | `/app/research/citation-graph`, `/api/research/citation-graph` | live |
| 8 | Kannada / Hindi research | **Partial** | `/app/research/multilingual`, AI `/modules/multilingual/*` | live + evaluation |
| 9 | AI evaluation & benchmarking | **Done** | `RUN_EVALUATION.bat`, `evaluation/` | full run |
| 10 | User study & feedback | **Done** | floating Feedback button, `/api/feedback`, admin `/app/feedback` | tests + live |
| 11 | Architecture preservation | **Done** | `ARCHITECTURE.md` | inspection of code, Chroma, MongoDB |

## Details

**1. Knowledge Exchange.** Five contribution kinds (concluded case summaries, arguments, citations, research notes,
anonymised documents); search by text, legal issue, statute, court, case type; related materials (shared statutes/issues);
restricted contributions with access requests; owner approve/reject. Nothing is public by default; publication runs the
personal-information screen and needs the owner's written confirmation; documents must be approved anonymisations; case
summaries only from concluded matters; synthetic material is flagged (manually or by "SYNTHETIC/TEST FIXTURE" markers).
Live: a note containing a name and phone number was **refused (409)** with both findings; after accepting the anonymised
text (`[PERSON_1]`, `[PHONE_REDACTED]`) it published and is discoverable by others **without its body or source matter**.
Bug found and fixed live: editing a contribution wiped its statutes (zod defaults under `.partial()`); regression test added.

**2. Anonymisation.** OpenNyAI NER (persons, petitioners, respondents, witnesses; judges/advocates/organisations/places
optional) + identifier detection (Aadhaar with Verhoeff check, PAN, phone, email, UPI, IFSC, account, passport, vehicle) +
address patterns + custom confidential terms; consistent placeholders; per-entity detector confidence; original vs
anonymised view with highlights; manual keep/add corrections; approval (refused while identifiers remain or if the source
changed); redaction history; PDF export; the original file and text are never modified (anonymisation works on text
re-extracted from the encrypted original). Live on the synthetic FIR: 4 values masked (petitioner name by NER, phone,
email, custom term), 0 residual identifiers, correction added a value and returned it to draft, approval + export worked,
original still contains the names. Bug found and fixed live: corrections failed (Mongoose `type` key); fixed.
Limitation: confidence reflects detector reliability, not completeness — human review stays mandatory (stated in UI/API).

**3. Time-limited sharing.** Owner approval with mandatory expiry (≤ 90 days) and optional download; share record +
HMAC-signed JWT (≤ 1 h, never beyond the share) naming it; every open/download re-validates signature, share record (not
revoked/expired), grantee and publication status; revocation immediate; access log of views, downloads and denials.
Tests: wrong user 403, forged token 401, expired share 410 even with a valid token, revoked 410, download not permitted 403,
logs recorded.

**4. Conflict of interest.** Screens the requester's own active matters against the contributor's matter (client /
opposing party, FIR and case numbers); generic government parties ignored; exact ≥2-token adverse match in a related
matter → automatic block; other exact/similar matches or related matters → human review; reasons disclose only the
requester's own matters; requester can ask for an authorised review; administrators confirm or dismiss (dismissal
returns the request to the owner, and later identical matches are honoured). Self-check page lists related matters.
Tests cover block / review / clear, owner cannot approve blocked requests, review flow, no leakage of the contributor's
matter. Limitation: name matching cannot know that two identical names are different people — hence review.

**5. Statutory bridge — Partial.** Added 55 IEA→BSA rows (incl. many-to-one merges such as IEA 24/28/29 → BSA 22 and
IEA 25/26/27 → BSA 23, modified provisions such as IEA 65B → BSA 63, and new provisions BSA 2(2), 61, 170), each copied
from the CAPT Bhopal correspondence table with page numbers; relation types for all rows; commencement note. Not done:
more CrPC→BNSS rows and BNS "new provision" rows — the UP Police source tables timed out from this machine and nothing
is added from memory. Rows remain "unverified" until an administrator checks them against the Gazette.

**6. Wider corpus — Partial.** Provenance per judgment (source, court, title, decision date, citation/case number,
version, retrieval time — `retrievedAt` is recorded for new imports; older imports show upload time, labelled as such);
corpus statistics (by court, year, source; post-2020 and post-1-July-2024 counts); admin batch import from Indian Kanoon
search (filters for date/court) into the public repository pending approval. Not run live in this session because each
import is a paid API call; the current corpus is still small (5 real judgments), which limits every retrieval metric.

**7. Citation graph — Done.** Corpus graph over approved public judgments with edges resolved from citations in the text
(reporter citation or case-name match ≥ 75 %), court level, treatment only from the citing sentence, and in-degree used
as a ranking signal. Live: 3 edges (Satender Kumar Antil → Arnesh Kumar *referred*, → Sushila Aggarwal *followed*;
Sushila Aggarwal → Arnesh Kumar, treatment unknown because citation extraction hasn't been run on that judgment).

**8. Multilingual — Partial.** Script-based language detection, query translation by the local LLM shown and editable,
section-number preservation check, retrieval in English with original-language passages, Kannada/Hindi summaries with
English alongside and page citations (Kannada OCR already existed). Live: Kannada 66A query → Shreya Singhal (rank 1);
Hindi Section 438 query → Sushila Aggarwal (rank 1); Kannada and Hindi summaries of Arnesh Kumar produced in 11–30 s.
Evaluation: hit@10 1.0 and reference preservation 1.0 on 4 developer-written queries. Limitations: the summaries'
Kannada/Hindi wording is sometimes imprecise (qwen3.5:4b), the multilingual set is a smoke test, not a validated
benchmark — a professionally translated test set is needed before production use.

**9. Evaluation — Done.** Added Recall@10, nDCG@10, Precision@5, wrongly-declined answerable questions, multilingual
metrics; benchmark expanded to 21 queries with a dev/test split (metrics reported on test only). FULL run (test split,
13 answerable queries): Recall@10 **1.0**, nDCG@10 **0.933**, MRR **0.91**, P@1 **0.846**, RAG citation correctness
**0.923**, answerable questions wrongly declined **0.0**, unanswerable questions correctly declined **0.5 (1 of 2)** —
the sufficiency guard answered one out-of-corpus question; latency, GPU (peak 5.5 GB) and RAM are reported. Scores are
inflated by the five-judgment corpus (stated in the dataset provenance). NOT EVALUATED is shown wherever ground truth is missing.

**10. Feedback — Done.** Per-area ratings (search, judgment discovery, answer, citations, document processing, error
reports), relevant-judgment found, research minutes, citation correctness, comments with page context; admin aggregation
showing NOT EVALUATED for unanswered measures; triage status. No document text is stored; not used for training.

## Other fixes made during this work

* Blank pages after navigating away from 3D scenes (Dashboard → Administration): drei labels were appended outside
  React's control and caused a `removeChild` crash; labels now render into an owned overlay layer (verified: 11 rapid
  navigations including Dashboard → Administration, no errors). Sparse graphs now fit inside the camera view.
* Stale-tab blank pages after a rebuild: missing asset files return 404 instead of the HTML homepage; pages reload once
  automatically; an error screen replaces blank pages.
