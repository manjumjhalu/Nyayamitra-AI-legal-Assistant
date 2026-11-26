# NyāyaMitra 2.0 — Architecture (authoritative, verified 26 November 2026)

This document records the configuration that the code and data actually use, because older documents describe
different set-ups. It was established by inspecting the source code, the live databases and the model files.

## 1. Which configuration is authoritative

| Item | Older README | Phase-II report | **Actual (this codebase, verified)** |
|---|---|---|---|
| Embedding model | InLegal-SBERT | all-mpnet-base-v2 | **InLegal-SBERT `bhavyagiri/InLegal-Sbert`, 768-d, CPU** (`services/ai/app/models/embedder.py`, `EMBED_MODEL`) |
| Vector store | ChromaDB | PostgreSQL + pgvector | **ChromaDB** at `data/chroma`, cosine (`services/ai/app/store/vector.py`) |
| Vectors | 15,792 | 36,932 passages | **public_legal 530 · private_legal 152 · evidence_private 4** (all 768-d), counted 26-11-2026 |
| Corpus | — | 1,510 ILDC judgments | **12 public documents** (5 real Supreme Court judgments from Indian Kanoon, plus synthetic fixtures), no ILDC data present |
| Relational store | — | PostgreSQL | **MongoDB** (portable, `tools/`), Mongoose schemas in `apps/api/src/models/index.ts` |

No PostgreSQL, pgvector, all-mpnet-base-v2 or ILDC code or data exists in the repository or on this machine. Nothing was
migrated or merged: mixing 768-d InLegal-SBERT vectors with another model's vectors in one index would make similarity
scores meaningless. If the Phase-II pipeline is ever re-introduced it must use its own collection/index and its own
evaluation. A full backup was taken before this work (`backups/nyayamitra-20261126-081744.zip`, via `scripts/backup.ps1`);
no index was deleted or rebuilt (the evidence collection is additive).

## 2. Components

```
apps/web (React 19, Vite, Tailwind, R3F) ──► apps/api (Express 5, JWT, RBAC, MongoDB) ──► services/ai (FastAPI, internal token)
                                                         │                                 ├─ Ollama: llama3.1:latest (LLM_MODEL), qwen3.5:4b (fallback, vision, multilingual)
                                                         │                                 ├─ InLegal-SBERT (retrieval, alignment), cross-encoder reranker
                                                         │                                 ├─ PaddleOCR (en, kn), faster-whisper large-v3 (local cache)
                                                         │                                 ├─ ChromaDB (public_legal, private_legal, evidence_private)
                                                         │                                 └─ services/ner: OpenNyAI en_legal_ner_trf (Python 3.10)
                                                         └─ Indian Kanoon API (paid, cached, daily cap)
```

Workspaces: **Advocate** (cases, documents, AI workspace, research, drafting, timeline, comparison, citation verification,
evidence, knowledge exchange, anonymisation, conflict check, restricted access), **Judge** (`/app/judge/*`, assignment-based),
**Admin** (users, approvals, judge assignments, restricted-access review, corpus, conflict reviews, feedback, model status,
evaluation).

## 3. Security model (summary)

* Every API route authenticates (JWT) and authorises on the server: organisation scoping, case membership, judge
  assignments (`judge_assignments` mirrored in `cases.judges`), restricted-category permissions.
* Private retrieval is filtered by `org_id` plus explicit document ids; judges and evidence searches are case-scoped.
* Shared knowledge: drafts by default; publication requires personal-information screening and owner confirmation;
  documents only as approved anonymisations; restricted items via conflict-checked, owner-approved, time-limited shares
  whose signed tokens are re-validated against the share record on every use.
* Append-only, hash-chained evidence custody; audit logs for all sensitive actions.

## 4. Retrieval & RAG

Hybrid retrieval (InLegal-SBERT dense + BM25, cross-encoder rerank) → context packing with page tags → grounded answer
with citation validation and a sufficiency guard (declines when sources are insufficient). Citation-graph in-degree inside
the corpus is used as a small additional ranking signal in multilingual search (`score + 0.05·log2(1+citations)`).
Non-English queries are translated by the local LLM for retrieval, shown to the user and checked for preserved legal
references.

## 5. Statutory bridge

`services/ai/app/bridge/bns_ipc_seed.json`: 96 mappings — IPC→BNS 25, CrPC→BNSS 14, IEA→BSA 52 (+3 new BSA provisions),
2 removed IPC provisions — each with a relation type (one_to_one, partial, modified, many_to_one, one_to_many,
new_provision, removed) and a source check (UP Police tables for IPC/CrPC; CAPT Bhopal correspondence table for IEA/BSA).
Administrators can override and verify rows (`bridge_overrides`); rows stay "unverified" until an administrator checks
them against the Gazette.

## 6. Evaluation

`RUN_EVALUATION.bat` (QUICK/FULL) → JSON, Excel, HTML dashboard, PDF in `evaluation/reports/`. Benchmark
`evaluation/datasets/retrieval_ground_truth.json` (21 labelled queries, dev/test split, metrics reported on test only),
`multilingual_queries.json` (hi/kn smoke test). See `FEATURE_COMPLETION_REPORT.md` for current results.
