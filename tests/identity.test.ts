import { describe, expect, it } from 'vitest';
import type { Display, Row } from '../lib/candidates.js';
import { advance, emptyIdentity, EXPIRY_MS, RETAIN_MS, type IdentityState, type SourceInput } from '../lib/identity.js';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 9, 16);

function ids() {
  let n = 0;
  return () => `o${String(++n).padStart(3, '0')}`;
}

function display(company: string, title: string, url?: string): Display {
  return {
    company,
    title,
    ...(url ? { applyUrl: url } : {}),
    platform: url ? 'Greenhouse' : 'Unknown',
    locs: [{ text: 'Seattle, WA', state: 'WA', remote: false, us: true, preferred: true }],
    terms: ['Summer 2027'],
    specialty: 'backend',
    remoteCountry: false,
    locationUnclear: false,
  };
}

function simplify(id: string, opts: Partial<Row> & { key?: string } = {}): Row {
  const company = opts.company ?? 'acme';
  const title = opts.title ?? 'software engineer';
  return {
    member: `simplify:${id}`,
    source: 'simplify',
    groupId: opts.groupId ?? (opts.key ? `req:${opts.key}` : `member:simplify:${id}`),
    company,
    title,
    locs: opts.locs ?? ['wa|seattle'],
    seasons: opts.seasons ?? ['summer'],
    postedAt: opts.postedAt ?? null,
    ageInput: opts.ageInput ?? null,
    display: 'display' in opts ? opts.display : display('Acme', 'Software Engineer Intern', `https://boards.greenhouse.io/acme/jobs/${id}`),
  };
}

function vansh(id: string, opts: Partial<Row> = {}): Row {
  return {
    member: `vansh:${id}`,
    source: 'vansh',
    groupId: null,
    company: opts.company ?? 'acme',
    title: opts.title ?? 'software engineer',
    locs: opts.locs ?? ['wa|seattle'],
    seasons: opts.seasons ?? ['summer'],
    postedAt: opts.postedAt ?? null,
    ageInput: opts.ageInput ?? null,
    display: 'display' in opts ? opts.display : display('Acme', 'Software Engineer Intern', `https://go.vansh.nyc/${id}`),
  };
}

const ok = (simplifyRows: Row[], vanshRows: Row[] = []): SourceInput[] => [
  { source: 'simplify', status: 'accepted', rows: simplifyRows },
  { source: 'vansh', status: 'accepted', rows: vanshRows },
];

/** Run a first (bootstrap) scan with empty bodies so later scans count as established. */
function bootstrapped(newId = ids()): { st: IdentityState; newId: () => string } {
  const r = advance(emptyIdentity(), ok([]), T0 - H, newId);
  return { st: r.state, newId };
}

describe('grouping and new identities', () => {
  it('groups Simplify rows by verified key and keeps distinct keys apart', () => {
    const { st, newId } = bootstrapped();
    const r = advance(st, ok([simplify('a', { key: 'gh:1' }), simplify('b', { key: 'gh:1' }), simplify('c', { key: 'gh:2' })]), T0, newId);
    expect(r.cards).toHaveLength(2);
    expect(r.cards.map((c) => c.members)).toEqual([['simplify:a', 'simplify:b'], ['simplify:c']]);
    expect(r.discoveries).toHaveLength(2);
  });

  it('treats bootstrap discoveries as silent', () => {
    const r = advance(emptyIdentity(), ok([simplify('a', { key: 'gh:1' })]), T0, ids());
    expect(r.cards).toHaveLength(1);
    expect(r.discoveries).toEqual([]);
  });

  it('attaches a unique metadata match as an alias and prefers the Simplify link', () => {
    const { st, newId } = bootstrapped();
    const r = advance(st, ok([simplify('a', { key: 'gh:1' })], [vansh('v')]), T0, newId);
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]!.sources).toEqual(['simplify', 'vansh']);
    expect(r.cards[0]!.applyUrl).toBe('https://boards.greenhouse.io/acme/jobs/a');
    expect(r.state.members['vansh:v']!.placement).toMatchObject({ kind: 'alias', target: 'req:gh:1' });
  });

  it('absorbs a shortlink that matches two direct groups', () => {
    const { st, newId } = bootstrapped();
    const r = advance(st, ok([simplify('a', { key: 'gh:1' }), simplify('b', { key: 'gh:2' })], [vansh('v')]), T0, newId);
    expect(r.cards).toHaveLength(2);
    expect(r.cards.every((c) => !c.sources.includes('vansh'))).toBe(true);
    expect(r.state.members['vansh:v']!.placement).toEqual({ kind: 'absorbed' });
    expect(r.hot.has('vansh:v')).toBe(true);
  });

  it('keeps two standalone shortlinks with identical metadata separate', () => {
    const { st, newId } = bootstrapped();
    const r = advance(st, ok([], [vansh('v1'), vansh('v2')]), T0, newId);
    expect(r.cards).toHaveLength(2);
    expect(r.discoveries).toHaveLength(2);
  });

  it('requires every match comparison', () => {
    const { st, newId } = bootstrapped();
    const far = vansh('v', { postedAt: T0 - 30 * 24 * H });
    const r = advance(st, ok([simplify('a', { key: 'gh:1', postedAt: T0 })], [far, vansh('w', { locs: ['ny|new york'] }), vansh('x', { seasons: ['fall'] })]), T0, newId);
    expect(r.cards).toHaveLength(4);
    const loose = advance(st, ok([simplify('a', { key: 'gh:1', postedAt: T0 })], [vansh('y', { locs: ['|us'], seasons: [] })]), T0, ids());
    expect(loose.cards).toHaveLength(1);
  });
});

