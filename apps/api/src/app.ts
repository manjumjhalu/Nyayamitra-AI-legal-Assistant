import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { config } from "./config.js";
import { requireAuth } from "./middleware/auth.js";
import { apiLimiter, asyncH, errorHandler } from "./middleware/common.js";
import { Case, Doc, Conversation, Message, AuditLog, Types } from "./models/index.js";
import adminRoutes from "./routes/admin.js";
import authRoutes from "./routes/auth.js";
import caseRoutes from "./routes/cases.js";
import chatRoutes from "./routes/chat.js";
import docRoutes from "./routes/documents.js";
import researchRoutes from "./routes/research.js";
import { caseFilter } from "./services/access.js";
import { aiJson } from "./services/aiClient.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", "loopback");
  app.disable("x-powered-by");
  app.use(helmet({ crossOriginResourcePolicy: { policy: "same-site" } }));
  app.use(cors({ origin: config.webOrigins, credentials: true }));
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use("/api", apiLimiter);

  app.get("/api/health", asyncH(async (_req, res) => {
    const ai = await aiJson("/health", undefined, 5000).catch((e) => ({ ok: false, error: (e as Error).message }));
    res.json({ ok: true, api: "nyayamitra", ai });
  }));

  app.use("/api/auth", authRoutes);
  app.use("/api/cases", caseRoutes);
  app.use("/api/documents", docRoutes);
  app.use("/api/chat", chatRoutes);
  app.use("/api/research", researchRoutes);
  app.use("/api/admin", adminRoutes);

  /** Advocate dashboard aggregate (everything scoped to what the user may see). */
  app.get("/api/dashboard", requireAuth, asyncH(async (req, res) => {
    const u = req.user!;
    const cf: any = caseFilter(u);
    const caseIds = (await Case.find(cf).select("_id").lean()).map((c) => c._id);
    const docFilter: any = { repo: "private", orgId: u.orgId, deletedAt: null, $or: [{ ownerId: u.id }, { caseId: { $in: caseIds } }] };
    if (u.role !== "advocate") delete docFilter.$or;
    const since = new Date(Date.now() - 14 * 86400_000);
    const [activeCases, recentCases, recentDocs, docStatus, docTypes, convCount, aiActivity, upcoming] = await Promise.all([
      Case.countDocuments({ ...cf, status: "active" }),
      Case.find(cf).sort({ updatedAt: -1 }).limit(6).lean(),
      Doc.find(docFilter).select("title status docType pageCount caseId createdAt processingLogs language").sort({ createdAt: -1 }).limit(8).lean(),
      Doc.aggregate([{ $match: { ...docFilter, orgId: new Types.ObjectId(u.orgId), ...(docFilter.$or ? { $or: [{ ownerId: new Types.ObjectId(u.id) }, { caseId: { $in: caseIds } }] } : {}) } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
      Doc.aggregate([{ $match: { orgId: new Types.ObjectId(u.orgId), status: "processed", deletedAt: null } }, { $group: { _id: "$docType", n: { $sum: 1 } } }]),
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
  app.use(errorHandler);
  return app;
}
