import { config } from "../config.js";
import { HttpError } from "../middleware/auth.js";

const headers = () => ({ "x-internal-token": config.internalToken });

/** undici reports socket-level failures as a bare "fetch failed"; surface the real cause. */
export function describeFetchError(e: unknown): string {
  const err = e as Error & { cause?: { code?: string; message?: string } };
  const cause = err.cause?.code ?? err.cause?.message;
  return cause ? `${err.message} (${cause})` : err.message;
}

const TRANSIENT = /fetch failed|ECONNRESET|UND_ERR_SOCKET|other side closed|socket hang up/i;

export async function aiJson<T = any>(path: string, body?: unknown, timeoutMs = 600_000): Promise<T> {
  let r: Response | undefined;
  // GETs are idempotent: retry once on a transient socket error (e.g. uvicorn closing a keep-alive
  // connection while the service is CPU-bound with OCR, observed during scanned-PDF ingestion).
  const attempts = body === undefined ? 2 : 1;
  for (let i = 0; i < attempts; i++) {
    try {
      r = await fetch(`${config.aiUrl}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { ...headers(), ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      break;
    } catch (e) {
      const msg = describeFetchError(e);
      if (i + 1 < attempts && TRANSIENT.test(msg)) {
        await new Promise((res) => setTimeout(res, 750));
        continue;
      }
      throw new HttpError(503, `AI service unavailable: ${msg}`);
    }
  }
  if (!r) throw new HttpError(503, "AI service unavailable");
  if (!r.ok) {
    let detail: unknown = await r.text();
    try {
      detail = JSON.parse(detail as string);
    } catch { /* keep text */ }
    throw new HttpError(r.status >= 500 ? 502 : r.status, "AI service error", detail);
  }
  return (await r.json()) as T;
}

export async function aiStream(path: string, body: unknown): Promise<ReadableStream<Uint8Array>> {
  let r: Response;
  try {
    r = await fetch(`${config.aiUrl}${path}`, {
      method: "POST",
      headers: { ...headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(900_000),
    });
  } catch (e) {
    throw new HttpError(503, `AI service unavailable: ${describeFetchError(e)}`);
  }
  if (!r.ok || !r.body) throw new HttpError(502, `AI service error ${r.status}`);
  return r.body;
}

/** Multipart POST to any AI endpoint (evidence analysis). Long timeout: transcription runs on CPU. */
export async function aiMultipart<T = any>(path: string, fields: Record<string, string | number | boolean | undefined | null>, file: Buffer, filename: string, mime: string, timeoutMs = 45 * 60_000): Promise<T> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) fd.append(k, String(v));
  fd.append("file", new Blob([new Uint8Array(file)], { type: mime }), filename);
  let r: Response;
  try {
    r = await fetch(`${config.aiUrl}${path}`, { method: "POST", headers: headers(), body: fd, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new HttpError(503, `AI service unavailable: ${describeFetchError(e)}`);
  }
  if (!r.ok) throw new HttpError(502, `AI service error ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json()) as T;
}

export async function aiIngest(fields: Record<string, string | number | boolean | undefined | null>, file: Buffer, filename: string, mime: string) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) fd.append(k, String(v));
  fd.append("file", new Blob([new Uint8Array(file)], { type: mime }), filename);
  let r: Response;
  try {
    r = await fetch(`${config.aiUrl}/ingest`, { method: "POST", headers: headers(), body: fd, signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    throw new HttpError(503, `AI service unavailable: ${describeFetchError(e)}`);
  }
  if (!r.ok) throw new HttpError(502, `AI ingest rejected: ${await r.text()}`);
  return (await r.json()) as { job_id: string; status: string };
}
