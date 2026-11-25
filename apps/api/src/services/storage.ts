import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "../config.js";
import { HttpError } from "../middleware/auth.js";

const run = promisify(execFile);
const KEY = Buffer.from(config.storageKeyHex, "hex");
if (KEY.length !== 32) throw new Error("STORAGE_ENCRYPTION_KEY must be 64 hex chars (32 bytes)");

export const ALLOWED = {
  "application/pdf": { ext: ".pdf", magic: (b: Buffer) => b.subarray(0, 5).toString("latin1") === "%PDF-" },
  "image/png": { ext: ".png", magic: (b: Buffer) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/jpeg": { ext: ".jpg", magic: (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/tiff": { ext: ".tif", magic: (b: Buffer) => ["49492a00", "4d4d002a"].includes(b.subarray(0, 4).toString("hex")) },
} as const;
export type AllowedMime = keyof typeof ALLOWED;

/** Determine the real type from magic bytes; the client-declared mimetype is not trusted. */
export function sniff(buf: Buffer): AllowedMime {
  for (const [mime, spec] of Object.entries(ALLOWED)) if (spec.magic(buf)) return mime as AllowedMime;
  throw new HttpError(415, "unsupported file type: only PDF, PNG, JPEG and TIFF are accepted");
}

export function validatePdfStructure(buf: Buffer) {
  const tail = buf.subarray(Math.max(0, buf.length - 2048)).toString("latin1");
  if (!tail.includes("%%EOF")) throw new HttpError(422, "PDF appears truncated or corrupt (no %%EOF marker)");
  const head = buf.subarray(0, Math.min(buf.length, 1_000_000)).toString("latin1");
  // Active content is not needed in court documents; reject to reduce attack surface.
  if (/\/JavaScript|\/JS\s*[(<]|\/Launch|\/EmbeddedFile/.test(head)) throw new HttpError(422, "PDF contains active content (JavaScript/Launch/EmbeddedFile) and was rejected");
}

/** Optional malware scan hook: if CLAMSCAN_PATH is configured, ClamAV must report the file clean. */
export async function malwareScan(filePath: string): Promise<{ scanned: boolean; engine?: string }> {
  if (!config.clamscanPath) return { scanned: false };
  try {
    await run(config.clamscanPath, ["--no-summary", filePath], { timeout: 120_000 });
    return { scanned: true, engine: "clamav" };
  } catch (e) {
    const code = (e as { code?: number }).code;
    if (code === 1) throw new HttpError(422, "malware detected; upload rejected");
    throw new HttpError(503, "malware scanner unavailable");
  }
}

export const sha256 = (buf: Buffer) => crypto.createHash("sha256").update(buf).digest("hex");

/** AES-256-GCM: file layout = [12-byte IV][16-byte tag][ciphertext]. */
export function encrypt(buf: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]);
}
export function decrypt(buf: Buffer): Buffer {
  const d = crypto.createDecipheriv("aes-256-gcm", KEY, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}

export async function store(scope: string, docId: string, mime: AllowedMime, buf: Buffer): Promise<string> {
  const safeScope = scope.replace(/[^a-zA-Z0-9_-]/g, "");
  const dir = path.join(config.storageDir, safeScope);
  await fs.mkdir(dir, { recursive: true });
  const p = path.join(dir, `${docId}${ALLOWED[mime].ext}.enc`);
  await fs.writeFile(p, encrypt(buf), { mode: 0o600 });
  return path.relative(config.storageDir, p);
}

export async function load(relPath: string): Promise<Buffer> {
  const full = path.resolve(config.storageDir, relPath);
  if (!full.startsWith(path.resolve(config.storageDir))) throw new HttpError(400, "invalid storage path");
  return decrypt(await fs.readFile(full));
}

export async function remove(relPath: string) {
  const full = path.resolve(config.storageDir, relPath);
  if (!full.startsWith(path.resolve(config.storageDir))) return;
  await fs.rm(full, { force: true });
}