describe('durable identity', () => {
  it('keeps the ID when every publisher ID changes under the same verified key', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' })]), T0, newId);
    const second = advance(first.state, ok([simplify('b', { key: 'gh:1' })]), T0 + H, newId);
    expect(second.cards[0]!.oid).toBe(first.cards[0]!.oid);
    expect(second.cards[0]!.firstSeenAt).toBe(T0);
    expect(second.discoveries).toEqual([]);
  });

  it('merges a keyless identity into a keyed winner on verified evidence', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' }), simplify('b')]), T0, newId);
    const [x, y] = [first.state.members['simplify:a']!.homeOid, first.state.members['simplify:b']!.homeOid];
    expect(x).not.toBe(y);
    const second = advance(first.state, ok([simplify('a', { key: 'gh:1' }), simplify('b', { key: 'gh:1' })]), T0 + H, newId);
    expect(second.cards).toHaveLength(1);
    expect(second.cards[0]!.oid).toBe(x);
    expect(second.merges).toEqual([{ from: y, to: x }]);
    expect(second.state.ids[y!]).toBeUndefined();
    expect(second.state.members['simplify:b']!.homeOid).toBe(x);
  });

  it('treats a split as a new ID that inherits dates and is not a discovery', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' }), simplify('b', { key: 'gh:1' })]), T0, newId);
    const second = advance(first.state, ok([simplify('a', { key: 'gh:1' }), simplify('b', { key: 'gh:2' })]), T0 + H, newId);
    expect(second.cards).toHaveLength(2);
    expect(second.discoveries).toEqual([]);
    const split = second.cards.find((c) => c.members.includes('simplify:b'))!;
    expect(split.firstSeenAt).toBe(T0);
  });

  it('lets an alias continue the direct ID when the Simplify listing disappears', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' })], [vansh('v')]), T0, newId);
    const oid = first.cards[0]!.oid;
    const second = advance(first.state, ok([], [vansh('v')]), T0 + H, newId);
    expect(second.cards).toHaveLength(1);
    expect(second.cards[0]!.oid).toBe(oid);
    expect(second.state.members['vansh:v']!.placement).toEqual({ kind: 'continuation', oid });
    expect(second.discoveries).toEqual([]);
  });

  it('does not alert for a shortlink that was absorbed before standing alone', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' }), simplify('b', { key: 'gh:2' })], [vansh('v')]), T0, newId);
    const second = advance(first.state, ok([simplify('a', { key: 'gh:1' })], [vansh('v', { title: 'platform engineer' })]), T0 + H, newId);
    const card = second.cards.find((c) => c.members.includes('vansh:v'))!;
    expect(card).toBeDefined();
    expect(second.discoveries).not.toContain(card.oid);
  });

  it('remembers a returning withdrawn member without a new discovery', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' })]), T0, newId);
    const gone = advance(first.state, ok([]), T0 + H, newId);
    expect(gone.cards).toEqual([]);
    expect(gone.state.members['simplify:a']!.absentSince).toBe(T0 + H);
    const back = advance(gone.state, ok([simplify('a', { key: 'gh:1' })]), T0 + 2 * H, newId);
    expect(back.cards[0]!.oid).toBe(first.cards[0]!.oid);
    expect(back.discoveries).toEqual([]);
    expect(back.state.members['simplify:a']!.absentSince).toBeUndefined();
  });
});

