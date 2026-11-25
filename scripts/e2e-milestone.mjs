// First working milestone, end to end through the real HTTP API:
// advocate registers → creates a case → uploads a legal PDF → pipeline (extract/OCR, PII, NER,
// classification, InLegal-SBERT, ChromaDB) → asks a question → Llama 3.1 answer with cited pages.
//
// Usage: node scripts/e2e-milestone.mjs <path-to-pdf> "<question>"
import fs from "node:fs";
import path from "node:path";

const API = process.env.API_URL ?? "http://127.0.0.1:4000/api";
const [, , pdfPath, question = "What is this document about, and what was decided? Cite the pages."] = process.argv;
if (!pdfPath) {
  console.error("usage: node scripts/e2e-milestone.mjs <pdf> [question]");
  process.exit(2);
}
let token = "";
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

async function call(p, { method = "GET", json, form } = {}) {
  const r = await fetch(API + p, {
    method: form || json ? "POST" : method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(json ? { "content-type": "application/json" } : {}) },
    body: form ?? (json ? JSON.stringify(json) : undefined),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status}: ${JSON.stringify(body)}`);
  return body;
}

// Reuse an existing account with E2E_EMAIL / E2E_PASSWORD, otherwise register a throwaway advocate.
if (process.env.E2E_EMAIL) {
  const r = await call("/auth/login", { json: { email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD } });
  token = r.accessToken;
  log("logged in as", r.user.email, r.user.role);
} else {
  const email = `e2e.advocate.${Date.now()}@example.test`;
  const reg = await call("/auth/register", { json: { name: "E2E Advocate", email, password: "Milestone2025!", role: "advocate", organization: "E2E Chambers" } });
  token = reg.accessToken;
  log("registered + logged in as", reg.user.role);
}

const { case: c } = await call("/cases", { json: { title: `Milestone case — ${path.basename(pdfPath)}`, caseType: "criminal", court: "Test" } });
log("case created", c._id);

const fd = new FormData();
fd.append("file", new Blob([fs.readFileSync(pdfPath)], { type: "application/pdf" }), path.basename(pdfPath));
fd.append("caseId", c._id);
const up = await call("/documents", { form: fd });
log("uploaded", up.document.id);

let doc;
for (;;) {
  await new Promise((r) => setTimeout(r, 2000));
  doc = (await call(`/documents/${up.document.id}/status`));
  const last = doc.processingLogs?.at(-1);
  if (last) log(`  ${doc.status} · ${last.stage}: ${last.detail}`);
  if (doc.status === "processed" || doc.status === "failed") break;
}
if (doc.status !== "processed") throw new Error("processing failed: " + doc.processingError);
const full = await call(`/documents/${up.document.id}`);
const d = full.document;
log("processed:", { pages: d.pageCount, ocrPages: d.ocrPages, type: d.docType, confidence: d.classification?.confidence, ner: d.nerEngine, vectors: d.vectorCount, pii: d.pii?.counts });
log("sections:", (d.sections ?? []).slice(0, 10).map((s) => `${s.statute} ${s.section}`).join(", "));
log("entities:", Object.fromEntries(Object.entries(d.entitySummary ?? {}).map(([k, v]) => [k, v.slice(0, 3).map((e) => e.text)])));

const { conversation } = await call("/chat/conversations", { json: { mode: "case", caseId: c._id, includePublic: false } });
log("asking:", question);
const ans = await call(`/chat/conversations/${conversation._id}/ask-sync`, { json: { question } });
console.log("\n================ ANSWER ================\n" + ans.answer + "\n========================================");
for (const s of ans.sources) console.log(`${s.ref}  ${s.title}  pp.${s.page_start}-${s.page_end}  rerank=${s.scores?.rerank?.toFixed?.(2)}  "${s.text.slice(0, 110).replace(/\s+/g, " ")}…"`);
console.log("verification:", JSON.stringify(ans.verification));
console.log("llm:", JSON.stringify(ans.llm), "retrieval ms:", JSON.stringify(ans.diagnostics?.ms));
log("MILESTONE COMPLETE");
