import { useEffect, useState } from "react";
import { api, apiBlob } from "./api";

/** Cases the signed-in user can access (server-filtered). */
export function useCases() {
  const [cases, setCases] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api("/cases").then((r) => setCases(r.cases)).catch(() => setCases([])).finally(() => setLoading(false));
  }, []);
  return { cases, loading };
}

/** Processed documents (private ones the user can access; optionally approved public judgments). */
export function useDocuments(opts: { caseId?: string; includePublic?: boolean } = {}) {
  const [docs, setDocs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    setLoading(true);
    const q = new URLSearchParams({ status: "processed", limit: "200", ...(opts.caseId ? { caseId: opts.caseId } : {}) });
    Promise.all([
      api(`/documents?${q}`).then((r) => r.documents),
      opts.includePublic && !opts.caseId ? api("/documents?repo=public&status=processed&limit=200").then((r) => r.documents).catch(() => []) : Promise.resolve([]),
    ]).then(([a, b]) => setDocs([...a, ...b])).catch(() => setDocs([])).finally(() => setLoading(false));
  }, [opts.caseId, opts.includePublic]);
  return { docs, loading };
}

/** Authenticated file download (PDF/DOCX exports, evidence files). */
export async function download(path: string, filename: string) {
  const blob = await apiBlob(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const EVENT_TYPE_LABEL: Record<string, string> = {
  filing: "Filing", fir: "FIR", incident: "Incident", investigation: "Investigation", arrest: "Arrest", charge_sheet: "Charge sheet",
  hearing: "Hearing", interim_order: "Interim order", judgment: "Judgment", deadline: "Deadline", other: "Other",
};
export const EVENT_COLOR: Record<string, string> = {
  filing: "#d4b77c", fir: "#d27a6c", incident: "#c98f6b", investigation: "#b79ad6", arrest: "#d9a35a", charge_sheet: "#e9d6ab",
  hearing: "#8fb8a8", interim_order: "#7fb59a", judgment: "#f3eee3", deadline: "#d9a35a", other: "#a39d91",
};
export const VERIFY_STYLE: Record<string, string> = {
  VERIFIED: "border-verdict/40 text-verdict bg-verdict/10",
  PARTIALLY_VERIFIED: "border-caution/40 text-caution bg-caution/10",
  NOT_FOUND: "border-alarm/40 text-alarm bg-alarm/10",
  CONFLICTING_SOURCES: "border-alarm/40 text-alarm bg-alarm/10",
  MANUAL_REVIEW_REQUIRED: "border-gold/40 text-gold bg-gold/10",
  UNVERIFIED: "border-white/15 text-mist",
};
export const fmtSize = (n?: number) => (n == null ? "—" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const RESTRICTED: Record<string, string> = { fir: "FIR", police_investigation: "Police investigation records", charge_sheet: "Charge sheet",
  witness_statement: "Witness statements", crime_scene_photo: "Crime-scene photographs", forensic_report: "Forensic evidence / reports" };
