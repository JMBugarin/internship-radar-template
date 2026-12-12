import { describe, expect, it } from 'vitest';
import { compactRow, epochMs, expandRow, FeedRejected, parseBody, shrinkCheck, SHRINK_SPAN_MS, toRow, type Row, type ShrinkResult } from '../lib/candidates.js';
import { advance, emptyIdentity } from '../lib/identity.js';

const lowOf = (r: ShrinkResult) => (r.ok ? undefined : r.low);

const S = 1_765_000_000; // epoch seconds, December 2025
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

function rec(over: Record<string, unknown> = {}): Record<string, unknown> & { id: string } {
  return {
    id: uuid(),
    company_name: 'Acme Inc.',
    title: 'Software Engineer Intern',
    url: 'https://boards.greenhouse.io/acme/jobs/1234567',
    locations: ['Seattle, WA'],
    active: true,
    is_visible: true,
    date_posted: S,
    date_updated: S + 60,
    terms: ['Summer 2027'],
    category: 'Software Engineering',
    degrees: ["Bachelor's", "Master's"],
    sponsorship: 'Offers Sponsorship',
    ...over,
  } as Record<string, unknown> & { id: string };
}

const body = (rows: unknown[]) => JSON.stringify(rows);

describe('feed validation', () => {
  it('rejects non-JSON, non-array and empty bodies', () => {
    expect(() => parseBody('simplify', '{')).toThrow(FeedRejected);
    expect(() => parseBody('simplify', '{}')).toThrow('not-array');
    expect(() => parseBody('simplify', '[]')).toThrow('not-array');
  });

  it('counts every row sharing an ID as malformed', () => {
    const a = rec();
    const rows = [a, { ...a }, ...Array.from({ length: 60 }, () => rec())];
    const p = parseBody('simplify', body(rows));
    expect(p.malformed).toBe(2);
    expect(p.rows).toHaveLength(60);
  });

  it('counts a duplicated ID even when one of its rows has a malformed field', () => {
    const a = rec();
    const rows = [a, { ...a, locations: 'Seattle, WA' }, ...Array.from({ length: 60 }, () => rec())];
    const p = parseBody('simplify', body(rows));
    expect(p.malformed).toBe(2);
    expect(p.rows).toHaveLength(60);
  });

  it('rejects a body with fewer than 95% well-formed rows', () => {
    const rows = [...Array.from({ length: 18 }, () => rec()), { id: 'x' }, rec({ active: 'yes' })];
    expect(() => parseBody('simplify', body(rows))).toThrow('schema');
    const fine = [...Array.from({ length: 19 }, () => rec()), { id: 'x' }];
    expect(parseBody('simplify', body(fine)).malformed).toBe(1);
  });

  it('parses dates independently and treats malformed values as absent', () => {
    expect(epochMs(S)).toBe(S * 1000);
    expect(epochMs(S + 0.5)).toBeNull();
    expect(epochMs(-1)).toBeNull();
    expect(epochMs('1765000000')).toBeNull();
    const r = toRow('simplify', rec({ date_posted: 'bad' }));
    if (typeof r === 'string') throw new Error(r);
    expect(r.postedAt).toBeNull();
    expect(r.ageInput).toBe((S + 60) * 1000);
  });
});

