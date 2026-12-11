/**
 * Source handling on the local store: one-sided bootstrap, lost snapshots, capacity
 * recovery and the operator source policy (SPEC 3, 6.6, 9, 13.1).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeIdentity, decodeSnapshot } from '../lib/codec.js';
import { dispatch } from '../lib/alerts.js';
import { DISPATCH_BUDGET_MS } from '../lib/scan.js';
import { FEED_URL } from '../lib/feed.js';
import { KEY } from '../lib/lua.js';
import { readableCards } from '../lib/routes/radar.js';
import { ScanStore } from '../lib/store-scan.js';
import { filler, simplifyRow, vanshRow } from './helpers/fixtures.js';
import { localAvailable } from './helpers/redis.js';
import { at, device, manual, published, rig, type Rig } from './helpers/rig.js';

const up = await localAvailable();
const d = describe.skipIf(!up);

const strongVansh = (n: number, company: string) => vanshRow(n, { title: 'Backend Go Engineer Intern', company_name: company });

async function stored(r: Rig) {
  const read = await r.deps.scan.readForScan();
  return {
    simplify: decodeSnapshot(read.snapSimplify, 'simplify'),
    vansh: decodeSnapshot(read.snapVansh, 'vansh'),
    rawVansh: read.snapVansh,
    identity: decodeIdentity(read.identity),
    status: read.status,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

d('sources on the local store', () => {
  it('bootstraps each source silently, including a peer that first succeeds later', async () => {
    const r = rig(at(9, 9, 0));
    await r.deps.push.subscribe('hash-a', device('a'), r.clock.t);
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.fail('vansh', 500);
    const first = await manual(r);
    expect(first).toMatchObject({ outcome: 'partial', sources: { simplify: 'ok', vansh: 'failed:http-500' } });
    expect((await stored(r)).identity.bootstrapped.vansh).toBeUndefined();

    // The peer's first accepted body is its bootstrap: its openings are listed, not alerted.
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(1), strongVansh(2, 'Vansh Only')]);
    const second = await manual(r);
    expect(second).toMatchObject({ outcome: 'done', sources: { simplify: 'not-modified', vansh: 'ok' } });
    expect((await published(r)).cards.map((c) => c.company).sort()).toEqual(['Company 1', 'Vansh Only']);
    expect(r.sent).toHaveLength(0);

    // After its bootstrap, a new strong vanshb03 opening alerts.
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(1), strongVansh(2, 'Vansh Only'), strongVansh(3, 'Later Co')]);
    await manual(r);
    expect(r.sent.map((s) => JSON.parse(s.payload).body)).toEqual(['Later Co: Backend Go Engineer Intern (Seattle, WA)']);
  });

  it('keeps the publication when a lost snapshot cannot be refetched, then recovers with a plain GET', async () => {
    const r = rig(at(9, 10, 0));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' })]);
    await manual(r);
    const before = await published(r);

    await r.deps.redis.del(r.prefix + KEY.snapVansh);
    r.feed.fail('vansh', 502);
    const lost = await manual(r);
    expect(lost).toMatchObject({ outcome: 'failed', sources: { vansh: 'failed:snapshot-lost' } });
    const kept = await published(r);
    expect(kept.cards).toEqual(before.cards);
    expect(kept.status.pubVersion).toBe(before.status.pubVersion);

    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' })]);
    r.feed.requests.length = 0;
    const back = await manual(r);
    expect(back).toMatchObject({ outcome: 'done', sources: { vansh: 'ok' } });
    expect(r.feed.requests.find((q) => q.source === 'vansh')?.etag).toBeUndefined();
    expect((await published(r)).cards.map((c) => c.company).sort()).toEqual(['Company 1', 'Seven']);

    r.feed.requests.length = 0;
    expect(await manual(r)).toMatchObject({ sources: { simplify: 'not-modified', vansh: 'not-modified' } });
    expect(r.feed.requests.every((q) => q.etag)).toBe(true);
  });

  it('commits the other source when a fresh body does not fit, keeps the old validator and recovers', async () => {
    const r = rig(at(9, 11, 0));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' })]);
    await manual(r);
    const oldEtag = (await stored(r)).vansh?.etag;
    expect(oldEtag).toBeTruthy();

    // A fresh vanshb03 body that would not fit the commit (SPEC 13.1).
    const real = ScanStore.commitBytes.bind(ScanStore);
    const spy = vi.spyOn(ScanStore, 'commitBytes').mockImplementation((c) => (c.sources.vansh === 'ok' ? Number.MAX_SAFE_INTEGER : real(c)));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), simplifyRow(2)]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' }), vanshRow(8, { company_name: 'Eight' })]);
    const tight = await manual(r);
    expect(tight).toMatchObject({ outcome: 'partial', sources: { simplify: 'ok', vansh: 'failed:capacity' } });
    let s = await stored(r);
    expect(s.vansh?.etag).toBe(oldEtag);
    expect(JSON.parse(s.status.sources!).vansh).toMatchObject({ error: 'capacity', unconditional: true });
    expect((await published(r)).cards.map((c) => c.company).sort()).toEqual(['Company 1', 'Company 2', 'Seven']);

    // Once it fits, the source is fetched without a validator and accepted.
    spy.mockRestore();
    r.feed.requests.length = 0;
    const fits = await manual(r);
    expect(fits).toMatchObject({ outcome: 'done', sources: { vansh: 'ok' } });
    expect(r.feed.requests.find((q) => q.source === 'vansh')?.etag).toBeUndefined();
    s = await stored(r);
    expect(s.vansh?.etag).not.toBe(oldEtag);
    expect((await published(r)).cards.map((c) => c.company).sort()).toEqual(['Company 1', 'Company 2', 'Eight', 'Seven']);
  });

  it('disables a source: reads omit its cards, pending alerts are suppressed and the next run purges it', async () => {
    const r = rig(at(9, 12, 0), { push: false });
    await r.deps.push.subscribe('hash-a', device('a'), r.clock.t);
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(1), vanshRow(5, { company_name: 'Five' })]);
    await manual(r);
    // With no push transport, the new alert stays pending in the outbox.
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(1), vanshRow(5, { company_name: 'Five' }), strongVansh(6, 'Six')]);
    await manual(r);
    expect(Object.values((await r.deps.push.read()).outbox).map((e) => e.state)).toEqual(['pending']);

    const set = await r.deps.scan.setSourcePolicy('vansh', false);
    expect(set).toMatchObject({ policyVersion: 1, purge: ['vansh'], enabled: { simplify: true, vansh: false } });

    // Reads omit every card that contains the disabled source until a rebuild.
    const pub = await published(r);
    expect(readableCards(pub.cards, pub.status)).toEqual([]);

    // Delivery checks the policy and suppresses the pending alert.
    const sent: string[] = [];
    r.deps.sendPush = async (_sub, payload) => {
      sent.push(payload);
      return { status: 201 };
    };
    const report = await dispatch(r.deps, DISPATCH_BUDGET_MS);
    expect(report).toMatchObject({ sent: 0, cancelled: 1 });
    expect(sent).toEqual([]);

    // The next run does not fetch the source and purges it under the scan fence.
    r.feed.requests.length = 0;
    const purge = await manual(r);
    expect(purge).toMatchObject({ outcome: 'done', sources: { simplify: 'not-modified', vansh: 'disabled' } });
    expect(r.feed.requests.map((q) => q.source)).toEqual(['simplify']);
    const s = await stored(r);
    expect(s.rawVansh).toBeNull();
    expect(Object.values(s.identity.members).some((m) => m.source === 'vansh')).toBe(false);
    expect(s.identity.bootstrapped.vansh).toBeUndefined();
    expect(JSON.parse(s.status.sources!).vansh).toEqual({ outcome: 'disabled' });
    const after = await published(r);
    expect(after.cards.map((c) => [c.company, c.sources])).toEqual([['Company 1', ['simplify']]]);
    expect(readableCards(after.cards, after.status)).toHaveLength(1);
  });

  it('rebuilds a commit that races a policy change and re-enables as a fresh, silent bootstrap', async () => {
    const r = rig(at(9, 13, 0));
    await r.deps.push.subscribe('hash-a', device('a'), r.clock.t);
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(1), vanshRow(5, { company_name: 'Five' })]);
    await manual(r);

    // The operator turns the source off while a run is fetching it.
    const base = r.deps.fetchImpl!;
    let flipped = false;
    r.deps.fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await base(input, init);
      if (!flipped && String(input) === FEED_URL.vansh) {
        flipped = true;
        await r.deps.scan.setSourcePolicy('vansh', false);
      }
      return res;
    }) as typeof fetch;
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(1), vanshRow(5, { company_name: 'Five' }), strongVansh(6, 'Six')]);
    const raced = await manual(r);
    expect(flipped).toBe(true);
    expect(raced).toMatchObject({ outcome: 'done', sources: { vansh: 'disabled' } });
    expect((await published(r)).cards.map((c) => c.company)).toEqual(['Company 1']);
    expect((await stored(r)).rawVansh).toBeNull();
    expect(r.sent).toHaveLength(0);

    // Turned back on, the source bootstraps again without alerts, then alerts on new openings.
    r.deps.fetchImpl = base;
    await r.deps.scan.setSourcePolicy('vansh', true);
    r.feed.requests.length = 0;
    const again = await manual(r);
    expect(again).toMatchObject({ outcome: 'done', sources: { vansh: 'ok' } });
    expect(r.feed.requests.find((q) => q.source === 'vansh')?.etag).toBeUndefined();
    expect((await published(r)).cards.map((c) => c.company).sort()).toEqual(['Company 1', 'Five', 'Six']);
    expect(r.sent).toHaveLength(0);

    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(1), vanshRow(5, { company_name: 'Five' }), strongVansh(6, 'Six'), strongVansh(9, 'Nine')]);
    await manual(r);
    expect(r.sent.map((s) => JSON.parse(s.payload).body)).toEqual(['Nine: Backend Go Engineer Intern (Seattle, WA)']);
  });

  it('serializes concurrent policy writes through the version check', async () => {
    const r = rig(at(9, 14, 0));
    const results = await Promise.all([r.deps.scan.setSourcePolicy('vansh', false), r.deps.scan.setSourcePolicy('simplify', false)]);
    expect(results.map((x) => x.policyVersion).sort()).toEqual([1, 2]);
    const status = await r.deps.scan.readStatus();
    expect(status.policyVersion).toBe('2');
    expect(JSON.parse(status.enabled!)).toEqual({ simplify: false, vansh: false });
  });

  it('compacts an expired row in Redis, keeps the validator and holds out a new matching shortlink (V5)', async () => {
    const r = rig(at(20, 9, 0));
    const posted = Math.floor((r.clock.t + 5 * 60_000 - 71 * 3_600_000) / 1000);
    const old = simplifyRow(5, { company_name: 'Old Co', title: 'Backend Go Engineer Intern', date_posted: posted });
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), old]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' })]);
    await manual(r);
    expect((await published(r)).cards.map((c) => c.company)).toContain('Old Co');
    const etag = (await stored(r)).simplify?.etag;

    // Past the boundary with no feed change: the next commit strips the display fields.
    r.clock.t += 2 * 3_600_000;
    await manual(r);
    const s = await stored(r);
    expect(s.simplify?.etag).toBe(etag);
    const member = s.simplify!.rows.find((x) => x.member.endsWith(old.id))!;
    expect(member.display).toBeUndefined();
    expect((await published(r)).cards.map((c) => c.company)).not.toContain('Old Co');

    // A new shortlink for the same opening arrives; Simplify answers 304 to the kept validator.
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' }), vanshRow(50, { company_name: 'Old Co', title: 'Backend Go Engineer Intern' })]);
    r.feed.requests.length = 0;
    expect(await manual(r)).toMatchObject({ sources: { simplify: 'not-modified', vansh: 'ok' } });
    expect(r.feed.requests.find((q) => q.source === 'simplify')?.etag).toBe(etag);
    expect((await published(r)).cards.map((c) => c.company)).not.toContain('Old Co');
    expect(r.sent).toHaveLength(0);
  });

  it('expires a card during an outage of both sources and strips its display on that commit (V6)', async () => {
    const r = rig(at(20, 13, 0));
    const posted = Math.floor((r.clock.t + 5 * 60_000 - 71 * 3_600_000) / 1000);
    const old = simplifyRow(6, { company_name: 'Outage Co', date_posted: posted });
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), old]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' })]);
    await manual(r);
    const before = await published(r);
    expect(before.cards.map((c) => c.company)).toContain('Outage Co');
    const card = before.cards.find((c) => c.company === 'Outage Co')!;

    r.feed.fail('simplify', 503);
    r.feed.fail('vansh', 503);
    r.clock.t = card.expiresAt - 60_000;
    expect(readableCards(before.cards, before.status).length).toBeGreaterThan(0);
    r.clock.t = card.expiresAt + 4 * 60_000; // manual() adds five minutes
    expect(await manual(r)).toMatchObject({ outcome: 'failed', sources: { simplify: 'failed:http-503', vansh: 'failed:http-503' } });
    const after = await published(r);
    expect(after.cards.map((c) => c.company).sort()).toEqual(['Company 1', 'Seven']);
    const member = (await stored(r)).simplify!.rows.find((x) => x.member.endsWith(old.id))!;
    expect(member.display).toBeUndefined();
  });
});
