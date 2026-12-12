/** Feed validation (SPEC 3) and the candidate filter (SPEC 5), producing compact rows (SPEC 6.6). */
import { createHash } from 'node:crypto';
import { classifyRole, titleNamesOtherYear } from './classify.js';
import { classifyLocations, locationUnclear, locsCompatible } from './locations.js';
import { matchTitle, normCompany, normTitle, normUrl } from './normalize.js';
import { platformOf, SHORTLINK_HOST, validApplyUrl } from './platform.js';
import { requisitionKey } from './reqkey.js';
import { parseTerms, seasonsOf, termLabel, termsCompatible, termsOk, type Season, type Term } from './terms.js';
import type { Platform, SourceName, Specialty } from './types.js';

export type Sponsorship = 'citizenship' | 'no-sponsorship' | 'offers';

export interface DisplayLoc {
  text: string;
  state?: string;
  remote: boolean;
  us: boolean;
  preferred: boolean;
}

/** Display payload kept only for rows below their expiry boundary (SPEC 6.6, 6.7). */
export interface Display {
  company: string;
  title: string;
  applyUrl?: string;
  platform: Platform;
  locs: DisplayLoc[];
  terms: string[];
  specialty: Specialty;
  sponsorship?: Sponsorship;
  /** Recognized degree labels; absent when unknown. */
  degrees?: string[];
  /** A bare "Remote" was resolved to the US. */
  remoteCountry: boolean;
  locationUnclear: boolean;
  /**
   * Earliest posting date (ms) of a closed earlier listing of the same role in this source's
   * body. Present only for a repost (SPEC 6.9).
   */
  repostOf?: number;
  /** Closed row inputs for rechecking a later edit. */
  repostMatch?: { locs: string[]; terms: Term[] };
}

/** Identity and matching inputs kept for every listed candidate (SPEC 6.6). */
export interface Row {
  member: string;
  source: SourceName;
  /** `req:<key>`, `url:<sha256>` or `member:<member>` for Simplify; null for shortlinks. */
  groupId: string | null;
  company: string;
  title: string;
  /** Sorted, unique resolved US location keys. */
  locs: string[];
  seasons: Season[];
  /** Source-reported `date_posted` (ms). */
  postedAt: number | null;
  /** `date_posted ?? date_updated` (ms), the age input. */
  ageInput: number | null;
  display?: Display;
}

export type CompactRow = [string, string | null, string, string, string[], Season[], number | null, number | null];

export function compactRow(r: Row): CompactRow {
  return [r.member, r.groupId, r.company, r.title, r.locs, r.seasons, r.postedAt, r.ageInput];
}

export function expandRow(c: CompactRow): Row {
  const [member, groupId, company, title, locs, seasons, postedAt, ageInput] = c;
  return { member, source: sourceOf(member), groupId, company, title, locs, seasons, postedAt, ageInput };
}

