import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.MONGO_URI = "mongodb://127.0.0.1:27017/nyayamitra_test_ik";
process.env.AI_SERVICE_URL = "http://127.0.0.1:9";
process.env.INDIANKANOON_API_TOKEN = "test-token-not-real";
process.env.INDIANKANOON_DAILY_CALL_LIMIT = "3";

const { createApp } = await import("../src/app.js");
const { IkUsage } = await import("../src/models/index.js");
const { buildQuery, safeHeadline } = await import("../src/services/indianKanoon.js");
const app = createApp();
// Safety net: these tests must never reach the paid API.
const fetchSpy = vi.spyOn(globalThis, "fetch");
let token = "";

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI!);
  await mongoose.connection.dropDatabase();
  await mongoose.syncIndexes();
  token = (await request(app).post("/api/auth/register").send({ name: "IK Advocate", email: "ik@example.test", password: "Passw0rd123" })).body.accessToken;
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe("Indian Kanoon helpers", () => {
  it("puts court and date filters inside formInput (the API ignores them as URL params)", () => {
    expect(buildQuery({ query: "anticipatory bail", court: "karnataka", fromDate: "2024-01-05", toDate: "31-12-2024" }))
      .toBe("anticipatory bail doctypes:karnataka fromdate:5-1-2024 todate:31-12-2024");
  });
  it("strips highlight markup from titles and quotes multi-word case names", async () => {
    const { plainText } = await import("../src/services/indianKanoon.js");
    expect(plainText("Kahkashan Kausar vs The <b>State</b> Of <b>Bihar</b> &amp; Ors")).toBe("Kahkashan Kausar vs The State Of Bihar & Ors");
    expect(buildQuery({ query: "", title: "Arnesh Kumar", court: "supremecourt" })).toBe("doctypes:supremecourt title:\"Arnesh Kumar\"");
    expect(buildQuery({ query: "bail", category: "bail", year: 2023 })).toBe('bail "bail" fromdate:1-1-2023 todate:31-12-2023');
  });
  it("keeps only <b> in headlines", () => {
    expect(safeHeadline('<b>bail</b> <script>x()</script><img src=x onerror=1> <a href="y">granted</a>')).toBe("<b>bail</b> x() granted");
  });
});

describe("Indian Kanoon routes", () => {
  const auth = () => ({ authorization: `Bearer ${token}` });
  it("reports status with attribution", async () => {
    const r = await request(app).get("/api/ikanoon/status").set(auth());
    expect(r.status).toBe(200);
    expect(r.body.enabled).toBe(true);
    expect(r.body.attribution.text).toMatch(/IndianKanoon/);
  });
  it("validates queries and document ids", async () => {
    expect((await request(app).post("/api/ikanoon/search").set(auth()).send({ query: "a" })).status).toBe(400);
    expect((await request(app).get("/api/ikanoon/doc/abc").set(auth())).status).toBe(400);
  });
  it("advocates cannot import into the public repository", async () => {
    expect((await request(app).post("/api/ikanoon/import").set(auth()).send({ tid: "123", target: "public" })).status).toBe(403);
  });
  it("case imports require a case", async () => {
    const r = await request(app).post("/api/ikanoon/import").set(auth()).send({ tid: "123", target: "case" });
    expect(r.status).toBe(400);
  });
  it("refuses paid calls once the daily cap is reached, before any network request", async () => {
    await IkUsage.create({ day: new Date().toLocaleDateString("en-CA"), calls: 3, costInr: 1.5 });
    const r = await request(app).post("/api/ikanoon/search").set(auth()).send({ query: "bail" });
    expect(r.status).toBe(429);
    expect(r.body.error).toMatch(/daily call limit/);
    expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes("indiankanoon"))).toHaveLength(0);
  });
});