describe('candidate filter', () => {
  it('builds a keyed Simplify row with display fields', () => {
    const r = toRow('simplify', rec());
    if (typeof r === 'string') throw new Error(r);
    expect(r.groupId).toBe('req:greenhouse:1234567');
    expect(r.company).toBe('acme');
    expect(r.title).toBe('software engineer');
    expect(r.seasons).toEqual(['summer']);
    expect(r.display).toMatchObject({ platform: 'Greenhouse', degrees: ["Bachelor's", "Master's"], sponsorship: 'offers', terms: ['Summer 2027'] });
  });

  it('applies the filter reasons in order', () => {
    expect(toRow('simplify', rec({ active: false }))).toBe('closed');
    expect(toRow('simplify', rec({ terms: ['Summer 2026'] }))).toBe('term');
    expect(toRow('simplify', rec({ title: 'Software Engineer Intern (Summer 2026)', terms: [] }))).toBe('title-year');
    expect(toRow('simplify', rec({ locations: ['London, UK'] }))).toBe('not-us');
    expect(toRow('simplify', rec({ title: 'Data Scientist Intern', category: 'Data Science' }))).toBe('role');
    expect(toRow('simplify', rec({ degrees: ["Master's", 'PhD'] }))).toBe('degree');
  });

  it('treats unknown degree labels, mixed arrays and blank categories as no evidence', () => {
    const a = toRow('simplify', rec({ degrees: ['Some college'] }));
    const b = toRow('simplify', rec({ degrees: ["Bachelor's", 3], category: '  ' }));
    for (const r of [a, b]) {
      if (typeof r === 'string') throw new Error(r);
      expect(r.display!.degrees).toBeUndefined();
    }
  });

  it('groups keyless rows by a digest of the exact URL, or by member without a valid link', () => {
    const a = toRow('simplify', rec({ url: 'https://acme.example/careers?id=7#apply' }));
    const b = toRow('simplify', rec({ url: 'https://acme.example/careers?id=7#apply' }));
    const c = toRow('simplify', rec({ url: 'javascript:alert(1)' }));
    if (typeof a === 'string' || typeof b === 'string' || typeof c === 'string') throw new Error('filtered');
    expect(a.groupId).toMatch(/^url:[0-9a-f]{64}$/);
    expect(a.groupId).toBe(b.groupId);
    expect(a.display!.platform).toBe('Company site');
    expect(c.groupId).toBe(`member:${c.member}`);
    expect(c.display!.applyUrl).toBeUndefined();
    expect(c.display!.platform).toBe('Unknown');
  });

  it('accepts only single-segment HTTPS shortlinks for vanshb03', () => {
    const ok = toRow('vansh', rec({ url: 'https://go.vansh.nyc/abc', season: 'Summer', terms: undefined }));
    const bad = toRow('vansh', rec({ url: 'https://go.vansh.nyc/a/b', season: 'Summer' }));
    const http = toRow('vansh', rec({ url: 'http://go.vansh.nyc/abc', season: 'Summer' }));
    if (typeof ok === 'string' || typeof bad === 'string' || typeof http === 'string') throw new Error('filtered');
    expect(ok.groupId).toBeNull();
    expect(ok.display!.applyUrl).toBe('https://go.vansh.nyc/abc');
    expect(ok.display!.platform).toBe('Unknown');
    expect(bad.display!.applyUrl).toBeUndefined();
    expect(http.display!.applyUrl).toBeUndefined();
  });

  it('reads the vanshb03 season as a 2027 term', () => {
    const fall = toRow('vansh', rec({ url: 'https://go.vansh.nyc/x', season: 'Fall' }));
    if (typeof fall === 'string') throw new Error(fall);
    expect(fall.display!.terms).toEqual(['Fall 2027']);
    expect(toRow('vansh', rec({ url: 'https://go.vansh.nyc/x', season: 7 }))).not.toBeTypeOf('string');
  });

  it('round-trips the compact row', () => {
    const r = toRow('simplify', rec());
    if (typeof r === 'string') throw new Error(r);
    const { display: _d, ...rest } = r;
    expect(expandRow(compactRow(r))).toEqual(rest);
  });
});

describe('shrink check', () => {
  const t = 1_000_000;
  it('requires 50 rows at bootstrap', () => {
    expect(shrinkCheck(49, undefined, undefined, t)).toMatchObject({ ok: false, code: 'too-few' });
    expect(shrinkCheck(50, undefined, undefined, t)).toEqual({ ok: true });
  });

  it('accepts a sustained low count after three bodies over an hour', () => {
    const one = shrinkCheck(400, 1000, undefined, t);
    expect(one.ok).toBe(false);
    const two = shrinkCheck(420, 1000, lowOf(one), t + 30 * 60_000);
    expect(two.ok).toBe(false);
    const three = shrinkCheck(390, 1000, lowOf(two), t + SHRINK_SPAN_MS);
    expect(three).toEqual({ ok: true });
  });

  it('restarts the sequence on a different low count', () => {
    const one = shrinkCheck(400, 1000, undefined, t);
    const two = shrinkCheck(200, 1000, lowOf(one), t + 60_000);
    expect(two).toMatchObject({ ok: false, low: { count: 200, seen: 1 } });
  });
});

