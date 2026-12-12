/** Read-time routing, blocklist, hides, expiry, flags and explanations (SPEC 7, 10, 11.1). */
import { describe, expect, it } from 'vitest';
import type { Card, CardLoc } from '../lib/identity.js';
import { FLAG_TEXT, loadProfile } from '../lib/profile.js';
import { DEFAULT_WATCHLIST } from '../lib/types.js';
import { buildView, onMain } from '../lib/view.js';
import { PROFILE_B64 } from './helpers/fixtures.js';

const NOW = Date.UTC(2026, 11, 10, 18);
const HOUR = 3_600_000;
const profile = loadProfile(PROFILE_B64);
const settings = { watchlist: [...DEFAULT_WATCHLIST], blocklist: [] as string[] };

const loc = (text: string, state: string | undefined, preferred: boolean, extra: Partial<CardLoc> = {}): CardLoc => ({
  text,
  ...(state ? { state } : {}),
  remote: false,
  us: true,
  preferred,
  ...extra,
});

let n = 0;
function card(over: Partial<Card> = {}): Card {
  n++;
  return {
    oid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    company: `Company ${n}`,
    title: 'Backend Software Engineer Intern',
    locs: [loc('Seattle, WA', 'WA', true)],
    terms: ['Summer 2027'],
    specialty: 'backend',
    platform: 'Greenhouse',
    applyUrl: `https://boards.greenhouse.io/c${n}/jobs/${n}`,
    sources: ['simplify'],
    members: [`simplify:${n}`],
    keys: [],
    firstSeenAt: NOW - HOUR,
    expiresAt: NOW + 48 * HOUR,
    flags: [],
    ...over,
  };
}

describe('Main and Out of State routing (SPEC 11.1)', () => {
  it('puts preferred areas, unclear locations and watchlist companies anywhere in the US on Main', () => {
    const preferred = card();
    const remote = card({ locs: [loc('Remote in USA', undefined, true, { remote: true })] });
    const unclear = card({ locs: [], flags: ['location-unclear'] });
    const watch = card({ company: 'Google', locs: [loc('Boulder, CO', 'CO', false)] });
    const away = card({ title: 'Infrastructure Software Engineer Intern', locs: [loc('Denver, CO', 'CO', false)] });
    for (const c of [preferred, remote, unclear, watch]) expect(onMain(c, settings.watchlist)).toBe(true);
    expect(onMain(away, settings.watchlist)).toBe(false);

    const v = buildView({ cards: [preferred, remote, unclear, watch, away], settings, hidden: new Set(), profile, now: NOW });
    expect(v.main.map((i) => i.oid).sort()).toEqual([preferred, remote, unclear, watch].map((c) => c.oid).sort());
    expect(v.outOfState.map((i) => i.oid)).toEqual([away.oid]);
    expect(v.main.find((i) => i.oid === watch.oid)).toMatchObject({ watchlist: true });
  });

  it('keeps a multi-location card on Main when any location is preferred', () => {
    const both = card({ locs: [loc('Denver, CO', 'CO', false), loc('Austin, TX', 'TX', true)] });
    expect(onMain(both, [])).toBe(true);
  });

  it('hides blocked companies everywhere, including Hidden', () => {
    const blockedMain = card({ company: 'Blocked Co' });
    const blockedAway = card({ company: 'Blocked Co', locs: [loc('Denver, CO', 'CO', false)] });
    const blockedHidden = card({ company: 'Blocked Co' });
    const blockedWatch = card({ company: 'Stripe' });
    const v = buildView({
      cards: [blockedMain, blockedAway, blockedHidden, blockedWatch],
      settings: { watchlist: settings.watchlist, blocklist: ['Blocked Co', 'Stripe'] },
      hidden: new Set([blockedHidden.oid]),
      profile,
      now: NOW,
    });
    expect([...v.main, ...v.outOfState, ...v.hidden]).toEqual([]);
  });

  it('lists hidden cards only under Hidden and drops cards at the expiry boundary', () => {
    const hidden = card();
    const expiring = card({ expiresAt: NOW });
    const live = card({ expiresAt: NOW + 1 });
    const v = buildView({ cards: [hidden, expiring, live], settings, hidden: new Set([hidden.oid]), profile, now: NOW });
    expect(v.hidden.map((i) => i.oid)).toEqual([hidden.oid]);
    expect(v.main.map((i) => i.oid)).toEqual([live.oid]);
  });
});

