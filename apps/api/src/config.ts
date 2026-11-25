import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));
export const API_DIR = path.resolve(here, "..");
export const ROOT_DIR = path.resolve(API_DIR, "..", "..");
dotenv.config({ path: path.join(ROOT_DIR, ".env"), quiet: true } as dotenv.DotenvConfigOptions);

function req(name: string): string {
  const v = process.env[name];
  if (!v || v === "change-me") throw new Error(`Missing required env var ${name} (see .env.example)`);
  return v;
}

const storage = process.env.STORAGE_DIR ?? "../../data/storage";

export const config = {
  env: process.env.NODE_ENV ?? "development",
  port: Number(process.env.API_PORT ?? 4000),
  mongoUri: process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/nyayamitra",
  webOrigins: (process.env.WEB_ORIGIN ?? "http://localhost:5173").split(",").map((s) => s.trim()),
  aiUrl: process.env.AI_SERVICE_URL ?? "http://127.0.0.1:8000",
  internalToken: req("INTERNAL_SERVICE_TOKEN"),
  jwtAccessSecret: req("JWT_ACCESS_SECRET"),
  jwtRefreshSecret: req("JWT_REFRESH_SECRET"),
  accessTtl: "15m",
  refreshTtlDays: 7,
  storageDir: path.isAbsolute(storage) ? storage : path.resolve(API_DIR, storage),
  storageKeyHex: req("STORAGE_ENCRYPTION_KEY"),
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB ?? 40),
  clamscanPath: process.env.CLAMSCAN_PATH ?? "",
  retentionDays: Number(process.env.RETENTION_DAYS ?? 0), // 0 = keep forever
  serveWeb: (process.env.SERVE_WEB ?? (process.env.NODE_ENV === "production" ? "1" : "0")) === "1",
  bindHost: process.env.API_HOST ?? "127.0.0.1",
  ikToken: process.env.INDIANKANOON_API_TOKEN ?? "",
  ikDailyLimit: Number(process.env.INDIANKANOON_DAILY_CALL_LIMIT ?? 200),
};
