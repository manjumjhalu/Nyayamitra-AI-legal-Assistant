// Upload a document as an existing user and run a type-specific AI analysis through the real API.
// Usage: E2E_EMAIL=... E2E_PASSWORD=... node scripts/analyze-doc.mjs <file> <summary|fir|charge_sheet|judgment>
import fs from "node:fs";
import path from "node:path";

const API = process.env.API_URL ?? "http://127.0.0.1:4000/api";
const [, , file, kind = "summary"] = process.argv;
let token = "";
async function call(p, { json, form, method } = {}) {
  const r = await fetch(API + p, {
    method: method ?? (form || json ? "POST" : "GET"),
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(json ? { "content-type": "application/json" } : {}) },
    body: form ?? (json ? JSON.stringify(json) : undefined),
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${p} → ${r.status} ${JSON.stringify(b)}`);
  return b;
}
token = (await call("/auth/login", { json: { email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD } })).accessToken;
const fd = new FormData();
fd.append("file", new Blob([fs.readFileSync(file)], { type: "application/pdf" }), path.basename(file));
const up = await call("/documents", { form: fd }).catch(async (e) => {
  const m = /"duplicateOf":\{"id":"([a-f0-9]+)"/.exec(e.message);
  if (m) return { document: { id: m[1] } };
  throw e;
});
const id = up.document.id;
let st;
do { await new Promise((r) => setTimeout(r, 1500)); st = await call(`/documents/${id}/status`); } while (!["processed", "failed"].includes(st.status));
const d = (await call(`/documents/${id}`)).document;
console.log(JSON.stringify({ type: d.docType, confidence: d.classification?.confidence, sections: d.sections?.map((s) => `${s.statute} ${s.section}`), pii: d.pii?.counts }));
const t0 = Date.now();
const a = await call(`/documents/${id}/analyze`, { json: { kind } });
console.log(`analysis (${kind}) in ${((Date.now() - t0) / 1000).toFixed(1)} s, parse_ok=${a.parse_ok}`);
console.log(JSON.stringify(a.data, null, 2));
