/**
 * Citation verification against real sources.
 *  1. Local public repository (free): admin-approved judgments whose reporter citation or title matches.
 *  2. Indian Kanoon search API (paid per call, cached, daily-capped): title search narrowed by year, or a
 *     phrase search on the reporter citation when no case name was extracted.
 * Scoring compares the extracted party names, court (only when the reporter implies one) and year with the
 * source metadata. The result status is one of VERIFIED / PARTIALLY_VERIFIED / NOT_FOUND /
 * CONFLICTING_SOURCES / MANUAL_REVIEW_REQUIRED, always with reasons and limitations. Nothing is assumed:
 * an unknown court or year is reported as unknown, never as a match.
 */
import { Doc } from "../models/index.js";
import { buildQuery, ikCall, ikEnabled, plainText, safeHeadline } from "./indianKanoon.js";

const STOP = new Set(["v", "vs", "versus", "the", "of", "and", "anr", "ors", "another", "others", "on", "in", "re", "by", "through", "its", "for", "a", "an", "mr", "mrs", "ms", "smt", "sri", "shri", "dr", "ltd", "pvt", "co", "etc", "lrs"]);
const GENERIC = new Set(["state", "union", "india", "govt", "government", "republic", "public", "prosecutor", "police", "commissioner", "officer", "inspector"]);

export function partyTokens(name: string): { all: Set<string>; distinctive: Set<string> } {
  const low = name.toLowerCase().replace(/ on \d{1,2} \w+,? \d{4}$/, "");
  // "State of Bihar" / "Union of India": the place names a government party and is shared by thousands of cases
  const govPlaces = new Set([...low.matchAll(/\b(?:state|union|govt\.?|government)\s+of\s+([a-z.]+(?:\s+pradesh|\s+nadu|\s+bengal)?)/g)].flatMap((m) => m[1].replace(/\./g, " ").split(/\s+/)));
  const toks = low.replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((t) => t.length > 1 && !STOP.has(t));
  return { all: new Set(toks), distinctive: new Set(toks.filter((t) => !GENERIC.has(t) && !govPlaces.has(t))) };
}

/** Share of the cited case's distinctive party words present in the candidate title (generic words like "State" don't count). */
export function titleScore(cited: string, candidate: string): number {
  const a = partyTokens(cited);
  const b = partyTokens(candidate).all;
  const base = a.distinctive.size ? a.distinctive : a.all;
  if (!base.size) return 0;
  let hit = 0;
  for (const t of base) if (b.has(t)) hit++;
  return hit / base.size;
}

