/* Thin API client: bearer access token in memory, httpOnly refresh cookie, automatic refresh on 401. */
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<(t: string | null) => void>();

export const setToken = (t: string | null) => {
  accessToken = t;
  listeners.forEach((l) => l(t));
};
export const onTokenChange = (fn: (t: string | null) => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const getToken = () => accessToken;

export class ApiError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export async function refresh(): Promise<boolean> {
  if (!refreshing) {
    refreshing = fetch("/api/auth/refresh", { method: "POST", credentials: "include" })
      .then(async (r) => {
        if (!r.ok) {
          setToken(null);
          return false;
        }
        const j = await r.json();
        setToken(j.accessToken);
        return true;
      })
      .catch(() => false)
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

async function raw(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const headers = new Headers(init.headers);
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has("content-type")) headers.set("content-type", "application/json");
  const r = await fetch(`/api${path}`, { ...init, headers, credentials: "include" });
  if (r.status === 401 && retry && !path.startsWith("/auth/")) {
    if (await refresh()) return raw(path, init, false);
  }
  return r;
}

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const r = await raw(path, { ...rest, body: json !== undefined ? JSON.stringify(json) : rest.body, method: rest.method ?? (json !== undefined ? "POST" : "GET") });
  const ct = r.headers.get("content-type") ?? "";
  const body = ct.includes("application/json") ? await r.json() : await r.text();
  if (!r.ok) {
    const msg = typeof body === "object" && body?.error ? body.error : `Request failed (${r.status})`;
    throw new ApiError(r.status, msg, typeof body === "object" ? body.details ?? body : body);
  }
  return body as T;
}

export async function apiBlob(path: string): Promise<Blob> {
  const r = await raw(path);
  if (!r.ok) throw new ApiError(r.status, `Request failed (${r.status})`);
  return r.blob();
}

export function upload(path: string, form: FormData, onProgress?: (p: number) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const send = (retry: boolean) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api${path}`);
      xhr.withCredentials = true;
      if (accessToken) xhr.setRequestHeader("authorization", `Bearer ${accessToken}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = async () => {
        if (xhr.status === 401 && retry && (await refresh())) return send(false);
        let body: any = null;
        try { body = JSON.parse(xhr.responseText); } catch { body = xhr.responseText; }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new ApiError(xhr.status, body?.error ?? `Upload failed (${xhr.status})`, body));
      };
      xhr.onerror = () => reject(new ApiError(0, "network error"));
      xhr.send(form);
    };
    send(true);
  });
}

/** POST that returns a Server-Sent-Event stream; calls onEvent(event, data) for each event. */
export async function streamSSE(path: string, json: unknown, onEvent: (event: string, data: any) => void, signal?: AbortSignal) {
  const r = await raw(path, { method: "POST", body: JSON.stringify(json), signal });
  if (!r.ok || !r.body) {
    let msg = `Request failed (${r.status})`;
    let details: unknown;
    try {
      const j = await r.json();
      details = j.details;
      // prefer the specific reason (e.g. "type a question") over the generic "validation failed"
      msg = Array.isArray(j.details) && j.details[0]?.message ? j.details[0].message : j.error ?? msg;
    } catch { /* ignore */ }
    throw new ApiError(r.status, msg, details);
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      let data = "";
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (data) onEvent(event, JSON.parse(data));
    }
  }
}
