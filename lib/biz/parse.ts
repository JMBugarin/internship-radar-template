/** Source parsers for the business board (SPEC 16.1). Each returns kept rows, or throws on a format change. */
import { classifyLocation, classifyLocations } from '../locations.js';
import { validApplyUrl } from '../platform.js';
import { pacificParts, pacificToUtc } from '../time.js';
import { bizTerms, classifyBizRole } from './classify.js';
import type { BizRow } from './types.js';

export interface RawBiz {
  key: string;
  company: string;
  title: string;
  locations: string[];
  terms: string[];
  category?: string;
  posted?: number;
  url?: string;
  /** The source states the role is remote. */
  remote?: boolean;
}

export class FormatError extends Error {}

const MAX_TEXT = 300;
const MAX_URL = 2048;
/** A body with more malformed records than this share is a format change, not bad rows. */
export const MALFORMED_SHARE = 0.02;

function clean(s: unknown): string {
  return typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
}

/** Links are never shortened: an oversized link is no link. */
export function cleanUrl(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  return t.length > 0 && t.length <= MAX_URL ? validApplyUrl(t) : undefined;
}

function checkMalformed(bad: number, total: number): void {
  if (total > 0 && bad / total > MALFORMED_SHARE) throw new FormatError('format');
}

/** A real YYYY-MM-DD date as noon Pacific, so it shows the same calendar day everywhere in the US. */
export function isoDay(s: unknown): number | undefined {
  const m = typeof s === 'string' ? s.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
  if (!m) return undefined;
  return calendarDay(Number(m[1]), Number(m[2]), Number(m[3]));
}

function calendarDay(year: number, month: number, day: number): number | undefined {
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const t = pacificToUtc(year, month, day, 12, 0);
  const p = pacificParts(t);
  return p.year === year && p.month === month && p.day === day ? t : undefined;
}

/** Apply the shared filter to one raw row. US locations, or no known location. */
export function keep(raw: RawBiz): BizRow | undefined {
  if (!raw.company || !raw.title) return undefined;
  const role = classifyBizRole(raw.title, raw.category);
  if (role.kind === 'drop') return undefined;
  const terms = bizTerms(raw.terms, raw.title);
  if (!terms.ok) return undefined;
  const locs = classifyLocations(raw.locations).map((loc) => {
    if (!loc.remote || !loc.key.startsWith('?')) return loc;
    const place = loc.text.replace(/^remote\b(?:\s+(?:in|from|within))?[\s,:–—()-]*/i, '').replace(/\)$/, '');
    const resolved = classifyLocation(place);
    return resolved.key.startsWith('?') ? loc : { ...resolved, text: loc.text, remote: true };
  });
  const us = locs.filter((l) => l.us && !l.remoteCountryUnknown);
  const known = locs.filter((l) => !l.key.startsWith('?') && !l.remoteCountryUnknown);
  if (known.length > 0 && us.length === 0) return undefined;
  const remote = us.some((l) => l.remote) || (raw.remote === true && us.length > 0);
  const shown = us.length > 0 ? us : locs;
  const row: BizRow = {
    key: raw.key,
    company: raw.company,
    title: raw.title,
    family: role.family,
    locations: shown.map((l) => l.text).slice(0, 12),
    states: [...new Set(us.flatMap((l) => (l.state ? [l.state] : [])))].sort(),
    remote,
    locKeys: [...new Set(us.map((l) => l.key))].sort(),
    terms: terms.labels,
  };
  if (raw.posted !== undefined) row.postedAt = raw.posted;
  const url = cleanUrl(raw.url);
  if (url) row.applyUrl = url;
  return row;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);

export function parseCoawp(body: string): BizRow[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new FormatError('format');
  }
  if (!Array.isArray(data)) throw new FormatError('format');
  const raws: RawBiz[] = [];
  let bad = 0;
  for (const x of data as Record<string, unknown>[]) {
    const ok = x && typeof x === 'object' && isStr(x.id) && isStr(x.company) && isStr(x.title) && isStr(x.type)
      && isStrArr(x.locations) && isStrArr(x.terms) && isStr(x.posted) && isStr(x.apply_url)
      && (x.category === undefined || isStr(x.category)) && (x.work_mode === undefined || isStr(x.work_mode));
    const posted = isoDay(x?.posted);
    if (!ok || !clean(x.id) || !clean(x.company) || !clean(x.title) || !clean(x.type)
      || !clean(x.apply_url) || (clean(x.posted) && posted === undefined)) {
      bad++;
      continue;
    }
    if (x.type !== 'internship' && x.type !== 'co_op') continue;
    const raw: RawBiz = {
      key: clean(x.id),
      company: clean(x.company),
      title: clean(x.title),
      locations: (x.locations as string[]).map(clean).filter(Boolean),
      terms: (x.terms as string[]).map(clean),
      category: clean(x.category),
      url: x.apply_url as string,
      remote: x.work_mode === 'remote',
    };
    if (posted !== undefined) raw.posted = posted;
    raws.push(raw);
  }
  checkMalformed(bad, data.length);
  return raws.flatMap((r) => keep(r) ?? []);
}

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and newlines. An unterminated quote is a format error. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === '' && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
      wasQuoted = false;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      wasQuoted = false;
    } else if (wasQuoted || c === '"') throw new FormatError('format');
    else field += c;
  }
  if (quoted) throw new FormatError('format');
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

