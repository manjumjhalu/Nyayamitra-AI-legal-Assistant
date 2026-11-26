/**
 * Knowledge Exchange, time-limited sharing, conflict-of-interest screening, anonymisation API guards and feedback.
 * Real MongoDB (isolated test database); the AI service is unreachable, so AI-dependent steps must fail cleanly.
 */
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.NODE_ENV = "test";
process.env.MONGO_URI = "mongodb://127.0.0.1:27017/nyayamitra_test_knowledge";
process.env.AI_SERVICE_URL = "http://127.0.0.1:9";

const { createApp } = await import("../src/app.js");
const M = await import("../src/models/index.js");
const { nameMatch, isGeneric } = await import("../src/services/conflict.js");
const app = createApp();
const auth = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (email: string) => (await request(app).post("/api/auth/login").send({ email, password: "Passw0rd123" })).body.accessToken as string;

let owner: string, rival: string, neutral: string, similar: string, admin: string;
let ownerId: string, rivalId: string, neutralId: string;
let ownCase: string, contribId: string;

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI!);
  await mongoose.connection.dropDatabase();
  await mongoose.syncIndexes();
  const hash = await bcrypt.hash("Passw0rd123", 4);
  const mkOrg = (name: string) => M.Organization.create({ name, kind: "law_firm" });
  const [o1, o2, o3, o4, op] = await Promise.all(["Owner firm", "Rival firm", "Neutral firm", "Similar firm", "Platform"].map(mkOrg));
  const mk = (email: string, orgId: unknown, role = "advocate") => M.User.create({ email, name: email.split("@")[0], role, orgId, passwordHash: hash, status: "active" });
  ownerId = String((await mk("owner@k.test", o1._id))._id);
  rivalId = String((await mk("rival@k.test", o2._id))._id);
  neutralId = String((await mk("neutral@k.test", o3._id))._id);
  await mk("similar@k.test", o4._id);
  await mk("admin@k.test", op._id, "admin");
  [owner, rival, neutral, similar, admin] = await Promise.all(["owner", "rival", "neutral", "similar", "admin"].map((n) => login(`${n}@k.test`)));
  // owner's concluded matter: acted for Ramesh Kumar Gowda against Suresh Babu Naik, FIR 112/2024
  ownCase = (await request(app).post("/api/cases").set(auth(owner)).send({ title: "SYNTHETIC State v. Naik", client: "Ramesh Kumar Gowda", opposingParty: "Suresh Babu Naik", firNumber: "112/2024", caseType: "criminal", status: "closed" })).body.case._id;
  // rival actively acts for Suresh Babu Naik in a related matter (same FIR)
  await request(app).post("/api/cases").set(auth(rival)).send({ title: "Naik bail", client: "Suresh Babu Naik", opposingParty: "State of Karnataka", firNumber: "112/2024" });
  // similar-name advocate acts for "Suresh Naik" in an unrelated matter
  await request(app).post("/api/cases").set(auth(similar)).send({ title: "Naik civil", client: "Suresh B Naik", opposingParty: "Mahesh" });
  // neutral advocate acts against the State only (generic party must not match)
  await request(app).post("/api/cases").set(auth(neutral)).send({ title: "Unrelated", client: "Lakshmi Devi", opposingParty: "State of Karnataka" });
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe("conflict matching rules", () => {
  it("ignores generic parties and distinguishes exact from similar names", () => {
    expect(isGeneric("State of Karnataka")).toBe(true);
    expect(nameMatch("State of Karnataka", "State of Karnataka").kind).toBe("none");
    expect(nameMatch("Sri Suresh Babu Naik", "Suresh Babu Naik").kind).toBe("exact");
    expect(nameMatch("Suresh B Naik", "Suresh Babu Naik").kind).toBe("fuzzy");
    expect(nameMatch("Lakshmi Devi", "Suresh Babu Naik").kind).toBe("none");
  });
});

