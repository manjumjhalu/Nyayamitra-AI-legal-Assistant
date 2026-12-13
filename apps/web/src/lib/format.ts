export const DOC_TYPE_LABEL: Record<string, string> = {
  fir: "FIR",
  charge_sheet: "Charge sheet",
  judgment: "Judgment",
  statute: "Bare act (India Code)",
  bail_application: "Bail application",
  petition: "Petition",
  legal_notice: "Legal notice",
  order: "Order",
  other: "Other",
};

export const ENTITY_LABEL: Record<string, string> = {
  COURT: "Courts",
  JUDGE: "Judges",
  PETITIONER: "Petitioners",
  RESPONDENT: "Respondents",
  LAWYER: "Counsel",
  WITNESS: "Witnesses",
  OTHER_PERSON: "Other persons",
  ORG: "Organisations",
  GPE: "Places",
  DATE: "Dates",
  STATUTE: "Statutes",
  PROVISION: "Provisions",
  PRECEDENT: "Precedents",
  CASE_NUMBER: "Case numbers",
};

export const fmtDate = (d?: string | Date | null) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
export const fmtDateTime = (d?: string | Date | null) =>
  d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export const fmtBytes = (n?: number) =>
  !n ? "—" : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`;
export const pages = (a?: number, b?: number) => (a === b || !b ? `p. ${a}` : `pp. ${a}–${b}`);
export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");
