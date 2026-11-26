/**
 * Shared document creation used by the upload route and by integrations (e.g. Indian Kanoon import):
 * permission checks, magic-byte sniffing, PDF safety checks, duplicate detection, optional malware scan,
 * versioning, AES-GCM encrypted storage, audit and queueing for the ingestion pipeline.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Request } from "express";
import { HttpError, can } from "../middleware/auth.js";
import { Doc, Types } from "../models/index.js";
import { getCaseForUser } from "./access.js";
import { audit } from "./audit.js";
import { kick } from "./ingestWorker.js";
import { malwareScan, sha256, sniff, store, validatePdfStructure } from "./storage.js";

export interface CreateDocMeta {
  repo: "private" | "public";
  caseId?: string;
  title?: string;
  court?: string;
  year?: number;
  source?: string;
  sourceUrl?: string;
  license?: string;
  maskNames?: boolean;
  ocrLang?: "auto" | "en" | "kn";
  forceOcr?: boolean;
  decisionDate?: Date;
  caseNumber?: string;
  citation?: string;
}

export class DuplicateDocError extends HttpError {
  constructor(public duplicateOf: { id: string; title: string; status: string }) {
    super(409, "duplicate document");
  }
}

export async function createDocument(req: Request, buf: Buffer, originalName: string, meta: CreateDocMeta, auditAction = "document.upload") {
  const user = req.user!;
  if (meta.repo === "public" && !can(user.role, "document:upload_public")) throw new HttpError(403, "only administrators can add to the public repository");
  if (meta.repo === "private" && !can(user.role, "document:upload_private")) throw new HttpError(403, "your role cannot upload case documents");
  if (meta.repo === "private" && meta.caseId) await getCaseForUser(user, meta.caseId, true);

  const mime = sniff(buf);
  if (mime === "application/pdf") validatePdfStructure(buf);
  const hash = sha256(buf);

  const dupFilter: Record<string, unknown> = meta.repo === "public"
    ? { repo: "public", sha256: hash, deletedAt: null }
    : { repo: "private", orgId: user.orgId, sha256: hash, deletedAt: null };
  const dup = await Doc.findOne(dupFilter).select("_id title caseId status").lean();
  if (dup && String(dup.caseId ?? "") === String(meta.caseId ?? "")) {
    throw new DuplicateDocError({ id: String(dup._id), title: dup.title, status: dup.status });
  }

  const tmp = path.join(os.tmpdir(), `nm-${crypto.randomUUID()}`);
  await fs.writeFile(tmp, buf);
  let scan;
  try { scan = await malwareScan(tmp); } finally { await fs.rm(tmp, { force: true }); }

  const title = meta.title ?? originalName.replace(/\.[^.]+$/, "");
  const prev = meta.caseId ? await Doc.findOne({ caseId: meta.caseId, title, deletedAt: null }).sort({ version: -1 }).lean() : null;

  const id = new Types.ObjectId();
  const storagePath = await store(meta.repo === "public" ? "public" : user.orgId, String(id), mime, buf);
  const doc = await Doc.create({
    _id: id, repo: meta.repo, orgId: meta.repo === "private" ? user.orgId : undefined, ownerId: user.id,
    caseId: meta.caseId, title, originalName: originalName.slice(0, 300), mimeType: mime, sizeBytes: buf.length,
    sha256: hash, storagePath, source: meta.source ?? "upload", sourceUrl: meta.sourceUrl, retrievedAt: meta.sourceUrl ? new Date() : undefined, license: meta.license, court: meta.court, year: meta.year,
    maskNames: !!meta.maskNames, ocrLang: meta.ocrLang ?? "auto", forceOcr: !!meta.forceOcr, status: "queued",
    decisionDate: meta.decisionDate, caseNumber: meta.caseNumber, citation: meta.citation,
    approval: meta.repo === "public" ? "pending" : "not_required",
    version: prev ? (prev.version ?? 1) + 1 : 1, previousVersionId: prev?._id,
  });
  await audit(req, { action: auditAction, resourceType: "document", resourceId: String(id),
    meta: { repo: meta.repo, caseId: meta.caseId, sizeBytes: buf.length, mime, sha256: hash, malwareScan: scan, version: doc.version, source: meta.source, sourceUrl: meta.sourceUrl } });
  kick();
  return doc;
}