describe("contributions", () => {
  it("validates kinds and sources", async () => {
    const open = (await request(app).post("/api/cases").set(auth(owner)).send({ title: "Active matter" })).body.case._id;
    expect((await request(app).post("/api/knowledge").set(auth(owner)).send({ kind: "case_summary", title: "Summary of an active case", sourceCaseId: open })).status).toBe(400);
    expect((await request(app).post("/api/knowledge").set(auth(owner)).send({ kind: "document", title: "A shared document" })).status).toBe(400);
    expect((await request(app).post("/api/knowledge").set(auth(rival)).send({ kind: "case_summary", title: "Not my case", sourceCaseId: ownCase })).status).toBe(404);
    const r = await request(app).post("/api/knowledge").set(auth(owner)).send({ kind: "case_summary", title: "SYNTHETIC bail strategy in a Section 103 BNS case", summary: "Anonymised summary",
      body: "Arguments that worked at the bail stage.", statutes: ["BNS 103(1)"], legalIssues: ["bail"], sourceCaseId: ownCase, visibility: "restricted" });
    expect(r.status).toBe(201);
    expect(r.body.contribution.status).toBe("draft");
    contribId = r.body.contribution.id;
  });
  it("editing one field keeps the others (no defaults applied on update)", async () => {
    const r = await request(app).patch(`/api/knowledge/${contribId}`).set(auth(owner)).send({ title: "SYNTHETIC bail strategy in a Section 103 BNS matter" });
    expect(r.body.contribution.statutes).toEqual(["BNS 103(1)"]);
    expect(r.body.contribution.legalIssues).toEqual(["bail"]);
  });
  it("drafts are invisible to others and publication needs the AI screening (no silent publish)", async () => {
    expect((await request(app).get(`/api/knowledge/${contribId}`).set(auth(neutral))).status).toBe(404);
    expect((await request(app).post(`/api/knowledge/${contribId}/publish`).set(auth(owner)).send({ confirmation: "I reviewed the text for personal data" })).status).toBe(503);
    expect((await M.KnowledgeContribution.findById(contribId).lean())!.status).toBe("draft");
  });
  it("published restricted contributions show metadata but not the body or the source matter", async () => {
    await M.KnowledgeContribution.updateOne({ _id: contribId }, { $set: { status: "published", publishedAt: new Date() } }); // as if screening passed
    const r = await request(app).get(`/api/knowledge/${contribId}`).set(auth(neutral));
    expect(r.status).toBe(200);
    expect(r.body.contribution.body).toBeUndefined();
    expect(r.body.contribution.sourceParties).toBeUndefined();
    expect(r.body.contribution.sourceCaseId).toBeUndefined();
    expect(JSON.stringify(r.body)).not.toContain("Ramesh Kumar Gowda");
    expect(r.body.access.ok).toBe(false);
    const list = (await request(app).get("/api/knowledge?statute=BNS 103").set(auth(neutral))).body.contributions;
    expect(list).toHaveLength(1);
    expect(list[0].body).toBeUndefined();
  });
});

