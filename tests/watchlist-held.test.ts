/** Held watchlist openings and the approved watchlist additions (SPEC 6.6, 6.7, 6.8, 11.2, 11.4). */
import { describe, expect, it } from 'vitest';
import type { Item } from '../lib/api-types.js';
import type { Display, Row } from '../lib/candidates.js';
import { advance, emptyIdentity, EXPIRY_MS, type Card, type IdentityState, type SourceInput } from '../lib/identity.js';
import { onList } from '../lib/profile.js';
import { hideBuckets } from '../lib/scan.js';
import { parseView, listMirror, withDefaults } from '../lib/store-view.js';
import { DEFAULT_WATCHLIST, SETTINGS_LIST_LIMIT } from '../lib/types.js';
import { buildView } from '../lib/view.js';
import { EMPTY, filtersToSearch, isHeld, isLive, matches, parseFilters } from '../src/filters.js';

const H = 3_600_000;
const D = 24 * H;
const T0 = Date.UTC(2026, 11, 10, 18);

/** The owner's list of 2026-12-10, written out independently of lib/types.ts. */
const OWNER_WATCHLIST = [
  'Google', 'Microsoft', 'Datadog', 'Databricks', 'Amazon', 'Apple', 'Meta', 'NVIDIA', 'Cloudflare', 'Snowflake', 'Stripe', 'Palantir',
  'Netflix', 'Uber', 'Airbnb', 'LinkedIn', 'Pinterest', 'Snap', 'Lyft', 'DoorDash', 'Spotify', 'Reddit',
  'Salesforce', 'Adobe', 'Oracle', 'IBM', 'Intel', 'AMD', 'Qualcomm', 'Cisco', 'Intuit', 'Atlassian',
  'TikTok', 'ByteDance', 'Tesla', 'SpaceX', 'Waymo',
  'Jane Street', 'Citadel', 'Hudson River Trading', 'Two Sigma', 'Coinbase', 'Robinhood', 'Ramp', 'Plaid',
];
const OWNER_ADDITIONS = OWNER_WATCHLIST.slice(12);

function ids() {
  let n = 0;
  return () => `0${String(++n).padStart(3, '0')}aaaa-0000-4000-8000-000000000000`;
}

function display(company: string, url: string, title = 'Software Engineer Intern'): Display {
  return {
    company,
    title,
    applyUrl: url,
    platform: 'Greenhouse',
    locs: [{ text: 'Menlo Park, CA', state: 'CA', remote: false, us: true, preferred: true }],
    terms: ['Summer 2027'],
    specialty: 'general',
    remoteCountry: false,
    locationUnclear: false,
  };
}

function simplify(id: string, company: string, postedAt: number, opts: { display?: boolean; groupId?: string } = {}): Row {
  const key = company.toLowerCase();
  return {
    member: `simplify:${id}`,
    source: 'simplify',
    groupId: opts.groupId ?? `member:simplify:${id}`,
    company: key,
    title: 'software engineer',
    locs: ['ca|menlo park'],
    seasons: ['summer'],
    postedAt,
    ageInput: postedAt,
    ...(opts.display === false ? {} : { display: display(company, `https://boards.greenhouse.io/${key}/jobs/${id}`) }),
  };
}

function vansh(id: string, company: string, postedAt: number, title = 'backend engineer'): Row {
  const key = company.toLowerCase();
  return {
    member: `vansh:${id}`,
    source: 'vansh',
    groupId: null,
    company: key,
    title,
    locs: ['ca|menlo park'],
    seasons: ['summer'],
    postedAt,
    ageInput: postedAt,
    display: display(company, `https://go.vansh.nyc/${id}`, title === 'backend engineer' ? 'Backend Engineer Intern' : 'Software Engineer Intern'),
  };
}

const ok = (s: Row[], v: Row[] = []): SourceInput[] => [
  { source: 'simplify', status: 'accepted', rows: s },
  { source: 'vansh', status: 'accepted', rows: v },
];
const same = (s: Row[], v: Row[] = []): SourceInput[] => [
  { source: 'simplify', status: 'not-modified', rows: s },
  { source: 'vansh', status: 'not-modified', rows: v },
];

