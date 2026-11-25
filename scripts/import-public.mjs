// Bulk-import a folder of AUTHORISED public legal documents into the public repository.
//
//   node scripts/import-public.mjs <folder> [--manifest file.csv|.json] [--license "..."] [--source "..."]
//                                  [--approve] [--use-suggestions] [--recursive] [--timeout 900]
//
// Provenance is mandatory: every file needs a `source` and a `license`, from the manifest or from
// --source/--license defaults. Files without both are skipped, not imported.
//
// Manifest columns / keys (all optional except file):
//   file, title, court, year, source, source_url, license
//
// Behaviour
//   * resume-safe: a file already in the repository (same SHA-256) is reported as "duplicate", not re-uploaded
//   * waits for each document to finish processing (one at a time, like the server's ingest queue)
//   * --approve approves processed documents in one batch, using manifest metadata; with
//     --use-suggestions, court/year/title gaps are filled from the extraction suggestions
//   * writes a CSV report to data/logs/import-<timestamp>.csv
// Credentials: ADMIN_EMAIL / ADMIN_PASSWORD environment variables.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const API = process.env.API_URL ?? "http://127.0.0.1:4000/api";
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const VALUE_OPTS = new Set(["--manifest", "--license", "--source", "--timeout"]);
const folder = args.find((a, i) => !a.startsWith("--") && !VALUE_OPTS.has(args[i - 1]));
if (!folder || !fs.existsSync(folder)) {
  console.error("usage: node scripts/import-public.mjs <folder> [--manifest m.csv] [--license L] [--source S] [--approve] [--use-suggestions]");
  process.exit(2);
}
const EXT = new Set([".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff"]);
const MIME = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".tif": "image/tiff", ".tiff": "image/tiff" };
const timeoutS = Number(opt("timeout", "900"));

// ---------------------------------------------------------------- manifest
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  const keys = head.map((h) => h.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}
function loadManifest() {
  let p = opt("manifest");
  if (!p) for (const c of ["manifest.csv", "manifest.json"]) if (fs.existsSync(path.join(folder, c))) p = path.join(folder, c);
  if (!p) return new Map();
  const raw = fs.readFileSync(p, "utf8").replace(/^﻿/, "");
  const rows = p.endsWith(".json") ? JSON.parse(raw) : parseCsv(raw);
  return new Map(rows.map((r) => [path.normalize(r.file), r]));
}
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return flag("recursive") ? walk(p) : [];
    return EXT.has(path.extname(e.name).toLowerCase()) ? [p] : [];
  });
}

// ---------------------------------------------------------------- api
let token = "";
async function call(p, { json, form } = {}) {
  const r = await fetch(API + p, {
    method: form || json ? "POST" : "GET",
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(json ? { "content-type": "application/json" } : {}) },
    body: form ?? (json ? JSON.stringify(json) : undefined),
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(b.error ?? `HTTP ${r.status}`); e.status = r.status; e.body = b; throw e; }
  return b;
}

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s]`, ...a);
token = (await call("/auth/login", { json: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })).accessToken;

const manifest = loadManifest();
const files = walk(folder);
log(`${files.length} candidate files in ${folder}; manifest rows: ${manifest.size}`);
const report = [];

for (const file of files) {
  const rel = path.normalize(path.relative(folder, file));
  const m = manifest.get(rel) ?? manifest.get(path.basename(file)) ?? {};
  const source = m.source || opt("source");
  const license = m.license || opt("license");
  const row = { file: rel, sha256: "", id: "", status: "", title: m.title ?? "", court: m.court ?? "", year: m.year ?? "", source: source ?? "", license: license ?? "", note: "" };
  report.push(row);
  if (!source || !license) { row.status = "skipped"; row.note = "missing provenance (source and license required)"; log(`skip  ${rel}: ${row.note}`); continue; }
  const buf = fs.readFileSync(file);
  row.sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  const fd = new FormData();
  fd.append("file", new Blob([buf], { type: MIME[path.extname(file).toLowerCase()] }), path.basename(file));
  fd.append("repo", "public");
  fd.append("source", source);
  fd.append("license", license);
  if (m.title) fd.append("title", m.title);
  if (m.court) fd.append("court", m.court);
  if (m.year) fd.append("year", String(m.year));
  if (m.source_url) fd.append("sourceUrl", m.source_url);
  try {
    row.id = (await call("/documents", { form: fd })).document.id;
    log(`upload ${rel} → ${row.id}`);
  } catch (e) {
    if (e.status === 409 && e.body?.duplicateOf) {
      row.id = e.body.duplicateOf.id; row.status = "duplicate";
      if (e.body.duplicateOf.status === "failed") {  // resume: retry a previously failed import
        await call(`/documents/${row.id}/reprocess`, { json: {} });
        row.status = ""; row.note = "re-queued after earlier failure";
        log(`retry ${rel} (previous attempt failed; re-queued)`);
      } else log(`dup   ${rel} (already ${e.body.duplicateOf.status})`);
    }
    else { row.status = "failed"; row.note = e.message; log(`FAIL  ${rel}: ${e.message}`); continue; }
  }
  // wait for processing
  const deadline = Date.now() + timeoutS * 1000;
  for (;;) {
    const st = await call(`/documents/${row.id}/status`);
    if (st.status === "processed") { row.status = row.status || "processed"; break; }
    if (st.status === "failed") { row.status = "failed"; row.note = st.processingError ?? "processing failed"; break; }
    if (Date.now() > deadline) { row.status = "timeout"; row.note = `still ${st.status} after ${timeoutS}s`; break; }
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (row.status !== "failed" && row.status !== "timeout") {
    const d = (await call(`/documents/${row.id}`)).document;
    row.docType = d.docType; row.pages = d.pageCount; row.ocrPages = d.ocrPages; row.approval = d.approval;
    const s = d.suggestedMeta ?? {};
    if (flag("use-suggestions")) {
      row.title ||= s.title?.value ?? ""; row.court ||= s.court?.value ?? ""; row.year ||= s.year?.value ?? "";
    }
    row.suggested = [s.court?.value, s.year?.value, s.title?.value].filter(Boolean).join(" | ");
  }
  log(`      ${rel}: ${row.status}${row.note ? ` (${row.note})` : ""}${row.docType ? ` · ${row.docType} · ${row.pages} pp` : ""}`);
}

if (flag("approve")) {
  const items = report.filter((r) => ["processed", "duplicate"].includes(r.status) && r.approval !== "approved")
    .map((r) => ({ id: r.id, decision: "approved", title: r.title || undefined, court: r.court || undefined, year: r.year ? Number(r.year) : undefined }));
  if (items.length) {
    const res = await call("/admin/documents/approval-batch", { json: { items } });
    for (const x of res.results) { const r = report.find((y) => y.id === x.id); if (r) r.approval = x.ok ? x.approval : `error: ${x.error}`; }
    log(`approved ${res.approved}, failed ${res.failed}`);
  }
} else {
  log("not approving (pass --approve); documents wait in Admin → Approvals");
}

const cols = ["file", "status", "id", "docType", "pages", "ocrPages", "approval", "title", "court", "year", "suggested", "source", "license", "sha256", "note"];
const esc = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const out = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "data", "logs", `import-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, [cols.join(","), ...report.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n"));
const by = report.reduce((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {});
log(`done: ${JSON.stringify(by)} · report → ${path.normalize(out)}`);