describe('item fields (SPEC 6.7, 7.2, 7.3)', () => {
  it('carries flag text, platform labels and at most two explanation sentences', () => {
    const flagged = card({ flags: ['grad-window', 'citizenship', 'off-season'], terms: ['Fall 2027'] });
    const companySite = card({ title: 'Backend Go Engineer Intern', platform: 'Company site', applyUrl: 'https://careers.example.com/jobs/1' });
    const unknown = card({ platform: 'Unknown' });
    delete unknown.applyUrl;
    const v = buildView({ cards: [flagged, companySite, unknown], settings, hidden: new Set(), profile, now: NOW });
    const byOid = new Map(v.main.map((i) => [i.oid, i]));

    expect(byOid.get(flagged.oid)!.flags).toEqual([
      { code: 'grad-window', text: FLAG_TEXT['grad-window'] },
      { code: 'citizenship', text: FLAG_TEXT.citizenship },
      { code: 'off-season', text: FLAG_TEXT['off-season'] },
    ]);
    expect(byOid.get(companySite.oid)).toMatchObject({ platform: 'Company site', applyUrl: 'https://careers.example.com/jobs/1' });
    expect(byOid.get(unknown.oid)!.platform).toBe('Unknown');
    expect(byOid.get(unknown.oid)!.applyUrl).toBeUndefined();

    for (const item of v.main) {
      const sentences = item.explanation!.split(/(?<=\.)\s+/);
      expect(sentences.length).toBeLessThanOrEqual(2);
      expect(item.explanation).toMatch(/^Backend & distributed role: /);
    }
    expect(byOid.get(companySite.oid)!.explanation).toMatch(/Title mentions Go: /);
  });

  it('orders strong fresh matches first and omits fit when the profile is unavailable', () => {
    const weakFresh = card({ specialty: 'fullstack' });
    const strongOld = card({ title: 'Backend Go Engineer Intern', firstSeenAt: NOW - 30 * HOUR });
    const strongFresh = card({ title: 'Backend Go Engineer Intern' });
    const v = buildView({ cards: [weakFresh, strongOld, strongFresh], settings, hidden: new Set(), profile, now: NOW });
    expect(v.main.map((i) => [i.oid, i.tier])).toEqual([
      [strongFresh.oid, 1],
      [strongOld.oid, 2],
      [weakFresh.oid, 3],
    ]);

    const bare = buildView({ cards: [strongFresh], settings, hidden: new Set(), profile: undefined, now: NOW });
    expect(bare.main[0]).not.toHaveProperty('fit');
    expect(bare.main[0]).not.toHaveProperty('explanation');
  });
});

describe('reposts (SPEC 6.9)', () => {
  it('shows a repost with its first posting date but never as New or in a fresh tier', () => {
    const repost = card({ repostOf: NOW - 60 * 24 * HOUR });
    const plain = card();
    const v = buildView({ cards: [repost, plain], settings, hidden: new Set(), profile, now: NOW });
    const r = v.main.find((i) => i.oid === repost.oid)!;
    const p = v.main.find((i) => i.oid === plain.oid)!;
    expect(r).toMatchObject({ repostOf: NOW - 60 * 24 * HOUR, fresh: false });
    expect(p.fresh).toBe(true);
    expect(p.repostOf).toBeUndefined();
    expect([1, 3]).not.toContain(r.tier);
    const noProfile = buildView({ cards: [repost], settings, hidden: new Set(), profile: undefined, now: NOW });
    expect(noProfile.main[0]).toMatchObject({ fresh: false, tier: 4 });
  });
});
