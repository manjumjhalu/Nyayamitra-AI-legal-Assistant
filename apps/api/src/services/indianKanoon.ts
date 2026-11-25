/**
 * Indian Kanoon API client (https://api.indiankanoon.org/documentation/).
 *
 * Verified against the live API on 2026-11-25:
 *   - auth header `Authorization: Token <token>`, POST, `Accept: application/json`
 *   - court/date filters go INSIDE formInput (e.g. "bail doctypes:karnataka fromdate:1-1-2024");
 *     a separate `doctypes=` URL parameter is ignored
 *   - /origdoc/ returns JSON {"Content-Type": "...", "doc": "<base64>"}; court copies may be PDF or HTML
 *
 * Every call is paid (₹ per request), so responses are cached in MongoDB, calls are counted against a
 * daily cap (INDIANKANOON_DAILY_CALL_LIMIT), and each paid call is audit-logged with its cost.
 * Terms require "powered by IKanoon" attribution wherever this content is shown or used for RAG.
 */
import { config } from "../config.js";
import { HttpError } from "../middleware/auth.js";
import { IkCache, IkUsage } from "../models/index.js";
import { describeFetchError } from "./aiClient.js";

const BASE = "https://api.indiankanoon.org";
export const IK_PRICES_INR = { search: 0.5, doc: 0.2, origdoc: 0.5, docmeta: 0.02, docfragment: 0.05 } as const;
type Endpoint = keyof typeof IK_PRICES_INR;
const CACHE_TTL_DAYS: Record<Endpoint, number> = { search: 1, doc: 90, origdoc: 90, docmeta: 90, docfragment: 30 };

export const ikEnabled = () => Boolean(config.ikToken);
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in local time

export async function usageToday() {
  const u = await IkUsage.findOne({ day: today() }).lean();
  return { day: today(), calls: u?.calls ?? 0, costInr: Math.round((u?.costInr ?? 0) * 100) / 100, limit: config.ikDailyLimit, byEndpoint: u?.byEndpoint ?? {} };
}

async function reserveCall(ep: Endpoint) {
  const cost = IK_PRICES_INR[ep];
  // atomic check-and-increment so concurrent users can't overshoot the daily cap
  const u = await IkUsage.findOneAndUpdate(
    { day: today(), calls: { $lt: config.ikDailyLimit } },
    { $inc: { calls: 1, costInr: cost, [`byEndpoint.${ep}`]: 1 } },
    { upsert: false, returnDocument: "after" },
  ).catch(() => null);
  if (u) return;
  const existing = await IkUsage.findOne({ day: today() });
  if (existing && existing.calls >= config.ikDailyLimit)
    throw new HttpError(429, `Indian Kanoon daily call limit reached (${config.ikDailyLimit}). Raise INDIANKANOON_DAILY_CALL_LIMIT in .env if intended.`);
  await IkUsage.updateOne({ day: today() }, { $inc: { calls: 1, costInr: cost, [`byEndpoint.${ep}`]: 1 } }, { upsert: true });
}

export interface IkResult<T> { data: T; cached: boolean; costInr: number }

