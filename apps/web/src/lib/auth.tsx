import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, refresh, setToken } from "./api";

export type Role = "advocate" | "judge" | "researcher" | "admin";
export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  orgId: string;
  barCouncilId?: string;
  court?: string;
  phone?: string;
  preferredLanguage?: "en" | "kn";
  preferences?: { reducedMotion?: boolean; lowPower3d?: boolean };
}

interface AuthCtx {
  user: User | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (data: Record<string, string>) => Promise<{ pending?: boolean; message?: string }>;
  logout: () => Promise<void>;
  setUser: (u: User) => void;
}

const Ctx = createContext<AuthCtx>(null!);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      if (await refresh()) {
        try {
          const me = await api("/auth/me");
          setUser(me.user);
        } catch { /* stay logged out */ }
      }
      setReady(true);
    })();
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api("/auth/login", { json: { email, password } });
    setToken(r.accessToken);
    setUser(r.user);
  }, []);

  const register = useCallback(async (data: Record<string, string>) => {
    const r = await api("/auth/register", { json: data });
    if (r.pending) return r;
    setToken(r.accessToken);
    setUser(r.user);
    return {};
  }, []);

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => null);
    setToken(null);
    setUser(null);
  }, []);

  return <Ctx.Provider value={{ user, ready, login, register, logout, setUser }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
