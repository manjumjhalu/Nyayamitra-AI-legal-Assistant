/**
 * Evidence storage and integrity.
 *  - Real file type from magic bytes (client mimetype is ignored); wider allowlist than case documents
 *    (audio / video / photos).
 *  - AES-256-GCM encryption at rest (same key and layout as documents); the GCM tag also detects tampering.
 *  - Every version is written to its own file with the exclusive-create flag, so an original can never
 *    be silently overwritten. New versions add files; they never replace earlier ones.
 *  - Hash-chained chain-of-custody entries (see models: chain_of_custody is append-only).
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Request } from "express";
import { config } from "../config.js";
import { HttpError } from "../middleware/auth.js";
import { ChainOfCustody, Counter, EvidenceAccessLog, Types } from "../models/index.js";
import { decrypt, encrypt, sha256, validatePdfStructure } from "./storage.js";

type Spec = { mime: string; ext: string; category: string; test: (b: Buffer) => boolean };
const at = (b: Buffer, off: number, s: string) => b.subarray(off, off + s.length).toString("latin1") === s;
const ftypBrand = (b: Buffer) => (at(b, 4, "ftyp") ? b.subarray(8, 12).toString("latin1") : "");

export const EVIDENCE_TYPES: Spec[] = [
  { mime: "application/pdf", ext: ".pdf", category: "documentary", test: (b) => at(b, 0, "%PDF-") },
  { mime: "image/png", ext: ".png", category: "photographic", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: "image/jpeg", ext: ".jpg", category: "photographic", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/tiff", ext: ".tif", category: "documentary", test: (b) => ["49492a00", "4d4d002a"].includes(b.subarray(0, 4).toString("hex")) },
  { mime: "image/webp", ext: ".webp", category: "photographic", test: (b) => at(b, 0, "RIFF") && at(b, 8, "WEBP") },
  { mime: "audio/wav", ext: ".wav", category: "audio", test: (b) => at(b, 0, "RIFF") && at(b, 8, "WAVE") },
  { mime: "audio/mpeg", ext: ".mp3", category: "audio", test: (b) => at(b, 0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  { mime: "audio/ogg", ext: ".ogg", category: "audio", test: (b) => at(b, 0, "OggS") },
  { mime: "audio/flac", ext: ".flac", category: "audio", test: (b) => at(b, 0, "fLaC") },
  { mime: "audio/mp4", ext: ".m4a", category: "audio", test: (b) => ["M4A ", "M4B "].includes(ftypBrand(b)) },
  { mime: "video/quicktime", ext: ".mov", category: "video", test: (b) => ftypBrand(b) === "qt  " },
  { mime: "video/mp4", ext: ".mp4", category: "video", test: (b) => ftypBrand(b) !== "" },
  { mime: "video/webm", ext: ".webm", category: "video", test: (b) => b.subarray(0, 4).toString("hex") === "1a45dfa3" },
  { mime: "video/x-msvideo", ext: ".avi", category: "video", test: (b) => at(b, 0, "RIFF") && at(b, 8, "AVI ") },
];

export function sniffEvidence(buf: Buffer): Spec {
  if (buf.length < 16) throw new HttpError(415, "file too small to identify");
  const s = EVIDENCE_TYPES.find((t) => t.test(buf));
  if (!s) throw new HttpError(415, "unsupported evidence type: PDF, images (PNG/JPEG/TIFF/WebP), audio (MP3/WAV/M4A/OGG/FLAC) or video (MP4/MOV/WebM/AVI)");
  if (s.mime === "application/pdf") validatePdfStructure(buf);
  return s;
}

export async function nextEvidenceId(): Promise<string> {
  const year = new Date().getFullYear();
  const c = await Counter.findOneAndUpdate({ _id: `evidence:${year}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" });
  return `EV-${year}-${String(c!.seq).padStart(6, "0")}`;
}

/** Writes an encrypted version file. Fails if the file already exists (no silent replacement). */
export async function storeVersion(orgId: string, evidenceRef: string, version: number, ext: string, buf: Buffer): Promise<string> {
  const dir = path.join(config.storageDir, "evidence", orgId.replace(/[^a-f0-9]/gi, ""), evidenceRef.replace(/[^a-f0-9]/gi, ""));
  await fs.mkdir(dir, { recursive: true });
  const p = path.join(dir, `v${version}${ext}.enc`);
  await fs.writeFile(p, encrypt(buf), { flag: "wx", mode: 0o600 });
  return path.relative(config.storageDir, p);
}

export async function loadVersion(relPath: string): Promise<Buffer> {
  const full = path.resolve(config.storageDir, relPath);
  if (!full.startsWith(path.resolve(config.storageDir, "evidence"))) throw new HttpError(400, "invalid storage path");
  return decrypt(await fs.readFile(full));
}

