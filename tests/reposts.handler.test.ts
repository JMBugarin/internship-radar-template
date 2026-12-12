/** Reposts and cross-source title variants end to end on the local store (SPEC 6.3, 6.9). */
import { describe, expect, it, vi } from 'vitest';
import { dispatch, MAX_DISPATCH_ENTRIES } from '../lib/alerts.js';
import type { ListingsResponse } from '../lib/api-types.js';
import { newSessionToken, SESSION_COOKIE, sessionId } from '../lib/auth.js';
import { PARSE_REVISION } from '../lib/candidates.js';
import { decodeIdentity, decodeSnapshot, encodeIdentity, encodeSnapshot } from '../lib/codec.js';
import { EXPIRY_MS } from '../lib/identity.js';
import { KEY } from '../lib/lua.js';
import { listings } from '../lib/routes/radar.js';
import { DISPATCH_BUDGET_MS, PROPOSAL_TARGET_BYTES, PUBLISHED_LIMIT_BYTES } from '../lib/scan.js';
import { isFresh } from '../src/filters.js';
import { filler, simplifyRow, vanshRow } from './helpers/fixtures.js';
import { localAvailable } from './helpers/redis.js';
import { at, device, manual, published, rig, type Rig } from './helpers/rig.js';

const up = await localAvailable();
const DAY = 86_400_000;
const MIN = 60_000;

async function read(r: Rig): Promise<ListingsResponse> {
  const token = newSessionToken();
  await r.deps.account.createSession(sessionId(token), r.clock.t, 3600, 10);
  const req = new Request('https://radar.example/api/listings', {
    headers: { origin: 'https://radar.example', 'x-real-ip': '10.2.0.1', cookie: `${SESSION_COOKIE}=${token}` },
  });
  return (await (await listings(req, r.deps)).json()) as ListingsResponse;
}

const posted = (r: Rig, ms: number) => Math.floor((r.clock.t - ms) / 1000);
const STRONG = 'Backend Go Engineer Intern';

function attach(r: Rig) {
  r.deps.sendPush = async (sub, payload) => {
    r.sent.push({ endpoint: sub.endpoint, payload });
    return { status: r.reply.status };
  };
}

const outbox = async (r: Rig) => Object.values((await r.deps.push.read()).outbox);

/** Bootstrap both feeds with filler rows. */
async function boot(r: Rig) {
  r.feed.set('simplify', filler(60, 's'));
  r.feed.set('vansh', filler(60, 'v'));
  await manual(r);
}

/** Older stores lack opening evidence. Revision 2 has only a display date. */
async function asPreviousRelease(r: Rig, revision?: number) {
  const identity = decodeIdentity((await r.deps.scan.readForScan()).identity);
  for (const id of Object.values(identity.ids)) delete id.reposts;
  await r.deps.redis.set(r.prefix + KEY.identity, encodeIdentity(identity));
  const k = r.prefix + KEY.snapSimplify;
  const snap = decodeSnapshot(await r.deps.redis.get(k), 'simplify')!;
  const { parser: _p, ...old } = snap;
  if (revision !== undefined) snap.parser = revision;
  for (const row of old.rows) if (row.display) {
    delete row.display.repostMatch;
    if (revision === undefined) delete row.display.repostOf;
  }
  await r.deps.redis.set(k, encodeSnapshot(revision === undefined ? old : snap, new Set(old.rows.filter((x) => x.display).map((x) => x.member))));
  const back = decodeSnapshot(await r.deps.redis.get(k), 'simplify')!;
  expect(back.parser).toBe(revision);
  expect(back.rows.some((x) => x.display?.repostOf !== undefined)).toBe(revision !== undefined);
}

async function company5(r: Rig) {
  return (await read(r)).main.find((i) => i.company === 'Company 5')!;
}

async function checkRepost(r: Rig, first: number) {
  const item = await company5(r);
  expect(item).toMatchObject({ fresh: false, strong: true, tier: 2, repostOf: first });
  expect(r.clock.t - item.firstSeenAt).toBeLessThan(DAY);
  expect(isFresh(item, r.clock.t)).toBe(false);
  expect(isFresh({ firstSeenAt: item.firstSeenAt }, r.clock.t)).toBe(true);
  expect((await r.deps.scan.readCoord(undefined, undefined)).lastRun?.newCount).toBe(0);
  return item;
}