const HEADCOUNT_COLUMNS = ['job_id', 'company', 'title', 'locations', 'remote', 'pay', 'posted', 'last_checked', 'apply_url', 'headcount_url'];

export function parseHeadcount(body: string): BizRow[] {
  const [head, ...rows] = parseCsv(body);
  if (!head || head.length !== HEADCOUNT_COLUMNS.length || head.some((h, i) => h.trim() !== HEADCOUNT_COLUMNS[i])) throw new FormatError('format');
  const raws: RawBiz[] = [];
  let bad = 0;
  for (const r of rows) {
    const get = (n: string) => r[HEADCOUNT_COLUMNS.indexOf(n)] ?? '';
    const posted = get('posted').trim() === '' ? undefined : isoDay(get('posted').trim());
    const checked = get('last_checked').trim();
    if (r.length !== head.length || !get('job_id').trim() || !get('company').trim() || !get('title').trim()
      || (get('posted').trim() && posted === undefined)
      || (checked && (isoDay(checked.slice(0, 10)) === undefined || !Number.isFinite(Date.parse(checked))))) {
      bad++;
      continue;
    }
    const locations = get('locations').split(';').map((s) => s.trim()).filter(Boolean);
    const remote = /^(remote|true|yes|1)$/i.test(get('remote').trim());
    const raw: RawBiz = { key: clean(get('job_id')), company: clean(get('company')), title: clean(get('title')), locations, terms: [], url: get('apply_url'), remote };
    if (remote && locations.length === 0) raw.locations = ['Remote in USA'];
    if (posted !== undefined) raw.posted = posted;
    raws.push(raw);
  }
  checkMalformed(bad, rows.length);
  return raws.flatMap((r) => keep(r) ?? []);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY = 86_400_000;

/**
 * "Dec 17" with no year: the real date in the previous, current or next Pacific year that
 * falls in the window from 60 days before now to 2 days after, nearest to now.
 */
export function monthDay(s: string, now: number): number | undefined {
  const m = s.trim().match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2})$/);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1]!.toLowerCase()) + 1;
  if (month === 0) return undefined;
  const year = pacificParts(now).year;
  const options = [year - 1, year, year + 1]
    .map((y) => calendarDay(y, month, Number(m[2])))
    .filter((t): t is number => t !== undefined && t >= now - 60 * DAY && t <= now + 2 * DAY);
  return options.sort((a, b) => Math.abs(a - now) - Math.abs(b - now))[0];
}

const JOBRIGHT_ROW = /^\|\s*(?:\*{0,2}\[([^\]]+)\]\([^\s)]+\)\*{0,2}|([^|]+))\s*\|\s*\*{0,2}\[((?:[^\[\]]|\[[^\]]*\])+)\]\(([^\s)]+)\)\*{0,2}\s*\|([^|]*)\|([^|]*)\|([^|]*)\|\s*$/;
const label = (text: string) => clean(text.replace(/\*\*/g, '').replace(/\\\|/g, '|'));

const JOBRIGHT_HEAD = /^\|\s*Company\s*\|\s*Job Title\s*\|\s*Location\s*\|\s*Work Model\s*\|\s*Date Posted\s*\|\s*$/i;

/** Jobright README table rows: Company | Job Title | Location | Work Model | Date Posted. "↳" repeats the company. */
export function parseJobright(body: string, now: number): BizRow[] {
  const lines = body.split('\n').map((l) => l.replace(/\r$/, ''));
  const start = lines.findIndex((l) => JOBRIGHT_HEAD.test(l));
  if (start < 0) throw new FormatError('format');
  const raws: RawBiz[] = [];
  let company = '';
  let bad = 0;
  let total = 0;
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith('|')) {
      if (line.trim() === '') continue;
      break;
    }
    total++;
    const match = line.match(JOBRIGHT_ROW);
    const first = label(match?.[1] ?? match?.[2] ?? '');
    if (first !== '↳') company = first;
    const posted = monthDay(match?.[7] ?? '', now);
    const title = label(match?.[3] ?? '');
    if (!match || !company || !title || posted === undefined) {
      bad++;
      continue;
    }
    const work = match[6]!.trim();
    const location = match[5]!.trim();
    const id = match[4]!.match(/\/jobs\/info\/([A-Za-z0-9]+)/)?.[1];
    const url = match[4]!.replace(/[?#].*$/, '');
    const locations = location ? [location] : [];
    const remote = /\bremote\b/i.test(work);
    if (remote && location && !/remote/i.test(location)) {
      const at = classifyLocation(location);
      if (at.us) locations.push('Remote in USA');
    } else if (remote && !location) locations.push('Remote');
    raws.push({ key: id ?? url, company, title, locations, terms: [], url, posted, remote });
  }
  checkMalformed(bad, total);
  return raws.flatMap((r) => keep(r) ?? []);
}
