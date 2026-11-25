import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

interface Prefs {
  reducedMotion: boolean;
  lowPower3d: boolean;
  webgl: boolean;
  setReducedMotion: (v: boolean) => void;
  setLowPower3d: (v: boolean) => void;
  /** true when 3D scenes should render (WebGL available and not in low-power mode) */
  allow3d: boolean;
}

const Ctx = createContext<Prefs>(null!);

const read = (k: string, d: boolean) => {
  try {
    const v = localStorage.getItem(k);
    return v === null ? d : v === "1";
  } catch {
    return d;
  }
};
const write = (k: string, v: boolean) => {
  try { localStorage.setItem(k, v ? "1" : "0"); } catch { /* ignore */ }
};

function detectWebGL(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

export function PrefsProvider({ children }: { children: ReactNode }) {
  const systemReduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [reducedMotion, setRM] = useState(() => read("nm.reducedMotion", !!systemReduced));
  const [lowPower3d, setLP] = useState(() => read("nm.lowPower3d", (navigator.hardwareConcurrency ?? 8) <= 4));
  const webgl = useMemo(detectWebGL, []);

  useEffect(() => {
    document.documentElement.classList.toggle("reduce-motion", reducedMotion);
  }, [reducedMotion]);

  const value: Prefs = {
    reducedMotion,
    lowPower3d,
    webgl,
    allow3d: webgl && !lowPower3d,
    setReducedMotion: (v) => { setRM(v); write("nm.reducedMotion", v); },
    setLowPower3d: (v) => { setLP(v); write("nm.lowPower3d", v); },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const usePrefs = () => useContext(Ctx);
