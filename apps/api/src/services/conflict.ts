/**
 * Conflict-of-interest screening for shared legal materials.
 *
 * Question asked: does the requesting advocate act, in an ACTIVE matter, for a party that is on the other side
 * of the contributor's client (or against the contributor's client) in the matter the material came from?
 *
 * Rules (documented; an automated name match is never presented as a definitive legal conflict):
 *   conflict  – exact normalised name match (≥ 2 name tokens) on an adverse side AND the matters are related
 *               (same FIR number or same case number). Access is blocked automatically; the requester may ask for
 *               an authorised review, which can dismiss a false match.
 *   possible  – exact match without a related-matter link, a single-token exact match, or a close (fuzzy) match.
 *               Sent to human review (owner decides, administrator can review the match).
 *   clear     – no adverse match.
 * Generic parties ("State of …", "Union of India", "Government", police) are ignored: they appear in thousands of
 * unrelated matters. Results disclose only the REQUESTER'S OWN matters, never the contributor's case details.
 */
import { Case, ConflictCheck, Types } from "../models/index.js";

const TITLES = /\b(sri|shri|smt|kum|kumari|mr|mrs|ms|miss|dr|m\/s|ms\/|messrs|late|adv|advocate|and\s+others|and\s+another|ors|anr|others|another)\b\.?/gi;
const GENERIC = /^(the\s+)?(state(\s+of\s+[a-z ]+)?|union\s+of\s+india|government(\s+of\s+[a-z ]+)?|govt(\s+of\s+[a-z ]+)?|the\s+people|police|station\s+house\s+officer|cbi|central\s+bureau\s+of\s+investigation|directorate\s+of\s+enforcement|public\s+prosecutor|complainant|accused|petitioner|respondent|unknown|na|nil)$/i;

export function normName(n?: string | null): string {
  return (n ?? "").toLowerCase().replace(TITLES, " ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}
export const isGeneric = (n?: string | null) => !normName(n) || GENERIC.test(normName(n));

export function nameMatch(a?: string | null, b?: string | null): { kind: "exact" | "fuzzy" | "none"; tokens: number; score: number } {
  const x = normName(a), y = normName(b);
  if (!x || !y || isGeneric(a) || isGeneric(b)) return { kind: "none", tokens: 0, score: 0 };
  if (x === y) return { kind: "exact", tokens: x.split(" ").length, score: 1 };
  const A = new Set(x.split(" ").filter((t) => t.length > 1)), B = new Set(y.split(" ").filter((t) => t.length > 1));
  const inter = [...A].filter((t) => B.has(t)).length;
  const jac = inter / Math.max(1, new Set([...A, ...B]).size);
  const containment = inter >= 2 && (inter === A.size || inter === B.size);
  return jac >= 0.6 || containment ? { kind: "fuzzy", tokens: inter, score: Math.round(jac * 100) / 100 } : { kind: "none", tokens: inter, score: jac };
}

export interface Parties { client?: string | null; opposingParty?: string | null; firNumber?: string | null; caseNumber?: string | null; caseId?: unknown }

const norm = (s?: string | null) => (s ?? "").toLowerCase().replace(/\s+/g, "");

/** Screens the requester's own active matters against the given parties. */
export async function screen(requesterId: string, target: Parties) {
  const mine = await Case.find({ status: "active", $or: [{ ownerId: requesterId }, { members: requesterId }] })
    .select("title client opposingParty firNumber caseNumber").lean();
  const matches: any[] = [];
  for (const c of mine) {
    if (target.caseId && String(c._id) === String(target.caseId)) continue; // the same matter is not adverse to itself
    const related = !!((target.firNumber && c.firNumber && norm(target.firNumber) === norm(c.firNumber)) ||
      (target.caseNumber && c.caseNumber && norm(target.caseNumber) === norm(c.caseNumber)));
    const checks: [string, string | undefined | null, string | undefined | null, string][] = [
      ["you act for a party with the same name as the opposing party in the contributor's matter", c.client, target.opposingParty, "requester_client_vs_target_opponent"],
      ["you act against a party with the same name as the contributor's client", c.opposingParty, target.client, "requester_opponent_vs_target_client"],
    ];
    for (const [reason, mineName, theirName, rule] of checks) {
      const m = nameMatch(mineName, theirName);
      if (m.kind === "none") continue;
      const verified = m.kind === "exact" && m.tokens >= 2 && related;
      matches.push({
        level: verified ? "conflict" : "possible", rule, match: m.kind, score: m.score, relatedMatter: related,
        yourMatter: { id: String(c._id), title: c.title, caseNumber: c.caseNumber }, yourPartyName: mineName,
        reason: `${reason}${m.kind === "fuzzy" ? " (similar, not identical, name)" : ""}${related ? "; the matters share an FIR/case number" : ""}`,
      });
    }
    if (related && !matches.some((x) => x.yourMatter.id === String(c._id))) {
      matches.push({ level: "possible", rule: "related_matter", match: "none", score: 0, relatedMatter: true,
        yourMatter: { id: String(c._id), title: c.title, caseNumber: c.caseNumber }, reason: "your active matter shares an FIR/case number with the contributor's matter; sides could not be compared" });
    }
  }
  const result = matches.some((m) => m.level === "conflict") ? "conflict" : matches.length ? "possible" : "clear";
  return { result: result as "clear" | "possible" | "conflict", matches, mattersScreened: mine.length };
}

/** Screens for a share request, honouring earlier authorised reviews that dismissed the same match. */
export async function screenForContribution(requesterId: string, contributionId: string, target: Parties) {
  const s = await screen(requesterId, target);
  if (s.result !== "clear") {
    const dismissed = await ConflictCheck.findOne({ requesterId, contributionId, "review.status": "dismissed" }).sort({ updatedAt: -1 }).lean();
    if (dismissed) {
      const sig = (ms: any[]) => ms.map((m) => `${m.rule}:${m.yourMatter.id}`).sort().join("|");
      if (sig(dismissed.matches ?? []) === sig(s.matches)) {
        return { ...s, result: "clear" as const, priorReview: { id: String(dismissed._id), note: dismissed.review?.note, reviewedAt: dismissed.review?.at } };
      }
    }
  }
  const check = await ConflictCheck.create({ requesterId, contributionId: new Types.ObjectId(contributionId), purpose: "share_request",
    input: { screenedMatters: s.mattersScreened }, result: s.result, matches: s.matches });
  return { ...s, checkId: String(check._id) };
}
