/**
 * Judge Workspace + restricted-document workflow: authorisation tests (real MongoDB, isolated database).
 * The AI service is unreachable here: AI endpoints must fail cleanly and store nothing.
 */
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.NODE_ENV = "test";
process.env.MONGO_URI = "mongodb://127.0.0.1:27017/nyayamitra_test_judge";
process.env.AI_SERVICE_URL = "http://127.0.0.1:9";

const { createApp } = await import("../src/app.js");
const M = await import("../src/models/index.js");
const { permittedCaseDocs } = await import("../src/services/access.js");
const app = createApp();
const auth = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (email: string) => (await request(app).post("/api/auth/login").send({ email, password: "Passw0rd123" })).body.accessToken as string;

let adv: string, adv2: string, admin: string, j1: string, j2: string, other: string;
let caseA: string, caseB: string, firDoc: string, orderDoc: string, docB: string, j1Id: string, j2Id: string, adv2Id: string;

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI!);
  await mongoose.connection.dropDatabase();
  await mongoose.syncIndexes();
  const hash = await bcrypt.hash("Passw0rd123", 4);
  const chambers = await M.Organization.create({ name: "Chambers", kind: "law_firm" });
  const court = await M.Organization.create({ name: "Sessions Court", kind: "court" });
  const platform = await M.Organization.create({ name: "Platform", kind: "institution" });
  const elsewhere = await M.Organization.create({ name: "Other firm", kind: "law_firm" });
  const mk = (email: string, role: string, orgId: unknown) => M.User.create({ email, name: email.split("@")[0], role, orgId, passwordHash: hash, status: "active" });
  const a = await mk("adv@j.test", "advocate", chambers._id);
  adv2Id = String((await mk("adv2@j.test", "advocate", chambers._id))._id);
  await mk("admin@j.test", "admin", platform._id);
  j1Id = String((await mk("j1@j.test", "judge", court._id))._id);
  j2Id = String((await mk("j2@j.test", "judge", court._id))._id);
  await mk("other@j.test", "advocate", elsewhere._id);
  [adv, adv2, admin, j1, j2, other] = await Promise.all(["adv", "adv2", "admin", "j1", "j2", "other"].map((n) => login(`${n}@j.test`)));
  caseA = (await request(app).post("/api/cases").set(auth(adv)).send({ title: "State v. Assigned", caseNumber: "S.C. No. 5/2025", court: "Sessions Court", firNumber: "112/2024", caseType: "criminal" })).body.case._id;
  caseB = (await request(app).post("/api/cases").set(auth(adv)).send({ title: "State v. Unassigned", caseType: "criminal" })).body.case._id;
  const doc = (title: string, caseId: string, extra: Record<string, unknown> = {}) => M.Doc.create({ repo: "private", orgId: chambers._id, ownerId: a._id, caseId, title,
    originalName: `${title}.pdf`, mimeType: "application/pdf", sizeBytes: 10, sha256: title, storagePath: "x", status: "processed", pageTexts: [{ page: 1, text: `SYNTHETIC ${title} text on page one.` }], ...extra });
  firDoc = String((await doc("FIR", caseA, { docType: "fir", restrictedCategory: "fir" }))._id);
  orderDoc = String((await doc("Order", caseA, { docType: "order" }))._id);
  docB = String((await doc("Other case doc", caseB))._id);
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe("role separation", () => {
  it("advocates and administrators cannot use judge endpoints", async () => {
    for (const t of [adv, admin]) {
      expect((await request(app).get("/api/judge/dashboard").set(auth(t))).status).toBe(403);
      expect((await request(app).get("/api/judge/notes").set(auth(t))).status).toBe(403);
      expect((await request(app).get("/api/judge/cases").set(auth(t))).status).toBe(403);
    }
  });
  it("only administrators manage judge assignments", async () => {
    expect((await request(app).get("/api/admin/judges").set(auth(j1))).status).toBe(403);
    expect((await request(app).get("/api/admin/judges").set(auth(adv))).status).toBe(403);
    expect((await request(app).get("/api/admin/judges").set(auth(admin))).body.judges).toHaveLength(2);
  });
});

