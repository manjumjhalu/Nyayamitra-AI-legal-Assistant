// Seeds the PUBLIC knowledge base with REAL judgments from Indian Kanoon (paid API; cached afterwards).
// For each target: search → pick the result whose title matches → import (court PDF preferred) → wait for
// processing → approve with Indian Kanoon's own court/date metadata.
//
//   ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/seed-ikanoon.mjs
//
// Targets are well-known reported judgments; a target is skipped (not substituted) if no result title matches.
const API = process.env.API_URL ?? "http://127.0.0.1:4000/api";
const TARGETS = [
  { category: "Bail / arrest (IPC 498A, CrPC 41)", title: "Arnesh Kumar", query: "arrest", court: "supremecourt", match: /arnesh kumar/i },
  { category: "Bail (bail jurisprudence)", title: "Satender Kumar Antil", query: "bail", court: "supremecourt", match: /satender kumar antil/i },
  { category: "Cybercrime / constitutional (IT Act s.66A)", title: "Shreya Singhal", query: "66A", court: "supremecourt", match: /shreya singhal/i },
  { category: "Anticipatory bail (CrPC 438)", title: "Sushila Aggarwal", query: "anticipatory bail", court: "supremecourt", match: /sushila aggarwal/i },
  { category: "Property / civil (partition, coparcenary)", title: "Vineeta Sharma", query: "coparcener", court: "supremecourt", match: /vineeta sharma/i },
];

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s]`, ...a);
const login = await fetch(API + "/auth/login", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }) }).then((r) => r.json());
if (!login.accessToken) throw new Error("admin login failed");
const H = { authorization: `Bearer ${login.accessToken}`, "content-type": "application/json" };
async function call(p, json) {
  const r = await fetch(API + p, { method: json ? "POST" : "GET", headers: H, body: json ? JSON.stringify(json) : undefined });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${p} ${r.status} ${JSON.stringify(b).slice(0, 300)}`);
  return b;
}

const imported = [];
for (const t of TARGETS) {
  const s = await call("/ikanoon/search", { query: t.query, title: t.title, court: t.court });
  const hit = s.docs.find((d) => t.match.test(d.title));
  if (!hit) { log(`SKIP ${t.category}: no result title matched ${t.match} (top: ${s.docs[0]?.title ?? "none"})`); continue; }
  log(`found  ${hit.title} · ${hit.court} · ${hit.date} · tid ${hit.tid}${s.cached ? " (cached)" : ` (₹${s.costInr})`}`);
  const imp = await call("/ikanoon/import", { tid: hit.tid, target: "public" });
  log(`import ${imp.alreadyImported ? "already present" : `${imp.basis} · ₹${imp.costInr}`} → doc ${imp.document.id}`);
  imported.push({ ...t, hit, id: imp.document.id });
}

for (const x of imported) {
  for (;;) {
    const st = await call(`/documents/${x.id}/status`);
    if (st.status === "processed" || st.status === "failed") { x.status = st.status; x.error = st.processingError; break; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  const d = (await call(`/documents/${x.id}`)).document;
  x.doc = d;
  log(`processed ${x.status}: ${d.title.slice(0, 60)} · ${d.pageCount} pp · type ${d.docType} · NER ${d.nerEngine} · sections: ${(d.sections ?? []).slice(0, 6).map((s) => `${s.statute} ${s.section}`).join(", ")}`);
}

const items = imported.filter((x) => x.status === "processed" && x.doc.approval !== "approved")
  .map((x) => ({ id: x.id, decision: "approved", title: x.hit.title, court: x.hit.court, year: Number(String(x.hit.date).slice(0, 4)) || undefined }));
if (items.length) {
  const r = await call("/admin/documents/approval-batch", { items });
  log(`approved ${r.approved}, failed ${r.failed}`);
}
const st = await call("/ikanoon/status");
log(`Indian Kanoon usage today: ${st.usage.calls} calls · ₹${st.usage.costInr}`);
console.log(JSON.stringify(imported.map((x) => ({ category: x.category, tid: x.hit.tid, title: x.hit.title, court: x.hit.court, date: x.hit.date, url: x.hit.url, id: x.id, pages: x.doc?.pageCount, status: x.status })), null, 1));
