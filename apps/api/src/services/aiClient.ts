import { config } from "../config.js";
import { HttpError } from "../middleware/auth.js";

const headers = () => ({ "x-internal-token": config.internalToken });

export async function aiJson<T = any>(path: string, body?: unknown, timeoutMs = 600_000): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${config.aiUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...headers(), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new HttpError(503, `AI service unavailable: ${(e as Error).message}`);
  }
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
    throw new HttpError(503, `AI service unavailable: ${(e as Error).message}`);
  }
  if (!r.ok || !r.body) throw new HttpError(502, `AI service error ${r.status}`);
  return r.body;
}

export async function aiIngest(fields: Record<string, string | number | boolean | undefined | null>, file: Buffer, filename: string, mime: string) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) fd.append(k, String(v));
  fd.append("file", new Blob([new Uint8Array(file)], { type: mime }), filename);
  let r: Response;
  try {
    r = await fetch(`${config.aiUrl}/ingest`, { method: "POST", headers: headers(), body: fd, signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    throw new HttpError(503, `AI service unavailable: ${(e as Error).message}`);
  }
  if (!r.ok) throw new HttpError(502, `AI ingest rejected: ${await r.text()}`);
  return (await r.json()) as { job_id: string; status: string };
}
