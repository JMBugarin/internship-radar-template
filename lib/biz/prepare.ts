import { pack, unpack } from '../codec.js';
import type { FeedResult } from '../feed.js';
import { buildItems, countExpiries, isJobright, liveJobright, unexpired } from './board.js';
import { FormatError, parseCoawp, parseHeadcount, parseJobright } from './parse.js';
import { BIZ_SOURCES, type BizBoard, type BizRow, type BizSource, type BizSourceId, type BizSourceView, type Expiries } from './types.js';

/** Exact bound on each stored source value (packed rows), and on the board. */
export const BIZ_ROWS_CAP: Record<BizSourceId, number> = {
  'coawp-business': 80_000,
  'coawp-finance': 50_000,
  headcount: 40_000,
  'jobright-ba': 13_000,
  'jobright-accounting': 13_000,
  'jobright-consulting': 13_000,
  'jobright-marketing': 13_000,
  'jobright-sales': 13_000,
  'jobright-management': 13_000,
};
export const BIZ_BOARD_CAP = 160_000;
/** A body this much smaller than the last accepted one must repeat before it is believed. */
export const SHRINK_RATIO = 0.4;
export const SHRINK_MIN_PREV = 50;
export const SHRINK_REPEATS = 3;

/** Raise this when stored rows or counts change their meaning: each list is then read in full once (SPEC 16.4). */
export const ROWS_REVISION = 1;

export interface BizMeta {
  state: 'ok' | 'failed';
  etag?: string;
  okAt?: number;
  error?: string;
  backoffUntil?: number;
  count: number;
  /** Listed rows that did not fit the cap when the list was accepted. */
  capped?: number;
  shrink?: number;
  /** The ROWS_REVISION that stored the rows and counts. */
  rev?: number;
}

export interface StoredRows {
  rows: BizRow[];
  /** The `capped` rows of a Jobright list, which the store no longer has. */
  cappedExpires?: Expiries;
}

export type Metadata = Partial<Record<BizSourceId, BizMeta>>;
export interface BuildInput {
  gen: number;
  now: number;
  keepMs: number;
  hasBoard: boolean;
  prevMeta: Metadata;
  results: Partial<Record<BizSourceId, FeedResult>>;
  stored: Record<string, string>;
}

export interface Publication {
  meta: Record<string, string>;
  rows: Record<string, string>;
  board: string;
}

export const META_BYTES = 240;

export function encodeMeta(m: BizMeta): string {
  const encoded = JSON.stringify(m);
  if (Buffer.byteLength(JSON.stringify(encoded)) <= META_BYTES) return encoded;
  const { etag, ...rest } = m;
  return JSON.stringify(rest);
}

function parse(src: BizSource, body: string, now: number): BizRow[] {
  if (src.format === 'coawp') return parseCoawp(body);
  if (src.format === 'headcount') return parseHeadcount(body);
  return parseJobright(body, now);
}

const newestFirst = (a: BizRow, b: BizRow) => (b.postedAt ?? 0) - (a.postedAt ?? 0);

const listedOf = (rows: BizRow[]) => rows.filter((r) => !r.gone);

/**
 * The packed value of the largest newest-first prefix that fits the cap, and how many rows it holds.
 * With `expire`, the value also tells when the listed rows that did not fit expire.
 */
export function fitRows(rows: BizRow[], cap: number, expire = false): { value: string; kept: number } {
  const sorted = [...rows].sort(newestFirst);
  const value = (n: number) => {
    const capped = expire ? listedOf(sorted.slice(n)) : [];
    return pack({ rows: sorted.slice(0, n), ...(capped.length ? { cappedExpires: countExpiries(capped) } : {}) } satisfies StoredRows);
  };
  const whole = value(sorted.length);
  if (whole.length <= cap) return { value: whole, kept: sorted.length };
  let lo = 0;
  let hi = sorted.length;
  let best = value(0);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const v = value(mid);
    if (v.length <= cap) {
      lo = mid;
      best = v;
    } else hi = mid - 1;
  }
  return { value: best, kept: lo };
}

/** Carry Jobright rows that left their list, marked `gone`; buildItems and reads drop them after 30 days. */
function carry(src: BizSource, fresh: BizRow[], prev: BizRow[] | undefined, now: number, keepMs: number): BizRow[] {
  const live = (r: BizRow) => liveJobright(r, now, keepMs);
  if (src.format !== 'jobright') return fresh;
  const seen = new Set(fresh.map((r) => r.key));
  return [...fresh.filter(live), ...(prev ?? []).filter((r) => !seen.has(r.key) && live(r)).map((r) => ({ ...r, gone: true as const }))];
}