describe('regrouping and alert inheritance', () => {
  it('returns a member to its old ID, with that ID kept through an unverified regroup (H02)', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { groupId: 'url:A' }), simplify('b', { groupId: 'url:B' })]), T0, newId);
    const idA = first.cards.find((c) => c.members.includes('simplify:a'))!.oid;
    const idB = first.cards.find((c) => c.members.includes('simplify:b'))!.oid;
    // b moves to a's Apply URL: one card, and b's old ID loses the tie but is not pruned.
    const joined = advance(first.state, ok([simplify('a', { groupId: 'url:A' }), simplify('b', { groupId: 'url:A' })]), T0 + H, newId);
    expect(joined.cards).toHaveLength(1);
    const winner = joined.cards[0]!.oid;
    const loser = winner === idA ? idB : idA;
    expect(joined.pruned).not.toContain(loser);
    expect(joined.state.ids[loser]).toBeDefined();
    const still = advance(joined.state, ok([simplify('a', { groupId: 'url:A' }), simplify('b', { groupId: 'url:A' })]), T0 + 2 * H, newId);
    expect(still.pruned).not.toContain(loser);
    // The original URL returns: both members get their own IDs back, with no new discovery.
    const split = advance(still.state, ok([simplify('a', { groupId: 'url:A' }), simplify('b', { groupId: 'url:B' })]), T0 + 3 * H, newId);
    expect(split.cards.find((c) => c.members.includes('simplify:a'))!.oid).toBe(idA);
    expect(split.cards.find((c) => c.members.includes('simplify:b'))!.oid).toBe(idB);
    expect(split.discoveries).toEqual([]);
    expect(split.state.members['simplify:b']!.prevHome).toBeUndefined();
    expect(split.state.members['simplify:a']!.prevHome).toBeUndefined();
  });

  it('suppresses only a standalone shortlink alert, not one carried from another direct listing (M06)', () => {
    const { st, newId } = bootstrapped();
    const alone = advance(st, ok([], [vansh('v')]), T0, newId);
    expect(alone.discoveries).toHaveLength(1);
    alone.state.ids[alone.discoveries[0]!]!.alertId = 'alert-1';
    // Joining new direct A is the same possible opening: no second alert.
    const withA = advance(alone.state, ok([simplify('a', { key: 'gh:1' })], [vansh('v')]), T0 + H, newId);
    expect(withA.discoveries).toEqual([]);
    const idA = withA.cards[0]!.oid;
    const cont = advance(withA.state, ok([], [vansh('v')]), T0 + 2 * H, newId);
    expect(cont.state.members['vansh:v']!.placement).toEqual({ kind: 'continuation', oid: idA });
    // A distinct new direct B may alert: the shortlink was last attached to A.
    const withB = advance(cont.state, ok([simplify('b', { key: 'gh:2' })], [vansh('v')]), T0 + 3 * H, newId);
    const idB = withB.cards.find((c) => c.members.includes('simplify:b'))!.oid;
    expect(idB).not.toBe(idA);
    expect(withB.discoveries).toEqual([idB]);
  });
});

