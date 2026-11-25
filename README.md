# NyāyaMitra 2.0 — Evidence-Based Legal Intelligence

Local-first AI legal research platform for Indian advocates, judges and researchers. It reads FIRs, charge sheets and
judgments (including scans), masks personal identifiers, extracts legal entities and provisions, indexes everything
with an Indian-legal embedding model, and answers questions **only from retrieved passages, with page-level citations**.

> Decision-support software. Output is not legal advice or a judicial decision.

## Stack

| Layer | Technology |
|---|---|
| Frontend | React 19 · TypeScript · Vite · Tailwind v4 · Three.js / React Three Fiber · Framer Motion · pdf.js |
| API | Node 24 · Express 5 · Mongoose 9 · zod · JWT + rotating refresh cookies · AES-256-GCM storage |
| AI service | Python 3.11 · FastAPI · PyMuPDF · Tesseract · sentence-transformers · ChromaDB · rank-bm25 · LangChain text splitters |
| Legal NER | Python 3.10 · spaCy 3.2 · OpenNyAI `en_legal_ner_trf` (isolated service) |
| LLM | Ollama · `llama3.1:latest` (Llama 3.1 8B Instruct Q4_K_M), fallback `qwen3.5:4b` |
| Embeddings | `bhavyagiri/InLegal-Sbert` (768-d, built on `law-ai/InLegalBERT`) |
| Reranker | `cross-encoder/ms-marco-MiniLM-L-6-v2` |
| Data | MongoDB 9 (portable, `tools/mongodb`) · ChromaDB (`data/chroma`) |

Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · Hardware/model verification: [docs/ENVIRONMENT_REPORT.md](docs/ENVIRONMENT_REPORT.md) ·
Progress: [docs/CHECKLIST.md](docs/CHECKLIST.md) · Test results: [docs/TESTING.md](docs/TESTING.md)

```
apps/web        React frontend (5173)
apps/api        Node API: auth, RBAC, cases, uploads, chat/RAG proxy, admin, audit (4000)
services/ai     FastAPI AI service: ingestion pipeline, retrieval, RAG, analysis (127.0.0.1:8000)
services/ner    OpenNyAI legal NER worker (127.0.0.1:8010)
training/       (Phase 11) dataset prep + QLoRA pipeline
scripts/        setup / dev / e2e PowerShell + Node scripts
data/           storage (encrypted originals), chroma, db, logs, samples (gitignored)
```

## First-time setup (Windows PowerShell)

Prerequisites already on this machine: Node 24, uv, Git, Ollama with `llama3.1` and `qwen3.5:4b`.

```powershell
Copy-Item .env.example .env   # then fill secrets (setup already generated them on this machine)
```

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-mongodb.ps1
```

```powershell
uv sync --project services\ai --extra dev
```

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-ner.ps1
```

```powershell
npm --prefix apps\api install; npm --prefix apps\web install
```

```powershell
npm --prefix apps\api run seed   # writes local admin/advocate logins to data\DEV_CREDENTIALS.local.md
```

Optional, for scanned documents (needs an admin prompt): install Tesseract with Kannada data.

```powershell
winget install --id UB-Mannheim.TesseractOCR -e
```

## Run

```powershell
powershell -ExecutionPolicy Bypass -File scripts\dev.ps1
```

Then open http://localhost:5173. Health of the whole stack: http://localhost:4000/api/health

## Tests

```powershell
services\ai\.venv\Scripts\python -m pytest services\ai\tests -q
```

```powershell
npm --prefix apps\api test
```

End-to-end milestone (register → case → upload → pipeline → cited answer), against the running stack:

```powershell
node scripts\e2e-milestone.mjs path\to\judgment.pdf "What was decided and why? Cite pages."
```