const watching = (list: readonly string[]) => (company: string) => onList(company, list);
const META = watching(['Meta']);
const settings = (watchlist: string[], blocklist: string[] = []) => ({ watchlist, blocklist });
const view = (cards: readonly Card[], watchlist: string[], now: number, blocklist: string[] = [], hidden = new Set<string>()) =>
  buildView({ cards, settings: settings(watchlist, blocklist), hidden, profile: undefined, now });

function established(): { st: IdentityState; newId: () => string } {
  const newId = ids();
  return { st: advance(emptyIdentity(), ok([]), T0 - D, newId).state, newId };
}

describe('held watchlist openings at scan time (SPEC 6.8)', () => {
  it('publishes a listed opening past its boundary at a watchlist company, without a discovery', () => {
    const { st, newId } = established();
    const r = advance(st, ok([simplify('m1', 'Meta', T0 - 60 * D), simplify('x1', 'Acme', T0 - 60 * D)]), T0, newId, META);
    expect(r.cards).toEqual([]);
    expect(r.held.map((c) => [c.company, c.watch, c.expiresAt])).toEqual([['Meta', undefined, T0 - 60 * D + EXPIRY_MS]]);
    expect(r.discoveries).toEqual([]);
    expect(r.hot.has('simplify:m1')).toBe(true);
    expect(r.hot.has('simplify:x1')).toBe(false);
  });

  it('holds nothing without a watchlist predicate, as before', () => {
    const { st, newId } = established();
    const r = advance(st, ok([simplify('m1', 'Meta', T0 - 60 * D)]), T0, newId);
    expect(r.held).toEqual([]);
    expect(r.hot.size).toBe(0);
  });

  it('marks a current watchlist opening, keeps it with the same boundary once past it, and drops it when delisted', () => {
    const { st, newId } = established();
    const first = advance(st, ok([simplify('m1', 'Meta', T0 - H), simplify('x1', 'Acme', T0 - H)]), T0, newId, META);
    expect(first.cards.map((c) => [c.company, c.watch])).toEqual([['Meta', undefined], ['Acme', undefined]]);
    const meta = first.cards[0]!;
    const later = advance(first.state, ok([simplify('m1', 'Meta', T0 - H), simplify('x1', 'Acme', T0 - H)]), T0 - H + EXPIRY_MS, newId, META);
    expect(later.cards).toEqual([]);
    expect(later.held).toEqual([meta]);
    const gone = advance(later.state, ok([]), T0 + EXPIRY_MS, newId, META);
    expect(gone.held).toEqual([]);
  });

  it('publishes every qualifying opening: there is no count limit', () => {
    const { st, newId } = established();
    const rows = Array.from({ length: 1205 }, (_, i) => simplify(`m${i}`, 'Meta', T0 - 10 * D - i * 60_000));
    const r = advance(st, ok(rows), T0, newId, META);
    expect(r.held).toHaveLength(1205);
    expect(rows.every((row) => r.hot.has(row.member))).toBe(true);
  });

  it('holds a standalone shortlink at a watchlist company, with a boundary already past', () => {
    const { st, newId } = established();
    const r = advance(st, ok([], [vansh('v1', 'Meta', T0 - 30 * D)]), T0, newId, META);
    expect(r.held.map((c) => [c.sources, c.title, c.watch])).toEqual([[['vansh'], 'Backend Engineer Intern', undefined]]);
    expect(r.held[0]!.expiresAt).toBeLessThanOrEqual(T0);
    expect(r.hot.has('vansh:v1')).toBe(true);
  });

  it('keeps the companies of every direct member, so a member company qualifies the group', () => {
    const { st, newId } = established();
    const groupId = 'req:greenhouse:shared:1';
    const rows = [simplify('a1', 'Acme', T0 - 20 * D, { groupId }), simplify('b1', 'Meta', T0 - 20 * D, { groupId })];
    for (const row of rows) row.display!.locs = [{ text: 'Denver, CO', state: 'CO', remote: false, us: true, preferred: false }];
    const r = advance(st, ok(rows), T0, newId, META);
    expect(r.held.map((c) => [c.company, c.members, c.watch])).toEqual([['Acme', ['simplify:a1', 'simplify:b1'], ['acme', 'meta']]]);
    const v = view(r.held, ['Meta'], T0);
    expect(v.main.map((i) => [i.company, i.keep, i.watchlist])).toEqual([['Acme', true, true]]);
    expect(view(r.held, ['Google'], T0).main).toEqual([]);
  });

  it('keeps the display of every listed alias of a current watched opening, ready for its held card', () => {
    const { st, newId } = established();
    const direct = simplify('m1', 'Meta', T0 - H);
    const alias = vansh('v1', 'Meta', T0 - 4 * D, 'software engineer');
    const r = advance(st, ok([direct], [alias]), T0, newId, META);
    expect(r.cards.map((c) => [c.members, c.watch])).toEqual([[['simplify:m1'], undefined]]);
    expect(r.hot.has('vansh:v1')).toBe(true);
    const unwatched = advance(st, ok([direct], [alias]), T0, ids());
    expect(unwatched.hot.has('vansh:v1')).toBe(false);
  });

  it('asks for a full body when a held row lost its display fields to compaction', () => {
    const { st, newId } = established();
    const r = advance(st, [
      { source: 'simplify', status: 'not-modified', rows: [simplify('m1', 'Meta', T0 - 60 * D, { display: false })] },
      { source: 'vansh', status: 'accepted', rows: [] },
    ], T0, newId, META);
    expect(r.held).toEqual([]);
    expect(r.rehydrate.has('simplify')).toBe(true);
  });

  it('withholds a partly rehydrated group until its direct member has display fields again', () => {
    const { st, newId } = established();
    // Unwatched: the expired direct member is compacted, its fresh alias keeps its display.
    const direct = simplify('m1', 'Meta', T0 - 5 * D);
    const alias = vansh('v1', 'Meta', T0 - D, 'software engineer');
    const first = advance(st, ok([direct], [alias]), T0, newId);
    expect(first.hot.has('vansh:v1')).toBe(true);
    expect(first.hot.has('simplify:m1')).toBe(false);
    // Watched, both sources unchanged: the group waits for the direct body.
    const second = advance(first.state, same([{ ...direct, display: undefined }], [alias]), T0 + H, newId, META);
    expect(second.held).toEqual([]);
    expect(second.rehydrate.has('simplify')).toBe(true);
    expect(second.hot.has('vansh:v1')).toBe(true);
    // The full body restores it with the direct Apply URL and both sources at once.
    const third = advance(second.state, [{ source: 'simplify', status: 'accepted', rows: [direct] }, { source: 'vansh', status: 'not-modified', rows: [alias] }], T0 + 2 * H, newId, META);
    expect(third.held.map((c) => [c.applyUrl, c.sources, c.members])).toEqual([
      ['https://boards.greenhouse.io/meta/jobs/m1', ['simplify', 'vansh'], ['simplify:m1', 'vansh:v1']],
    ]);
  });
});