const normCourt = (c?: string | null) => (c ?? "").toLowerCase().replace(/high court of (judicature (at|for) )?/, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
export function courtMatch(expected?: string | null, actual?: string | null): boolean | null {
  if (!expected || !actual) return null;
  const e = normCourt(expected), a = normCourt(actual);
  if (e.includes("supreme")) return a.includes("supreme");
  const place = e.replace("high court", "").trim().split(" ")[0];
  return !!place && a.includes(place) && a.includes("high");
}

export function yearMatch(expected?: number | null, date?: string | null): { match: boolean | null; diff?: number } {
  const y = Number(String(date ?? "").slice(0, 4));
  if (!expected || !y) return { match: null };
  const diff = Math.abs(expected - y);
  return { match: diff <= 1, diff }; // report year may trail the judgment year by one
}

export interface Candidate { source: "indian_kanoon" | "local_public_repository"; title: string; court?: string; date?: string; url?: string; tid?: string; headline?: string; documentId?: string;
  scores?: { title: number; court: boolean | null; year: boolean | null; yearDiff?: number } }

export interface VerifyOutcome {
  status: "VERIFIED" | "PARTIALLY_VERIFIED" | "NOT_FOUND" | "CONFLICTING_SOURCES" | "MANUAL_REVIEW_REQUIRED";
  best?: Candidate; candidates: Candidate[]; reasons: string[]; limitations: string[]; query?: string; costInr: number; sourcesChecked: string[];
}

export function decide(cite: { caseName?: string | null; citation?: string | null; court?: string | null; year?: number | null }, cands: Candidate[]): Pick<VerifyOutcome, "status" | "best" | "reasons"> {
  const nameForMatch = cite.caseName ?? "";
  for (const c of cands) {
    const ym = yearMatch(cite.year, c.date);
    c.scores = { title: nameForMatch ? titleScore(nameForMatch, c.title) : 0, court: courtMatch(cite.court, c.court), year: ym.match, yearDiff: ym.diff };
  }
  if (!cands.length) return { status: "NOT_FOUND", reasons: ["no matching judgment returned by the sources checked"] };
  if (!nameForMatch) {
    return { status: "MANUAL_REVIEW_REQUIRED", best: cands[0], reasons: ["no case name was extracted with this citation, so the title cannot be matched automatically"] };
  }
  const strong = cands.filter((c) => c.scores!.title >= 0.75).sort((a, b) => b.scores!.title - a.scores!.title || Number(b.scores!.year === true) - Number(a.scores!.year === true));
  if (!strong.length) {
    const best = [...cands].sort((a, b) => b.scores!.title - a.scores!.title)[0];
    return best.scores!.title >= 0.4
      ? { status: "MANUAL_REVIEW_REQUIRED", best, reasons: [`closest title only partially matches (${Math.round(best.scores!.title * 100)}% of party names)`] }
      : { status: "NOT_FOUND", reasons: ["results were returned but none matched the cited party names"] };
  }
  const consistent = strong.filter((c) => c.scores!.court !== false && c.scores!.year !== false);
  const best = consistent[0] ?? strong[0];
  const conflicting = strong.filter((c) => c !== best && c.scores!.title >= 0.9 && c.date && best.date && c.date.slice(0, 4) !== best.date.slice(0, 4)
    && c.court && best.court && normCourt(c.court) !== normCourt(best.court));
  const reasons = [`party names match ${Math.round(best.scores!.title * 100)}%`];
  if (best.scores!.court === true) reasons.push(`court matches (${best.court})`); else if (best.scores!.court === false) reasons.push(`court differs: citation implies ${cite.court}, source says ${best.court}`); else reasons.push("court could not be compared (not implied by the citation)");
  if (best.scores!.year === true) reasons.push(`year matches (${best.date?.slice(0, 4)}${best.scores!.yearDiff ? ", within one year of the report year" : ""})`);
  else if (best.scores!.year === false) reasons.push(`year differs: citation ${cite.year}, source ${best.date?.slice(0, 4)}`); else reasons.push("year could not be compared");
  const localVsIk = strong.some((c) => c.source === "local_public_repository") && strong.some((c) => c.source === "indian_kanoon")
    && new Set(strong.map((c) => c.date?.slice(0, 4)).filter(Boolean)).size > 1;
  if (conflicting.length || localVsIk) {
    reasons.push("another strongly matching source gives a different court/date");
    return { status: "CONFLICTING_SOURCES", best, reasons };
  }
  if (best.scores!.court === false || best.scores!.year === false) return { status: "PARTIALLY_VERIFIED", best, reasons };
  if (best.scores!.court === true || best.scores!.year === true) return { status: "VERIFIED", best, reasons };
  return { status: "PARTIALLY_VERIFIED", best, reasons: [...reasons, "only the title could be matched"] };
}

const BASE_LIMITS = [
  "Matches the citation's party names, court and year against source metadata; it does not confirm that a quoted passage or proposition appears in the judgment.",
  "Reporter page numbers (e.g. SCC page) are not checked: Indian Kanoon does not expose reporter pagination.",
];

export async function verifyCitation(cite: { caseName?: string | null; citation?: string | null; court?: string | null; year?: number | null }, opts: { allowPaid: boolean }): Promise<VerifyOutcome> {
  const cands: Candidate[] = [];
  const sourcesChecked: string[] = ["local_public_repository"];
  const limitations = [...BASE_LIMITS];
  let costInr = 0;
  let query: string | undefined;

  const or: any[] = [];
  if (cite.citation) or.push({ citation: cite.citation });
  const pt = cite.caseName ? [...partyTokens(cite.caseName).distinctive].slice(0, 3) : [];
  if (pt.length) or.push({ $and: pt.map((t) => ({ title: { $regex: `\\b${t.replace(/[^a-z0-9]/g, "")}\\b`, $options: "i" } })) });
  if (or.length) {
    const local = await Doc.find({ repo: "public", approval: "approved", deletedAt: null, $or: or }).select("title court decisionDate year sourceUrl citation").limit(5).lean();
    for (const d of local) cands.push({ source: "local_public_repository", title: d.title, court: d.court ?? undefined,
      date: d.decisionDate ? d.decisionDate.toISOString().slice(0, 10) : d.year ? String(d.year) : undefined, url: d.sourceUrl ?? undefined, documentId: String(d._id) });
  }

  if (!ikEnabled()) limitations.push("Indian Kanoon is not configured on this installation; only the local public repository was checked.");
  else if (!opts.allowPaid) limitations.push("Indian Kanoon was not queried (paid lookups were not authorised for this run).");
  else {
    sourcesChecked.push("indian_kanoon");
    const titleTerm = pt.slice(0, 2).join(" ");
    query = titleTerm
      ? buildQuery({ query: "", title: titleTerm, ...(cite.year ? { fromDate: `1-1-${cite.year - 1}`, toDate: `31-12-${cite.year}` } : {}), ...(cite.court?.includes("Supreme") ? { court: "supremecourt" } : {}) })
      : `"${(cite.citation ?? "").replace(/"/g, "")}"`;
    const out = await ikCall<any>("search", "/search/", { formInput: query, pagenum: 0 });
    costInr += out.costInr;
    for (const d of (out.data.docs ?? []).slice(0, 10)) {
      cands.push({ source: "indian_kanoon", title: plainText(d.title), court: plainText(d.docsource), date: d.publishdate, tid: String(d.tid),
        url: `https://indiankanoon.org/doc/${d.tid}/`, headline: plainText(safeHeadline(String(d.headline ?? ""))) });
    }
  }
  const dec = decide(cite, cands);
  if (dec.status === "NOT_FOUND" && sourcesChecked.length === 1) limitations.push("NOT FOUND here means not found in the local repository only.");
  return { ...dec, candidates: cands, limitations, query, costInr, sourcesChecked };
}
