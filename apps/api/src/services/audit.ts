import type { Request } from "express";
import { AuditLog } from "../models/index.js";

export interface AuditEntry {
  action: string;
  resourceType?: string;
  resourceId?: string;
  status?: "success" | "denied" | "error";
  meta?: Record<string, unknown>;
  ai?: { model?: string; promptTokens?: number; completionTokens?: number; latencyMs?: number };
}

/** Append-only audit trail. Never stores document text or raw PII — only identifiers and counts. */
export async function audit(req: Request | null, e: AuditEntry) {
  try {
    await AuditLog.create({
      userId: req?.user?.id,
      orgId: req?.user?.orgId,
      role: req?.user?.role,
      ip: req?.ip,
      ...e,
    });
  } catch (err) {
    console.error("audit write failed", err);
  }
}