describe("assignment-based access", () => {
  let assignJ1: string;
  it("a judge with no assignment sees no cases", async () => {
    expect((await request(app).get("/api/judge/cases").set(auth(j1))).body.cases).toHaveLength(0);
    expect((await request(app).get(`/api/judge/cases/${caseA}`).set(auth(j1))).status).toBe(404);
    expect((await request(app).get(`/api/documents/${orderDoc}`).set(auth(j1))).status).toBe(404);
  });
  it("an assignment grants that case only (across tenants)", async () => {
    const r = await request(app).post("/api/admin/judges/assignments").set(auth(admin)).send({ judgeId: j1Id, caseId: caseA, authorizationRef: "Roster order 12/2026" });
    expect(r.status).toBe(201);
    assignJ1 = r.body.assignment.id;
    const list = (await request(app).get("/api/judge/cases").set(auth(j1))).body.cases;
    expect(list.map((c: any) => c.id)).toEqual([caseA]);
    expect((await request(app).get(`/api/judge/cases/${caseA}`).set(auth(j1))).status).toBe(200);
    expect((await request(app).get(`/api/judge/cases/${caseB}`).set(auth(j1))).status).toBe(404);
    expect((await request(app).get(`/api/documents/${docB}`).set(auth(j1))).status).toBe(404);
    expect((await request(app).get(`/api/documents/${firDoc}`).set(auth(j1))).status).toBe(200); // all categories authorised by default
    expect((await request(app).get("/api/judge/cases").set(auth(j2))).body.cases).toHaveLength(0);
    expect((await request(app).post("/api/admin/judges/assignments").set(auth(admin)).send({ judgeId: j1Id, caseId: caseA, authorizationRef: "dup" })).status).toBe(409);
  });
  it("restricted categories follow the assignment's authorisation", async () => {
    await request(app).post("/api/admin/judges/assignments").set(auth(admin)).send({ judgeId: j2Id, caseId: caseA, authorizationRef: "Roster", authorizedCategories: ["charge_sheet"] });
    expect((await request(app).get(`/api/documents/${firDoc}`).set(auth(j2))).status).toBe(403);
    expect((await request(app).get(`/api/documents/${orderDoc}`).set(auth(j2))).status).toBe(200);
    const docs = (await request(app).get(`/api/judge/cases/${caseA}`).set(auth(j2))).body.documents;
    expect(docs.find((d: any) => d.id === firDoc).locked).toBe(true);
    const denied = await M.RestrictedAuditLog.countDocuments({ userId: j2Id, action: "access.denied" });
    expect(denied).toBeGreaterThan(0);
  });
  it("AI scope contains only authorised, processed documents of that one case", async () => {
    const c = await M.Case.findById(caseA);
    const j2user = { id: j2Id, orgId: "", role: "judge" as const, name: "j2", email: "j2@j.test" };
    const { usable, excluded } = await permittedCaseDocs(j2user, c!);
    expect(usable.map((d: any) => String(d._id))).toEqual([orderDoc]);
    expect(excluded.map((d: any) => d.id)).toEqual([firDoc]);
  });
  it("AI endpoints fail cleanly without the AI service and store nothing", async () => {
    expect((await request(app).post(`/api/judge/cases/${caseA}/intelligence`).set(auth(j1))).status).toBe(503);
    expect((await request(app).post(`/api/judge/cases/${caseA}/ask`).set(auth(j1)).send({ question: "What is alleged?" })).status).toBe(503);
    expect(await M.JudicialAnalysis.countDocuments({})).toBe(0);
    expect((await request(app).get(`/api/judge/cases/${caseA}/intelligence`).set(auth(j1))).body.analysis).toBeNull();
  });
  it("revocation takes effect immediately; expiry too", async () => {
    expect((await request(app).post(`/api/admin/judges/assignments/${assignJ1}/revoke`).set(auth(admin)).send({ reason: "transfer of roster" })).status).toBe(200);
    expect((await request(app).get(`/api/judge/cases/${caseA}`).set(auth(j1))).status).toBe(404);
    expect((await request(app).get(`/api/documents/${orderDoc}`).set(auth(j1))).status).toBe(404);
    // j2's assignment expires
    await M.JudgeAssignment.updateOne({ judgeId: j2Id, caseId: caseA, status: "active" }, { $set: { validUntil: new Date(Date.now() - 1000) } });
    expect((await request(app).get(`/api/judge/cases/${caseA}`).set(auth(j2))).status).toBe(404);
    expect((await M.Case.findById(caseA).lean())!.judges).toHaveLength(0);
  });
});