describe('repost detection (SPEC 6.9)', () => {
  const DAY = 86_400;
  let job = 9_000_000;
  const closed = (over: Record<string, unknown> = {}) =>
    rec({ active: false, url: `https://boards.greenhouse.io/acme/jobs/${++job}`, date_posted: S - 30 * DAY, ...over });
  const parse = (rows: unknown[], source: 'simplify' | 'vansh' = 'simplify') => parseBody(source, body(rows)).rows;

  it('marks a re-listing of a closed role with the earliest earlier posting date, across title variants', () => {
    const rows = parse([rec(), closed(), closed({ date_posted: S - 60 * DAY, title: 'Intern, Software Project Engineer' })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.display!.repostOf).toBe((S - 60 * DAY) * 1000);
  });

  it.each([
    ['posted within a day', { date_posted: S - DAY + 60 }],
    ['posted after it', { date_posted: S + DAY }],
    ['posted more than 180 days before', { date_posted: S - 181 * DAY }],
    ['with no posting date', { date_posted: undefined }],
    ['from another cycle', { terms: ['Summer 2026'] }],
    ['in another season', { terms: ['Fall 2027'] }],
    ['in a place it does not share', { locations: ['Austin, TX'] }],
    ['outside the US', { locations: ['London, UK'] }],
    ['hidden by the source', { is_visible: false }],
    ['at another company', { company_name: 'Other Co' }],
    ['with another title', { title: 'Hardware Engineer Intern' }],
  ])('ignores a closed twin %s', (_label, over) => {
    const rows = parse([rec(), closed(over)]);
    expect(rows[0]!.display!.repostOf).toBeUndefined();
  });

  it('includes both window ends and nothing a second beyond either', () => {
    const first = (gap: number) => parse([rec(), closed({ date_posted: S - gap })])[0]!.display!.repostOf;
    expect(first(DAY)).toBe((S - DAY) * 1000);
    expect(first(180 * DAY)).toBe((S - 180 * DAY) * 1000);
    expect(first(DAY - 1)).toBeUndefined();
    expect(first(180 * DAY + 1)).toBeUndefined();
  });

  it('ignores an open twin, which is a concurrent posting', () => {
    const rows = parse([rec(), rec({ url: 'https://boards.greenhouse.io/acme/jobs/7654321', date_posted: S - 30 * DAY })]);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.display!.repostOf)).toEqual([undefined, undefined]);
  });

  it('accepts a twin with unknown terms or country-only US location, and reads vanshb03 seasons', () => {
    expect(parse([rec(), closed({ terms: [] })])[0]!.display!.repostOf).toBe((S - 30 * DAY) * 1000);
    expect(parse([rec(), closed({ locations: ['United States'] })])[0]!.display!.repostOf).toBe((S - 30 * DAY) * 1000);
    const v = (over: Record<string, unknown>) => rec({ url: 'https://go.vansh.nyc/a1', terms: undefined, season: 'Summer', ...over });
    const twin = v({ active: false, url: 'https://go.vansh.nyc/a0', date_posted: S - 10 * DAY });
    expect(parse([v({}), twin], 'vansh')[0]!.display!.repostOf).toBe((S - 10 * DAY) * 1000);
    expect(parse([v({}), { ...twin, season: 'Fall' }], 'vansh')[0]!.display!.repostOf).toBeUndefined();
  });
});

