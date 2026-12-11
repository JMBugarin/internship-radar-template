/**
 * Scheduling, recovery and withdrawal on the local store: slot coverage and binding, the
 * rolling scan budget, request recovery, pending alert recovery, fault injection, lost
 * snapshots, size limits and source withdrawal (SPEC 3, 6.6, 8.1-8.4, 10.3, 13.1).
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StatusResponse } from '../lib/api-types.js';
import { hashPassphrase } from '../lib/auth.js';
import { dispatch } from '../lib/alerts.js';
import { decodeIdentity } from '../lib/codec.js';
import { KEY } from '../lib/lua.js';
import { login } from '../lib/routes/account.js';
import { readableCards, scheduleTrigger, status } from '../lib/routes/radar.js';
import { DISPATCH_BUDGET_MS, PUBLISHED_LIMIT_BYTES, runScan } from '../lib/scan.js';
import { BUDGET_STARTS, LEASE_LIFETIME_MS } from '../lib/store-scan.js';
import { pacificDay } from '../lib/time.js';
import { filler, simplifyRow, vanshRow } from './helpers/fixtures.js';
import { localAvailable } from './helpers/redis.js';
import { at, device, manual, published, rig, type Rig } from './helpers/rig.js';

const up = await localAvailable();
const d = describe.skipIf(!up);
const ORIGIN = 'https://radar.example';
const strong = (title = 'Backend Go Engineer Intern') => ({ title, locations: ['Seattle, WA'] });

afterEach(() => {
  vi.restoreAllMocks();
});

async function session(r: Rig): Promise<string> {
  (r.deps.env as { passHash?: string }).passHash = await hashPassphrase('synthetic passphrase');
  const res = await login(new Request(`${ORIGIN}/api/login`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-real-ip': '10.2.0.1' }, body: JSON.stringify({ passphrase: 'synthetic passphrase' }) }), r.deps);
  return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
}

async function poll(r: Rig, cookie: string, requestId?: string): Promise<StatusResponse> {
  const res = await status(new Request(`${ORIGIN}/api/status${requestId ? `?request=${requestId}` : ''}`, { headers: { origin: ORIGIN, cookie, 'x-real-ip': '10.2.0.1' } }), r.deps);
  expect(res.status).toBe(200);
  return (await res.json()) as StatusResponse;
}

const delivery = (name: string, scheduledAt: number, executionId: string) => scheduleTrigger({ name, scheduledAt: new Date(scheduledAt), executionId })!;
const seed = (r: Rig) => {
  r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
  r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' })]);
};

d('scheduled slots end to end', () => {
  it('covers a slot with a usable run that started before its first delivery (M01)', async () => {
    const r = rig(at(15, 9, 57));
    seed(r);
    await manual(r); // starts at 10:02, inside the 10:00 slot window
    const before = await published(r);
    r.feed.requests.length = 0;
    r.clock.t = at(15, 10, 8);
    const report = await runScan(r.deps, delivery('scan-halfhourly', at(15, 10, 0), 'first'), { sleep: async () => {} });
    expect(report).toMatchObject({ admission: 'terminal' });
    expect(r.feed.requests).toEqual([]);
    expect((await published(r)).status.pubVersion).toBe(before.status.pubVersion);
    const coord = await r.deps.scan.readCoord(undefined);
    expect(coord.lastSlot).toMatchObject({ state: 'covered', scheduledAt: at(15, 10, 0) });
  });

  it('binds an execution to its first slot and checks the cron that owns each time (M01)', async () => {
    const r = rig(at(15, 10, 31));
    seed(r);
    expect(await runScan(r.deps, delivery('scan-halfhourly', at(15, 10, 30), 'exec-1'), { sleep: async () => {} })).toMatchObject({ admission: 'admitted', outcome: 'done' });
    r.clock.t = at(15, 11, 1);
    const slot = { id: `scan-halfhourly:${at(15, 11, 0)}`, scheduledAt: at(15, 11, 0), closeAt: at(15, 11, 15), executionId: 'exec-1' };
    expect(await r.deps.scan.admit({ mode: 'scheduled', slot, closed: [] })).toMatchObject({ kind: 'terminal', state: 'rejected', reason: 'execution-mismatch' });
    expect(scheduleTrigger({ name: 'scan-last', scheduledAt: new Date(at(15, 10, 0)), executionId: 'x' })).toBeUndefined();
    expect(scheduleTrigger({ name: 'scan-halfhourly', scheduledAt: new Date(at(15, 21, 45)), executionId: 'x' })).toBeUndefined();
    expect(scheduleTrigger({ name: 'scan-last', scheduledAt: new Date(at(15, 21, 45)), executionId: 'x' })).toBeDefined();
  });

  it('shows a slot with no delivery as missed on a normal status poll (M01)', async () => {
    const r = rig(at(15, 10, 1));
    seed(r);
    const cookie = await session(r);
    expect(await runScan(r.deps, delivery('scan-halfhourly', at(15, 10, 0), 'only'), { sleep: async () => {} })).toMatchObject({ outcome: 'done' });
    r.clock.t = at(15, 10, 46);
    const s = await poll(r, cookie);
    expect(s.lastSlot).toEqual({ scheduledAt: at(15, 10, 30), state: 'missed', reason: 'no-delivery' });
  });

  it('admits the 1,400th start in the rolling window and holds the next (V1)', async () => {
    const r = rig(at(15, 12, 0));
    seed(r);
    const t = r.clock.t;
    const members = Array.from({ length: BUDGET_STARTS - 1 }, (_, i) => ({ score: t - 1_000_000 - i * 1_000, member: `old-${i}` }));
    const [first, ...rest] = members;
    await r.deps.redis.zadd(r.prefix + KEY.starts, first!, ...rest);
    expect(await manual(r)).toMatchObject({ admission: 'admitted', outcome: 'done' });
    r.clock.t += 6 * 60_000;
    const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    expect(q).toMatchObject({ kind: 'scan-budget' });
    expect((q as { resetAt: number }).resetAt).toBe(members.at(-1)!.score + 31 * 24 * 3_600_000);
  });

  it('finishes a stranded refresh through a later scheduled delivery with no browser open (V2)', async () => {
    const r = rig(at(15, 10, 2));
    seed(r);
    const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    const id = (q as { id: string }).id;
    // A worker takes the lease and dies; the request has ten minutes to finish.
    expect(await r.deps.scan.admit({ mode: 'manual', closed: [] })).toMatchObject({ kind: 'admitted' });
    r.clock.t = at(15, 10, 7);
    expect(r.clock.t).toBeGreaterThan(at(15, 10, 2) + LEASE_LIFETIME_MS);
    // The 10:00 slot's delivery arrives late in its window and claims the queued request.
    const report = await runScan(r.deps, delivery('scan-halfhourly', at(15, 10, 0), 'later'), { sleep: async () => {} });
    expect(report).toMatchObject({ admission: 'admitted', outcome: 'done' });
    const c = await r.deps.scan.readCoord(id);
    expect(c.request).toMatchObject({ id, state: 'done', attempts: 2 });
    expect((await published(r)).cards.map((x) => x.company).sort()).toEqual(['Company 1', 'Seven']);
  });
});

d('pending alert recovery (M05, V7)', () => {
  async function pendingAlert(start: number): Promise<Rig> {
    const r = rig(start, { push: false });
    await r.deps.push.subscribe('hash-a', device('a'), r.clock.t);
    seed(r);
    await manual(r);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' }), vanshRow(8, { company_name: 'Eight Co', ...strong() })]);
    await manual(r);
    expect(Object.values((await r.deps.push.read()).outbox).map((e) => e.state)).toEqual(['pending']);
    expect((await r.deps.scan.readStatus()).outboxPending).toBe('1');
    return r;
  }

  const transport = (r: Rig) => {
    r.deps.sendPush = async (sub, payload) => {
      r.sent.push({ endpoint: sub.endpoint, payload });
      return { status: 201 };
    };
  };

  it('drains a committed delivery from an authenticated status poll', async () => {
    const r = await pendingAlert(at(16, 9, 0));
    const cookie = await session(r);
    transport(r);
    const kicked: Promise<unknown>[] = [];
    r.deps.waitUntil = (p) => kicked.push(p);
    await poll(r, cookie);
    expect(kicked).toHaveLength(1);
    await Promise.all(kicked);
    expect(r.sent.map((s) => JSON.parse(s.payload).body)).toEqual(['Eight Co: Backend Go Engineer Intern (Seattle, WA)']);
    expect((await r.deps.scan.readStatus()).outboxPending).toBe('0');
    // Nothing left: the next poll starts no work.
    kicked.length = 0;
    await poll(r, cookie);
    expect(kicked).toHaveLength(0);
  });

  it('drains a committed delivery after an admitted scan fails before publication', async () => {
    const r = await pendingAlert(at(16, 9, 0));
    transport(r);
    await r.deps.redis.del(r.prefix + KEY.snapSimplify);
    r.feed.fail('simplify', 503);
    r.clock.t = at(16, 9, 31);
    const before = await published(r);
    const report = await runScan(r.deps, delivery('scan-halfhourly', at(16, 9, 30), 'failed'), { sleep: async () => {} });
    expect(report).toMatchObject({ admission: 'admitted', reason: 'snapshot-lost', dispatched: { sent: 1 } });
    expect(r.sent).toHaveLength(1);
    const after = await published(r);
    expect(after.status.pubVersion).toBe(before.status.pubVersion);
    expect(after.status['lease.token']).toBeUndefined();
    expect(after.status.outboxPending).toBe('0');
    expect(Object.values((await r.deps.push.read()).outbox).map((e) => e.state)).toEqual(['attempted']);
  });

  it('drains a committed delivery from a scheduled delivery that does not scan', async () => {
    const r = await pendingAlert(at(16, 9, 57)); // the two runs start at 10:02 and 10:07
    transport(r);
    r.clock.t = at(16, 10, 9);
    const report = await runScan(r.deps, delivery('scan-halfhourly', at(16, 10, 0), 'covered'), { sleep: async () => {} });
    expect(report).toMatchObject({ admission: 'terminal', dispatched: { sent: 1 } });
    expect(r.sent).toHaveLength(1);
    expect(Object.values((await r.deps.push.read()).outbox).map((e) => e.state)).toEqual(['attempted']);
  });
});

d('commit atomicity (H06)', () => {
  it('leaves the publication and request untouched when a record has the wrong type', async () => {
    const r = rig(at(17, 9, 0));
    seed(r);
    await manual(r);
    const before = await published(r);
    const scanBefore = await r.deps.scan.readForScan();
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), simplifyRow(2)]);
    // Corrupt the run receipts while the worker is fetching.
    const base = r.deps.fetchImpl!;
    r.deps.fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      await r.deps.redis.del(r.prefix + KEY.run);
      await r.deps.redis.set(r.prefix + KEY.run, 'not a hash');
      return base(input, init);
    }) as typeof fetch;
    r.clock.t += 5 * 60_000;
    const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    await expect(runScan(r.deps, { kind: 'manual' }, { sleep: async () => {} })).rejects.toThrow(/WRONGTYPE/);
    const after = await published(r);
    expect(after.cards).toEqual(before.cards);
    expect(after.status.pubVersion).toBe(before.status.pubVersion);
    const scanAfter = await r.deps.scan.readForScan();
    expect(scanAfter.identity).toBe(scanBefore.identity);
    expect(scanAfter.snapSimplify).toBe(scanBefore.snapSimplify);
    expect(scanAfter.status['req.state']).toBe('running');
    expect(scanAfter.status.pending).toBe((q as { id: string }).id);
  });
});

d('lost snapshots and size limits (H04, M02)', () => {
  it('keeps the publication through a schema-invalid recovery body and a rate limit', async () => {
    const r = rig(at(18, 9, 0));
    seed(r);
    await manual(r);
    const before = await published(r);
    await r.deps.redis.del(r.prefix + KEY.snapVansh);

    r.feed.raw('vansh', JSON.stringify([{ id: 'not-a-row' }]));
    expect(await manual(r)).toMatchObject({ outcome: 'failed', reason: 'snapshot-lost', sources: { vansh: 'failed:snapshot-lost' } });
    let after = await published(r);
    expect(after.cards).toEqual(before.cards);
    expect(after.status.pubVersion).toBe(before.status.pubVersion);
    expect(JSON.parse(after.status.sources!).vansh).toMatchObject({ outcome: 'failed:snapshot-lost', error: 'schema', unconditional: true });

    r.feed.fail('vansh', 429, { 'retry-after': '3600' });
    expect(await manual(r)).toMatchObject({ outcome: 'failed', reason: 'snapshot-lost' });
    after = await published(r);
    expect(after.cards).toEqual(before.cards);
    const st = JSON.parse(after.status.sources!).vansh;
    expect(st).toMatchObject({ error: 'http-429', backoffUntil: r.clock.t + 3_600_000 });

    // During the backoff the source is not requested and the publication still stands.
    r.feed.requests.length = 0;
    expect(await manual(r)).toMatchObject({ outcome: 'failed', reason: 'snapshot-lost' });
    expect(r.feed.requests.map((q) => q.source)).toEqual(['simplify']);

    r.clock.t += 3_600_000;
    seed(r);
    r.feed.requests.length = 0;
    expect(await manual(r)).toMatchObject({ outcome: 'done', sources: { vansh: 'ok' } });
    expect(r.feed.requests.find((q) => q.source === 'vansh')?.etag).toBeUndefined();
    expect((await published(r)).cards.map((c) => c.company).sort()).toEqual(['Company 1', 'Seven']);
  });

  it('fails with capacity rather than publish without a recovering source', async () => {
    const r = rig(at(18, 12, 0));
    seed(r);
    await manual(r);
    const before = await published(r);
    const raw = (await r.deps.scan.readForScan()).published!;
    await r.deps.redis.del(r.prefix + KEY.snapVansh);
    // Room for the old one-source publication, not the recovered two-source one.
    r.deps.publishedBytes = Buffer.byteLength(JSON.stringify(raw), 'utf8') - 1;
    expect(await manual(r)).toMatchObject({ outcome: 'failed', reason: 'capacity' });
    const after = await published(r);
    expect(after.cards).toEqual(before.cards);
    expect(after.status.pubVersion).toBe(before.status.pubVersion);
    expect(JSON.parse(after.status.sources!).vansh).toMatchObject({ error: 'capacity', unconditional: true });
    delete r.deps.publishedBytes;
    expect(await manual(r)).toMatchObject({ outcome: 'done', sources: { vansh: 'ok' } });
  });

  it('keeps a real publication under 300 KB by falling back to the other source', async () => {
    const r = rig(at(18, 15, 0));
    seed(r);
    await manual(r);
    // Distinct, high-entropy Apply URLs, so compression cannot hide the size: the cards
    // alone would be well over 300 KB as stored.
    const token = (i: number) => ['a', 'b', 'c', 'd'].map((k) => createHash('sha256').update(`${i}${k}`).digest('hex')).join('');
    const many = Array.from({ length: 1_450 }, (_, i) =>
      simplifyRow(1_000 + i, {
        company_name: `Synthetic ${createHash('sha256').update(String(i)).digest('hex').slice(0, 24)}`,
        url: `https://company${1_000 + i}.wd5.myworkdayjobs.com/en-US/External/job/Seattle-WA/R-${token(i)}`,
      }),
    );
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), ...many]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' }), vanshRow(8, { company_name: 'Eight' })]);
    const tight = await manual(r);
    expect(tight).toMatchObject({ outcome: 'partial', sources: { simplify: 'failed:capacity', vansh: 'ok' } });
    const raw = (await r.deps.scan.readForScan()).published!;
    expect(Buffer.byteLength(JSON.stringify(raw), 'utf8')).toBeLessThanOrEqual(PUBLISHED_LIMIT_BYTES);
    expect((await published(r)).cards.map((c) => c.company).sort()).toEqual(['Company 1', 'Eight', 'Seven']);

    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), ...many.slice(0, 100)]);
    r.feed.requests.length = 0;
    expect(await manual(r)).toMatchObject({ outcome: 'done', sources: { simplify: 'ok' } });
    expect(r.feed.requests.find((q) => q.source === 'simplify')?.etag).toBeUndefined();
    expect((await published(r)).cards).toHaveLength(103);
  });
});

d('source withdrawal (H05)', () => {
  it('purges a source turned off and back on before any scan, then bootstraps it silently', async () => {
    const r = rig(at(19, 9, 0));
    await r.deps.push.subscribe('hash-a', device('a'), r.clock.t);
    seed(r);
    await manual(r);
    const etag = (await r.deps.scan.readForScan()).snapVansh;
    expect(etag).toBeTruthy();
    await r.deps.scan.setSourcePolicy('vansh', false);
    const back = await r.deps.scan.setSourcePolicy('vansh', true);
    expect(back.purge).toEqual(['vansh']);
    const pub = await published(r);
    expect(readableCards(pub.cards, pub.status).map((c) => c.company)).toEqual(['Company 1']);

    r.feed.requests.length = 0;
    expect(await manual(r)).toMatchObject({ sources: { vansh: 'disabled' } });
    expect(r.feed.requests.map((q) => q.source)).toEqual(['simplify']);
    const s = await r.deps.scan.readForScan();
    expect(s.snapVansh).toBeNull();
    expect(JSON.parse(s.status.purge!)).toEqual([]);
    expect(Object.values(decodeIdentity(s.identity).members).some((m) => m.source === 'vansh')).toBe(false);

    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' }), vanshRow(9, { company_name: 'Nine', ...strong() })]);
    r.feed.requests.length = 0;
    expect(await manual(r)).toMatchObject({ sources: { vansh: 'ok' } });
    expect(r.feed.requests.find((q) => q.source === 'vansh')?.etag).toBeUndefined();
    expect((await published(r)).cards.map((c) => c.company).sort()).toEqual(['Company 1', 'Nine', 'Seven']);
    expect(r.sent).toHaveLength(0);
  });

  it('cancels a mixed-source alert in the purge, even when the other source continues the ID', async () => {
    const r = rig(at(19, 12, 0), { push: false });
    await r.deps.push.subscribe('hash-a', device('a'), r.clock.t);
    seed(r);
    await manual(r);
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), simplifyRow(30, { company_name: 'Mixed Co', ...strong() })]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' }), vanshRow(31, { company_name: 'Mixed Co', ...strong() })]);
    await manual(r);
    const mixed = (await published(r)).cards.find((c) => c.company === 'Mixed Co')!;
    expect(mixed.sources).toEqual(['simplify', 'vansh']);
    const [entry] = Object.values((await r.deps.push.read()).outbox);
    expect(entry).toMatchObject({ state: 'pending', meta: { oid: mixed.oid, sources: ['simplify', 'vansh'] } });

    await r.deps.scan.setSourcePolicy('simplify', false);
    await manual(r);
    const cont = (await published(r)).cards.find((c) => c.company === 'Mixed Co')!;
    expect(cont).toMatchObject({ oid: mixed.oid, sources: ['vansh'] });
    expect(Object.values((await r.deps.push.read()).outbox).map((e) => e.state)).toEqual(['cancelled']);
    expect((await r.deps.scan.readStatus()).outboxPending).toBe('0');
    r.deps.sendPush = async () => ({ status: 201 });
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0 });
  });
});
