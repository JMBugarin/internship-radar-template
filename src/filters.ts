import type { Item } from '../lib/api-types.js';
import type { Platform, Specialty } from '../lib/types.js';

export interface Filters {
  roles: Specialty[];
  /** Two-letter state, "unlisted" for "State not listed", or "" for any. */
  state: string;
  remote: boolean;
  fresh: boolean;
  /** Leave out held watchlist openings: those past the radar's 72-hour window. */
  recent: boolean;
  platform: Platform | '';
  q: string;
}

export const EMPTY: Filters = { roles: [], state: '', remote: false, fresh: false, recent: false, platform: '', q: '' };

/** Shown now: before its 72-hour boundary, or past it while a watchlist company lists it (SPEC 6.8). */
export function isLive(item: Pick<Item, 'expiresAt' | 'keep'>, now: number): boolean {
  return !!item.keep || item.expiresAt > now;
}

/** A held "Still open" opening: past its 72-hour boundary and kept by the watchlist. */
export function isHeld(item: Pick<Item, 'expiresAt' | 'keep'>, now: number): boolean {
  return !!item.keep && item.expiresAt <= now;
}

const SPECIALTIES = new Set(['ml', 'backend', 'infra', 'systems', 'mobile', 'fullstack', 'general']);

export function parseFilters(search: string): Filters {
  const p = new URLSearchParams(search);
  const roles = (p.get('role') ?? '')
    .split(',')
    .filter((r): r is Specialty => SPECIALTIES.has(r));
  const state = p.get('state') ?? '';
  return {
    roles,
    state: /^[A-Z]{2}$/.test(state) || state === 'unlisted' ? state : '',
    remote: p.get('remote') === '1',
    fresh: p.get('new') === '1',
    recent: p.get('recent') === '1',
    platform: (p.get('platform') ?? '') as Platform | '',
    q: (p.get('q') ?? '').slice(0, 100),
  };
}

export function filtersToSearch(f: Filters): string {
  const p = new URLSearchParams();
  if (f.roles.length) p.set('role', f.roles.join(','));
  if (f.state) p.set('state', f.state);
  if (f.remote) p.set('remote', '1');
  if (f.fresh) p.set('new', '1');
  if (f.recent) p.set('recent', '1');
  if (f.platform) p.set('platform', f.platform);
  if (f.q.trim()) p.set('q', f.q.trim());
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function isEmpty(f: Filters): boolean {
  return filtersToSearch(f) === '';
}

function fold(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Found within 24 hours, evaluated in the browser so an open tab stays correct. A repost is never New. */
export function isFresh(item: Pick<Item, 'firstSeenAt' | 'repostOf'>, now: number): boolean {
  return item.repostOf === undefined && now - item.firstSeenAt <= 24 * 3_600_000;
}

export function matches(item: Item, f: Filters, now: number): boolean {
  if (!isLive(item, now)) return false;
  if (f.roles.length && !f.roles.includes(item.specialty)) return false;
  if (f.state === 'unlisted') {
    if (!item.locations.some((l) => l.us && !l.state && !l.remote)) return false;
  } else if (f.state && !item.locations.some((l) => l.state === f.state)) {
    return false;
  }
  if (f.remote && !item.locations.some((l) => l.remote && l.us)) return false;
  if (f.fresh && !isFresh(item, now)) return false;
  if (f.recent && isHeld(item, now)) return false;
  if (f.platform && item.platform !== f.platform) return false;
  if (f.q.trim()) {
    const hay = fold(`${item.company} ${item.title} ${item.locations.map((l) => l.text).join(' ')}`);
    if (!fold(f.q.trim()).split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

/** States present in a list, for the State filter. */
export function statesIn(items: readonly Item[]): string[] {
  const s = new Set<string>();
  for (const i of items) for (const l of i.locations) if (l.us && l.state) s.add(l.state);
  return [...s].sort();
}

export function platformsIn(items: readonly Item[]): Platform[] {
  return [...new Set(items.map((i) => i.platform))].sort();
}
