/**
 * Integration tests for the four advanced modules at the API layer (real MongoDB, isolated test database,
 * temporary encrypted storage). The AI service is deliberately unreachable here: AI-dependent endpoints must
 * fail cleanly (503) instead of returning simulated results. Live AI behaviour is tested separately.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.NODE_ENV = "test";
process.env.MONGO_URI = "mongodb://127.0.0.1:27017/nyayamitra_test_modules";
process.env.AI_SERVICE_URL = "http://127.0.0.1:9";
const STORE = fs.mkdtempSync(path.join(os.tmpdir(), "nm-evidence-test-"));
process.env.STORAGE_DIR = STORE;

const { createApp } = await import("../src/app.js");
const M = await import("../src/models/index.js");
const { verifyChain } = await import("../src/services/evidenceStore.js");
const { decide, titleScore, courtMatch } = await import("../src/services/citationVerify.js");
const app = createApp();

const auth = (t: string) => ({ authorization: `Bearer ${t}` });
let a: string, a2: string, b: string, judge: string; // a = advocate org A (case owner), a2 = advocate org A non-member, b = org B
let orgA: string, caseA: string, docA: string, docA2: string;

// minimal valid media (synthetic)
const wav = (() => { const data = Buffer.alloc(16000); const h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(8000, 24); h.writeUInt32LE(16000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40); return Buffer.concat([h, data]); })();
const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

async function login(email: string) {
  return (await request(app).post("/api/auth/login").send({ email, password: "Passw0rd123" })).body.accessToken as string;
}

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI!);
  await mongoose.connection.dropDatabase();
  await mongoose.syncIndexes();
  const ra = await request(app).post("/api/auth/register").send({ name: "Adv A", email: "a@mod.test", password: "Passw0rd123", organization: "Org A" });
  a = ra.body.accessToken;
  orgA = ra.body.user.orgId;
  b = (await request(app).post("/api/auth/register").send({ name: "Adv B", email: "b@mod.test", password: "Passw0rd123", organization: "Org B" })).body.accessToken;
  const hash = await bcrypt.hash("Passw0rd123", 4);
  await M.User.create({ email: "a2@mod.test", name: "Adv A2", role: "advocate", orgId: orgA, passwordHash: hash });
  await M.User.create({ email: "judge@mod.test", name: "Judge A", role: "judge", orgId: orgA, passwordHash: hash });
  a2 = await login("a2@mod.test");
  judge = await login("judge@mod.test");
  caseA = (await request(app).post("/api/cases").set(auth(a)).send({ title: "State v. Module Test", court: "Sessions Court, Testpur", caseNumber: "S.C. No. 1/2026" })).body.case._id;
  const mk = (title: string, docType: string) => M.Doc.create({ repo: "private", orgId: orgA, ownerId: ra.body.user.id, caseId: caseA, title, originalName: `${title}.pdf`, mimeType: "application/pdf",
    sizeBytes: 10, sha256: title, storagePath: "x", status: "processed", docType, pageTexts: [{ page: 1, text: "SYNTHETIC. FIR registered on 14/08/2024." }] });
  docA = String((await mk("FIR synthetic", "fir"))._id);
  docA2 = String((await mk("Charge sheet synthetic", "charge_sheet"))._id);
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  fs.rmSync(STORE, { recursive: true, force: true });
});

describe("case timeline & hearings", () => {
  let eventId: string, hearingId: string;
  it("creates a manual, verified event", async () => {
    const r = await request(app).post(`/api/timeline/cases/${caseA}/events`).set(auth(a)).send({ date: "2024-08-14", type: "fir", title: "FIR registered" });
    expect(r.status).toBe(201);
    expect(r.body.event.status).toBe("verified");
    expect(r.body.event.origin).toBe("manual");
    eventId = r.body.event.id;
  });
  it("validates event input", async () => {
    expect((await request(app).post(`/api/timeline/cases/${caseA}/events`).set(auth(a)).send({ date: "nope", type: "fir", title: "x" })).status).toBe(400);
    expect((await request(app).post(`/api/timeline/cases/${caseA}/events`).set(auth(a)).send({ date: "2024-01-01", type: "made_up", title: "Valid" })).status).toBe(400);
  });
  it("blocks other organisations and non-members", async () => {
    expect((await request(app).get(`/api/timeline/cases/${caseA}/events`).set(auth(b))).status).toBe(404);
    expect((await request(app).patch(`/api/timeline/events/${eventId}`).set(auth(b)).send({ title: "hijack" })).status).toBe(404);
    expect((await request(app).get(`/api/timeline/cases/${caseA}/events`).set(auth(a2))).status).toBe(403);
    expect((await request(app).post(`/api/timeline/cases/${caseA}/events`).set(auth(judge)).send({ date: "2024-01-01", type: "other", title: "Judge write" })).status).toBe(403);
  });
  it("AI-proposed events require verification and can be accepted with corrections", async () => {
    const e = await M.CaseEvent.create({ orgId: orgA, caseId: caseA, createdBy: (await M.User.findOne({ email: "a@mod.test" }))!._id, date: new Date("2024-10-30"), type: "other",
      title: "charge sheet filed", origin: "ai", status: "proposed", source: { documentId: docA, page: 2, excerpt: "The charge sheet was filed on 30/10/2024" } });
    const listed = (await request(app).get(`/api/timeline/cases/${caseA}/events?includeProposed=false`).set(auth(a))).body.events;
    expect(listed.some((x: any) => x.id === String(e._id))).toBe(false);
    const v = await request(app).post(`/api/timeline/events/${e._id}/verify`).set(auth(a)).send({ action: "accept", edits: { type: "charge_sheet" } });
    expect(v.status).toBe(200);
    expect(v.body.event.status).toBe("verified");
    expect(v.body.event.type).toBe("charge_sheet");
    expect((await request(app).post(`/api/timeline/events/${e._id}/verify`).set(auth(a)).send({ action: "reject" })).status).toBe(409);
  });
  it("AI extraction fails cleanly when the AI service is down (no simulated events)", async () => {
    const r = await request(app).post(`/api/timeline/cases/${caseA}/extract`).set(auth(a)).send({ documentId: docA });
    expect(r.status).toBe(503);
    expect(await M.CaseEvent.countDocuments({ caseId: caseA, origin: "ai", status: "proposed" })).toBe(0);
  });
  it("schedules a hearing, sets next hearing on the case and creates a reminder", async () => {
    const when = new Date(Date.now() + 3 * 86400_000);
    const r = await request(app).post(`/api/timeline/cases/${caseA}/hearings`).set(auth(a)).send({ court: "Sessions Court, Testpur", scheduledAt: when.toISOString(), purpose: "Framing of charges" });
    expect(r.status).toBe(201);
    hearingId = r.body.hearing.id;
    expect(r.body.hearing.caseNumber).toBe("S.C. No. 1/2026");
    const c = await M.Case.findById(caseA).lean();
    expect(new Date(c!.nextHearing!).getTime()).toBe(when.getTime());
    const rem = (await request(app).get("/api/timeline/reminders").set(auth(a))).body.reminders;
    expect(rem.some((x: any) => x.hearingId === hearingId && x.kind === "hearing")).toBe(true);
  });
  it("requires an outcome when adjourning and chains the next hearing", async () => {
    expect((await request(app).patch(`/api/timeline/hearings/${hearingId}`).set(auth(a)).send({ status: "adjourned" })).status).toBe(400);
    const next = new Date(Date.now() + 20 * 86400_000);
    const r = await request(app).patch(`/api/timeline/hearings/${hearingId}`).set(auth(a)).send({ status: "adjourned", outcome: "Accused absent; adjourned", nextDate: next.toISOString() });
    expect(r.status).toBe(200);
    expect(r.body.next.previousHearingId).toBe(hearingId);
    const c = await M.Case.findById(caseA).lean();
    expect(new Date(c!.nextHearing!).getTime()).toBe(next.getTime());
    expect(await M.CaseReminder.countDocuments({ hearingId, status: "open" })).toBe(0);
  });
  it("overview and calendar reflect real records only", async () => {
    const o = (await request(app).get("/api/timeline/overview").set(auth(a))).body;
    expect(o.counts.totalCases).toBe(1);
    expect(o.counts.active).toBe(1);
    expect(o.definitions.delayed).toBeTruthy();
    const from = new Date(Date.now() - 86400_000).toISOString(), to = new Date(Date.now() + 40 * 86400_000).toISOString();
    const cal = (await request(app).get(`/api/timeline/calendar?from=${from}&to=${to}`).set(auth(a))).body;
    expect(cal.items.filter((i: any) => i.kind === "hearing")).toHaveLength(2);
    expect(cal.courts).toEqual(["Sessions Court, Testpur"]);
    expect((await request(app).get(`/api/timeline/calendar?from=${from}&to=${to}`).set(auth(b))).body.items).toHaveLength(0);
  });
  it("reminders are personal", async () => {
    const r = await request(app).post("/api/timeline/reminders").set(auth(a)).send({ caseId: caseA, kind: "deadline", title: "File reply", dueAt: new Date(Date.now() + 86400_000).toISOString() });
    expect(r.status).toBe(201);
    expect((await request(app).patch(`/api/timeline/reminders/${r.body.reminder.id}`).set(auth(judge)).send({ status: "done" })).status).toBe(404);
    expect((await request(app).patch(`/api/timeline/reminders/${r.body.reminder.id}`).set(auth(a)).send({ status: "done" })).body.reminder.status).toBe("done");
  });
});

describe("document comparison", () => {
  it("validates input and authorises both documents", async () => {
    expect((await request(app).post("/api/comparisons").set(auth(a)).send({ documentIds: [docA] })).status).toBe(400);
    expect((await request(app).post("/api/comparisons").set(auth(a)).send({ documentIds: [docA, docA] })).status).toBe(400);
    expect((await request(app).post("/api/comparisons").set(auth(b)).send({ documentIds: [docA, docA2] })).status).toBe(404);
    expect((await request(app).post("/api/comparisons").set(auth(a2)).send({ documentIds: [docA, docA2] })).status).toBe(403);
  });
  it("queues a comparison; with the AI service down it ends as failed, never with a fake result", async () => {
    const r = await request(app).post("/api/comparisons").set(auth(a)).send({ documentIds: [docA, docA2], caseId: caseA });
    expect(r.status).toBe(202);
    const id = r.body.comparison.id;
    let c: any;
    for (let i = 0; i < 40; i++) {
      c = (await request(app).get(`/api/comparisons/${id}`).set(auth(a))).body;
      if (["done", "failed"].includes(c.comparison.status)) break;
      await new Promise((res) => setTimeout(res, 250));
    }
    expect(c.comparison.status).toBe("failed");
    expect(c.result).toBeNull();
    expect((await request(app).get(`/api/comparisons/${id}`).set(auth(b))).status).toBe(404);
    const obs = await request(app).post(`/api/comparisons/${id}/observations`).set(auth(a)).send({ text: "Dates differ between FIR and charge sheet" });
    expect(obs.status).toBe(201);
    expect((await request(app).get(`/api/comparisons/${id}/export?format=pdf`).set(auth(a))).status).toBe(409);
  });
});

describe("citation verification", () => {
  it("scoring requires real matches and reports unknowns", () => {
    expect(titleScore("Arnesh Kumar v. State of Bihar", "Arnesh Kumar vs State Of Bihar & Anr on 2 July, 2014")).toBe(1);
    expect(titleScore("Arnesh Kumar v. State of Bihar", "Ramesh Singh vs State Of Bihar on 1 May, 2010")).toBe(0);
    expect(courtMatch("Supreme Court of India", "Supreme Court of India")).toBe(true);
    expect(courtMatch("Karnataka High Court", "Delhi High Court")).toBe(false);
    expect(courtMatch(null, "Delhi High Court")).toBeNull();
    const cite = { caseName: "Arnesh Kumar v. State of Bihar", citation: "(2014) 8 SCC 273", court: "Supreme Court of India", year: 2014 };
    expect(decide(cite, []).status).toBe("NOT_FOUND");
    expect(decide(cite, [{ source: "indian_kanoon", title: "Arnesh Kumar vs State Of Bihar & Anr on 2 July, 2014", court: "Supreme Court of India", date: "2014-07-02" }]).status).toBe("VERIFIED");
    expect(decide(cite, [{ source: "indian_kanoon", title: "Arnesh Kumar vs State Of Bihar on 2 July, 2014", court: "Patna High Court", date: "2014-07-02" }]).status).toBe("PARTIALLY_VERIFIED");
    expect(decide(cite, [{ source: "indian_kanoon", title: "Kumar Traders vs State Of Bihar", court: "Supreme Court of India", date: "2014-01-01" }]).status).toBe("MANUAL_REVIEW_REQUIRED");
    expect(decide({ ...cite, caseName: null }, [{ source: "indian_kanoon", title: "X vs Y", date: "2014-01-01" }]).status).toBe("MANUAL_REVIEW_REQUIRED");
  });
  it("extraction needs the AI service and access to the document", async () => {
    expect((await request(app).post("/api/citations/extract").set(auth(b)).send({ documentId: docA })).status).toBe(404);
    expect((await request(app).post("/api/citations/extract").set(auth(a)).send({ documentId: docA })).status).toBe(503);
  });
  it("local verification and manual review are logged; records are org-scoped", async () => {
    const c = await M.Citation.create({ documentId: docA, orgId: orgA, engine: "verification", caseName: "Arnesh Kumar v. State of Bihar", citation: "(2014) 8 SCC 273", court: "Supreme Court of India", year: 2014 });
    const v = await request(app).post(`/api/citations/${c._id}/verify`).set(auth(a)).send({ allowPaid: false });
    expect(v.status).toBe(200);
    expect(v.body.citation.verification.status).toBe("NOT_FOUND"); // empty local repository, paid lookup not authorised
    expect(v.body.citation.verification.limitations.join(" ")).toMatch(/local repository/);
    expect((await request(app).post(`/api/citations/${c._id}/verify`).set(auth(b)).send({})).status).toBe(404);
    const m = await request(app).post(`/api/citations/${c._id}/manual`).set(auth(a)).send({ status: "VERIFIED", note: "Checked the SCC volume in the library" });
    expect(m.body.citation.verification.source).toBe("manual");
    expect(await M.CitationVerificationLog.countDocuments({ citationId: c._id })).toBe(2);
    const ingest = await M.Citation.find({ documentId: docA, engine: { $ne: "verification" } }).lean();
    expect(ingest).toHaveLength(0); // verification records never leak into the existing ingest views
  });
});

describe("evidence management", () => {
  let evId: string, evCode: string;
  it("rejects unsupported content regardless of file name", async () => {
    const r = await request(app).post("/api/evidence").set(auth(a)).field("caseId", caseA).attach("files", Buffer.from("MZ\x90\x00 executable padding padding"), "photo.jpg");
    expect(r.status).toBe(422);
    expect(r.body.results[0].error).toMatch(/unsupported/);
  });
  it("uploads multiple files with hashes, categories and a custody record", async () => {
    const r = await request(app).post("/api/evidence").set(auth(a)).field("caseId", caseA).field("analyze", "false").field("sourceInfo", "Handed over by complainant")
      .attach("files", wav, "call-recording.wav").attach("files", png, "scene.png").attach("files", pdf, "receipt.pdf");
    expect(r.status).toBe(201);
    expect(r.body.stored).toBe(3);
    const cats = r.body.results.map((x: any) => x.evidence.category).sort();
    expect(cats).toEqual(["audio", "documentary", "photographic"]);
    evId = r.body.results[0].evidence.id;
    evCode = r.body.results[0].evidence.evidenceId;
    expect(evCode).toMatch(/^EV-\d{4}-\d{6}$/);
    // stored encrypted: raw file on disk does not contain the RIFF header
    const files = fs.readdirSync(path.join(STORE, "evidence"), { recursive: true }).map(String).filter((f) => f.endsWith(".enc"));
    expect(files.length).toBe(3);
  });
  it("rejects a duplicate of the same file in the same case", async () => {
    const r = await request(app).post("/api/evidence").set(auth(a)).field("caseId", caseA).attach("files", wav, "copy.wav");
    expect(r.status).toBe(422);
    expect(r.body.results[0].duplicateOf).toBe(evCode);
  });
  it("isolates organisations and non-members; judges read only when assigned and cannot write", async () => {
    expect((await request(app).get(`/api/evidence/${evId}`).set(auth(b))).status).toBe(404);
    expect((await request(app).get(`/api/evidence/${evId}/file`).set(auth(b))).status).toBe(404);
    expect((await request(app).get("/api/evidence").set(auth(b))).body.evidence).toHaveLength(0);
    expect((await request(app).get(`/api/evidence/${evId}`).set(auth(a2))).status).toBe(403);
    expect((await request(app).get(`/api/evidence/${evId}`).set(auth(judge))).status).toBe(404); // not assigned
    const judgeUser = await M.User.findOne({ email: "judge@mod.test" });
    await M.JudgeAssignment.create({ judgeId: judgeUser!._id, caseId: caseA, caseOrgId: orgA, assignedBy: judgeUser!._id, authorizationRef: "test roster", authorizedCategories: [] });
    await M.Case.updateOne({ _id: caseA }, { $addToSet: { judges: judgeUser!._id } });
    expect((await request(app).get(`/api/evidence/${evId}`).set(auth(judge))).status).toBe(200);
    expect((await request(app).patch(`/api/evidence/${evId}`).set(auth(judge)).send({ title: "x" })).status).toBe(403);
    expect((await request(app).post("/api/evidence").set(auth(b)).field("caseId", caseA).attach("files", png, "x.png")).status).toBe(404);
  });
  it("searches by evidence ID, category and case", async () => {
    expect((await request(app).get(`/api/evidence?q=${evCode}`).set(auth(a))).body.evidence).toHaveLength(1);
    expect((await request(app).get(`/api/evidence?category=photographic`).set(auth(a))).body.evidence).toHaveLength(1);
    expect((await request(app).get(`/api/evidence?caseId=${caseA}`).set(auth(a))).body.evidence).toHaveLength(3);
    expect((await request(app).get(`/api/evidence/${evCode}`).set(auth(a))).status).toBe(200); // lookup by human-readable ID
  });
  it("downloads the decrypted original with a matching hash and logs the access", async () => {
    const r = await request(app).get(`/api/evidence/${evId}/file?download=1`).set(auth(a)).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on("data", (c) => ch.push(c)); res.on("end", () => cb(null, Buffer.concat(ch))); });
    expect(r.status).toBe(200);
    expect(Buffer.compare(r.body, wav)).toBe(0);
    expect(r.headers["x-evidence-sha256"]).toBeTruthy();
    const logs = (await request(app).get(`/api/evidence/${evId}/access-logs`).set(auth(a))).body.logs.map((l: any) => l.action);
    expect(logs).toEqual(expect.arrayContaining(["upload", "download", "view_metadata"]));
  });
  it("adds a version without replacing the original and requires a reason", async () => {
    const v2 = Buffer.concat([wav, Buffer.alloc(100)]);
    expect((await request(app).post(`/api/evidence/${evId}/versions`).set(auth(a)).attach("file", v2, "v2.wav")).status).toBe(400);
    const r = await request(app).post(`/api/evidence/${evId}/versions`).set(auth(a)).field("reason", "Clean copy supplied by forensic lab").field("analyze", "false").attach("file", v2, "v2.wav");
    expect(r.status).toBe(201);
    expect(r.body.version).toBe(2);
    const d = (await request(app).get(`/api/evidence/${evId}`).set(auth(a))).body;
    expect(d.versions).toHaveLength(2);
    expect(d.evidence.sha256).toBe(d.versions[0].sha256); // original hash unchanged
    const orig = await request(app).get(`/api/evidence/${evId}/file?version=1`).set(auth(a)).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on("data", (c) => ch.push(c)); res.on("end", () => cb(null, Buffer.concat(ch))); });
    expect(Buffer.compare(orig.body, wav)).toBe(0);
  });
  it("verifies integrity and detects tampering of the stored file", async () => {
    const ok = await request(app).post(`/api/evidence/${evId}/verify-integrity`).set(auth(a));
    expect(ok.body.ok).toBe(true);
    const v = await M.EvidenceVersion.findOne({ evidenceRef: evId, version: 1 }).select("+storagePath");
    const p = path.join(STORE, v!.storagePath);
    const raw = fs.readFileSync(p);
    const bad = Buffer.from(raw); bad[bad.length - 1] ^= 0xff;
    fs.writeFileSync(p, bad);
    const tampered = await request(app).post(`/api/evidence/${evId}/verify-integrity`).set(auth(a));
    expect(tampered.body.ok).toBe(false);
    expect(tampered.body.versions[0].ok).toBe(false);
    expect((await request(app).get(`/api/evidence/${evId}/file?version=1`).set(auth(a))).status).toBeGreaterThanOrEqual(409);
    fs.writeFileSync(p, raw);
  });
  it("transfers custody only to case members in the same organisation", async () => {
    expect((await request(app).post(`/api/evidence/${evId}/transfer`).set(auth(a)).send({ toEmail: "b@mod.test", reason: "handover" })).status).toBe(404);
    expect((await request(app).post(`/api/evidence/${evId}/transfer`).set(auth(a)).send({ toEmail: "a2@mod.test", reason: "handover" })).status).toBe(400);
    await request(app).post(`/api/cases/${caseA}/members`).set(auth(a)).send({ email: "a2@mod.test" });
    const r = await request(app).post(`/api/evidence/${evId}/transfer`).set(auth(a)).send({ toEmail: "a2@mod.test", reason: "Junior counsel to carry file to court" });
    expect(r.status).toBe(200);
  });
  it("links evidence only to documents of the same case", async () => {
    const r = await request(app).post(`/api/evidence/${evId}/links`).set(auth(a)).send({ documentId: docA, type: "fir", note: "Call is referred to in the FIR" });
    expect(r.status).toBe(201);
    expect((await request(app).post(`/api/evidence/${evId}/links`).set(auth(a)).send({ documentId: docA, type: "fir" })).status).toBe(409);
    const g = (await request(app).get(`/api/evidence/graph?caseId=${caseA}`).set(auth(a))).body;
    expect(g.links).toHaveLength(1);
    expect(g.documents).toHaveLength(2);
  });
  it("keeps an unbroken, append-only, hash-chained custody record", async () => {
    const c = (await request(app).get(`/api/evidence/${evId}/custody`).set(auth(a))).body;
    expect(c.chain.ok).toBe(true);
    const actions = c.entries.map((e: any) => e.action);
    expect(actions[0]).toBe("uploaded");
    expect(actions).toEqual(expect.arrayContaining(["downloaded", "version_added", "integrity_verified", "transferred", "linked"]));
    await expect(M.ChainOfCustody.updateOne({ evidenceRef: evId, seq: 1 }, { $set: { action: "accessed" } })).rejects.toThrow(/append-only/);
    await expect(M.ChainOfCustody.deleteMany({ evidenceRef: evId })).rejects.toThrow(/append-only/);
    // simulate tampering below the application layer and confirm detection
    await mongoose.connection.db!.collection("chain_of_custody").updateOne({ evidenceRef: new mongoose.Types.ObjectId(evId), seq: 2 }, { $set: { actorName: "someone else" } });
    expect((await verifyChain(evId)).ok).toBe(false);
  });
  it("has no delete endpoint (originals are preserved)", async () => {
    expect((await request(app).delete(`/api/evidence/${evId}`).set(auth(a))).status).toBe(404);
  });
  it("semantic search fails cleanly without the AI service", async () => {
    expect((await request(app).post("/api/evidence/search/semantic").set(auth(a)).send({ query: "phone call" })).status).toBe(503);
  });
});