describe("access requests with conflict screening", () => {
  let neutralReq: string, similarReq: string, rivalReq: string;
  it("blocks a verified conflict automatically (same party name, related matter)", async () => {
    const r = await request(app).post(`/api/knowledge/${contribId}/request-access`).set(auth(rival)).send({ reason: "Researching bail arguments" });
    expect(r.status).toBe(201);
    expect(r.body.request.status).toBe("blocked_conflict");
    expect(r.body.conflict.result).toBe("conflict");
    expect(r.body.conflict.matches[0].yourMatter.title).toBe("Naik bail"); // only the requester's own matter is disclosed
    expect(JSON.stringify(r.body)).not.toContain("SYNTHETIC State v. Naik");
    rivalReq = r.body.request.id;
  });
  it("sends a similar-name match to human review", async () => {
    const r = await request(app).post(`/api/knowledge/${contribId}/request-access`).set(auth(similar)).send({ reason: "Researching bail arguments" });
    expect(r.body.request.status).toBe("needs_conflict_review");
    similarReq = r.body.request.id;
  });
  it("clears an unrelated advocate (generic State party ignored)", async () => {
    const r = await request(app).post(`/api/knowledge/${contribId}/request-access`).set(auth(neutral)).send({ reason: "Researching bail arguments" });
    expect(r.body.request.status).toBe("pending");
    neutralReq = r.body.request.id;
  });
  it("the owner cannot approve a blocked request, must acknowledge review cases, and must set an expiry", async () => {
    expect((await request(app).post(`/api/knowledge/requests/${rivalReq}/decide`).set(auth(owner)).send({ decision: "approve", expiresAt: new Date(Date.now() + 86400_000) })).status).toBe(409);
    expect((await request(app).post(`/api/knowledge/requests/${similarReq}/decide`).set(auth(owner)).send({ decision: "approve", expiresAt: new Date(Date.now() + 86400_000) })).status).toBe(409);
    expect((await request(app).post(`/api/knowledge/requests/${neutralReq}/decide`).set(auth(owner)).send({ decision: "approve" })).status).toBe(400);
    expect((await request(app).post(`/api/knowledge/requests/${neutralReq}/decide`).set(auth(neutral)).send({ decision: "approve", expiresAt: new Date(Date.now() + 86400_000) })).status).toBe(404);
  });
  it("an authorised review can dismiss a wrong match and return the request to the owner", async () => {
    const reqDoc = await M.ShareRequest.findById(rivalReq).lean();
    expect((await request(app).post(`/api/conflicts/${reqDoc!.conflictCheckId}/request-review`).set(auth(rival)).send({ note: "Different person with the same name" })).status).toBe(200);
    expect((await request(app).post(`/api/conflicts/${reqDoc!.conflictCheckId}/review`).set(auth(owner)).send({ decision: "dismissed", note: "x" })).status).toBe(403);
    expect((await request(app).get("/api/conflicts/reviews").set(auth(admin))).body.checks).toHaveLength(1);
    expect((await request(app).post(`/api/conflicts/${reqDoc!.conflictCheckId}/review`).set(auth(admin)).send({ decision: "dismissed", note: "Verified different person" })).status).toBe(200);
    expect((await M.ShareRequest.findById(rivalReq).lean())!.status).toBe("pending");
  });

  describe("time-limited signed sharing", () => {
    let shareId: string, token: string;
    it("approval creates a share; the grantee opens it with a short-lived token", async () => {
      const d = await request(app).post(`/api/knowledge/requests/${neutralReq}/decide`).set(auth(owner)).send({ decision: "approve", expiresAt: new Date(Date.now() + 7 * 86400_000), allowDownload: false });
      expect(d.body.request.status).toBe("approved");
      shareId = String(d.body.request.shareId);
      expect((await request(app).post(`/api/knowledge/shares/${shareId}/token`).set(auth(rival))).status).toBe(404);
      token = (await request(app).post(`/api/knowledge/shares/${shareId}/token`).set(auth(neutral))).body.token;
      const o = await request(app).get(`/api/knowledge/shares/open?token=${encodeURIComponent(token)}`).set(auth(neutral));
      expect(o.status).toBe(200);
      expect(o.body.contribution.body).toBe("Arguments that worked at the bail stage.");
      expect(o.body.contribution.sourceParties).toBeUndefined();
    });
    it("the token is useless to anyone else, cannot be forged, and download needs permission", async () => {
      expect((await request(app).get(`/api/knowledge/shares/open?token=${encodeURIComponent(token)}`).set(auth(rival))).status).toBe(403);
      const forged = jwt.sign({ sub: neutralId, sid: shareId, scope: "view download" }, "wrong-secret", { audience: "nyayamitra-share", issuer: "nyayamitra", jwtid: "x" });
      expect((await request(app).get(`/api/knowledge/shares/open?token=${encodeURIComponent(forged)}`).set(auth(neutral))).status).toBe(401);
      expect((await request(app).get(`/api/knowledge/shares/download?token=${encodeURIComponent(token)}`).set(auth(neutral))).status).toBe(403);
    });
    it("revocation and expiry are enforced on the server even for a still-valid token", async () => {
      await M.DocumentShare.updateOne({ _id: shareId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await request(app).get(`/api/knowledge/shares/open?token=${encodeURIComponent(token)}`).set(auth(neutral))).status).toBe(410);
      await M.DocumentShare.updateOne({ _id: shareId }, { $set: { expiresAt: new Date(Date.now() + 86400_000) } });
      expect((await request(app).post(`/api/knowledge/shares/${shareId}/revoke`).set(auth(neutral)).send({ reason: "not mine" })).status).toBe(404);
      expect((await request(app).post(`/api/knowledge/shares/${shareId}/revoke`).set(auth(owner)).send({ reason: "Matter concluded" })).status).toBe(200);
      expect((await request(app).get(`/api/knowledge/shares/open?token=${encodeURIComponent(token)}`).set(auth(neutral))).status).toBe(410);
    });
    it("every access and denial is logged and visible to the owner", async () => {
      const logs = (await request(app).get(`/api/knowledge/shares/${shareId}/logs`).set(auth(owner))).body.logs.map((l: any) => l.action);
      expect(logs).toEqual(expect.arrayContaining(["view", "denied"]));
      expect((await request(app).get(`/api/knowledge/shares/${shareId}/logs`).set(auth(rival))).status).toBe(404);
    });
  });
});