describe('expiry', () => {
  it('starts an identity expired when first seen past the boundary and keeps it out when re-dated', () => {
    const { st, newId } = bootstrapped();
    const old = advance(st, ok([simplify('a', { key: 'gh:1', ageInput: T0 - 80 * H })]), T0, newId);
    expect(old.cards).toEqual([]);
    expect(old.hot.size).toBe(0);
    const redated = advance(old.state, ok([simplify('a', { key: 'gh:1', ageInput: T0 + H })]), T0 + H, newId);
    expect(redated.cards).toEqual([]);
    const reissued = advance(redated.state, ok([simplify('z', { key: 'gh:1', ageInput: T0 + 2 * H })]), T0 + 2 * H, newId);
    expect(reissued.cards).toEqual([]);
  });

  it('expires a current opening at ageRef + 72 h', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' })]), T0, newId);
    expect(first.cards[0]!.expiresAt).toBe(T0 + EXPIRY_MS);
    expect(advance(first.state, ok([simplify('a', { key: 'gh:1' })]), T0 + EXPIRY_MS - 1, newId).cards).toHaveLength(1);
    const after = advance(first.state, ok([simplify('a', { key: 'gh:1' })]), T0 + EXPIRY_MS, newId);
    expect(after.cards).toEqual([]);
    expect(after.state.members['simplify:a']!.match).toBeDefined();
  });

  it('never moves the age reference forward', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1', ageInput: T0 - 10 * H })]), T0, newId);
    const second = advance(first.state, ok([simplify('a', { key: 'gh:1', ageInput: T0 })]), T0 + H, newId);
    expect(second.cards[0]!.expiresAt).toBe(T0 - 10 * H + EXPIRY_MS);
  });

  it('suppresses an alias of an expired direct group and keeps it out after the Simplify row leaves', () => {
    const { st, newId } = bootstrapped();
    const old = advance(st, ok([simplify('a', { key: 'gh:1', ageInput: T0 - 80 * H })]), T0, newId);
    const withAlias = advance(old.state, ok([simplify('a', { key: 'gh:1', ageInput: T0 - 80 * H })], [vansh('v')]), T0 + H, newId);
    expect(withAlias.cards).toEqual([]);
    expect(withAlias.hot.has('vansh:v')).toBe(true);
    const gone = advance(withAlias.state, ok([], [vansh('v')]), T0 + 2 * H, newId);
    expect(gone.cards).toEqual([]);
    expect(gone.state.members['vansh:v']!.placement).toMatchObject({ kind: 'alias' });
  });

  it('matches a new shortlink against a retained expired match row', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' })]), T0, newId);
    const gone = advance(first.state, [{ source: 'simplify', status: 'accepted', rows: [], previous: [simplify('a', { key: 'gh:1' })] }, { source: 'vansh', status: 'accepted', rows: [] }], T0 + H, newId);
    expect(gone.state.members['simplify:a']!.match).toBeDefined();
    const later = advance(gone.state, ok([], [vansh('v')]), T0 + EXPIRY_MS + H, newId);
    expect(later.cards).toEqual([]);
    expect(later.discoveries).toEqual([]);
  });

  it('keeps an expired member that changed to a distinct key out of the new group', () => {
    const { st, newId } = bootstrapped();
    const old = advance(st, ok([simplify('a', { key: 'gh:1', ageInput: T0 - 80 * H })]), T0, newId);
    const moved = advance(old.state, ok([simplify('a', { key: 'gh:9' }), simplify('n', { key: 'gh:9' })]), T0 + H, newId);
    expect(moved.cards).toHaveLength(1);
    expect(moved.cards[0]!.members).toEqual(['simplify:n']);
    expect(moved.state.members['simplify:a']!.groupId).toBe('req:gh:1');
  });
});

describe('expiry between scans', () => {
  it('holds out a row whose boundary passed since the last scan when it moves to a fresh key (H03)', () => {
    const { st, newId } = bootstrapped();
    const before = advance(st, ok([simplify('a', { key: 'gh:1', ageInput: T0 - 71 * H }), simplify('n', { key: 'gh:9' })]), T0, newId);
    expect(before.cards).toHaveLength(2);
    const fresh = before.cards.find((c) => c.members.includes('simplify:n'))!;
    // A's boundary is T0 + 1 h. The first scan after it sees A's publisher ID on B's key.
    const after = advance(before.state, ok([simplify('a', { key: 'gh:9' }), simplify('n', { key: 'gh:9' })]), T0 + 2 * H, newId);
    expect(after.cards).toHaveLength(1);
    expect(after.cards[0]!.oid).toBe(fresh.oid);
    expect(after.cards[0]!.members).toEqual(['simplify:n']);
    expect(after.cards[0]!.expiresAt).toBe(fresh.expiresAt);
    expect(after.merges).toEqual([]);
    const a = after.state.members['simplify:a']!;
    expect(a.expiredAt).toBe(T0 + 2 * H);
    expect(a.groupId).toBe('req:gh:1');
  });

  it('ends a continuation at the shortlink boundary when that comes first (M04)', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1', ageInput: T0 - 10 * H })], [vansh('v', { ageInput: T0 - 33 * H })]), T0, newId);
    expect(first.cards[0]!.expiresAt).toBe(T0 - 10 * H + EXPIRY_MS);
    const cont = advance(first.state, ok([], [vansh('v', { ageInput: T0 - 33 * H })]), T0 + H, newId);
    expect(cont.cards).toHaveLength(1);
    expect(cont.cards[0]!.oid).toBe(first.cards[0]!.oid);
    expect(cont.cards[0]!.expiresAt).toBe(T0 - 33 * H + EXPIRY_MS);
    // The direct identity keeps its own clock.
    expect(cont.state.ids[first.cards[0]!.oid]!.ageRef).toBe(T0 - 10 * H);
    const boundary = T0 - 33 * H + EXPIRY_MS;
    const held = advance(cont.state, ok([], [vansh('v', { ageInput: T0 - 33 * H })]), boundary, newId, () => true);
    expect(held.cards).toEqual([]);
    expect(held.held.map((c) => [c.oid, c.expiresAt])).toEqual([[cont.cards[0]!.oid, boundary]]);
  });
});

