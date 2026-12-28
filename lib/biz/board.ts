/** Merge per-source rows into one board (SPEC 16.3). */
import { sha256 } from '../codec.js';
import { matchTitle, normCompany, normTitle } from '../normalize.js';
import { requisitionKey } from '../reqkey.js';
import { BIZ_SOURCES, type BizBoard, type BizItem, type BizRow, type BizSourceId, type Expiries } from './types.js';

export const BOARD_LIMIT = 2000;
/** Rows that only Jobright lists leave the board this long after their posting date. */
export const JOBRIGHT_KEEP_MS = 30 * 86_400_000;

export const isJobright = (id: BizSourceId) => id.startsWith('jobright-');

/** Requisition keys always; title keys only with a resolved US location, so two unknown places never meet. */
export function matchKeys(row: BizRow): string[] {
  const keys: string[] = [];
  const company = normCompany(row.company);
  const rk = row.applyUrl ? requisitionKey(row.applyUrl) : undefined;
  if (rk) keys.push(`r|${company}|${rk}`);
  const ct = `${company}|${matchTitle(normTitle(row.title))}`;
  for (const l of row.locKeys) keys.push(`t|${ct}|${l}`);
  return keys;
}

export interface Member {
  src: BizSourceId;
  rank: number;
  order: number;
  row: BizRow;
}

/**
 * Union every pair of rows that share a key, so a row that bridges two earlier groups joins
 * them. Each group shows its best-ranked row and keeps the earliest date and all terms and sources.
 * `listed` holds the rows behind each item that their lists still have.
 */
export function buildItems(rows: Partial<Record<BizSourceId, BizRow[]>>, limit = BOARD_LIMIT): { items: BizItem[]; total: number; listed: Map<BizItem, Member[]> } {
  const members: Member[] = [];
  for (const src of BIZ_SOURCES) for (const row of rows[src.id] ?? []) members.push({ src: src.id, rank: src.rank, order: members.length, row });
  const parent = members.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const owner = new Map<string, number>();
  members.forEach((m, i) => {
    for (const k of matchKeys(m.row)) {
      const j = owner.get(k);
      if (j === undefined) owner.set(k, i);
      else parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, Member[]>();
  members.forEach((m, i) => {
    const g = groups.get(find(i));
    if (g) g.push(m);
    else groups.set(find(i), [m]);
  });
  const items: BizItem[] = [];
  const listed = new Map<BizItem, Member[]>();
  for (const group of groups.values()) {
    group.sort((a, b) => a.rank - b.rank || a.order - b.order);
    const head = group[0]!;
    const item: BizItem = {
      id: sha256(`${head.src}|${head.row.key}`).slice(0, 16),
      company: head.row.company,
      title: head.row.title,
      family: head.row.family,
      locations: head.row.locations,
      states: head.row.states,
      remote: head.row.remote,
      terms: [...new Set(group.flatMap((m) => m.row.terms))],
      sources: [...new Set(group.map((m) => m.src))],
    };
    const dates = group.flatMap((m) => (m.row.postedAt === undefined ? [] : [m.row.postedAt]));
    if (dates.length) item.postedAt = Math.min(...dates);
    const link = group.find((m) => m.row.applyUrl)?.row.applyUrl;
    if (link) item.applyUrl = link;
    if (group.length > 1 && item.sources.some(isJobright)) {
      item.members = {};
      for (const { src, row: { gone: _, ...row } } of group) (item.members[src] ??= []).push(row);
    }
    if (item.sources.every(isJobright)) {
      const latest = Math.max(...group.map((m) => m.row.postedAt ?? 0));
      item.expiresAt = latest + JOBRIGHT_KEEP_MS;
    }
    items.push(item);
    listed.set(item, group.filter((m) => !m.row.gone));
  }
  items.sort(compareItems);
  return { items: items.slice(0, limit), total: items.length, listed };
}

function compareItems(a: BizItem, b: BizItem): number {
  return (b.postedAt ?? 0) - (a.postedAt ?? 0) || a.company.localeCompare(b.company) || a.title.localeCompare(b.title);
}

export function liveJobright(row: BizRow, now: number, keepMs = JOBRIGHT_KEEP_MS): boolean {
  return row.postedAt !== undefined && now - row.postedAt < keepMs;
}

export function countExpiries(rows: Iterable<BizRow>, into: Expiries = {}): Expiries {
  for (const { postedAt } of rows) {
    const at = postedAt! + JOBRIGHT_KEEP_MS;
    into[at] = (into[at] ?? 0) + 1;
  }
  return into;
}

/** A row count without the rows that have expired since. */
export function unexpired(count: number, expires: Expiries | undefined, now: number): number {
  for (const [at, n] of Object.entries(expires ?? {})) if (Number(at) <= now) count -= n;
  return count;
}

/** Listed rows that a size limit keeps off the board now, or undefined if the board does not tell. */
export function leftOut(board: BizBoard | undefined, now: number): number | undefined {
  return board?.over === undefined ? undefined : unexpired(board.over, board.overExpires, now);
}

export function liveItems(items: readonly BizItem[], now: number): BizItem[] {
  const live: BizItem[] = [];
  for (const { members, ...item } of items) {
    if (item.expiresAt !== undefined && item.expiresAt <= now) continue;
    if (!members) {
      live.push(item);
      continue;
    }
    const rows = { ...members };
    for (const src of BIZ_SOURCES) {
      if (src.format === 'jobright' && rows[src.id]) rows[src.id] = rows[src.id]!.filter((r) => liveJobright(r, now));
    }
    for (const { members: _, ...current } of buildItems(rows).items) live.push(current);
  }
  return live.sort(compareItems);
}
