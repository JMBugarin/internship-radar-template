import { describe, expect, it } from 'vitest';
import type { Item } from '../lib/api-types.js';
import { EMPTY, filtersToSearch, isFresh, matches, parseFilters } from '../src/filters.js';

const now = Date.UTC(2026, 11, 9, 20);
const H = 3_600_000;
const base: Item = {
  oid: 'o1',
  company: 'Acmé Robotics',
  title: 'Software Engineer Intern, Backend',
  locations: [{ text: 'Austin, TX', state: 'TX', remote: false, preferred: true, us: true }],
  terms: ['Summer 2027'],
  specialty: 'backend',
  platform: 'Greenhouse',
  sources: ['simplify'],
  firstSeenAt: now - 2 * H,
  expiresAt: now + 10 * H,
  fresh: true,
  watchlist: false,
  tier: 3,
  flags: [],
};

describe('client filters (SPEC 11.2)', () => {
  it('round-trips through the URL query', () => {
    const f = { ...EMPTY, roles: ['ml', 'backend'] as const, state: 'unlisted', remote: true, fresh: true, platform: 'Workday' as const, q: 'rust' };
    expect(parseFilters(filtersToSearch({ ...f, roles: [...f.roles] }))).toEqual({ ...f, roles: ['ml', 'backend'] });
    expect(filtersToSearch(EMPTY)).toBe('');
    expect(parseFilters('?state=<x>&role=evil').state).toBe('');
  });
  it('matches role, state, remote, new, platform and keyword', () => {
    expect(matches(base, { ...EMPTY, roles: ['backend'] }, now)).toBe(true);
    expect(matches(base, { ...EMPTY, roles: ['ml'] }, now)).toBe(false);
    expect(matches(base, { ...EMPTY, state: 'TX' }, now)).toBe(true);
    expect(matches(base, { ...EMPTY, state: 'unlisted' }, now)).toBe(false);
    expect(matches(base, { ...EMPTY, remote: true }, now)).toBe(false);
    expect(matches(base, { ...EMPTY, fresh: true }, now)).toBe(true);
    expect(matches(base, { ...EMPTY, fresh: true }, now + 23 * H)).toBe(false);
    expect(matches(base, { ...EMPTY, platform: 'Lever' }, now)).toBe(false);
    expect(matches(base, { ...EMPTY, q: 'acme austin' }, now)).toBe(true);
    expect(matches(base, { ...EMPTY, q: 'frontend' }, now)).toBe(false);
  });
  it('drops expired rows even when nothing else changed', () => {
    expect(matches(base, EMPTY, now + 10 * H)).toBe(false);
  });
  it('offers State not listed for country-only US rows', () => {
    const unlisted = { ...base, locations: [{ text: 'United States', remote: false, preferred: false, us: true }] };
    expect(matches(unlisted, { ...EMPTY, state: 'unlisted' }, now)).toBe(true);
  });
});

describe('reposts in the New filter (SPEC 6.9, 11.2)', () => {
  it('never counts a repost as New', () => {
    const repost = { ...base, repostOf: now - 60 * 24 * H };
    expect(isFresh(base, now)).toBe(true);
    expect(isFresh(repost, now)).toBe(false);
    expect(matches(repost, { ...EMPTY, fresh: true }, now)).toBe(false);
    expect(matches(repost, EMPTY, now)).toBe(true);
  });
});