describe('sources and retention', () => {
  it('prunes an obsolete key observation a week after it stops being listed under that key (M03)', () => {
    const { st, newId } = bootstrapped();
    const one = advance(st, ok([simplify('a', { key: 'gh:1' })]), T0, newId);
    const two = advance(one.state, ok([simplify('a', { key: 'gh:2' })]), T0 + H, newId);
    expect(two.cards[0]!.oid).toBe(one.cards[0]!.oid);
    expect(two.state.keys['gh:1']!.obs['simplify:a']).toBe(T0 + H);
    expect(two.state.keys['gh:2']!.obs['simplify:a']).toBe(0);
    const later = advance(two.state, ok([simplify('a', { key: 'gh:2' })]), T0 + H + RETAIN_MS - 1, newId);
    expect(later.state.keys['gh:1']).toBeDefined();
    // A usable 304 confirms the same absence.
    const notModified: SourceInput[] = [
      { source: 'simplify', status: 'not-modified', rows: [simplify('a', { key: 'gh:2' })] },
      { source: 'vansh', status: 'accepted', rows: [] },
    ];
    const pruned = advance(later.state, notModified, T0 + H + RETAIN_MS, newId);
    expect(pruned.state.keys['gh:1']).toBeUndefined();
    expect(pruned.state.keys['gh:2']!.obs['simplify:a']).toBe(0);
    expect(pruned.state.keys['gh:2']!.oid).toBe(one.cards[0]!.oid);
  });

  it('keeps the last rows of a failed source without marking absence', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' })], [vansh('v', { title: 'other' })]), T0, newId);
    const failed = advance(first.state, [
      { source: 'simplify', status: 'failed', rows: [simplify('a', { key: 'gh:1' })] },
      { source: 'vansh', status: 'accepted', rows: [] },
    ], T0 + H, newId);
    expect(failed.cards).toHaveLength(1);
    expect(failed.state.members['simplify:a']!.absentSince).toBeUndefined();
    expect(failed.state.members['vansh:v']!.absentSince).toBe(T0 + H);
  });

  it('prunes members a week after absence and drops unreferenced identities', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' })]), T0, newId);
    const oid = first.cards[0]!.oid;
    const gone = advance(first.state, ok([]), T0 + H, newId);
    expect(gone.state.keys['gh:1']!.obs).toEqual({ 'simplify:a': T0 + H });
    const pruned = advance(gone.state, ok([]), T0 + H + RETAIN_MS, newId);
    expect(pruned.state.members['simplify:a']).toBeUndefined();
    expect(pruned.state.keys['gh:1']).toBeUndefined();
    expect(pruned.pruned).toContain(oid);
  });

  it('does not prune while the source is unavailable', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1' })]), T0, newId);
    const gone = advance(first.state, ok([]), T0 + H, newId);
    const failed = advance(gone.state, [{ source: 'simplify', status: 'failed', rows: [] }, { source: 'vansh', status: 'failed', rows: [] }], T0 + H + RETAIN_MS, newId);
    expect(failed.state.members['simplify:a']).toBeDefined();
  });

  it('purges a disabled source', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([], [vansh('v')]), T0, newId);
    const off = advance(first.state, [{ source: 'simplify', status: 'accepted', rows: [] }, { source: 'vansh', status: 'disabled', rows: [vansh('v')] }], T0 + H, newId);
    expect(off.cards).toEqual([]);
    expect(Object.keys(off.state.members)).toEqual([]);
    expect(Object.keys(off.state.ids)).toEqual([]);
  });

  it('asks for rehydration when a listed row has no display payload', () => {
    const { st, newId } = bootstrapped();
    const first = advance(st, ok([simplify('a', { key: 'gh:1', display: undefined })]), T0, newId);
    expect(first.cards).toEqual([]);
    expect([...first.rehydrate]).toEqual(['simplify']);
  });
});

describe('card fields', () => {
  it('derives flags and the earliest Simplify posting date', () => {
    const { st, newId } = bootstrapped();
    const d = display('Acme', 'Software Engineer Intern - Graduate', 'https://boards.greenhouse.io/acme/jobs/1');
    const r = advance(st, ok([
      simplify('a', { key: 'gh:1', postedAt: T0 - 5 * H, display: { ...d, degrees: ["Bachelor's"], terms: ['Fall 2027'] } }),
      simplify('b', { key: 'gh:1', postedAt: T0 - 9 * H, display: { ...d, sponsorship: 'citizenship', terms: ['Fall 2027'] } }),
    ]), T0, newId);
    const c = r.cards[0]!;
    expect(c.postedAt).toBe(T0 - 9 * H);
    expect(c.flags).toEqual(['grad-window', 'graduate-wording', 'citizenship', 'off-season']);
    expect(c.keys).toEqual(['gh:1']);
  });
});
