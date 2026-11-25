# NyāyaMitra 2.0 — System Architecture

> Decision-support software for Indian legal professionals. Generated output is never legal advice
> or a judicial decision; every substantive answer is traceable to source passages.

## 1. Services

```
┌──────────────────────────┐   HTTPS/JSON    ┌──────────────────────────────┐
│ apps/web  (React + Vite) │ ──────────────▶ │ apps/api  (Node + Express)   │ :4000
│ R3F / Three.js, Tailwind │ ◀────────────── │ auth, RBAC, orgs, cases,     │
└──────────────────────────┘   SSE stream    │ uploads, conversations,      │
                                             │ audit, rate-limit            │
                                             └──────┬──────────────┬────────┘
                                   internal token   │              │ Mongoose
                                                    ▼              ▼
                         ┌───────────────────────────────┐   ┌─────────────┐
                         │ services/ai (FastAPI, py3.11) │   │ MongoDB     │ :27017
                         │ extraction · OCR · PII ·      │   └─────────────┘
                         │ classify · chunk · embed ·    │
                         │ Chroma · retrieval · rerank · │──▶ ChromaDB (embedded, data/chroma)
                         │ RAG · summaries · BNS bridge  │──▶ Ollama :11434 (llama3.1 8B Q4)
                         └──────────────┬────────────────┘
                                        │ HTTP (CPU)
                         ┌──────────────▼────────────────┐
                         │ services/ner (FastAPI, py3.10)│ :8010
                         │ spaCy 3.2 + en_legal_ner_trf  │
                         └───────────────────────────────┘
training/ (py3.11) — offline dataset prep + QLoRA; never touches private uploads.
```

**Why split Node and Python?** Node owns identity, authorization and all user-facing state. Python owns
ML. The AI service is **not exposed publicly**: it binds to 127.0.0.1 and requires an internal service
token. Every private-data call carries an `org_id`/`owner_id` that Node has already authorized. The AI service
**enforces it again** as a Chroma metadata filter, so security never relies on the client.

**Why a separate NER service?** OpenNyAI's model pins spaCy 3.2.x / spacy-transformers 1.1.x, which
conflict with modern `transformers`/`torch`. Isolating it keeps both environments healthy. If the
service is down, the pipeline degrades to rule-based legal entity extraction and records that in the processing log.

## 2. Ingestion pipeline (services/ai)

```
upload (Node: validate type/size/magic bytes, SHA-256, dedupe, store under data/storage/<org>/)
  → POST /ingest  (Node → AI, background job; status polled/streamed)
  → PyMuPDF text per page ──(page has < N chars?)──▶ OCR page image (PaddleOCR en/kn, auto-selected; Tesseract fallback)
  → language detection per page (en / kn / mixed)
  → PII detection + masking (Aadhaar, PAN, phone, email, bank a/c, IFSC, vehicle no., addresses*, names via NER)
  → legal NER (OpenNyAI service; regex fallback)
  → statute/section extraction (IPC, BNS, CrPC, BNSS, IEA, BSA, NDPS, POCSO, …) + citation extraction
  → document classification (FIR / charge sheet / judgment / bail application / petition / notice / other)
  → section- and paragraph-aware chunking (keeps page_start/page_end, para numbers, heading)
  → InLegal-SBERT embeddings (CPU, batched)
  → Chroma upsert: public_legal or private_legal (metadata: doc_id, org_id, owner_id, case_id, page, …)
  → results returned to Node → MongoDB (documents, legal_entities, citations) + audit log
```

Every stage writes a log entry (`stage`, `status`, `ms`, `detail`). Failed jobs retry with backoff, up to 3 times.

## 3. Retrieval & RAG

1. Query → InLegal-SBERT embedding.
2. **Hybrid retrieval:** dense (Chroma, cosine) + sparse (BM25 over the same scoped chunk set), fused with
   Reciprocal Rank Fusion.
3. **Mandatory scope filter**: `private_legal` is always filtered by `org_id` (and `case_id`/`doc_id` when
   given). `public_legal` only contains admin-approved public documents.
4. **Rerank** with a cross-encoder (`cross-encoder/ms-marco-MiniLM-L-6-v2`, CPU), with a fallback to fused scores.
5. Context packing to a token budget; each passage gets a tag like `[S1]` with its document and page range.
6. Llama 3.1 prompt: answer **only** from the sources, cite `[S#]` after every claim, and say plainly when
   the sources don't contain the answer. Never invent sections, cases or citations.
7. Post-check: validate the cited `[S#]` ids, flag statute references not found in the context, and compute a
   lexical-overlap groundedness score. Return the answer + sources (doc, page, snippet) + confidence notes.

## 4. Data model

MongoDB: `users, organizations, cases, documents, conversations, messages, judgments, citations,
legal_entities, model_versions, training_jobs, audit_logs` (plus `processing_jobs`).
ChromaDB: `public_legal`, `private_legal` (768-d, cosine).

## 5. Security baseline

JWT access tokens (15 min) + rotating refresh tokens (httpOnly cookie), bcrypt hashing, RBAC
(`advocate`, `judge`, `researcher`, `admin`), org isolation on every query, helmet, CORS allow-list,
rate limiting (stricter on auth and AI endpoints), zod validation, PDF magic-byte checks, size limits,
optional ClamAV scan hook, AES-256-GCM encryption at rest for stored originals, audit logs for every
document and AI action, retention policy job.

## 6. Hardware policy (RTX 4050 6 GB / 16 GB RAM)

See [ENVIRONMENT_REPORT.md](ENVIRONMENT_REPORT.md). In short: the GPU belongs to the LLM, everything else runs on CPU,
models are lazy-loaded, context is capped at 4K, and training only runs when Ollama is stopped.