export function prepare({ gen, now, hasBoard, prevMeta, results, stored, keepMs }: BuildInput): Publication | undefined {
  const nextMeta: Metadata = { ...prevMeta };
  const metaOut: Record<string, string> = {};
  const rowsOut: Record<string, string> = {};
  const rows: Partial<Record<BizSourceId, BizRow[]>> = {};
  const capped: Partial<Record<BizSourceId, number>> = {};
  const cappedExpires: Expiries = {};
  for (const src of BIZ_SOURCES) {
    const id = src.id;
    const old = prevMeta[id];
    let list = stored[id] ? unpack<StoredRows>(stored[id]) : undefined;
    const res = results[id];
    let fresh: BizRow[] | undefined;
    const fail = (error: string, extra: Partial<BizMeta> = {}): BizMeta => ({
      state: 'failed', error, count: old?.count ?? 0, ...extra, okAt: old?.okAt, capped: old?.capped, etag: old?.etag, rev: old?.rev,
    });
    if (res?.kind === 'failed') {
      nextMeta[id] = fail(res.code, { backoffUntil: res.backoffUntil });
    } else if (res?.kind === 'ok') {
      try {
        const parsed = parse(src, res.body, now);
        const count = old?.count ?? 0;
        const shrink = (old?.shrink ?? 0) + 1;
        if (!parsed.length && count > 0) nextMeta[id] = fail('empty');
        else if (count >= SHRINK_MIN_PREV && parsed.length < count * SHRINK_RATIO && shrink < SHRINK_REPEATS) {
          nextMeta[id] = fail('shrink', { shrink });
        } else {
          fresh = parsed;
          nextMeta[id] = { state: 'ok', okAt: now, count: parsed.length, etag: res.etag, rev: ROWS_REVISION };
        }
      } catch (e) {
        if (!(e instanceof FormatError)) throw e;
        nextMeta[id] = fail('format');
      }
    }
    if (fresh) {
      const merged = carry(src, fresh, list?.rows, now, keepMs);
      const fit = fitRows(merged, BIZ_ROWS_CAP[id], src.format === 'jobright');
      rowsOut[id] = fit.value;
      list = unpack<StoredRows>(fit.value);
      const over = listedOf(merged).length - listedOf(list.rows).length;
      if (over) nextMeta[id]!.capped = over;
    }
    if (list) rows[id] = src.format === 'jobright' ? list.rows.filter((r) => liveJobright(r, now, keepMs)) : list.rows;
    const meta = nextMeta[id];
    if (list && meta?.rev === ROWS_REVISION) {
      capped[id] = unexpired(meta.capped ?? 0, list.cappedExpires, now);
      for (const [at, n] of Object.entries(list.cappedExpires ?? {})) if (Number(at) > now) cappedExpires[at] = (cappedExpires[at] ?? 0) + n;
    }
    if (meta) {
      const encoded = encodeMeta(meta);
      if (fresh || encoded !== JSON.stringify(old)) metaOut[id] = encoded;
    }
  }
  if (!Object.keys(metaOut).length && hasBoard) return;
  const views: BizSourceView[] = BIZ_SOURCES.map((s) => {
    const m = nextMeta[s.id];
    const v: BizSourceView = { id: s.id, label: s.label, state: m ? m.state : 'never', count: listedOf(rows[s.id] ?? []).length };
    if (m?.okAt !== undefined) v.okAt = m.okAt;
    if (m?.error) v.error = m.error;
    if (capped[s.id]) v.capped = capped[s.id];
    return v;
  });
  const built = buildItems(rows);
  const known = BIZ_SOURCES.every(({ id }) => nextMeta[id]?.okAt === undefined || nextMeta[id].rev === ROWS_REVISION);
  const packed = (size: number) => {
    const items = built.items.slice(0, size);
    const shown = new Set(items);
    const cut = [...built.listed].flatMap(([item, members]) => (shown.has(item) ? [] : members));
    const over = Object.values(capped).reduce((n, x) => n + x, cut.length);
    const overExpires = countExpiries(cut.filter((m) => isJobright(m.src)).map((m) => m.row), { ...cappedExpires });
    return pack({
      gen, builtAt: now, sources: views, items, total: built.total, ...(known ? { over, ...(Object.keys(overExpires).length ? { overExpires } : {}) } : {}),
    } satisfies BizBoard);
  };
  let board = packed(built.items.length);
  if (board.length > BIZ_BOARD_CAP) {
    let lo = 0;
    let hi = built.items.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (packed(mid).length <= BIZ_BOARD_CAP) lo = mid;
      else hi = mid - 1;
    }
    board = packed(lo);
  }
  return { meta: metaOut, rows: rowsOut, board };
}
