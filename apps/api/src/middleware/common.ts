import type { NextFunction, Request, RequestHandler, Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { z, ZodError } from "zod";
import { HttpError } from "./auth.js";

export const asyncH =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, "validation failed", r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  return r.data;
}

const isTest = process.env.NODE_ENV === "test";
export const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: isTest ? 1000 : 30, standardHeaders: "draft-8", legacyHeaders: false });
export const aiLimiter = rateLimit({ windowMs: 60_000, limit: isTest ? 1000 : 20, standardHeaders: "draft-8", legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? "0.0.0.0") });
export const apiLimiter = rateLimit({ windowMs: 60_000, limit: isTest ? 5000 : 300, standardHeaders: "draft-8", legacyHeaders: false });

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
  if (err instanceof ZodError) return res.status(400).json({ error: "validation failed", details: err.issues });
  const e = err as { name?: string; code?: number | string; message?: string; status?: number };
  if (e?.name === "CastError") return res.status(400).json({ error: "invalid identifier" });
  if (e?.code === 11000) return res.status(409).json({ error: "duplicate record" });
  if (e?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "file too large" });
  if (e?.status && e.status < 500) return res.status(e.status).json({ error: e.message });
  console.error(err);
  res.status(500).json({ error: "internal server error" });
}
