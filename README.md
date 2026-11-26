# NyāyaMitra 2.0 — Evidence-Based Legal Intelligence

Local-first AI legal research platform for Indian advocates, judges and researchers. It reads FIRs, charge sheets and
judgments (including scans), masks personal identifiers, extracts legal entities and provisions, indexes everything
with an Indian-legal embedding model, and answers questions **only from retrieved passages, with page-level citations**.

> Decision-support software. Output is not legal advice or a judicial decision.

## Start it (one click)

Double-click **`start-nyayamitra.bat`** in the project folder. It:

1. checks RAM, disk and GPU;
2. checks Node.js, uv/Python 3.11 + 3.10, and Ollama, and **installs any that are missing** (winget; approve the
   Windows prompt if one appears);
3. creates `.env` with fresh secrets if there is none;
4. sets up portable MongoDB, the AI and NER Python environments and the npm packages, **only if missing or broken**;
5. downloads the LLM (`llama3.1`) and InLegal-SBERT if they aren't on disk;
6. rebuilds only if the source changed, starts all services, waits until the models are loaded and opens
   http://localhost:4000.

If NyāyaMitra is already running it just opens the browser. Other files:

- **`stop-nyayamitra.bat`** stops everything;
- **`check-nyayamitra.bat`** only reports what is installed or missing, and changes nothing.

The first run on a new machine downloads roughly 10 GB (PyTorch, PaddleOCR, MongoDB, the NER model and the LLM).
Later runs start in about 30–60 s. Local logins are in `data\DEV_CREDENTIALS.local.md`.

## Stack

| Layer | Technology |
|---|---|
| Frontend | React 19 · TypeScript · Vite · Tailwind v4 · Three.js / React Three Fiber · Framer Motion · pdf.js |
| API | Node 24 · Express 5 · Mongoose 9 · zod · JWT + rotating refresh cookies · AES-256-GCM storage |
| AI service | Python 3.11 · FastAPI · PyMuPDF · PaddleOCR (en + kn; Tesseract optional) · sentence-transformers · ChromaDB · rank-bm25 · LangChain text splitters |
| Legal NER | Python 3.10 · spaCy 3.2 · OpenNyAI `en_legal_ner_trf` (isolated service) |
| LLM | Ollama · `llama3.1:latest` (Llama 3.1 8B Instruct Q4_K_M), fallback `qwen3.5:4b` |
| Embeddings | `bhavyagiri/InLegal-Sbert` (768-d, built on `law-ai/InLegalBERT`) |
| Reranker | `cross-encoder/ms-marco-MiniLM-L-6-v2` |
| Data | MongoDB 9 (portable, `tools/mongodb`) · ChromaDB (`data/chroma`) |

Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · Hardware/model verification: [docs/ENVIRONMENT_REPORT.md](docs/ENVIRONMENT_REPORT.md) ·
Progress: [docs/CHECKLIST.md](docs/CHECKLIST.md) · Test & evaluation results: [docs/TESTING.md](docs/TESTING.md) ·
Deployment: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) · Fine-tuning: [training/README.md](training/README.md) ·
Loading real judgments: [docs/REAL_CORPUS.md](docs/REAL_CORPUS.md) · Indian Kanoon: [docs/INDIAN_KANOON.md](docs/INDIAN_KANOON.md)

Model health: **AI Model Status** page in the app (administrators only), or `services\ai\.venv\Scripts\python scripts\diagnose.py` (real inference against every component).

Model evaluation for reviews: double-click **`RUN_EVALUATION.bat`** (QUICK or FULL). It evaluates every installed model (Qwen/LLM, InLegalBERT, InLegal-SBERT, OpenNyAI NER, PaddleOCR, ChromaDB, hardware) and writes JSON, Excel, an HTML dashboard and a PDF report to `evaluation/reports/`. See [evaluation/README.md](evaluation/README.md).

### Advanced modules (sidebar)

| Page | What it does | AI used |
|---|---|---|
| **Case Timeline** `/app/case-timeline` | Chronology per case, AI date extraction from FIRs / charge sheets / judgments (proposals with page references, verified by the advocate), hearings with outcomes and history, reminders, progress tracking, month/week/day calendar filtered by case and court | Rule-based date finding + local LLM labelling |
| **Document Comparison** `/app/document-comparison` | Two documents side by side (linked scrolling, zoom, selectable text); added / removed / modified / reworded / repeated paragraphs; date, section, case-number and name differences; AI-flagged possible contradictions and explanations (labelled); notes; PDF/DOCX export; save to case | InLegal-SBERT, OpenNyAI NER, local LLM |
| **Citation Verification** `/app/citation-verification` | Extracts cited cases and statutes from a judgment, verifies each against the public repository and Indian Kanoon (paid calls need confirmation), treatment from the citing sentence, cited-by lists, 3D citation graph, report | Rules, InLegal-SBERT (similar judgments), Indian Kanoon API |
| **Evidence Management** `/app/evidence-management` | Multi-file upload (PDF, images, audio, video), SHA-256, encrypted versioned storage (no deletion or silent replacement), access log, hash-chained chain of custody, integrity checks, transfers, links to case documents with a relationship map, ID/category/date/semantic search | PaddleOCR, Qwen vision, faster-whisper large-v3 (local), ffprobe/ffmpeg, OpenNyAI NER, ChromaDB |

