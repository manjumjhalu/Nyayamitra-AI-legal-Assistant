import fs from "node:fs";
import path from "node:path";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { config, ROOT_DIR } from "./config.js";
import { requireAuth } from "./middleware/auth.js";
import { apiLimiter, asyncH, errorHandler } from "./middleware/common.js";
import { Case, Doc, Conversation, Message, AuditLog, Types } from "./models/index.js";
import adminRoutes from "./routes/admin.js";
import authRoutes from "./routes/auth.js";
import caseRoutes from "./routes/cases.js";
import chatRoutes from "./routes/chat.js";
import docRoutes from "./routes/documents.js";
import researchRoutes from "./routes/research.js";
import ikanoonRoutes from "./routes/ikanoon.js";
import systemRoutes from "./routes/system.js";
import timelineRoutes from "./routes/timeline.js";
import comparisonRoutes from "./routes/comparisons.js";
import citationRoutes from "./routes/citations.js";
import evidenceRoutes from "./routes/evidence.js";
import judgeRoutes from "./routes/judge.js";
import judgeAdminRoutes from "./routes/judgeAdmin.js";
import restrictedRoutes from "./routes/restricted.js";
import anonymizationRoutes from "./routes/anonymization.js";
import knowledgeRoutes from "./routes/knowledge.js";
import conflictRoutes from "./routes/conflicts.js";
import feedbackRoutes from "./routes/feedback.js";
import researchPlusRoutes from "./routes/researchPlus.js";
import { caseFilter } from "./services/access.js";
import { aiJson } from "./services/aiClient.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", "loopback");
  app.disable("x-powered-by");
  app.use(helmet({
    crossOriginResourcePolicy: { policy: "same-site" },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"], // framer-motion / R3F set inline styles
        fontSrc: ["'self'", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "blob:"],
        workerSrc: ["'self'", "blob:"], // pdf.js worker
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
  }));
  app.use(cors({ origin: config.webOrigins, credentials: true }));
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use("/api", apiLimiter);

  app.get("/api/health", asyncH(async (_req, res) => {
    const ai = await aiJson("/health", undefined, 15000).catch((e) => ({ ok: false, error: (e as Error).message }));
    res.json({ ok: true, api: "nyayamitra", ai });
  }));

  app.use("/api/auth", authRoutes);
  app.use("/api/cases", caseRoutes);
  app.use("/api/documents", docRoutes);
  app.use("/api/chat", chatRoutes);
  app.use("/api/research", researchRoutes);
  app.use("/api/admin/judges", judgeAdminRoutes); // before the generic admin router
  app.use("/api/admin", adminRoutes);
  app.use("/api/ikanoon", ikanoonRoutes);
  app.use("/api/system", systemRoutes);
  app.use("/api/timeline", timelineRoutes);
  app.use("/api/comparisons", comparisonRoutes);
  app.use("/api/citations", citationRoutes);
  app.use("/api/evidence", evidenceRoutes);
  app.use("/api/judge", judgeRoutes);
  app.use("/api/restricted-access", restrictedRoutes);
  app.use("/api/anonymization", anonymizationRoutes);
  app.use("/api/knowledge", knowledgeRoutes);
  app.use("/api/conflicts", conflictRoutes);
  app.use("/api/feedback", feedbackRoutes);
  app.use("/api/research", researchPlusRoutes);
  app.get("/api/docs/knowledge", (_req, res) => res.sendFile(path.join(ROOT_DIR, "docs", "API_KNOWLEDGE.md")));
  app.get("/api/docs/modules", (_req, res) => res.sendFile(path.join(ROOT_DIR, "docs", "API_MODULES.md")));
  app.get("/api/docs/judge", (_req, res) => res.sendFile(path.join(ROOT_DIR, "docs", "API_JUDGE.md")));

  /** Advocate dashboard aggregate (everything scoped to what the user may see). */
  app.get("/api/dashboard", requireAuth, asyncH(async (req, res) => {
    const u = req.user!;
    const cf: any = caseFilter(u);
    const caseIds = (await Case.find(cf).select("_id").lean()).map((c) => c._id);
    const docFilter: any = { repo: "private", orgId: u.orgId, deletedAt: null, $or: [{ ownerId: u.id }, { caseId: { $in: caseIds } }] };
    if (u.role !== "advocate") delete docFilter.$or;
    if (u.role === "judge") { delete docFilter.orgId; docFilter.caseId = { $in: caseIds }; } // judges: assigned cases only, any tenant
    const since = new Date(Date.now() - 14 * 86400_000);
    const [activeCases, recentCases, recentDocs, docStatus, docTypes, convCount, aiActivity, upcoming] = await Promise.all([
      Case.countDocuments({ ...cf, status: "active" }),
      Case.find(cf).sort({ updatedAt: -1 }).limit(6).lean(),
      Doc.find(docFilter).select("title status docType pageCount caseId createdAt processingLogs language").sort({ createdAt: -1 }).limit(8).lean(),
      Doc.aggregate([{ $match: { ...docFilter, ...(u.role === "judge" ? {} : { orgId: new Types.ObjectId(u.orgId) }), ...(docFilter.$or ? { $or: [{ ownerId: new Types.ObjectId(u.id) }, { caseId: { $in: caseIds } }] } : {}) } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
      Doc.aggregate([{ $match: { ...(u.role === "judge" ? { caseId: { $in: caseIds } } : { orgId: new Types.ObjectId(u.orgId) }), status: "processed", deletedAt: null } }, { $group: { _id: "$docType", n: { $sum: 1 } } }]),
      Conversation.countDocuments({ userId: u.id }),
      AuditLog.aggregate([{ $match: { userId: new Types.ObjectId(u.id), at: { $gte: since }, action: { $regex: "^(ai\\.|research\\.|document\\.upload)" } } },
        { $group: { _id: { d: { $dateToString: { format: "%Y-%m-%d", date: "$at" } }, a: "$action" }, n: { $sum: 1 } } }, { $sort: { "_id.d": 1 } }]),
      Case.find({ ...cf, nextHearing: { $gte: new Date() } }).sort({ nextHearing: 1 }).limit(5).select("title nextHearing court").lean(),
    ]);
    const lastAnswers = await Message.find({ role: "assistant", conversationId: { $in: (await Conversation.find({ userId: u.id }).select("_id").sort({ updatedAt: -1 }).limit(20).lean()).map((c) => c._id) } })
      .sort({ createdAt: -1 }).limit(20).select("verification.groundedness createdAt").lean();
    res.json({
      activeCases, recentCases, upcoming,
      recentDocuments: recentDocs.map((d) => ({ ...d, id: String(d._id), lastStage: d.processingLogs?.at(-1)?.stage })),
      docStatus, docTypes, conversations: convCount, aiActivity,
      avgGroundedness: lastAnswers.length ? lastAnswers.reduce((a, m: any) => a + (m.verification?.groundedness ?? 0), 0) / lastAnswers.length : null,
    });
  }));

  app.use("/api", (_req, res) => res.status(404).json({ error: "not found" }));

  // Production: serve the built frontend from the same origin (single port, no CORS needed).
  if (config.serveWeb) {
    const dist = path.resolve(ROOT_DIR, "apps", "web", "dist");
    if (fs.existsSync(path.join(dist, "index.html"))) {
      app.use(express.static(dist, { index: false, maxAge: "7d", immutable: true, setHeaders: (res, p) => {
        if (p.endsWith(".html")) res.setHeader("cache-control", "no-cache");
      } }));
      // SPA fallback for page routes only. A missing /assets/* file must be a real 404, never index.html:
      // a tab opened before a rebuild would otherwise load HTML as JavaScript and the app would go blank.
      app.get(/^\/(?!api\/|assets\/).*/, (_req, res) => res.setHeader("cache-control", "no-cache").sendFile(path.join(dist, "index.html")));
    } else {
      console.warn(`SERVE_WEB is on but ${dist} has no build; run: npm --prefix apps/web run build`);
    }
  }
  app.use(errorHandler);
  return app;
}
