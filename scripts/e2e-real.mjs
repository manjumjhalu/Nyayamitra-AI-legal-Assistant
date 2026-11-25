// REAL end-to-end acceptance test (no synthetic data):
//  A. Research questions over real Indian Kanoon judgments in the public knowledge base.
//  B. Document chat on one real judgment ("Explain the legal provisions discussed in this judgment").
//  C. Upload a second REAL court PDF (obtained through the permitted Indian Kanoon API) into an advocate's
//     case through the normal upload route, process it, and ask a document-specific question.
//  D. Private-document isolation: a different organisation must not retrieve the uploaded case file.
//
//   E2E_EMAIL=... E2E_PASSWORD=... node scripts/e2e-real.mjs <path-to-real-court-pdf>
import fs from "node:fs";
import path from "node:path";

const API = process.env.API_URL ?? "http://127.0.0.1:4000/api";
const pdfPath = process.argv[2];
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s]`, ...a);
async function session(email, password) {
  const l = await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) }).then((r) => r.json());
  if (!l.accessToken) throw new Error(`login failed for ${email}`);
  const H = { authorization: `Bearer ${l.accessToken}` };
  return async (p, opts = {}) => {
    const r = await fetch(API + p, { method: opts.method ?? (opts.json || opts.form ? "POST" : "GET"),
      headers: { ...H, ...(opts.json ? { "content-type": "application/json" } : {}) }, body: opts.form ?? (opts.json ? JSON.stringify(opts.json) : undefined) });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(`${p} ${r.status} ${JSON.stringify(b).slice(0, 300)}`); e.status = r.status; e.body = b; throw e; }
    return b;
  };
}
function show(label, ans) {
  log(`Q: ${label}`);
  console.log("   A: " + ans.answer.replace(/\s+/g, " ").slice(0, 700));
  for (const s of ans.sources.slice(0, 4))
    console.log(`   ${s.ref}: ${s.title} · ${s.court ?? "?"} · ${s.decision_date ?? s.year ?? "?"} · pp.${s.page_start}-${s.page_end}${s.para_start ? ` para ${s.para_start}` : ""} · ${s.source_url ?? "(uploaded file)"}`);
  console.log(`   verification: groundedness=${ans.verification.groundedness} confidence=${ans.verification.confidence} warnings=${JSON.stringify(ans.verification.warnings)}`);
}

const call = await session(process.env.E2E_EMAIL, process.env.E2E_PASSWORD);

// ---------- A. research over the public knowledge base (real judgments only)
const research = (await call("/chat/conversations", { json: { mode: "research", includePublic: true } })).conversation;
for (const q of [
  "What guidelines did the Supreme Court lay down to prevent unnecessary arrests in cases under Section 498A IPC?",
  "Why was Section 66A of the Information Technology Act held unconstitutional?",
  "Can a woman be a coparcener in Hindu joint family property if her father died before the 2005 amendment?",
  "What did the Supreme Court decide in the Ayodhya Ram Janmabhoomi title dispute?", // not in the knowledge base: must decline
]) show(q, await call(`/chat/conversations/${research._id}/ask-sync`, { json: { question: q } }));

// ---------- B. document chat on one real judgment
const pub = (await call("/documents?repo=public&limit=50")).documents;
const sushila = pub.find((d) => /Sushila Aggarwal/i.test(d.title));
const docConv = (await call("/chat/conversations", { json: { mode: "document", documentIds: [sushila.id], includePublic: true } })).conversation;
show(`[document: ${sushila.title}] Explain the legal provisions discussed in this judgment.`,
  await call(`/chat/conversations/${docConv._id}/ask-sync`, { json: { question: "Explain the legal provisions discussed in this judgment." } }));

// ---------- C. upload a second real court PDF into a case
const { case: c } = await call("/cases", { json: { title: "Bail strategy — reference: Satender Kumar Antil (SC 2022)", caseType: "bail" } });
const fd = new FormData();
fd.append("file", new Blob([fs.readFileSync(pdfPath)], { type: "application/pdf" }), path.basename(pdfPath));
fd.append("caseId", c._id);
fd.append("title", "Satender Kumar Antil v. CBI — Supreme Court court copy (2022)");
fd.append("source", "Supreme Court of India court copy, obtained via the Indian Kanoon API (origdoc)");
fd.append("sourceUrl", "https://indiankanoon.org/doc/7148380/");
let docId;
try { docId = (await call("/documents", { form: fd })).document.id; }
catch (e) { if (e.status === 409) docId = e.body.duplicateOf.id; else throw e; }
log(`uploaded real PDF (${(fs.statSync(pdfPath).size / 1e6).toFixed(1)} MB) into case → ${docId}`);
let st;
do { await new Promise((r) => setTimeout(r, 4000)); st = await call(`/documents/${docId}/status`); } while (!["processed", "failed"].includes(st.status));
const up = (await call(`/documents/${docId}`)).document;
log(`processed ${up.status}: ${up.pageCount} pp · ${up.ocrPages ?? 0} OCR pages · type ${up.docType} · ${up.vectorCount} vectors · NER ${up.nerEngine}`);
log(`  sections: ${(up.sections ?? []).slice(0, 10).map((s) => `${s.statute} ${s.section}`).join(", ")}`);
log(`  entities: ${Object.entries(up.entitySummary ?? {}).map(([k, v]) => `${k}=${v.length}`).join(" ")}`);
const caseConv = (await call("/chat/conversations", { json: { mode: "case", caseId: c._id, includePublic: false } })).conversation;
show("[case file] Into which categories did the Court classify offences for the purpose of bail, and what is the timeline for deciding bail applications?",
  await call(`/chat/conversations/${caseConv._id}/ask-sync`, { json: { question: "Into which categories did the Court classify offences for the purpose of bail, and within what time should bail applications be decided?" } }));

// ---------- D. isolation: another organisation cannot see the private upload
const other = await fetch(API + "/auth/register", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Isolation Check", email: `iso.${Date.now()}@example.test`, password: "Isolation2025x", organization: "Other Chambers" }) }).then((r) => r.json());
const H2 = { authorization: `Bearer ${other.accessToken}`, "content-type": "application/json" };
const r1 = await fetch(`${API}/documents/${docId}`, { headers: H2 });
const conv2 = await fetch(`${API}/chat/conversations`, { method: "POST", headers: H2, body: JSON.stringify({ mode: "research", includePublic: true }) }).then((r) => r.json());
const ans2 = await fetch(`${API}/chat/conversations/${conv2.conversation._id}/ask-sync`, { method: "POST", headers: H2,
  body: JSON.stringify({ question: "Into which categories did the Court classify offences for the purpose of bail?" }) }).then((r) => r.json());
const leaked = ans2.sources.filter((s) => s.repo === "private");
log(`isolation: other org GET private doc → HTTP ${r1.status}; research answer used ${ans2.sources.length} sources, private ones: ${leaked.length} (must be 0)`);
console.log(leaked.length === 0 && r1.status === 404 ? "ISOLATION: PASS" : "ISOLATION: FAIL");