describe("conflict self-check", () => {
  it("lists only the advocate's own related matters and flags adverse matches for review", async () => {
    const r = await request(app).post("/api/conflicts/check").set(auth(rival)).send({ client: "Ramesh Kumar Gowda", opposingParty: "Suresh Babu Naik", firNumber: "112/2024" });
    expect(r.status).toBe(200);
    expect(r.body.result).toBe("conflict");
    expect(r.body.related.map((x: any) => x.title)).toEqual(["Naik bail"]);
    expect((await request(app).post("/api/conflicts/check").set(auth(rival)).send({})).status).toBe(400);
  });
});

describe("anonymisation and feedback guards", () => {
  it("anonymisation requires the AI service and access to the document", async () => {
    const d = await M.Doc.create({ repo: "private", orgId: (await M.User.findById(ownerId))!.orgId, ownerId, caseId: ownCase, title: "FIR", originalName: "fir.pdf",
      mimeType: "application/pdf", sizeBytes: 10, sha256: "x", storagePath: "missing", status: "processed" });
    expect((await request(app).post("/api/anonymization").set(auth(rival)).send({ documentId: String(d._id) })).status).toBe(404);
    expect((await request(app).post("/api/anonymization").set(auth(owner)).send({ documentId: String(d._id) })).status).toBeGreaterThanOrEqual(500);
    expect(await M.Anonymization.countDocuments()).toBe(0);
  });
  it("feedback is stored without document text and summarised for admins only", async () => {
    expect((await request(app).post("/api/feedback").set(auth(owner)).send({ area: "search" })).status).toBe(400);
    expect((await request(app).post("/api/feedback").set(auth(owner)).send({ area: "search", rating: 4, foundRelevant: true, minutesSpent: 12, comment: "Found Arnesh Kumar quickly" })).status).toBe(201);
    expect((await request(app).get("/api/feedback/summary").set(auth(owner))).status).toBe(403);
    const s = (await request(app).get("/api/feedback/summary").set(auth(admin))).body;
    expect(s.byArea[0]).toMatchObject({ area: "search", n: 1, avgRating: 4, relevantFoundRate: 1 });
    expect(s.byArea[0].citationsAllCorrectRate).toBeNull(); // not answered → NOT EVALUATED
  });
});