async function watchCompany5(r: Rig) {
  const settings = await r.deps.view.getSettings();
  expect((await r.deps.view.casSettings({ ...settings, watchlist: ['Company 5'] })).ok).toBe(true);
}

describe.skipIf(!up)('reposts and title variants on the local store', () => {
  it('shows a repost marked with its first posting date, without New, a new count or an alert', async () => {
    const r = rig(at(9, 9, 0));
    await r.deps.push.subscribe('hash-a', device('device-a'), r.clock.t);
    r.feed.set('simplify', filler(60, 's'));
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);

    // Company 5 closed its posting 30 days ago and re-listed it under a new requisition.
    const twin = simplifyRow(5, { active: false, title: 'Backend Go Engineer Intern', date_posted: posted(r, 30 * DAY) });
    const repost = simplifyRow(6, { company_name: 'Company 5', title: 'Backend Go Engineer Project Intern', date_posted: posted(r, 0) });
    const fresh = simplifyRow(7, { title: 'Backend Go Engineer Intern' });
    r.feed.set('simplify', [...filler(60, 's'), twin, repost, fresh]);
    expect(await manual(r)).toMatchObject({ outcome: 'done', changed: true });

    const run = await r.deps.scan.readCoord(undefined, undefined);
    expect(run.lastRun?.newCount).toBe(1);
    expect(r.sent.map((s) => JSON.parse(s.payload).body)).toEqual(['Company 7: Backend Go Engineer Intern (Seattle, WA)']);
    const cards = (await published(r)).cards;
    expect(cards.find((c) => c.company === 'Company 5')?.repostOf).toBe(twin.date_posted! * 1000);

    const body = await read(r);
    const item = body.main.find((i) => i.company === 'Company 5')!;
    expect(item).toMatchObject({ fresh: false });
    expect(item.repostOf).toBe(twin.date_posted! * 1000);
    expect(body.main.find((i) => i.company === 'Company 7')).toMatchObject({ fresh: true });
    expect(body.main.find((i) => i.company === 'Company 7')?.repostOf).toBeUndefined();
  });

  it('shows one card for a role both sources list under slightly different titles', async () => {
    const r = rig(at(9, 9, 0));
    r.feed.set('simplify', filler(60, 's'));
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);

    const s = simplifyRow(8, { company_name: 'TikTok', title: 'Machine Learning Engineer Project Intern - Global Monetization Product and Technology', locations: ['San Jose, CA'] });
    const v = vanshRow(8, { company_name: 'TikTok', title: 'Machine Learning Engineer Intern, Global Monetization Product and Technology', locations: ['San Jose, CA'] });
    r.feed.set('simplify', [...filler(60, 's'), s]);
    r.feed.set('vansh', [...filler(60, 'v'), v]);
    expect(await manual(r)).toMatchObject({ outcome: 'done', changed: true });

    const tiktok = (await published(r)).cards.filter((c) => c.company === 'TikTok');
    expect(tiktok).toHaveLength(1);
    expect(tiktok[0]!.sources).toEqual(['simplify', 'vansh']);
    expect(tiktok[0]!.applyUrl).toBe(s.url);
  });

  it('cancels a pending alert once its opening is marked a repost and never sends it (R1-H01)', async () => {
    const r = rig(at(10, 9, 0), { push: false });
    await r.deps.push.subscribe('hash-a', device('device-a'), r.clock.t);
    await boot(r);
    const live = simplifyRow(6, { company_name: 'Company 5', title: STRONG, date_posted: posted(r, 0) });
    r.feed.set('simplify', [...filler(60, 's'), live]);
    await manual(r);
    expect((await outbox(r)).map((e) => e.state)).toEqual(['pending']);

    const pending = (await outbox(r))[0]!;
    const twin = simplifyRow(5, { active: false, title: STRONG, date_posted: posted(r, 30 * DAY) });
    r.feed.set('simplify', [...filler(60, 's'), live, twin]);
    await manual(r);
    expect((await published(r)).cards.find((c) => c.company === 'Company 5')?.repostOf).toBe(twin.date_posted! * 1000);

    expect((await outbox(r)).map((e) => [e.state, e.meta.payload])).toEqual([['cancelled', undefined]]);
    expect((await published(r)).status.outboxPending).toBe('0');

    // A legacy pending record against a marked publication still meets the dispatch guard.
    await r.deps.redis.hset(r.prefix + KEY.outbox, { [pending.meta.id]: 'pending' });
    await r.deps.redis.hset(r.prefix + KEY.outboxMeta, { [pending.meta.id]: pending.raw });
    await r.deps.redis.hset(r.prefix + KEY.status, { outboxPending: 1 });
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, cancelled: 1 });
    expect((await outbox(r)).map((e) => e.state)).toEqual(['cancelled']);
    // A retry and later scans send nothing.
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, cancelled: 0 });
    await manual(r);
    expect(r.sent).toEqual([]);
  });

  it('cancels a reservation inherited through a verified merge into a repost (R1-H01)', async () => {
    const r = rig(at(10, 10, 0), { push: false });
    await r.deps.push.subscribe('hash-a', device('device-a'), r.clock.t);
    const a = simplifyRow(1, { title: STRONG, date_posted: posted(r, 0) });
    r.feed.set('simplify', [...filler(60, 's'), a]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const b = simplifyRow(2, { company_name: 'Company 1', title: STRONG, url: 'https://careers.company1.example/jobs?id=77', date_posted: posted(r, 0) });
    r.feed.set('simplify', [...filler(60, 's'), a, b]);
    await manual(r);
    const before = (await published(r)).cards.filter((c) => c.company === 'Company 1');
    expect(before).toHaveLength(2);
    const ca = before.find((c) => c.keys.length === 1)!;
    const cb = before.find((c) => c.keys.length === 0)!;
    expect((await outbox(r)).map((e) => [e.state, e.meta.oid])).toEqual([['pending', cb.oid]]);

    const twin = simplifyRow(3, { company_name: 'Company 1', active: false, title: STRONG, date_posted: posted(r, 30 * 86_400_000) });
    r.feed.set('simplify', [...filler(60, 's'), a, { ...b, url: a.url }, twin]);
    await manual(r);
    const after = (await published(r)).cards.filter((c) => c.company === 'Company 1');
    expect(after.map((c) => [c.oid, c.repostOf])).toEqual([[ca.oid, twin.date_posted! * 1000]]);
    expect((await outbox(r)).map((e) => [e.state, e.meta.oid, e.meta.payload])).toEqual([['cancelled', ca.oid, undefined]]);
    expect((await published(r)).status.outboxPending).toBe('0');

    // A correction really clears the evidence before the worker returns.
    r.feed.set('simplify', [...filler(60, 's'), { ...a, terms: ['Fall 2027'] }, { ...b, url: a.url, terms: ['Fall 2027'] }]);
    await manual(r);
    expect((await published(r)).cards.map((c) => [c.oid, c.repostOf])).toEqual([[ca.oid, undefined]]);
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, cancelled: 0 });
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0 });
    expect(r.sent).toEqual([]);
  });

  it('cancels the full backlog in the commit, preserves attempts and stays silent after alias expiry', async () => {
    const r = rig(at(10, 9, 0));
    await r.deps.push.subscribe('hash-a', device('device-a'), r.clock.t);
    await boot(r);
    const count = 2 * MAX_DISPATCH_ENTRIES + 1;
    const live = Array.from({ length: count }, (_, i) => simplifyRow(i, { title: STRONG, date_posted: posted(r, 0) }));
    r.feed.set('simplify', [...filler(60, 's'), ...live]);
    expect((await manual(r)).dispatched?.sent).toBe(MAX_DISPATCH_ENTRIES);
    const before = await outbox(r);
    const attempted = before.filter((e) => e.state === 'attempted');
    expect(attempted).toHaveLength(MAX_DISPATCH_ENTRIES);
    expect(before.filter((e) => e.state === 'pending')).toHaveLength(MAX_DISPATCH_ENTRIES + 1);

    const aliases = live.flatMap(({ company_name }, i) => [
      vanshRow(i, { company_name, title: STRONG, date_posted: posted(r, EXPIRY_MS - 7 * MIN) }),
      vanshRow(i + count, { company_name, title: STRONG, active: false, date_posted: posted(r, 30 * DAY) }),
    ]);
    r.feed.set('vansh', [...filler(60, 'v'), ...aliases]);
    const commit = vi.spyOn(r.deps.scan, 'commit');
    const report = await manual(r);
    expect(report).toMatchObject({ outcome: 'done', pendingAlerts: 0 });
    expect(report.dispatched).toBeUndefined();
    expect(commit).toHaveBeenCalledTimes(1);
    const proposal = commit.mock.calls[0]![0];
    expect(r.deps.scan.commitBytes(proposal)).toBeLessThan(PROPOSAL_TARGET_BYTES);
    expect(Buffer.byteLength(proposal.published)).toBeLessThan(PUBLISHED_LIMIT_BYTES);
    expect(proposal.outbox).toHaveLength(MAX_DISPATCH_ENTRIES + 1);
    expect(proposal.outbox.every((op) => op.state === 'cancelled' && !('payload' in JSON.parse(op.meta)))).toBe(true);
    expect(proposal.status.outboxPending).toBe('0');
    const after = await outbox(r);
    expect(after).toHaveLength(count);
    expect(after).toEqual(expect.arrayContaining(attempted));
    expect(after.filter((e) => e.state === 'cancelled')).toHaveLength(MAX_DISPATCH_ENTRIES + 1);
    expect((await published(r)).status.outboxPending).toBe('0');
    expect(await manual(r)).toMatchObject({ sources: { simplify: 'not-modified', vansh: 'not-modified' }, pendingAlerts: 0 });
    const cards = (await published(r)).cards;
    expect(cards).toHaveLength(count);
    expect(cards.every((c) => c.sources.length === 1 && c.repostOf !== undefined)).toBe(true);
    expect(r.sent).toHaveLength(MAX_DISPATCH_ENTRIES);
  });

  it('cancels a held repost while the worker is down, even if later evidence clears', async () => {
    const r = rig(at(10, 9, 0), { push: false });
    await watchCompany5(r);
    await r.deps.push.subscribe('hash-a', device('device-a'), r.clock.t);
    await boot(r);
    const live = simplifyRow(5, { title: STRONG, date_posted: posted(r, EXPIRY_MS - 7 * MIN) });
    r.feed.set('simplify', [...filler(60, 's'), live]);
    expect((await manual(r)).pendingAlerts).toBe(1);
    const twin = simplifyRow(6, { company_name: live.company_name, active: false, title: STRONG, date_posted: posted(r, 30 * DAY) });
    r.feed.set('simplify', [...filler(60, 's'), live, twin]);
    expect((await manual(r)).pendingAlerts).toBe(0);
    const marked = await checkRepost(r, twin.date_posted! * 1000);
    expect(marked.expiresAt).toBeLessThan(r.clock.t);
    expect((await outbox(r)).map((e) => [e.state, e.meta.payload])).toEqual([['cancelled', undefined]]);
    r.feed.set('simplify', [...filler(60, 's'), { ...live, terms: ['Fall 2027'] }]);
    await manual(r);
    expect(await company5(r)).toMatchObject({ oid: marked.oid, keep: true, fresh: true });
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, cancelled: 0 });
    expect(r.sent).toEqual([]);
  });

  it('retains the opening decision after two 304s expire the alias, until its source is purged', async () => {
    const r = rig(at(10, 9, 0));
    await boot(r);
    const live = simplifyRow(5, { title: STRONG, date_posted: posted(r, 0) });
    const alias = vanshRow(5, { title: STRONG, date_posted: posted(r, EXPIRY_MS - 7 * MIN) });
    const twin = vanshRow(6, { company_name: live.company_name, active: false, title: STRONG, date_posted: posted(r, 30 * DAY) });
    r.feed.set('simplify', [...filler(60, 's'), live]);
    r.feed.set('vansh', [...filler(60, 'v'), alias, twin]);
    await manual(r);
    const { oid, firstSeenAt, expiresAt, sources } = await checkRepost(r, twin.date_posted! * 1000);
    expect(sources).toEqual(['simplify', 'vansh']);
    expect((await manual(r)).sources).toEqual({ simplify: 'not-modified', vansh: 'not-modified' });
    expect(await checkRepost(r, twin.date_posted! * 1000)).toMatchObject({ oid, firstSeenAt, expiresAt, sources: ['simplify'] });
    await r.deps.scan.setSourcePolicy('vansh', false);
    expect((await read(r)).main).toEqual([]);
    await manual(r);
    expect(await company5(r)).toMatchObject({ oid, fresh: true });
    expect((await company5(r)).repostOf).toBeUndefined();
  });

  it('keeps a repost through absence from an accepted body and a twin-free return', async () => {
    const r = rig(at(10, 9, 0));
    await boot(r);
    const live = simplifyRow(5, { title: STRONG, date_posted: posted(r, 0) });
    const twin = simplifyRow(6, { company_name: live.company_name, active: false, title: STRONG, date_posted: posted(r, 30 * DAY) });
    r.feed.set('simplify', [...filler(60, 's'), live, twin]);
    await manual(r);
    const { oid, firstSeenAt, expiresAt } = await checkRepost(r, twin.date_posted! * 1000);
    r.feed.set('simplify', filler(60, 's'));
    expect((await manual(r)).sources?.simplify).toBe('ok');
    expect((await published(r)).cards).toEqual([]);
    r.feed.set('simplify', [...filler(60, 's'), live]);
    await manual(r);
    expect(await checkRepost(r, twin.date_posted! * 1000)).toMatchObject({ oid, firstSeenAt, expiresAt });
  });

  it('retains the date through expiry, compaction and watchlist rehydration without a twin', async () => {
    const r = rig(at(10, 9, 0));
    await boot(r);
    const live = simplifyRow(5, { title: STRONG, date_posted: posted(r, EXPIRY_MS - 7 * MIN) });
    const twin = simplifyRow(6, { company_name: live.company_name, active: false, title: STRONG, date_posted: posted(r, 30 * DAY) });
    r.feed.set('simplify', [...filler(60, 's'), live, twin]);
    await manual(r);
    const { oid, firstSeenAt, expiresAt } = await checkRepost(r, twin.date_posted! * 1000);
    await manual(r);
    expect((await published(r)).cards).toEqual([]);
    const compact = decodeSnapshot((await r.deps.scan.readForScan()).snapSimplify, 'simplify')!;
    expect(compact.rows.map((x) => x.display)).toEqual([undefined]);
    await watchCompany5(r);
    expect((await manual(r)).sources?.simplify).toBe('not-modified');
    r.feed.set('simplify', [...filler(60, 's'), live]);
    r.feed.requests.length = 0;
    expect((await manual(r)).sources?.simplify).toBe('ok');
    expect(r.feed.requests.find((q) => q.source === 'simplify')).toEqual({ source: 'simplify' });
    expect(await checkRepost(r, twin.date_posted! * 1000)).toMatchObject({ oid, firstSeenAt, expiresAt, keep: true });
    expect(expiresAt).toBeLessThan(r.clock.t);
  });

  it('refetches numeric revision 2 and imports its date when the twin has just left', async () => {
    const r = rig(at(10, 9, 0));
    await boot(r);
    const live = simplifyRow(5, { title: STRONG, date_posted: posted(r, 0) });
    const twin = simplifyRow(6, { company_name: live.company_name, active: false, title: STRONG, date_posted: posted(r, 30 * DAY) });
    r.feed.set('simplify', [...filler(60, 's'), live, twin]);
    await manual(r);
    await asPreviousRelease(r, 2);
    expect(PARSE_REVISION).not.toBe(2);
    r.feed.set('simplify', [...filler(60, 's'), live]);
    r.feed.requests.length = 0;
    await manual(r);
    expect(r.feed.requests.find((q) => q.source === 'simplify')).toEqual({ source: 'simplify' });
    await checkRepost(r, twin.date_posted! * 1000);
    expect(decodeSnapshot((await r.deps.scan.readForScan()).snapSimplify, 'simplify')!.parser).toBe(PARSE_REVISION);
    expect((await manual(r)).sources?.simplify).toBe('not-modified');
  });

  it('refetches a snapshot from the previous release in full and marks an unchanged repost (R1-M01)', async () => {
    const r = rig(at(10, 11, 0));
    await boot(r);
    const twin = simplifyRow(5, { active: false, title: STRONG, date_posted: posted(r, 30 * 86_400_000) });
    const live = simplifyRow(6, { company_name: 'Company 5', title: STRONG, date_posted: posted(r, 0) });
    r.feed.set('simplify', [...filler(60, 's'), twin, live]);
    await manual(r);
    await asPreviousRelease(r);

    r.feed.requests.length = 0;
    await manual(r);
    // Same bytes: the old snapshot sends no validator, Vansh's current one still does.
    expect(r.feed.requests).toEqual([{ source: 'simplify' }, { source: 'vansh', etag: expect.any(String) }]);
    expect(await company5(r)).toMatchObject({ fresh: false, repostOf: twin.date_posted! * 1000 });
    expect(decodeSnapshot(await r.deps.redis.get(r.prefix + KEY.snapSimplify), 'simplify')!.parser).toBe(PARSE_REVISION);

    r.feed.requests.length = 0;
    await manual(r);
    expect(r.feed.requests.every((q) => q.etag)).toBe(true);
    expect(await company5(r)).toMatchObject({ fresh: false, repostOf: twin.date_posted! * 1000 });
  });

  it('keeps the previous-release snapshot through a failed first refresh, then marks on the next body (R1-M01)', async () => {
    const r = rig(at(10, 12, 0));
    await boot(r);
    const twin = simplifyRow(5, { active: false, title: STRONG, date_posted: posted(r, 30 * 86_400_000) });
    const live = simplifyRow(6, { company_name: 'Company 5', title: STRONG, date_posted: posted(r, 0) });
    const rows = [...filler(60, 's'), twin, live];
    r.feed.set('simplify', rows);
    await manual(r);
    await asPreviousRelease(r);

    r.feed.fail('simplify', 500);
    await manual(r);
    const kept = decodeSnapshot(await r.deps.redis.get(r.prefix + KEY.snapSimplify), 'simplify')!;
    expect(kept.parser).toBeUndefined();
    expect(kept.rows.some((x) => x.member.endsWith(live.id))).toBe(true);
    expect((await company5(r)).repostOf).toBeUndefined();

    r.feed.set('simplify', rows);
    r.feed.requests.length = 0;
    await manual(r);
    expect(r.feed.requests.find((q) => q.source === 'simplify')).toEqual({ source: 'simplify' });
    expect(await company5(r)).toMatchObject({ fresh: false, repostOf: twin.date_posted! * 1000 });
  });

  it('keeps a repost marked after its closed twin leaves the feed (R1-L01)', async () => {
    const r = rig(at(10, 13, 0));
    await r.deps.push.subscribe('hash-a', device('device-a'), r.clock.t);
    await boot(r);
    const twin = simplifyRow(5, { active: false, title: STRONG, date_posted: posted(r, 30 * 86_400_000) });
    const live = simplifyRow(6, { company_name: 'Company 5', title: STRONG, date_posted: posted(r, 0) });
    r.feed.set('simplify', [...filler(60, 's'), twin, live]);
    await manual(r);
    expect(await company5(r)).toMatchObject({ fresh: false, repostOf: twin.date_posted! * 1000 });

    r.feed.set('simplify', [...filler(60, 's'), live]);
    await manual(r);
    expect(await company5(r)).toMatchObject({ fresh: false, repostOf: twin.date_posted! * 1000 });
    expect((await r.deps.scan.readCoord(undefined, undefined)).lastRun?.newCount).toBe(0);
    await manual(r);
    expect(await company5(r)).toMatchObject({ fresh: false, repostOf: twin.date_posted! * 1000 });
    expect(r.sent).toEqual([]);
  });

  it('does not date a repost after the card posting date when sources disagree (R1-M02)', async () => {
    const r = rig(at(9, 9, 0));
    await boot(r);
    const H = 3_600_000;
    // Simplify has listed it since Dec 7, 09:00; the shortlink's closed twin is from Dec 7, 21:00.
    const s = simplifyRow(6, { company_name: 'Company 5', title: STRONG, date_posted: posted(r, 48 * H) });
    const v = vanshRow(6, { company_name: 'Company 5', title: STRONG, date_posted: posted(r, 0) });
    const closed = vanshRow(7, { company_name: 'Company 5', title: STRONG, active: false, date_posted: posted(r, 36 * H) });
    r.feed.set('simplify', [...filler(60, 's'), s]);
    r.feed.set('vansh', [...filler(60, 'v'), v, closed]);
    await manual(r);
    const item = await company5(r);
    expect(item.sources).toEqual(['simplify', 'vansh']);
    expect(item.postedAt).toBe(s.date_posted! * 1000);
    expect(item.repostOf).toBeUndefined();
    expect(item.fresh).toBe(true);

    // A closed twin from before Dec 7 marks it, dated before the posting date.
    const older = vanshRow(8, { company_name: 'Company 5', title: STRONG, active: false, date_posted: posted(r, 20 * 24 * H) });
    r.feed.set('vansh', [...filler(60, 'v'), v, closed, older]);
    await manual(r);
    const marked = await company5(r);
    expect(marked.repostOf).toBe(older.date_posted! * 1000);
    expect(marked.repostOf!).toBeLessThan(marked.postedAt!);
    expect(marked.fresh).toBe(false);
  });
});