describe('sticky repost evidence (SPEC 6.9)', () => {
  const DAY = 86_400;
  const twin = () => rec({ active: false, url: 'https://boards.greenhouse.io/acme/jobs/1111111', date_posted: S - 30 * DAY });
  const marked = () => {
    const live = rec();
    return { live, rows: parseBody('simplify', body([live, twin()])).rows };
  };

  function afterEdit(before: Row[], after: Row[]) {
    let n = 0;
    const next = () => String(++n);
    const source = before[0]!.source;
    const first = advance(emptyIdentity(), [{ source, status: 'accepted', rows: before }], S * 1000, next);
    const result = advance(first.state, [{ source, status: 'accepted', rows: after, previous: before }], S * 1000 + 60_000, next, () => true);
    const cards = [...result.cards, ...result.held];
    expect(cards).toHaveLength(1);
    return cards[0]!.repostOf;
  }

  it('keeps the mark after the closed twin leaves the feed', () => {
    const { live, rows: before } = marked();
    expect(before[0]!.display!.repostOf).toBe((S - 30 * DAY) * 1000);
    const after = parseBody('simplify', body([live])).rows;
    expect(after[0]!.display!.repostOf).toBeUndefined();
    expect(afterEdit(before, after)).toBe((S - 30 * DAY) * 1000);
  });

  it('keeps the earlier of a carried and a current date', () => {
    const { live, rows: before } = marked();
    const after = parseBody('simplify', body([live, rec({ active: false, url: 'https://boards.greenhouse.io/acme/jobs/2222222', date_posted: S - 10 * DAY })])).rows;
    expect(afterEdit(before, after)).toBe((S - 30 * DAY) * 1000);
    const earlier = parseBody('simplify', body([live, rec({ active: false, url: 'https://boards.greenhouse.io/acme/jobs/3333333', date_posted: S - 60 * DAY })])).rows;
    expect(afterEdit(before, earlier)).toBe((S - 60 * DAY) * 1000);
  });

  it.each([
    ['another title', { title: 'Backend Engineer Intern' }],
    ['another company', { company_name: 'Other Co' }],
    ['no posting date', { date_posted: undefined }],
    ['a posting 180 days and one second after the kept date', { date_posted: S + 150 * DAY + 1 }],
    ['a posting date the evidence no longer fits', { date_posted: S - 30 * DAY }],
  ])('drops the mark when the row now has %s', (_label, over) => {
    const { live, rows: before } = marked();
    const after = parseBody('simplify', body([{ ...live, ...over }])).rows;
    expect(after).toHaveLength(1);
    expect(afterEdit(before, after)).toBeUndefined();
  });

  it('carries nothing to an unrelated opening or from an initially compact row', () => {
    const { rows: before } = marked();
    const other = parseBody('simplify', body([rec({ url: 'https://careers.example/other' })])).rows;
    expect(afterEdit(before, other)).toBeUndefined();
    const { live, rows: cold } = marked();
    delete cold[0]!.display;
    const after = parseBody('simplify', body([live])).rows;
    expect(afterEdit(cold, after)).toBeUndefined();
  });

  for (const source of ['simplify', 'vansh'] as const) {
    for (const keepTwin of [true, false]) {
      it(`rechecks the closed location and year-aware term on ${source}, twin present: ${keepTwin}`, () => {
        const live = rec({ season: 'Summer', locations: ['Seattle, WA', 'Austin, TX'] });
        const closed = { ...twin(), season: 'Summer' };
        const before = parseBody(source, body([live, closed])).rows;
        const edited = (over: Record<string, unknown>) =>
          afterEdit(before, parseBody(source, body([{ ...live, ...over }, ...(keepTwin ? [closed] : [])])).rows);
        expect(edited({ locations: ['Austin, TX'] })).toBeUndefined();
        expect(edited({ terms: ['Fall 2027'], season: 'Fall' })).toBeUndefined();
        if (source === 'simplify') expect(edited({ terms: ['Summer 2026', 'Fall 2027'] })).toBeUndefined();
        expect(edited({ title: 'Intern, Software Project Engineer', locations: ['Seattle, Washington'], terms: ['summer 2027'], season: 'summer' })).toBe((S - 30 * DAY) * 1000);
      });
    }
  }
});