describe('held cards at read time (SPEC 6.8, 11.1, 11.2)', () => {
  const { st, newId } = established();
  const scan = advance(st, ok([simplify('m1', 'Meta', T0 - 70 * H), simplify('x1', 'Acme', T0 - 70 * H), simplify('o1', 'Meta', T0 - 60 * D)]), T0, newId, META);
  const cards = [...scan.cards, ...scan.held];
  const boundary = T0 - 70 * H + EXPIRY_MS;

  it('switches a current watchlist opening to held at its boundary without a scan', () => {
    const before = view(cards, ['Meta'], boundary - 1).main;
    const after = view(cards, ['Meta'], boundary).main;
    expect(before.map((i) => i.company).sort()).toEqual(['Acme', 'Meta', 'Meta']);
    expect(after.map((i) => i.company).sort()).toEqual(['Meta', 'Meta']);
    const item = (list: Item[]) => list.find((i) => i.expiresAt === boundary)!;
    expect([isLive(item(before), boundary - 1), isHeld(item(before), boundary - 1)]).toEqual([true, false]);
    expect([isLive(item(after), boundary), isHeld(item(after), boundary)]).toEqual([true, true]);
    const recent = parseFilters('?recent=1');
    expect(matches(item(before), recent, boundary - 1)).toBe(true);
    expect(matches(item(after), recent, boundary)).toBe(false);
  });

  it('drops a held card once no member company is on the watchlist, or when it is blocked', () => {
    expect(view(cards, ['Google'], boundary).main).toEqual([]);
    expect(view(cards, ['Meta'], boundary, ['Meta']).main).toEqual([]);
    // The item no longer carries keep, so an open client drops it at the boundary as well.
    const item = view(cards, ['Google'], boundary - 1).main.find((i) => i.company === 'Meta')!;
    expect(item.keep).toBeUndefined();
    expect(isLive(item, boundary)).toBe(false);
  });

  it('shows every other company however many openings a blocked one has', () => {
    const rows = [...Array.from({ length: 900 }, (_, i) => simplify(`m${i}`, 'Meta', T0 - 6 * D)), simplify('g1', 'Google', T0 - 20 * D)];
    const e = established();
    const r = advance(e.st, ok(rows), T0, e.newId, watching(['Meta', 'Google']));
    expect(r.held).toHaveLength(901);
    expect(view(r.held, ['Meta', 'Google'], T0, ['Meta']).main.map((i) => i.company)).toEqual(['Google']);
  });

  it('moves a hidden held card to Hidden', () => {
    const v = view(scan.held, ['Meta'], T0, [], new Set([scan.held[0]!.oid]));
    expect(v.main).toEqual([]);
    expect(v.hidden).toHaveLength(1);
  });

  it('keeps Recent only in the URL', () => {
    const f = parseFilters('?recent=1');
    expect(f.recent).toBe(true);
    expect(filtersToSearch(f)).toBe('?recent=1');
    expect(EMPTY.recent).toBe(false);
  });

  it('writes the boundary, sources and member companies into the Hide lookup with the normalized watchlist', () => {
    const buckets = hideBuckets(cards, ['Meta', 'Google LLC'], ['Example LLC']);
    const fields = new Map<string, string>();
    for (let i = 0; i < buckets.length; i += 2) fields.set(buckets[i]!, buckets[i + 1]!);
    expect(fields.get('w')).toBe('meta|google');
    expect(fields.get('b')).toBe('example');
    const held = scan.held[0]!;
    expect(fields.get(held.oid.slice(0, 2))).toContain(`\n${held.oid} ${held.expiresAt},simplify;meta`);
    const acme = scan.cards.find((c) => c.company === 'Acme')!;
    expect(fields.get(acme.oid.slice(0, 2))).toContain(`\n${acme.oid} ${acme.expiresAt},simplify`);
    expect(fields.get(acme.oid.slice(0, 2))).toContain(`${acme.oid} ${acme.expiresAt},simplify;acme`);
    expect(listMirror(['Meta', 'meta', ' ', 'Two Sigma Inc'])).toBe('meta|two sigma');
    // An empty publication writes no lookup fields, so it costs no extra commands.
    expect(hideBuckets([], ['Meta'], [])).toEqual([]);
  });
});

