import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.NODE_ENV = "test";
process.env.MONGO_URI = "mongodb://127.0.0.1:27017/nyayamitra_test";
process.env.AI_SERVICE_URL = "http://127.0.0.1:9"; // unreachable: these tests cover the API layer only

const { createApp } = await import("../src/app.js");
const { User, Doc } = await import("../src/models/index.js");
const app = createApp();

const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

async function register(email: string, extra: Record<string, string> = {}) {
  const r = await request(app).post("/api/auth/register").send({ name: "Test User", email, password: "Passw0rd123", ...extra });
  return r;
}

let a: string; // advocate org A
let b: string; // advocate org B
let caseA: string;

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI!);
  await mongoose.connection.dropDatabase();
  await mongoose.syncIndexes();
  a = (await register("a@example.test", { organization: "Org A" })).body.accessToken;
  b = (await register("b@example.test", { organization: "Org B" })).body.accessToken;
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe("auth", () => {
  it("rejects weak passwords with field errors", async () => {
    const r = await request(app).post("/api/auth/register").send({ name: "X Y", email: "w@example.test", password: "short" });
    expect(r.status).toBe(400);
    expect(r.body.details[0].path).toBe("password");
  });
  it("rejects duplicate email", async () => {
    expect((await register("a@example.test")).status).toBe(409);
  });
  it("logs in and returns a refresh cookie", async () => {
    const r = await request(app).post("/api/auth/login").send({ email: "a@example.test", password: "Passw0rd123" });
    expect(r.status).toBe(200);
    expect(String(r.headers["set-cookie"])).toMatch(/nm_refresh=.*HttpOnly/i);
  });
  it("rejects wrong password and does not leak which part failed", async () => {
    const r = await request(app).post("/api/auth/login").send({ email: "a@example.test", password: "nope-nope-1" });
    expect(r.status).toBe(401);
    expect(r.body.error).toBe("invalid email or password");
  });
  it("judge accounts start pending and cannot log in", async () => {
    const r = await register("judge@example.test", { role: "judge" });
    expect(r.status).toBe(202);
    const l = await request(app).post("/api/auth/login").send({ email: "judge@example.test", password: "Passw0rd123" });
    expect(l.status).toBe(403);
  });
  it("cannot self-register as admin", async () => {
    expect((await register("evil@example.test", { role: "admin" })).status).toBe(400);
  });
  it("requires a token", async () => {
    expect((await request(app).get("/api/cases")).status).toBe(401);
  });
});

describe("cases & org isolation", () => {
  it("creates and lists a case", async () => {
    const r = await request(app).post("/api/cases").set("authorization", `Bearer ${a}`).send({ title: "State v. Example", sections: ["BNS 103(1)"] });
    expect(r.status).toBe(201);
    caseA = r.body.case._id;
    const l = await request(app).get("/api/cases").set("authorization", `Bearer ${a}`);
    expect(l.body.cases).toHaveLength(1);
  });
  it("another org cannot list, read or modify it", async () => {
    expect((await request(app).get("/api/cases").set("authorization", `Bearer ${b}`)).body.cases).toHaveLength(0);
    expect((await request(app).get(`/api/cases/${caseA}`).set("authorization", `Bearer ${b}`)).status).toBe(404);
    expect((await request(app).patch(`/api/cases/${caseA}`).set("authorization", `Bearer ${b}`).send({ title: "hijack" })).status).toBe(404);
  });
});