/** Integrity check of one stored version: decrypt (GCM tag verifies the ciphertext) and compare SHA-256. */
export async function checkVersion(relPath: string, expected: string): Promise<{ ok: boolean; actual?: string; error?: string }> {
  try {
    const actual = sha256(await loadVersion(relPath));
    return { ok: actual === expected, actual };
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 200) };
  }
}

/* ---------------- chain of custody ---------------- */
const canon = (o: unknown): string => {
  if (o === null || o === undefined) return "null";
  if (o instanceof Date) return JSON.stringify(o.toISOString());
  if (o instanceof Types.ObjectId) return JSON.stringify(String(o));
  if (Array.isArray(o)) return `[${o.map(canon).join(",")}]`;
  if (typeof o === "object") return `{${Object.keys(o as object).sort().filter((k) => (o as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon((o as any)[k])}`).join(",")}}`;
  return JSON.stringify(o);
};

const emptyToNull = (x: unknown) => {
  if (x === undefined || x === null) return null;
  if (typeof x === "object" && !Array.isArray(x)) {
    const clean = Object.fromEntries(Object.entries(x as object).filter(([, v]) => v !== undefined && v !== null));
    return Object.keys(clean).length ? clean : null;
  }
  return x;
};

function entryHash(e: Record<string, unknown>): string {
  const { evidenceRef, seq, action, actorId, actorName, fromCustodianId, toCustodianId, at: when, details, integrity, prevHash } = e;
  return crypto.createHash("sha256").update(canon({ evidenceRef: String(evidenceRef), seq, action, actorId: String(actorId), actorName: actorName ?? null,
    fromCustodianId: fromCustodianId ? String(fromCustodianId) : null, toCustodianId: toCustodianId ? String(toCustodianId) : null,
    at: new Date(when as Date).toISOString(), details: emptyToNull(details), integrity: emptyToNull(integrity), prevHash })).digest("hex");
}

export interface CustodyInput {
  action: "uploaded" | "accessed" | "downloaded" | "transferred" | "integrity_verified" | "version_added" | "analyzed" | "metadata_updated" | "linked";
  actorId: string;
  actorName?: string;
  fromCustodianId?: string;
  toCustodianId?: string;
  details?: Record<string, unknown>;
  integrity?: { ok: boolean; expected?: string; actual?: string; version?: number };
}

export async function appendCustody(evidenceRef: string, orgId: string, input: CustodyInput) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await ChainOfCustody.findOne({ evidenceRef }).sort({ seq: -1 }).select("seq hash").lean();
    const entry: Record<string, unknown> = {
      evidenceRef: new Types.ObjectId(evidenceRef), orgId: new Types.ObjectId(orgId), seq: (last?.seq ?? 0) + 1, action: input.action,
      actorId: new Types.ObjectId(input.actorId), actorName: input.actorName,
      fromCustodianId: input.fromCustodianId ? new Types.ObjectId(input.fromCustodianId) : undefined,
      toCustodianId: input.toCustodianId ? new Types.ObjectId(input.toCustodianId) : undefined,
      at: new Date(), details: input.details ? JSON.parse(JSON.stringify(input.details)) : undefined, integrity: input.integrity,
      prevHash: last?.hash ?? "GENESIS",
    };
    entry.hash = entryHash(entry);
    try {
      return await ChainOfCustody.create(entry);
    } catch (e) {
      if ((e as { code?: number }).code === 11000) continue; // concurrent append took this seq; retry
      throw e;
    }
  }
  throw new HttpError(503, "could not append custody record (contention)");
}

export async function verifyChain(evidenceRef: string) {
  const entries = await ChainOfCustody.find({ evidenceRef }).sort({ seq: 1 }).lean();
  let prev = "GENESIS";
  const problems: string[] = [];
  entries.forEach((e, i) => {
    if (e.seq !== i + 1) problems.push(`sequence gap before entry ${e.seq}`);
    if (e.prevHash !== prev) problems.push(`entry ${e.seq}: previous-hash link broken`);
    if (entryHash(e as any) !== e.hash) problems.push(`entry ${e.seq}: content does not match its hash`);
    prev = e.hash;
  });
  return { ok: problems.length === 0, entries: entries.length, problems, head: prev };
}

export async function logAccess(req: Request, ev: { _id: any; orgId: any }, action: string, version?: number, meta?: Record<string, unknown>) {
  try {
    await EvidenceAccessLog.create({ evidenceRef: ev._id, orgId: ev.orgId, userId: req.user!.id, action, version, ip: req.ip, meta });
  } catch (e) {
    console.error("evidence access log failed", e);
  }
}