export function sourceOf(member: string): SourceName {
  return member.startsWith('vansh:') ? 'vansh' : 'simplify';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isStr = (x: unknown): x is string => typeof x === 'string';
const MIN_EPOCH_S = 946_684_800; // 2000-01-01
const MAX_EPOCH_S = 4_102_444_800; // 2100-01-01

/** Epoch seconds to ms, or null when missing or malformed (SPEC 3). */
export function epochMs(x: unknown): number | null {
  if (typeof x !== 'number' || !Number.isInteger(x) || x < MIN_EPOCH_S || x > MAX_EPOCH_S) return null;
  return x * 1000;
}

/** A clean string array, or undefined for missing, mixed-type or empty arrays. */
function stringList(x: unknown): string[] | undefined {
  if (!Array.isArray(x) || !x.every(isStr)) return undefined;
  const out = x.map((s) => s.trim()).filter(Boolean);
  return out.length ? out : undefined;
}

const DEGREE_LABELS = new Map(
  ["Bachelor's", "Master's", 'PhD', 'MBA', "Associate's", 'JD', 'MD', 'PharmD', 'DO', 'Incomplete', 'Certificate', 'Bootcamp'].map((d) => [
    d.toLowerCase(),
    d,
  ]),
);

const SPONSORSHIP: Record<string, Sponsorship> = {
  'U.S. Citizenship is Required': 'citizenship',
  'Does Not Offer Sponsorship': 'no-sponsorship',
  'Offers Sponsorship': 'offers',
};

/** A record with core fields of the right types (SPEC 3). */
export function isCoreRow(r: unknown): r is Record<string, unknown> & { id: string } {
  if (typeof r !== 'object' || r === null) return false;
  const o = r as Record<string, unknown>;
  return (
    isStr(o.id) && UUID.test(o.id) &&
    isStr(o.company_name) && isStr(o.title) && isStr(o.url) &&
    Array.isArray(o.locations) && o.locations.every(isStr) &&
    typeof o.active === 'boolean' && typeof o.is_visible === 'boolean'
  );
}

function fallbackGroupId(member: string, applyUrl: string | undefined): string {
  if (!applyUrl) return `member:${member}`;
  return `url:${createHash('sha256').update(normUrl(applyUrl)).digest('hex')}`;
}

function validShortlink(url: string): string | undefined {
  const v = validApplyUrl(url);
  if (!v) return undefined;
  const u = new URL(v);
  if (u.protocol !== 'https:' || u.hostname !== SHORTLINK_HOST || u.port !== '') return undefined;
  if (u.pathname.split('/').filter(Boolean).length !== 1) return undefined;
  return v;
}

export type FilterReason = 'closed' | 'term' | 'title-year' | 'not-us' | 'role' | 'degree';

/** A record's terms: Simplify `terms`, or the vanshb03 `season` in 2027. */
function termsOf(source: SourceName, r: Record<string, unknown>): Term[] {
  if (source === 'simplify') return parseTerms(stringList(r.terms) ?? []);
  return isStr(r.season) ? parseTerms([r.season], 2027) : [];
}

/** Apply the candidate filter to one well-formed record. */
export function toRow(source: SourceName, r: Record<string, unknown> & { id: string }): Row | FilterReason {
  if (r.active !== true || r.is_visible !== true) return 'closed';
  const title = (r.title as string).trim();
  const company = (r.company_name as string).trim();

  const terms = termsOf(source, r);
  if (!termsOk(terms)) return 'term';
  if (titleNamesOtherYear(title)) return 'title-year';

  const locs = classifyLocations(r.locations as string[]);
  const us = locs.filter((l) => l.us);
  if (us.length === 0) return 'not-us';

  const category = source === 'simplify' && isStr(r.category) && r.category.trim() ? r.category.trim() : undefined;
  const role = classifyRole(title, category);
  if (!role.ok) return 'role';

  let degrees: string[] | undefined;
  if (source === 'simplify') {
    const raw = stringList(r.degrees);
    const known = raw?.map((d) => DEGREE_LABELS.get(d.toLowerCase())).filter((d): d is string => !!d);
    degrees = known && known.length ? [...new Set(known)] : undefined;
    if (degrees && !degrees.includes("Bachelor's")) return 'degree';
  }

  const member = `${source}:${r.id}`;
  const rawUrl = (r.url as string).trim();
  const applyUrl = source === 'simplify' ? validApplyUrl(rawUrl) : validShortlink(rawUrl);
  let groupId: string | null = null;
  if (source === 'simplify') {
    const key = applyUrl ? requisitionKey(applyUrl) : undefined;
    groupId = key ? `req:${key}` : fallbackGroupId(member, applyUrl);
  }
  const postedAt = epochMs(r.date_posted);
  const updatedAt = epochMs(r.date_updated);
  const sponsorship = isStr(r.sponsorship) ? SPONSORSHIP[r.sponsorship.trim()] : undefined;

  const display: Display = {
    company,
    title,
    platform: applyUrl ? platformOf(applyUrl) : 'Unknown',
    locs: locs.map((l) => ({ text: l.text, ...(l.state ? { state: l.state } : {}), remote: l.remote, us: l.us, preferred: l.preferred })),
    terms: terms.map(termLabel),
    specialty: role.specialty,
    remoteCountry: us.some((l) => l.remoteCountryUnknown),
    locationUnclear: locationUnclear(locs),
  };
  if (applyUrl) display.applyUrl = applyUrl;
  if (sponsorship) display.sponsorship = sponsorship;
  if (degrees) display.degrees = degrees;

  return {
    member,
    source,
    groupId,
    company: normCompany(company),
    title: normTitle(title),
    locs: [...new Set(us.map((l) => l.key))].sort(),
    seasons: seasonsOf(terms),
    postedAt,
    ageInput: postedAt ?? updatedAt,
    display,
  };
}

export interface ParsedBody {
  rows: Row[];
  total: number;
  malformed: number;
  activeVisible: number;
  filtered: Partial<Record<FilterReason, number>>;
}

export class FeedRejected extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

/** Validate and filter a feed body. Throws FeedRejected when the body is not acceptable. */
export function parseBody(source: SourceName, body: string): ParsedBody {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new FeedRejected('bad-json');
  }
  if (!Array.isArray(data) || data.length === 0) throw new FeedRejected('not-array');
  // Count every valid UUID, whatever the row's other fields, so a duplicate with a
  // malformed field still takes its twin down with it (SPEC 3).
  const counts = new Map<string, number>();
  const idOf = (r: unknown): string | undefined => {
    const id = typeof r === 'object' && r !== null ? (r as Record<string, unknown>).id : undefined;
    return isStr(id) && UUID.test(id) ? id.toLowerCase() : undefined;
  };
  for (const r of data) {
    const id = idOf(r);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  let malformed = 0;
  let activeVisible = 0;
  const rows: Row[] = [];
  const accepted: { row: Row; terms: Term[] }[] = [];
  const closed: (Record<string, unknown> & { id: string })[] = [];
  const filtered: Partial<Record<FilterReason, number>> = {};
  for (const r of data) {
    // Every row sharing a duplicated ID counts as malformed (SPEC 3).
    if (!isCoreRow(r) || counts.get(r.id.toLowerCase())! > 1) {
      malformed++;
      continue;
    }
    if (r.active === true && r.is_visible === true) activeVisible++;
    else if (r.active === false && r.is_visible === true) closed.push(r);
    const out = toRow(source, r);
    if (typeof out === 'string') filtered[out] = (filtered[out] ?? 0) + 1;
    else {
      rows.push(out);
      accepted.push({ row: out, terms: termsOf(source, r) });
    }
  }
  if ((data.length - malformed) / data.length < 0.95) throw new FeedRejected('schema');
  markReposts(accepted, closed, source);
  return { rows, total: data.length, malformed, activeVisible, filtered };
}

/**
 * The revision of what parseBody derives from a body. A stored snapshot from another
 * revision lacks derived fields, so the next fetch is unconditional (SPEC 6.6, 6.9).
 */
export const PARSE_REVISION = 3;

/** A repost's closed twin was posted at least a day before it and at most 180 days before. */
export const REPOST_MIN_GAP_MS = 24 * 3_600_000;
export const REPOST_LOOKBACK_MS = 180 * 24 * 3_600_000;

export const repostGapOk = (postedAt: number, firstAt: number) => {
  const gap = postedAt - firstAt;
  return gap >= REPOST_MIN_GAP_MS && gap <= REPOST_LOOKBACK_MS;
};

/**
 * Mark each accepted row that re-lists a closed row of the same body (SPEC 6.9): same normalized
 * company and match title, compatible US locations and terms, and an earlier posting date
 * within the lookback. Records the earliest such date in the row's display.
 */
function markReposts(accepted: readonly { row: Row; terms: Term[] }[], closed: readonly (Record<string, unknown> & { id: string })[], source: SourceName): void {
  const byKey = new Map<string, { row: Row; terms: Term[] }[]>();
  for (const a of accepted) {
    const mt = matchTitle(a.row.title);
    if (!a.row.company || !mt || a.row.postedAt === null || !a.row.display) continue;
    const k = `${a.row.company}\u0000${mt}`;
    const list = byKey.get(k);
    if (list) list.push(a);
    else byKey.set(k, [a]);
  }
  if (byKey.size === 0) return;
  for (const c of closed) {
    const list = byKey.get(`${normCompany((c.company_name as string).trim())}\u0000${matchTitle(normTitle((c.title as string).trim()))}`);
    if (!list) continue;
    const postedAt = epochMs(c.date_posted);
    if (postedAt === null) continue;
    const locs = [...new Set(classifyLocations(c.locations as string[]).filter((l) => l.us).map((l) => l.key))].sort();
    if (locs.length === 0) continue;
    const terms = termsOf(source, c);
    for (const a of list) {
      if (!repostGapOk(a.row.postedAt!, postedAt)) continue;
      if (!locsCompatible(a.row.locs, locs) || !termsCompatible(a.terms, terms)) continue;
      const d = a.row.display!;
      if (d.repostOf === undefined || postedAt < d.repostOf) {
        d.repostOf = postedAt;
        d.repostMatch = { locs, terms };
      }
    }
  }
}

/** Low-count tracker for the shrink rule (SPEC 3). */
export interface LowTracker {
  count: number;
  firstAt: number;
  seen: number;
}

export type ShrinkResult = { ok: true } | { ok: false; code: 'too-few' | 'shrunk'; low?: LowTracker };

export const SHRINK_SPAN_MS = 60 * 60_000;

/**
 * The shrink check. `baseline` is the active-visible count of the last accepted body
 * (undefined at bootstrap). A passing result clears the tracker.
 */
export function shrinkCheck(count: number, baseline: number | undefined, low: LowTracker | undefined, now: number): ShrinkResult {
  if (baseline === undefined) return count >= 50 ? { ok: true } : { ok: false, code: 'too-few' };
  if (count >= baseline / 2) return { ok: true };
  let next: LowTracker;
  if (low && Math.abs(count - low.count) <= low.count * 0.1) next = { count: low.count, firstAt: low.firstAt, seen: low.seen + 1 };
  else next = { count, firstAt: now, seen: 1 };
  if (next.seen >= 3 && now - next.firstAt >= SHRINK_SPAN_MS) return { ok: true };
  return { ok: false, code: 'shrunk', low: next };
}
