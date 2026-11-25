# Deployment & Operations

NyāyaMitra is built to run **on-premises**: on the advocate's own laptop, or on one office machine with a
GPU that serves the chamber's LAN. Every model runs locally and no case data leaves the machine.

## 1. Single-machine production mode (tested 2026-11-25)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-prod.ps1
```

This builds `apps/web` and `apps/api`, then starts MongoDB → Ollama → NER → AI service → API, waiting for
each port. The API serves the built frontend, so everything is on **http://localhost:4000**:
one origin, no CORS, and httpOnly refresh cookies scoped to `/api/auth`.

| Flag | Effect |
|---|---|
| `-SkipBuild` | reuse existing `dist/` builds |
| `-Lan` | bind the API to `0.0.0.0` so colleagues on the LAN can connect (read §3 first) |

Stop everything: `powershell -ExecutionPolicy Bypass -File scripts\stop.ps1` (add `-Ollama` to stop Ollama too).
Logs: `data\logs\{api,ai,ner,mongod}.log`.

Verified in production mode: landing (Three.js), document page (pdf.js worker) and API all work under the
strict Content-Security-Policy with no console errors, and `/api/health` reports every component healthy.

## 2. Security checklist before real use

- [ ] **Rotate secrets.** `.env` was generated on this machine; regenerate `JWT_*`, `INTERNAL_SERVICE_TOKEN`
      and `STORAGE_ENCRYPTION_KEY` for any new installation. Changing `STORAGE_ENCRYPTION_KEY` makes existing
      originals unreadable, so do it only on an empty install.
- [ ] **Replace dev accounts.** Delete or re-password the seeded `*@nyayamitra.local` accounts
      (`npm --prefix apps\api run seed` rotates their passwords), and create named admin accounts.
- [ ] **Turn on full-disk encryption** (BitLocker). Originals are AES-256-GCM encrypted, but MongoDB
      (extracted text) and ChromaDB (masked chunks) are not encrypted at the application layer.
- [ ] **Malware scanning.** Install ClamAV and set `CLAMSCAN_PATH` in `.env`; uploads are then rejected
      unless the scan is clean.
- [ ] **Retention.** Set `RETENTION_DAYS` (global) or per-organisation `retentionDays` to match your
      document-retention policy. The sweep runs every 6 hours and is audit-logged.
- [ ] **Bridge table.** An administrator must verify each BNS⇄IPC row (Admin → Bridge verification).
      41/42 rows were cross-checked against government-hosted tables; that doesn't replace Gazette verification.

## 3. Serving a chamber over the LAN

1. Run `start-prod.ps1 -Lan` on the GPU machine.
2. Put HTTPS in front. The refresh cookie becomes `Secure` when `NODE_ENV=production`, so browsers won't
   send it over plain HTTP from other machines. A minimal Caddy reverse proxy:
   ```
   nyayamitra.chamber.lan {
       tls internal
       reverse_proxy 127.0.0.1:4000
   }
   ```
   (`tls internal` issues a local CA certificate; install Caddy's root certificate on client machines.)
3. Set `WEB_ORIGIN=https://nyayamitra.chamber.lan` in `.env`.
4. Allow inbound TCP 443 only in Windows Firewall. **Never expose 8000, 8010, 11434 or 27017**: they bind to
   127.0.0.1 by design, and the AI and NER services trust only the internal token.
5. Capacity: one RTX 4050 serves one LLM generation at a time (about 22 tok/s). Concurrent questions queue
   inside Ollama, so expect a few seconds of extra wait per simultaneous user.

## 4. Backups & restore

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup.ps1 -Dest D:\Backups -Restart
```

This stops services for a consistent copy, then zips `data\db`, `data\storage`, `data\chroma` and `.env` into
`nyayamitra-<timestamp>.zip`. **The archive contains the encryption key and confidential case files**, so
store it on an encrypted drive. To restore: stop services, unzip over the project root, start.

## 5. Running as Windows services (optional)

To have the stack start at boot, register each command from `start-prod.ps1` with a service wrapper such as
NSSM, or create a Task Scheduler task "At startup" running `start-prod.ps1 -SkipBuild` under a dedicated
local account that owns the project folder.

## 6. Model operations

| Task | Command |
|---|---|
| Change LLM | set `LLM_MODEL` in `.env` (any Ollama model), restart AI service |
| Retrieval/RAG benchmark | Admin → AI evaluation, or `node scripts/run-eval.mjs rag` |
| Fine-tune (Ollama stopped) | see [training/README.md](../training/README.md) |
| GPU memory | Admin → Models & usage (live VRAM), `nvidia-smi` |
