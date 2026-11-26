import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config.js";
import type { Role } from "../models/index.js";

export interface AuthUser {
  id: string;
  orgId: string;
  role: Role;
  name: string;
  email: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export function signAccess(u: AuthUser): string {
  return jwt.sign({ sub: u.id, org: u.orgId, role: u.role, name: u.name, email: u.email }, config.jwtAccessSecret, {
    expiresIn: config.accessTtl,
    issuer: "nyayamitra",
    audience: "nyayamitra-web",
  } as jwt.SignOptions);
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) return next(new HttpError(401, "authentication required"));
  try {
    const p = jwt.verify(h.slice(7), config.jwtAccessSecret, { issuer: "nyayamitra", audience: "nyayamitra-web" }) as jwt.JwtPayload;
    req.user = { id: String(p.sub), orgId: String(p.org), role: p.role as Role, name: String(p.name), email: String(p.email) };
    next();
  } catch {
    next(new HttpError(401, "invalid or expired token"));
  }
}

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, "authentication required"));
    if (!roles.includes(req.user.role)) return next(new HttpError(403, "insufficient role"));
    next();
  };

/** Permission matrix — single source of truth for RBAC. */
export const PERMISSIONS = {
  "case:write": ["advocate", "admin"],
  "case:read": ["advocate", "judge", "researcher", "admin"],
  "document:upload_private": ["advocate", "judge", "admin"],
  "document:upload_public": ["admin"],
  "document:approve": ["admin"],
  "ai:query": ["advocate", "judge", "researcher", "admin"],
  "ai:draft": ["advocate", "admin"],
  "admin:users": ["admin"],
  "admin:audit": ["admin"],
  "admin:models": ["admin"],
  "timeline:write": ["advocate", "admin"],
  "compare:run": ["advocate", "judge", "researcher", "admin"],
  "citation:verify": ["advocate", "judge", "researcher", "admin"],
  "evidence:read": ["advocate", "judge", "researcher", "admin"],
  "evidence:write": ["advocate", "admin"],
} as const satisfies Record<string, readonly Role[]>;
export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, perm: Permission) => (PERMISSIONS[perm] as readonly Role[]).includes(role);
export const requirePerm =
  (perm: Permission) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, "authentication required"));
    if (!can(req.user.role, perm)) return next(new HttpError(403, `missing permission ${perm}`));
    next();
  };