describe("documents", () => {
  let docId: string;
  it("rejects non-PDF content even with a .pdf name", async () => {
    const r = await request(app).post("/api/documents").set("authorization", `Bearer ${a}`).attach("file", Buffer.from("MZ\x90\x00 not a pdf"), "evil.pdf");
    expect(r.status).toBe(415);
  });
  it("rejects PDFs with embedded JavaScript", async () => {
    const bad = Buffer.from("%PDF-1.4\n1 0 obj<</S/JavaScript/JS(app.alert(1))>>endobj\n%%EOF\n");
    expect((await request(app).post("/api/documents").set("authorization", `Bearer ${a}`).attach("file", bad, "x.pdf")).status).toBe(422);
  });
  it("advocates cannot upload to the public repository", async () => {
    expect((await request(app).post("/api/documents").set("authorization", `Bearer ${a}`).field("repo", "public").attach("file", pdf, "j.pdf")).status).toBe(403);
  });
  it("uploads to a case (encrypted, queued) and detects duplicates", async () => {
    const r = await request(app).post("/api/documents").set("authorization", `Bearer ${a}`).field("caseId", caseA).attach("file", pdf, "fir.pdf");
    expect(r.status).toBe(201);
    expect(r.body.document.status).toBe("queued");
    docId = r.body.document.id;
    const dup = await request(app).post("/api/documents").set("authorization", `Bearer ${a}`).field("caseId", caseA).attach("file", pdf, "fir-copy.pdf");
    expect(dup.status).toBe(409);
  });
  it("cannot upload into another org's case", async () => {
    expect((await request(app).post("/api/documents").set("authorization", `Bearer ${b}`).field("caseId", caseA).attach("file", pdf, "x.pdf")).status).toBe(404);
  });
  it("other org cannot read or download the document", async () => {
    expect((await request(app).get(`/api/documents/${docId}`).set("authorization", `Bearer ${b}`)).status).toBe(404);
    expect((await request(app).get(`/api/documents/${docId}/file`).set("authorization", `Bearer ${b}`)).status).toBe(404);
  });
  it("owner can download the decrypted original", async () => {
    const r = await request(app).get(`/api/documents/${docId}/file`).set("authorization", `Bearer ${a}`);
    expect(r.status).toBe(200);
    expect(Buffer.from(r.body).subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("rbac", () => {
  it("non-admins are blocked from admin routes", async () => {
    expect((await request(app).get("/api/admin/users").set("authorization", `Bearer ${a}`)).status).toBe(403);
  });
  it("admins can list users and audit logs", async () => {
    await register("admin@example.test");
    await User.updateOne({ email: "admin@example.test" }, { $set: { role: "admin" } });
    const t = (await request(app).post("/api/auth/login").send({ email: "admin@example.test", password: "Passw0rd123" })).body.accessToken;
    expect((await request(app).get("/api/admin/users").set("authorization", `Bearer ${t}`)).status).toBe(200);
    const logs = (await request(app).get("/api/admin/audit?action=document.upload").set("authorization", `Bearer ${t}`)).body.logs;
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain("%PDF"); // audit never stores content
  });
  it("admins cannot run evaluations on another organisation's private documents", async () => {
    const t = (await request(app).post("/api/auth/login").send({ email: "admin@example.test", password: "Passw0rd123" })).body.accessToken;
    const priv = await Doc.findOne({ repo: "private" });
    await Doc.updateOne({ _id: priv!._id }, { $set: { status: "processed" } });
    const r = await request(app).post("/api/admin/evaluations").set("authorization", `Bearer ${t}`).send({ dataset: "synthetic_judgment", documentId: String(priv!._id) });
    expect(r.status).toBe(403);
  });
});

describe("model status", () => {
  it("never reports models as connected when the AI service is unreachable", async () => {
    const adv = (await request(app).post("/api/auth/login").send({ email: "a@example.test", password: "Passw0rd123" })).body.accessToken;
    expect((await request(app).get("/api/system/status").set("authorization", `Bearer ${adv}`)).status).toBe(403); // admin-only page
    const t = (await request(app).post("/api/auth/login").send({ email: "admin@example.test", password: "Passw0rd123" })).body.accessToken;
    const r = await request(app).get("/api/system/status").set("authorization", `Bearer ${t}`);
    expect(r.status).toBe(200);
    const by = Object.fromEntries(r.body.components.map((c: any) => [c.key, c]));
    expect(by.mongo.status).toBe("connected"); // real ping
    expect(by.fastapi.status).toBe("disconnected");
    for (const k of ["llm", "embedder", "ner", "ocr", "chroma", "reranker"]) {
      expect(by[k].status).toBe("disconnected");
      expect(by[k].error).toBeTruthy();
    }
  });
});