describe("private judicial notes, annotations and drafts", () => {
  let noteId: string, draftId: string;
  beforeAll(async () => {
    await request(app).post("/api/admin/judges/assignments").set(auth(admin)).send({ judgeId: j1Id, caseId: caseA, authorizationRef: "Roster 2" });
    await request(app).post("/api/admin/judges/assignments").set(auth(admin)).send({ judgeId: j2Id, caseId: caseA, authorizationRef: "Roster 2" });
  });
  it("notes are visible only to their author", async () => {
    const r = await request(app).post("/api/judge/notes").set(auth(j1)).send({ caseId: caseA, title: "Private observation", body: "Check delay in FIR registration", tags: ["delay"] });
    expect(r.status).toBe(201);
    noteId = r.body.note.id;
    expect((await request(app).get("/api/judge/notes").set(auth(j1))).body.notes).toHaveLength(1);
    expect((await request(app).get("/api/judge/notes?q=delay").set(auth(j1))).body.notes).toHaveLength(1);
    expect((await request(app).get("/api/judge/notes").set(auth(j2))).body.notes).toHaveLength(0);
    expect((await request(app).patch(`/api/judge/notes/${noteId}`).set(auth(j2)).send({ title: "x" })).status).toBe(404);
    expect((await request(app).delete(`/api/judge/notes/${noteId}`).set(auth(j2))).status).toBe(404);
    expect((await request(app).get("/api/judge/notes").set(auth(admin))).status).toBe(403);
    expect((await request(app).post("/api/judge/notes").set(auth(j1)).send({ caseId: caseB, title: "Not mine" })).status).toBe(404);
  });
  it("annotations are private and limited to authorised documents", async () => {
    const r = await request(app).post("/api/judge/annotations").set(auth(j1)).send({ documentId: orderDoc, kind: "highlight", page: 1, quote: "text on page one", note: "key line" });
    expect(r.status).toBe(201);
    expect((await request(app).get(`/api/judge/annotations?documentId=${orderDoc}`).set(auth(j2))).body.annotations).toHaveLength(0);
    expect((await request(app).post("/api/judge/annotations").set(auth(j1)).send({ documentId: docB, kind: "bookmark", page: 1 })).status).toBe(404);
  });
  it("drafts are versioned, private, and never become signed or issued", async () => {
    const d = await request(app).post("/api/judge/drafts").set(auth(j1)).send({ caseId: caseA, kind: "order", title: "Order on bail application" });
    expect(d.status).toBe(201);
    draftId = d.body.draft.id;
    expect(d.body.draft.status).toBe("draft");
    const s = await request(app).put(`/api/judge/drafts/${draftId}`).set(auth(j1)).send({ sections: { background: "The applicant seeks bail.", issues: "Whether ..." }, note: "first pass" });
    expect(s.body.version).toBe(2);
    const v1 = (await request(app).get(`/api/judge/drafts/${draftId}/versions/1`).set(auth(j1))).body.version;
    expect(v1.sections.case_details).toContain("State v. Assigned");
    expect((await request(app).post(`/api/judge/drafts/${draftId}/status`).set(auth(j1)).send({ status: "signed" })).status).toBe(400);
    expect((await request(app).post(`/api/judge/drafts/${draftId}/status`).set(auth(j1)).send({ status: "reviewed_by_judge" })).body.draft.status).toBe("reviewed_by_judge");
    await request(app).put(`/api/judge/drafts/${draftId}`).set(auth(j1)).send({ sections: { background: "edited" } });
    expect((await request(app).get(`/api/judge/drafts/${draftId}`).set(auth(j1))).body.draft.status).toBe("draft"); // edit after review resets
    expect((await request(app).get(`/api/judge/drafts/${draftId}`).set(auth(j2))).status).toBe(404);
    expect((await request(app).post(`/api/judge/drafts/${draftId}/assist`).set(auth(j1)).send({ section: "background" })).status).toBe(503);
  });
});