export async function ikCall<T = any>(ep: Endpoint, path: string, params: Record<string, string | number | undefined> = {}): Promise<IkResult<T>> {
  if (!ikEnabled()) throw new HttpError(503, "Indian Kanoon integration is not configured (INDIANKANOON_API_TOKEN missing)");
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString();
  const url = `${BASE}${path}${qs ? `?${qs}` : ""}`;
  const key = `${ep}|${path}|${qs}`;
  const hit = await IkCache.findOne({ key }).lean();
  if (hit && (!hit.expiresAt || hit.expiresAt > new Date())) return { data: hit.body as T, cached: true, costInr: 0 };

  await reserveCall(ep);
  let r: Response;
  try {
    r = await fetch(url, { method: "POST", headers: { Authorization: `Token ${config.ikToken}`, Accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    throw new HttpError(502, `Indian Kanoon unreachable: ${describeFetchError(e)}`);
  }
  const text = await r.text();
  if (r.status === 403) throw new HttpError(502, "Indian Kanoon rejected the API token (403). Check INDIANKANOON_API_TOKEN or account balance.");
  if (!r.ok) throw new HttpError(502, `Indian Kanoon error ${r.status}: ${text.slice(0, 200)}`);
  let data: any;
  try { data = JSON.parse(text); } catch { throw new HttpError(502, "Indian Kanoon returned a non-JSON response"); }
  if (data?.errmsg) throw new HttpError(502, `Indian Kanoon: ${data.errmsg}`); // e.g. insufficient balance
  await IkCache.updateOne({ key }, { $set: { key, endpoint: ep, body: data, expiresAt: new Date(Date.now() + CACHE_TTL_DAYS[ep] * 86400_000) } }, { upsert: true });
  return { data: data as T, cached: false, costInr: IK_PRICES_INR[ep] };
}

/** Case categories map to a required phrase in the query (shown to the user via the returned formInput). */
export const IK_CATEGORIES: Record<string, { label: string; term: string }> = {
  criminal: { label: "Criminal", term: '"criminal"' },
  civil: { label: "Civil", term: '"civil"' },
  constitutional: { label: "Constitutional (Art. 226 / 32)", term: '"Article 226"' },
  bail: { label: "Bail matters", term: '"bail"' },
  property: { label: "Property disputes", term: '"property"' },
  cybercrime: { label: "Cybercrime (IT Act)", term: '"Information Technology Act"' },
  ipc: { label: "IPC cases", term: '"Indian Penal Code"' },
  bns: { label: "BNS cases", term: '"Bharatiya Nyaya Sanhita"' },
};

/** Builds formInput with the in-query filter syntax the API actually honours. */
export function buildQuery(q: { query: string; court?: string; fromDate?: string; toDate?: string; title?: string; cite?: string; author?: string; category?: string; year?: number }) {
  const toIk = (d?: string) => {
    if (!d) return undefined;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d); // accept ISO from <input type=date>
    return m ? `${Number(m[3])}-${Number(m[2])}-${m[1]}` : d;
  };
  const parts = [q.query.trim()];
  if (q.category && IK_CATEGORIES[q.category]) parts.push(IK_CATEGORIES[q.category].term);
  if (q.year && !q.fromDate && !q.toDate) { q = { ...q, fromDate: `1-1-${q.year}`, toDate: `31-12-${q.year}` }; }
  if (q.court) parts.push(`doctypes:${q.court}`);
  if (q.fromDate) parts.push(`fromdate:${toIk(q.fromDate)}`);
  if (q.toDate) parts.push(`todate:${toIk(q.toDate)}`);
  if (q.title) parts.push(`title:${/\s/.test(q.title.trim()) ? `"${q.title.trim()}"` : q.title.trim()}`);
  if (q.cite) parts.push(`cite:${q.cite}`);
  if (q.author) parts.push(`author:${q.author}`);
  return parts.filter(Boolean).join(" ");
}

/** Titles come back with highlight markup (e.g. "The <b>State</b> Of Bihar"); store and show plain text only. */
export function plainText(s: unknown): string {
  return String(s ?? "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}

/** Only <b> survives in search headlines; everything else is stripped (rendered as HTML in the UI). */
export function safeHeadline(h: string) {
  return h.replace(/<(?!\/?b>)[^>]*>/gi, "").replace(/\s+/g, " ").trim().slice(0, 600);
}

export const IK_COURTS: Record<string, string> = {
  supremecourt: "Supreme Court of India", judgments: "All courts", highcourts: "All High Courts", karnataka: "Karnataka High Court",
  delhi: "Delhi High Court", bombay: "Bombay High Court", chennai: "Madras High Court", kolkata: "Calcutta High Court",
  allahabad: "Allahabad High Court", kerala: "Kerala High Court", gujarat: "Gujarat High Court", madhyapradesh: "Madhya Pradesh High Court",
  punjab: "Punjab & Haryana High Court", rajasthan: "Rajasthan High Court", andhra: "Andhra Pradesh High Court", patna: "Patna High Court",
  orissa: "Orissa High Court", gauhati: "Gauhati High Court", jharkhand: "Jharkhand High Court", chattisgarh: "Chhattisgarh High Court",
  himachal_pradesh: "Himachal Pradesh High Court", uttaranchal: "Uttarakhand High Court", jammu: "Jammu & Kashmir High Court",
  delhidc: "Delhi District Courts", tribunals: "All tribunals", laws: "Central Acts & Rules",
};
