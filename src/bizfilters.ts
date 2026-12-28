import type { BizFamily, BizItem } from '../lib/biz/types.js';

export interface BizFilters {
  q: string;
  family: BizFamily | '';
  state: string;
  remote: boolean;
  recent: boolean;
}

export const BIZ_EMPTY: BizFilters = { q: '', family: '', state: '', remote: false, recent: false };

/** Posted within this many days counts as New. */
export const BIZ_NEW_DAYS = 3;
const DAY = 86_400_000;

export function bizIsNew(item: Pick<BizItem, 'postedAt'>, now: number): boolean {
  return item.postedAt !== undefined && now - item.postedAt < BIZ_NEW_DAYS * DAY;
}

export function bizMatches(item: BizItem, f: BizFilters, now: number): boolean {
  if (f.family && item.family !== f.family) return false;
  if (f.state && !item.states.includes(f.state)) return false;
  if (f.remote && !item.remote) return false;
  if (f.recent && !(item.postedAt !== undefined && now - item.postedAt < 7 * DAY)) return false;
  const q = f.q.trim().toLowerCase();
  if (q) {
    const hay = `${item.company} ${item.title} ${item.locations.join(' ')}`.toLowerCase();
    if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

export function bizStates(items: readonly BizItem[]): string[] {
  return [...new Set(items.flatMap((i) => i.states))].sort();
}