describe("restricted document approval workflow", () => {
  let reqId: string;
  beforeAll(async () => { await request(app).post(`/api/cases/${caseA}/members`).set(auth(adv)).send({ email: "adv2@j.test" }); });
  it("a non-uploader case member cannot open a restricted document", async () => {
    expect((await request(app).get(`/api/documents/${firDoc}`).set(auth(adv2))).status).toBe(403);
    expect((await request(app).get(`/api/documents/${orderDoc}`).set(auth(adv2))).status).toBe(200);
    expect((await request(app).get(`/api/documents/${firDoc}`).set(auth(adv))).status).toBe(200); // uploader
    const list = (await request(app).get(`/api/documents?caseId=${caseA}`).set(auth(adv2))).body.documents;
    expect(list.find((d: any) => d.id === firDoc).locked).toBe(true);
  });
  it("requests are validated and limited to the advocate's own cases", async () => {
    expect((await request(app).post("/api/restricted-access/requests").set(auth(adv2)).send({ caseId: caseA, categories: ["fir"], reason: "short", lawfulBasis: "x" })).status).toBe(400);
    expect((await request(app).post("/api/restricted-access/requests").set(auth(other)).send({ caseId: caseA, categories: ["fir"], reason: "Need it for the defence of the accused", lawfulBasis: "Certified copy order" })).status).toBe(404);
    expect((await request(app).post("/api/restricted-access/requests").set(auth(j1)).send({ caseId: caseA, categories: ["fir"], reason: "Need it for review", lawfulBasis: "x" })).status).toBe(403);
    const r = await request(app).post("/api/restricted-access/requests").set(auth(adv2)).send({ caseId: caseA, categories: ["fir", "forensic_report"], reason: "Required to prepare the bail application", lawfulBasis: "Copy supplied under Section 230 BNSS" });
    expect(r.status).toBe(201);
    expect(r.body.request.status).toBe("pending");
    reqId = r.body.request.id;
  });
  it("only administrators review; partial approval grants only approved categories", async () => {
    expect((await request(app).post(`/api/restricted-access/requests/${reqId}/review`).set(auth(adv)).send({})).status).toBe(403);
    await request(app).post(`/api/restricted-access/requests/${reqId}/start-review`).set(auth(admin));
    expect((await request(app).post(`/api/restricted-access/requests/${reqId}/review`).set(auth(admin)).send({ decisions: [{ category: "fir", decision: "approved", reason: "Lawful copy verified" }] })).status).toBe(400); // must decide every category
    const r = await request(app).post(`/api/restricted-access/requests/${reqId}/review`).set(auth(admin)).send({
      decisions: [{ category: "fir", decision: "approved", reason: "Lawful copy verified" }, { category: "forensic_report", decision: "rejected", reason: "No basis shown" }],
      expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString() });
    expect(r.body.request.status).toBe("partially_approved");
    expect((await request(app).get(`/api/documents/${firDoc}`).set(auth(adv2))).status).toBe(200);
  });
  it("revocation applies to the very next request", async () => {
    const perms = (await request(app).get("/api/restricted-access/permissions").set(auth(admin))).body.permissions;
    const p = perms.find((x: any) => x.userId === adv2Id && x.category === "fir");
    expect((await request(app).post(`/api/restricted-access/permissions/${p.id}/revoke`).set(auth(admin)).send({ reason: "Court order withdrawn" })).status).toBe(200);
    expect((await request(app).get(`/api/documents/${firDoc}`).set(auth(adv2))).status).toBe(403);
    const reqs = (await request(app).get("/api/restricted-access/requests").set(auth(adv2))).body.requests;
    expect(reqs[0].status).toBe("revoked");
  });
  it("expired permissions do not grant access", async () => {
    await M.RestrictedPermission.create({ userId: adv2Id, caseId: caseA, category: "fir", requestId: new mongoose.Types.ObjectId(reqId), grantedBy: new mongoose.Types.ObjectId(adv2Id), expiresAt: new Date(Date.now() - 1000) });
    expect((await request(app).get(`/api/documents/${firDoc}`).set(auth(adv2))).status).toBe(403);
  });
  it("every step is audit-logged", async () => {
    const actions = (await request(app).get("/api/restricted-access/audit").set(auth(admin))).body.logs.map((l: any) => l.action);
    expect(actions).toEqual(expect.arrayContaining(["request.create", "request.review", "permission.revoke", "access.granted", "access.denied"]));
    expect((await request(app).get("/api/restricted-access/audit").set(auth(adv2))).status).toBe(403);
  });
});
