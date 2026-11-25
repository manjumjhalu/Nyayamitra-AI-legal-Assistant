/**
 * AI Model Status: genuine health for every component. A component is "connected" only after a real
 * probe succeeded (MongoDB ping, FastAPI round-trip, or an actual inference request for each model).
 * Components never probed are reported as "untested", not as connected.
 */
import os from "node:os";
import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { ModelHealth } from "../models/index.js";
import { aiJson, describeFetchError } from "../services/aiClient.js";
import { audit } from "../services/audit.js";

const r = Router();
r.use(requireAuth);
const STARTED = Date.now();

const AI_COMPONENTS: Record<string, { label: string; order: number }> = {
  llm: { label: "Ollama LLM (Llama 3)", order: 1 },
  embedder: { label: "InLegal-SBERT embeddings", order: 2 },
  ner: { label: "OpenNyAI Legal NER", order: 3 },
  ocr: { label: "OCR engine", order: 4 },
  reranker: { label: "Cross-encoder reranker", order: 9 },
  chroma: { label: "ChromaDB vector store", order: 6 },
};

async function persist(checks: any[]) {
  for (const c of checks) {
    await ModelHealth.updateOne({ component: c.name }, { $set: {
      ok: c.ok, model: c.model, device: c.device, latencyMs: c.latency_ms, detail: c.detail ?? undefined, error: c.error ?? undefined,
      checkedAt: new Date(c.checked_at * 1000), ...(c.ok ? { lastSuccessAt: new Date(c.checked_at * 1000) } : {}),
    } }, { upsert: true });
  }
}

async function snapshot() {
  const components: any[] = [];
  // Node.js API — answering this request is the probe
  components.push({ key: "api", label: "Node.js API", order: 8, status: "connected", model: `Node ${process.version} · Express`,
    latencyMs: 0, detail: `uptime ${Math.round((Date.now() - STARTED) / 1000)} s · RSS ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB`,
    device: `${os.cpus().length} CPU threads`, lastSuccessAt: new Date() });
  // MongoDB — real ping
  const t0 = Date.now();
  try {
    await mongoose.connection.db!.admin().ping();
    components.push({ key: "mongo", label: "MongoDB", order: 5, status: "connected", model: `MongoDB ${(await mongoose.connection.db!.admin().serverInfo()).version}`,
      latencyMs: Date.now() - t0, detail: `database "${mongoose.connection.name}"`, lastSuccessAt: new Date() });
  } catch (e) {
    components.push({ key: "mongo", label: "MongoDB", order: 5, status: "disconnected", latencyMs: Date.now() - t0, error: (e as Error).message });
  }
  // FastAPI — real round-trip
  const t1 = Date.now();
  let gpu: any = null;
  let aiUp = false;
  try {
    const h = await aiJson<any>("/health", undefined, 15000);
    aiUp = true;
    gpu = h.gpu;
    components.push({ key: "fastapi", label: "FastAPI AI service", order: 7, status: h.ready ? "connected" : "warming",
      model: `uptime ${h.uptime_s} s`, latencyMs: Date.now() - t1, lastSuccessAt: new Date(),
      detail: h.ready ? `warm-up done in ${h.warmup?.seconds ?? "?"} s; ingest jobs running: ${h.jobs?.queued_or_running ?? 0}` : `warming up (${(h.warmup?.loaded ?? []).join(", ") || "loading models"})`,
      error: h.warmup?.error ?? undefined });
  } catch (e) {
    components.push({ key: "fastapi", label: "FastAPI AI service", order: 7, status: "disconnected", latencyMs: Date.now() - t1, error: describeFetchError(e) });
  }
  // Models — last real inference probe
  const saved = new Map((await ModelHealth.find().lean()).map((m) => [m.component, m]));
  for (const [key, meta] of Object.entries(AI_COMPONENTS)) {
    const m = saved.get(key);
    const status = !aiUp ? "disconnected" : !m ? "untested" : m.ok ? "connected" : "error";
    components.push({ key, label: meta.label, order: meta.order, status, model: m?.model, device: m?.device, latencyMs: m?.latencyMs,
      detail: m?.detail, error: !aiUp ? "AI service unreachable" : m?.error, checkedAt: m?.checkedAt, lastSuccessAt: m?.lastSuccessAt, probe: true });
  }
  components.sort((a, b) => a.order - b.order);
  return { components, gpu, checkedAt: new Date() };
}

r.get("/status", asyncH(async (_req, res) => res.json(await snapshot())));

/** Run real inference probes (all components, or one) and return the refreshed status. */
r.post("/diagnose", requireRole("admin", "advocate", "judge", "researcher"), aiLimiter, asyncH(async (req, res) => {
  const { only } = parse(z.object({ only: z.enum(["llm", "embedder", "reranker", "ner", "ocr", "chroma"]).optional() }), req.body ?? {});
  try {
    const out = await aiJson<any>("/diagnostics/run", only ? { only } : {}, 600_000);
    await persist(out.checks);
    await audit(req, { action: "system.diagnose", meta: { only, results: out.checks.map((c: any) => `${c.name}:${c.ok ? "ok" : "fail"}`) } });
  } catch (e) {
    // AI service down: the snapshot will show it as disconnected with the real error
  }
  res.json(await snapshot());
}));

/** Called once after API start: probe all models in the background so the dashboard shows real data. */
export async function initialProbe() {
  for (let i = 0; i < 40; i++) {
    try {
      const h = await aiJson<any>("/health", undefined, 15000);
      if (h.ready) break;
    } catch { /* not up yet */ }
    await new Promise((r2) => setTimeout(r2, 3000));
  }
  try {
    const out = await aiJson<any>("/diagnostics/run", {}, 600_000);
    await persist(out.checks);
    console.log("initial model probe:", out.checks.map((c: any) => `${c.name}=${c.ok ? "ok" : "FAIL"}`).join(" "));
  } catch (e) {
    console.warn("initial model probe failed:", describeFetchError(e));
  }
}

export default r;
