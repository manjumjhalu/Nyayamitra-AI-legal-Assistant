import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { HttpError, requireAuth, signAccess, type AuthUser } from "../middleware/auth.js";
import { asyncH, authLimiter, parse } from "../middleware/common.js";
import { Organization, User } from "../models/index.js";
import { audit } from "../services/audit.js";

const r = Router();
const password = z.string().min(10, "password must be at least 10 characters").max(128)
  .regex(/[A-Za-z]/, "password needs a letter").regex(/\d/, "password needs a digit");

const registerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email().max(200),
  password,
  role: z.enum(["advocate", "judge", "researcher"]).default("advocate"),
  organization: z.string().trim().min(2).max(200).optional(),
  barCouncilId: z.string().trim().max(60).optional(),
  court: z.string().trim().max(200).optional(),
});

const REFRESH_COOKIE = "nm_refresh";
const hashToken = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

function toAuthUser(u: any): AuthUser {
  return { id: String(u._id), orgId: String(u.orgId), role: u.role, name: u.name, email: u.email };
}
function publicUser(u: any) {
  return { id: String(u._id), name: u.name, email: u.email, role: u.role, orgId: String(u.orgId), barCouncilId: u.barCouncilId,
    court: u.court, phone: u.phone, preferredLanguage: u.preferredLanguage, preferences: u.preferences, status: u.status, createdAt: u.createdAt };
}

async function issueTokens(res: any, u: any) {
  const refresh = crypto.randomBytes(48).toString("hex");
  await User.updateOne({ _id: u._id }, { $push: { refreshTokenHashes: { $each: [hashToken(refresh)], $slice: -5 } }, $set: { lastLoginAt: new Date() } });
  res.cookie(REFRESH_COOKIE, refresh, {
    httpOnly: true, sameSite: "strict", secure: config.env === "production", path: "/api/auth",
    maxAge: config.refreshTtlDays * 86400_000,
  });
  return signAccess(toAuthUser(u));
}

r.post("/register", authLimiter, asyncH(async (req, res) => {
  const body = parse(registerSchema, req.body);
  if (await User.exists({ email: body.email })) throw new HttpError(409, "an account with this email already exists");
  const org = await Organization.create({ name: body.organization ?? `${body.name} — Chambers`, kind: body.organization ? "law_firm" : "individual" });
  // Judges and researchers are created as pending until an admin verifies them.
  const status = body.role === "advocate" ? "active" : "pending";
  const u = await User.create({ ...body, orgId: org._id, passwordHash: await bcrypt.hash(body.password, 12), status });
  await audit(null, { action: "auth.register", resourceType: "user", resourceId: String(u._id), meta: { role: u.role, status } });
  if (status !== "active") return res.status(202).json({ pending: true, message: "Account created and awaiting administrator verification." });
  const accessToken = await issueTokens(res, u);
  res.status(201).json({ accessToken, user: publicUser(u) });
}));

r.post("/login", authLimiter, asyncH(async (req, res) => {
  const { email, password: pw } = parse(z.object({ email: z.email(), password: z.string().min(1).max(128) }), req.body);
  const u = await User.findOne({ email }).select("+passwordHash");
  const ok = u ? await bcrypt.compare(pw, u.passwordHash) : await bcrypt.compare(pw, "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva");
  if (!u || !ok) {
    await audit(req, { action: "auth.login", status: "denied", meta: { email } });
    throw new HttpError(401, "invalid email or password");
  }
  if (u.status !== "active") throw new HttpError(403, u.status === "pending" ? "account awaiting administrator verification" : "account disabled");
  const accessToken = await issueTokens(res, u);
  req.user = toAuthUser(u);
  await audit(req, { action: "auth.login", resourceType: "user", resourceId: String(u._id) });
  res.json({ accessToken, user: publicUser(u) });
}));

r.post("/refresh", asyncH(async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) throw new HttpError(401, "no refresh token");
  const h = hashToken(token);
  const u = await User.findOne({ refreshTokenHashes: h });
  if (!u || u.status !== "active") throw new HttpError(401, "invalid refresh token");
  await User.updateOne({ _id: u._id }, { $pull: { refreshTokenHashes: h } }); // rotation
  const accessToken = await issueTokens(res, u);
  res.json({ accessToken, user: publicUser(u) });
}));

r.post("/logout", asyncH(async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (token) await User.updateOne({ refreshTokenHashes: hashToken(token) }, { $pull: { refreshTokenHashes: hashToken(token) } });
  res.clearCookie(REFRESH_COOKIE, { path: "/api/auth" });
  res.json({ ok: true });
}));

r.get("/me", requireAuth, asyncH(async (req, res) => {
  const u = await User.findById(req.user!.id);
  if (!u) throw new HttpError(404, "user not found");
  const org = await Organization.findById(u.orgId).lean();
  res.json({ user: publicUser(u), organization: org ? { id: String(org._id), name: org.name, kind: org.kind } : null });
}));

r.patch("/me", requireAuth, asyncH(async (req, res) => {
  const body = parse(z.object({
    name: z.string().trim().min(2).max(120).optional(),
    barCouncilId: z.string().trim().max(60).optional(),
    court: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(20).optional(),
    preferredLanguage: z.enum(["en", "kn"]).optional(),
    preferences: z.object({ reducedMotion: z.boolean().optional(), lowPower3d: z.boolean().optional() }).optional(),
  }), req.body);
  const set: Record<string, unknown> = { ...body };
  delete set.preferences;
  for (const [k, v] of Object.entries(body.preferences ?? {})) set[`preferences.${k}`] = v;
  const u = await User.findByIdAndUpdate(req.user!.id, { $set: set }, { returnDocument: "after" });
  await audit(req, { action: "user.update_profile", resourceType: "user", resourceId: req.user!.id });
  res.json({ user: publicUser(u) });
}));

r.post("/change-password", requireAuth, authLimiter, asyncH(async (req, res) => {
  const { current, next } = parse(z.object({ current: z.string().min(1), next: password }), req.body);
  const u = await User.findById(req.user!.id).select("+passwordHash");
  if (!u || !(await bcrypt.compare(current, u.passwordHash))) throw new HttpError(401, "current password is incorrect");
  await User.updateOne({ _id: u._id }, { $set: { passwordHash: await bcrypt.hash(next, 12), refreshTokenHashes: [] } });
  await audit(req, { action: "user.change_password", resourceType: "user", resourceId: req.user!.id });
  res.json({ ok: true });
}));

export default r;
export { publicUser };