describe('approved watchlist additions (SPEC 2, 11.4)', () => {
  it('uses the owner\'s complete list as the default watchlist', () => {
    expect(DEFAULT_WATCHLIST).toEqual(OWNER_WATCHLIST);
  });

  it('merges every addition into saved settings that predate them, skipping listed and blocked names', () => {
    const v = parseView({ settings: JSON.stringify({ watchlist: ['Google', 'netflix'], blocklist: ['Tesla'] }), settingsVersion: '4' }, {}, {});
    expect(v.settings.version).toBe(4);
    expect(v.settings.watchlist).toEqual(['Google', 'netflix', ...OWNER_ADDITIONS.filter((n) => n !== 'Netflix' && n !== 'Tesla')]);
  });

  it('leaves settings saved under the current defaults revision unchanged, so removals stick', () => {
    const v = parseView({ settings: JSON.stringify({ watchlist: ['Google'], blocklist: [] }), settingsVersion: '5', settingsDefaults: '2' }, {}, {});
    expect(v.settings.watchlist).toEqual(['Google']);
  });

  it('uses the full default list for settings never saved', () => {
    expect(parseView({}, {}, {}).settings.watchlist).toEqual(OWNER_WATCHLIST);
  });

  it('stops at the list limit', () => {
    const full = Array.from({ length: SETTINGS_LIST_LIMIT - 3 }, (_, i) => `Company ${i}`);
    expect(withDefaults(full, [])).toEqual([...full, ...OWNER_ADDITIONS.slice(0, 3)]);
  });
});