### Knowledge exchange, anonymisation, sharing and research extensions

Advocates can share what worked in concluded matters (**Knowledge exchange**), anonymise documents before sharing
(**Document anonymisation**: OpenNyAI NER + identifier detection, placeholders such as `[PERSON_1]`, manual correction,
approval, original never modified), grant **time-limited, signed, revocable access** to restricted contributions after a
**conflict-of-interest check**, and run a **Conflict check** before taking a brief. Research adds **Multilingual**
(Kannada/Hindi queries, regional-language summaries) and a corpus **Citation graph**; admins get **Judgment corpus**
(provenance, Indian Kanoon batch import), **Conflict reviews** and **User feedback**. The BNS⇄IPC bridge now covers
IEA⇄BSA with relationship types. Details: [FEATURE_COMPLETION_REPORT.md](FEATURE_COMPLETION_REPORT.md),
architecture of record: [ARCHITECTURE.md](ARCHITECTURE.md), API: [docs/API_KNOWLEDGE.md](docs/API_KNOWLEDGE.md).

### Judge Workspace

Judges get a dedicated workspace (`/app/judge/*`: dashboard, assigned cases, AI case intelligence, document review with
private annotations, evidence review, legal research, citation verification, argument analysis, hearings, order/judgment
drafting, knowledge graph, private research notes). A judge sees only cases an administrator assigns under
**Judge assignments**; restricted documents (FIR, investigation records, charge sheet, witness statements, crime-scene
photographs, forensic reports) need an assignment that authorises them, or — for advocates — an approved request under
**Restricted access**. AI never decides issues and drafts are never signed or issued by the system. Create a local judge
login with `npm --prefix apps/api run seed:judge`. Details: [JUDGE_WORKSPACE_README.md](JUDGE_WORKSPACE_README.md),
API: [docs/API_JUDGE.md](docs/API_JUDGE.md).

API reference: [docs/API_MODULES.md](docs/API_MODULES.md) (also at `/api/docs/modules`). Implementation and test status: [MODULE_IMPLEMENTATION_REPORT.md](MODULE_IMPLEMENTATION_REPORT.md).
Evidence tools record integrity and handling; they do not authenticate evidence or establish admissibility.

```
apps/web        React frontend (5173)
apps/api        Node API: auth, RBAC, cases, uploads, chat/RAG proxy, admin, audit (4000)
services/ai     FastAPI AI service: ingestion pipeline, retrieval, RAG, analysis (127.0.0.1:8000)
services/ner    OpenNyAI legal NER worker (127.0.0.1:8010)
training/       dataset prep, QLoRA fine-tuning, evaluation, model registry (separate venv)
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
uv sync --project services\ai --extra dev --extra paddle
```

```powershell
uv sync --project training --extra dev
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

OCR uses PaddleOCR from the `paddle` extra (no admin rights; English and Kannada models download on first use).
Tesseract is an optional fallback; installing it needs an admin prompt (`winget install --id UB-Mannheim.TesseractOCR -e`).

## Run

Development (hot reload, http://localhost:5173):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\dev.ps1
```

Production mode (one port, http://localhost:4000):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-prod.ps1
```

Stop with `scripts\stop.ps1`, back up with `scripts\backup.ps1`. Health of the whole stack: http://localhost:4000/api/health

## Tests

```powershell
services\ai\.venv\Scripts\python -m pytest services\ai\tests -q
```

```powershell
npm --prefix apps\api test
```

(`apps/api/tests/modules.test.ts` covers the four advanced modules: permissions, organisation isolation, evidence integrity and custody-chain tamper detection; `services/ai/tests/test_modules.py` covers timeline, comparison, citation and report logic.)

```powershell
training\.venv\Scripts\python -m pytest training\tests -q
```

Retrieval and RAG benchmarks (also in Admin → AI evaluation):

```powershell
node scripts\run-eval.mjs rag
```

End-to-end milestone (register → case → upload → pipeline → cited answer), against the running stack:

```powershell
node scripts\e2e-milestone.mjs path\to\judgment.pdf "What was decided and why? Cite pages."
```
