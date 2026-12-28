import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { rolldown } from 'rolldown';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newSessionToken, SESSION_COOKIE, sessionId } from '../lib/auth.js';
import { KEY } from '../lib/lua.js';
import { LISTINGS_BURST, LISTINGS_PER_DAY, hide, listings, status } from '../lib/routes/radar.js';
import { READ_TARGET_BYTES, RESERVATION_BUDGET_MS, runScan } from '../lib/scan.js';
import { DAILY_SCAN_COMMANDS, DISPATCH_DAILY_LIMIT } from '../lib/scan-scripts.js';
import { ADMIT_CALL_RESERVE_MS, COMMIT_LIMIT_BYTES, MAX_WAIT_MS, LEASE_DEADLINE_MS, LEASE_LIFETIME_MS, type CommitInput } from '../lib/store-scan.js';
import { closedSlots, pacificDay, scheduleOf, slotClose, slotKey, slotsOfDay } from '../lib/time.js';
import { filler, simplifyRow } from './helpers/fixtures.js';
import { LOCAL_TOKEN, LOCAL_URL, localAvailable } from './helpers/redis.js';
import { at, manual, published, rig, type Rig } from './helpers/rig.js';

const up = await localAvailable();
const noSleep = { sleep: async () => {} };
const schedule = (at: number) => ({ kind: 'scheduled' as const, scheduleId: scheduleOf(at), scheduledAt: at, executionId: `execution-${at}` });
const key = (r: Rig, name: string) => r.prefix + name;
const rows = (r: Rig, ...jobs: ReturnType<typeof simplifyRow>[]) => {
  r.feed.set('simplify', [...filler(60, 's'), ...jobs]);
  r.feed.set('vansh', filler(60, 'v'));
};

async function browserRequest(r: Rig, path: string): Promise<Request> {
  const token = newSessionToken();
  await r.deps.account.createSession(sessionId(token), r.clock.t, 3600, 10);
  return new Request(`https://radar.example${path}`, { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
}

async function readBytes(r: Rig): Promise<number> {
  const send = globalThis.fetch;
  let bytes = 0;
  const observe = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const response = await send(input, init);
    const body = await response.clone().arrayBuffer();
    bytes += body.byteLength;
    return response;
  });
  try {
    await Promise.all([r.deps.scan.readForScan(), r.deps.view.readHashes(), r.deps.push.readHashes()]);
    return bytes;
  } finally {
    observe.mockRestore();
  }
}

async function seedHides(r: Rig, oid: string, count: number): Promise<void> {
  for (let start = 0; start < count; start += 250) {
    const ids = Array.from({ length: Math.min(250, count - start) }, (_, i) => `${String(start + i).padStart(8, '0')}-1234-4321-8123-123456789abc`);
    await r.deps.redis.hset(key(r, KEY.hides), Object.fromEntries(ids.map((id) => [id, oid])));
    await r.deps.redis.hset(key(r, KEY.hiddenAt), Object.fromEntries(ids.map((id) => [id, String(r.clock.t)])));
  }
  await r.deps.redis.hset(key(r, KEY.view), { hiddenVersion: 1 });
  await r.deps.redis.hset(key(r, KEY.status), { hiddenVersion: 1 });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.skipIf(!up)('store regressions for regrouping, atomicity and coverage', () => {
  it.each([true, false])('restores a keyless home and hide when the borrowed home is still listed: %s', async (keepBorrowed) => {
    const r = rig(at(19, 9, 0));
    const a = simplifyRow(1, { url: 'https://careers.example/a' });
    const b = simplifyRow(2, { url: 'https://careers.example/b' });
    rows(r, a);
    await manual(r);
    rows(r, a, b);
    await manual(r);
    const separate = await published(r);
    const original = separate.cards.find((c) => c.company === b.company_name)!;
    const borrowed = separate.cards.find((c) => c.company === a.company_name)!;
    expect(await r.deps.view.hide(original.oid, 2, original.expiresAt)).toMatchObject({ kind: 'ok' });
    rows(r, a, { ...b, url: a.url });
    await manual(r);
    expect((await published(r)).cards.map((c) => c.oid)).toEqual([borrowed.oid]);
    rows(r, ...(keepBorrowed ? [a, b] : [b]));
    await manual(r);
    const res = await listings(await browserRequest(r, '/api/listings'), r.deps);
    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result.hidden).toEqual([expect.objectContaining({ oid: original.oid })]);
    expect(result.main.map((c: { oid: string }) => c.oid)).toEqual(keepBorrowed ? [borrowed.oid] : []);
    expect((await r.deps.view.read()).actions.map((a) => a.oid)).toEqual([original.oid]);
  });

  it('publishes thousands of verified hide remaps with the versions and receipts together', async () => {
    const r = rig(at(19, 9, 0));
    const a = simplifyRow(1);
    const b = simplifyRow(2, { company_name: a.company_name, url: 'https://careers.example/b' });
    rows(r, a, b);
    await manual(r);
    const before = await published(r);
    const target = before.cards.find((c) => c.keys.length)!;
    const original = before.cards.find((c) => !c.keys.length)!;
    await seedHides(r, original.oid, 4100);
    r.clock.t = at(19, 9, 30);
    const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    if (q.kind !== 'ok') throw new Error(q.kind);
    rows(r, a, { ...b, url: a.url });
    const run = await runScan(r.deps, schedule(r.clock.t), noSleep);
    const after = await published(r);
    const coord = await r.deps.scan.readCoord(q.id);
    expect(run).toMatchObject({ outcome: 'done', pubVersion: 2 });
    expect(after.cards.map((c) => c.oid)).toEqual([target.oid]);
    expect(coord.request).toMatchObject({ state: 'done', attempts: 1, version: 2, changed: true });
    expect(coord.lastRun).toMatchObject({ runId: run.runId, committed: true, outcome: 'done' });
    expect(coord.lastSlot).toMatchObject({ state: 'done' });
    expect(after.status).toMatchObject({ pubVersion: '2', hiddenVersion: '2' });
    const view = await r.deps.view.read();
    expect(view.hiddenVersion).toBe(2);
    expect(view.actions).toHaveLength(4100);
    expect(new Set(view.actions.map((action) => action.oid))).toEqual(new Set([target.oid]));
    expect(after.status['lease.token']).toBeUndefined();
    expect(after.status.pending).toBeUndefined();
  });

  it('leaves a queued request and its publication intact if the execution index has the wrong type', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    await manual(r);
    const before = await published(r);
    const card = before.cards[0]!;
    await r.deps.view.hide(card.oid, 1, card.expiresAt);
    const view = await r.deps.view.read();
    r.clock.t = at(19, 9, 30);
    const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    if (q.kind !== 'ok') throw new Error(q.kind);
    const snapshot = await r.deps.scan.readForScan();
    const old = await r.deps.scan.readCoord(q.id);
    await r.deps.redis.set(key(r, KEY.execs), 'wrong type');
    // Suppress hourly pruning to target the ZADD of a new execution, rather than a read.
    await r.deps.redis.hset(key(r, KEY.status), { prunedAt: r.clock.t });
    await expect(runScan(r.deps, schedule(r.clock.t), noSleep)).rejects.toThrow(/WRONGTYPE/);
    const next = await r.deps.scan.readCoord(q.id);
    expect(next.request).toEqual(old.request);
    expect(next.lastRun).toEqual(old.lastRun);
    expect(next.lastSlot).toEqual(old.lastSlot);
    expect(next.coord).toMatchObject({ pubVersion: '1', hiddenVersion: '1', pending: q.id });
    expect(next.coord['lease.token']).toBeUndefined();
    expect((await r.deps.scan.readForScan()).published).toEqual(snapshot.published);
    expect(await r.deps.view.read()).toEqual(view);
    expect(await r.deps.redis.zcard(key(r, KEY.starts))).toBe(1);
    expect(await r.deps.redis.exists(key(r, KEY.exec))).toBe(0);
  });

  it.each(['request', 'slot'])('checks the claimed %s attempt before publication or settlement', async (claim) => {
    const r = rig(at(19, 9, 30));
    rows(r, simplifyRow(1));
    const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    if (q.kind !== 'ok') throw new Error(q.kind);
    const nominal = r.clock.t;
    const base = r.deps.scan.commit.bind(r.deps.scan);
    let proposal: CommitInput | undefined;
    vi.spyOn(r.deps.scan, 'commit').mockImplementation(async (input) => {
      proposal = input;
      const hash = key(r, claim === 'request' ? KEY.req : KEY.slot);
      const id = claim === 'request' ? q.id : slotKey(scheduleOf(nominal), nominal);
      await r.deps.redis.hset(hash, { [`${id}.attempts`]: 2 });
      return base(input);
    });
    expect(await runScan(r.deps, schedule(nominal), noSleep)).toMatchObject({ reason: 'invalid' });
    if (!proposal) throw new Error('missing proposal');
    expect(await r.deps.scan.finishFailure(proposal.lease, 'fixture', {}, {})).toBe(false);
    const coord = await r.deps.scan.readCoord(q.id);
    expect(coord.request?.state).toBe('running');
    expect(coord.lastSlot?.state).toBe('running');
    expect(coord.coord['lease.runId']).toBe(proposal.lease.runId);
    expect(coord.coord.pubVersion).toBeUndefined();
  });

  it.each([true, false])('projects the settled slot with retained usable evidence: %s', async (qualified) => {
    const r = rig(at(19, 9, 31));
    rows(r, simplifyRow(1));
    const early = qualified ? at(19, 9, 30) : at(19, 21, 30);
    if (!qualified) r.clock.t = at(19, 21, 43);
    await runScan(r.deps, schedule(early), noSleep);
    r.clock.t = qualified ? at(19, 9, 57) : at(19, 21, 41);
    await manual(r);
    if (qualified) {
      await r.deps.redis.del(key(r, KEY.snapVansh));
      r.feed.fail('vansh', 503);
      expect(await manual(r)).toMatchObject({ reason: 'snapshot-lost' });
    }
    const nominal = qualified ? at(19, 10, 0) : at(19, 21, 45);
    r.clock.t = qualified ? at(19, 10, 16) : at(19, 22, 1);
    const response = await status(await browserRequest(r, '/api/status'), r.deps);
    expect(response.status).toBe(200);
    expect((await response.json()).lastSlot).toMatchObject({ scheduledAt: nominal, state: qualified ? 'covered' : 'missed' });
    await runScan(r.deps, schedule(nominal), noSleep);
    expect((await r.deps.scan.readCoord(undefined)).lastSlot).toMatchObject({ scheduledAt: nominal, state: qualified ? 'covered' : 'missed' });
  });
});

describe.skipIf(!up)('scan bytes, deadlines and read allowance', () => {
  it('uses actual Redis response bytes, including the second copy of every hide ID', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    await manual(r);
    const card = (await published(r)).cards[0]!;
    await seedHides(r, card.oid, 7900);
    const measured = await readBytes(r);
    expect(measured).toBeGreaterThan(990_000);
    expect(measured).toBeLessThan(READ_TARGET_BYTES);
    r.deps.readBytes = measured - 2048;
    expect(await manual(r)).toMatchObject({ outcome: 'failed', reason: 'capacity' });
    expect((await published(r)).status.pubVersion).toBe('1');
    r.deps.readBytes = measured + 130_000;
    expect(await manual(r)).toMatchObject({ outcome: 'done', pubVersion: 2 });
    expect(await readBytes(r)).toBeLessThan(r.deps.readBytes);
  });

  it.each(['read', 'commit'])('rechecks the %s bytes after a conflict', async (limit) => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    await manual(r);
    const [card] = (await published(r)).cards;
    if (!card) throw new Error('missing card');
    const real = r.deps.scan.commit.bind(r.deps.scan);
    let sized = 0;
    const commit = vi.spyOn(r.deps.scan, 'commit').mockImplementationOnce(async (proposal) => {
      sized = r.deps.scan.commitBytes(proposal);
      if (limit === 'read') await seedHides(r, card.oid, 10_000);
      else {
        await r.deps.view.hide(card.oid, 1, card.expiresAt);
        r.deps.proposalBytes = sized - 256;
      }
      const result = await real(proposal);
      expect(result).toMatchObject({ kind: 'conflict', what: 'view' });
      return result;
    });
    // A lost initialized snapshot needs the fresh body in every candidate.
    await r.deps.redis.del(key(r, KEY.snapSimplify));
    expect(await manual(r)).toMatchObject({ outcome: 'failed', reason: 'capacity' });
    expect(sized).toBeGreaterThan(0);
    expect(commit).toHaveBeenCalledTimes(1);
    expect((await published(r)).status.pubVersion).toBe('1');
    expect((await r.deps.scan.readForScan()).snapSimplify).toBeNull();
  });

  it('rejects a serialized commit above the hard limit before sending it to Redis', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    const real = r.deps.scan.commit.bind(r.deps.scan);
    let attempted = false;
    vi.spyOn(r.deps.scan, 'commit').mockImplementationOnce(async (proposal) => {
      const oversized = { ...proposal, identity: 'x'.repeat(COMMIT_LIMIT_BYTES) };
      const sends = vi.spyOn(r.deps.redis, 'eval');
      const result = await real(oversized);
      expect(sends).not.toHaveBeenCalled();
      attempted = true;
      return result;
    });
    expect(await manual(r)).toMatchObject({ reason: 'invalid' });
    expect(attempted).toBe(true);
    expect((await published(r)).status.pubVersion).toBeUndefined();
  });

  it('keeps listings available through two-device triage and an exhausted hide allowance', async () => {
    const r = rig(at(19, 8, 0));
    rows(r, ...Array.from({ length: 90 }, (_, i) => simplifyRow(i + 1)));
    expect(await manual(r)).toMatchObject({ outcome: 'done' });
    const owner = await browserRequest(r, '/api/listings');
    const peer = await browserRequest(r, '/api/listings');
    const postHide = (oid: string) => hide(new Request('https://radar.example/api/hide', {
      method: 'POST', headers: { origin: 'https://radar.example', cookie: owner.headers.get('cookie')!, 'content-type': 'application/json' },
      body: JSON.stringify({ oid }),
    }), r.deps);
    const cards = (await published(r)).cards;
    expect(cards).toHaveLength(90);
    const reads = vi.spyOn(r.deps.scan, 'readPublished');
    for (const c of cards) {
      expect((await postHide(c.oid)).status).toBe(200);
      const synced = await listings(peer, r.deps);
      expect(synced.status).toBe(200);
      expect((await synced.json()).hidden.some((h: { oid: string }) => h.oid === c.oid)).toBe(true);
    }
    expect(reads).not.toHaveBeenCalled();
    // Both devices also load each of the day's 29 scheduled and eight manual publications.
    for (let i = 0; i < 37; i++) {
      expect((await listings(owner, r.deps)).status).toBe(200);
      expect((await listings(peer, r.deps)).status).toBe(200);
    }
    let response = await postHide(cards[0]!.oid);
    for (let i = 0; response.status === 200 && i < 240; i++) response = await postHide(cards[0]!.oid);
    expect(response.status).toBe(429);
    const { resetAt } = await response.json();
    expect(resetAt).toBeGreaterThan(r.clock.t);
    expect((await listings(owner, r.deps)).status).toBe(200);
    r.clock.t = resetAt;
    expect((await postHide(cards[0]!.oid)).status).toBe(200);
  }, 30_000);

  it('validates compact expiry, fences a source withdrawal during Hide and refuses a store without the lookup', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    await manual(r);
    const [card] = (await published(r)).cards;
    const owner = await browserRequest(r, '/api/listings');
    const postHide = (oid = card!.oid) => hide(new Request('https://radar.example/api/hide', { method: 'POST',
      headers: { origin: 'https://radar.example', cookie: owner.headers.get('cookie')!, 'content-type': 'application/json' },
      body: JSON.stringify({ oid }) }), r.deps);
    const write = r.deps.view.hide.bind(r.deps.view);
    vi.spyOn(r.deps.view, 'hide').mockImplementationOnce(async (...args) => {
      await r.deps.scan.setSourcePolicy('simplify', false);
      return write(...args);
    });
    expect((await postHide()).status).toBe(409);
    expect((await r.deps.view.read()).actions).toEqual([]);
    expect((await postHide()).status).toBe(409);
    await r.deps.scan.setSourcePolicy('simplify', true);
    await manual(r); // persist the purge
    await manual(r); // bootstrap again
    const current = (await published(r)).cards[0]!;
    r.clock.t = current.expiresAt;
    expect((await postHide(current.oid)).status).toBe(409);
    r.clock.t -= 1000;
    // Without the lookup there is no full-publication fallback (store format 2).
    await r.deps.redis.hdel(key(r, KEY.status), 'hideIndex');
    const fullRead = vi.spyOn(r.deps.scan, 'readPublished');
    expect((await postHide(current.oid)).status).toBe(409);
    expect(fullRead).not.toHaveBeenCalled();
    expect((await r.deps.view.read()).actions).toEqual([]);
    await r.deps.redis.hset(key(r, KEY.status), { hideIndex: '3' });
    expect((await postHide(current.oid)).status).toBe(200);
  });

  it('rejects a listings read before reading its payload', async () => {
    const r = rig(at(19, 9, 0));
    await r.deps.redis.set(key(r, 'allow:listings'), r.clock.t + LISTINGS_BURST * Math.ceil(86_400_000 / LISTINGS_PER_DAY));
    const request = await browserRequest(r, '/api/listings');
    // If a payload fetch runs it fails here, rather than returning a rate limit.
    await r.deps.redis.set(key(r, KEY.hides), 'wrong type');
    expect((await listings(request, r.deps)).status).toBe(429);
  });

  it('admits a Pacific day of slots, large changing publications, duplicate waits and three attempts per refresh', async () => {
    const r = rig(at(16, 8, 0));
    rows(r, simplifyRow(5000));
    for (const prior of [16, 17, 18]) {
      for (const nominal of slotsOfDay(at(prior, 8, 0))) {
        r.clock.t = nominal;
        const first = schedule(nominal);
        expect(await runScan(r.deps, first, noSleep)).toMatchObject({ outcome: 'done' });
        expect(await runScan(r.deps, { ...first, executionId: first.executionId + '-dup' }, noSleep)).toMatchObject({ admission: 'terminal' });
      }
    }
    const stable = Array.from({ length: 2400 }, (_, i) => simplifyRow(i + 1));
    rows(r, ...stable);
    const day = pacificDay(at(19, 0, 0));
    r.clock.t = day.start;
    for (let n = 0; n < 8; n++) {
      expect((await r.deps.scan.enqueueRefresh(day, 8)).kind).toBe('ok');
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (attempt > 1) expect(await r.deps.scan.reserveKick()).toBeTruthy();
        expect(await r.deps.scan.admit({ mode: 'manual', closed: closedSlots(r.clock.t) })).toMatchObject({ kind: 'admitted' });
        r.clock.t += LEASE_LIFETIME_MS + 1;
      }
      expect(await runScan(r.deps, { kind: 'manual' }, noSleep)).toMatchObject({ outcome: 'done' });
      r.clock.t += 60_000;
    }
    expect(await r.deps.scan.enqueueRefresh(day, 8)).toEqual({ kind: 'daily-limit', resetAt: day.end });
    for (const nominal of slotsOfDay(day.start)) {
      const first = schedule(nominal);
      const duplicate = { ...first, executionId: first.executionId + '-dup' };
      const slot = { id: slotKey(first.scheduleId, nominal), scheduledAt: nominal, closeAt: slotClose(nominal) };
      r.clock.t = nominal - MAX_WAIT_MS - 1000;
      for (const delivery of [first, duplicate]) {
        const wait = await r.deps.scan.admit({ mode: 'scheduled', slot: { ...slot, executionId: delivery.executionId }, allowWait: true, closed: closedSlots(r.clock.t) });
        expect(wait).toMatchObject({ kind: 'blocked', reason: 'too-early', waitUntil: Math.min(nominal, r.clock.t + MAX_WAIT_MS - ADMIT_CALL_RESERVE_MS) });
        if (wait.kind === 'blocked') r.clock.t = wait.waitUntil!;
      }
      rows(r, ...stable, simplifyRow(9000 + Math.floor((nominal - day.start) / 60_000)));
      expect(await runScan(r.deps, first, noSleep)).toMatchObject({ admission: 'admitted', outcome: 'done', changed: true });
      expect(await runScan(r.deps, duplicate, noSleep)).toMatchObject({ admission: 'terminal', reason: '' });
    }
    const st = await r.deps.scan.readStatus();
    const cards = (await published(r)).cards;
    expect(cards).toHaveLength(stable.length + 1);
    // One field per oid prefix, plus the settings mirrors (SPEC 6.8).
    const fields = await r.deps.redis.hkeys(key(r, KEY.hideCards));
    expect(fields).toEqual(expect.arrayContaining(['w', 'b']));
    const buckets = fields.length - 2;
    expect(buckets).toBe(new Set(cards.map((c) => c.oid.slice(0, 2))).size);
    expect(buckets).toBeLessThanOrEqual(256);
    expect(Number(st.scanWorkDay)).toBe(day.start);
    expect(Number(st.scheduledCalls)).toBe(116);
    expect(Number(st.scanWorkUsed)).toBeLessThanOrEqual(DAILY_SCAN_COMMANDS);
  }, 180_000);

  it('settles the reserved commit against its actual commands', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    const used = async () => Number((await r.deps.scan.readStatus()).scanWorkUsed);
    let admitted = 0;
    const admit = r.deps.scan.admit.bind(r.deps.scan);
    vi.spyOn(r.deps.scan, 'admit').mockImplementation(async (input) => {
      const result = await admit(input);
      admitted = await used();
      return result;
    });
    expect(await runScan(r.deps, schedule(r.clock.t), noSleep)).toMatchObject({ outcome: 'done' });
    expect(admitted).toBeGreaterThan(92);
    expect(await used()).toBeLessThan(admitted);
    // An unreadable counter never blocks the commit.
    await r.deps.redis.hset(key(r, KEY.status), { scanWorkUsed: 'x' });
    r.clock.t += 30 * 60_000;
    rows(r, simplifyRow(2));
    expect(await runScan(r.deps, schedule(r.clock.t), noSleep)).toMatchObject({ outcome: 'done' });
  });

  it('holds expensive work when the daily command reservation is exhausted', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    const day = pacificDay(r.clock.t);
    await r.deps.redis.hset(key(r, KEY.status), { scanWorkDay: day.start, scanWorkUsed: DAILY_SCAN_COMMANDS });
    const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    expect(q).toEqual({ kind: 'scan-budget', resetAt: day.end });
    expect(await runScan(r.deps, schedule(r.clock.t), noSleep)).toEqual({ admission: 'failed', reason: 'budget' });
    expect(r.feed.requests).toEqual([]);
    expect(await r.deps.redis.zcard(key(r, KEY.starts))).toBe(0);
    r.clock.t += 86_400_000;
    expect(await runScan(r.deps, schedule(r.clock.t), noSleep)).toMatchObject({ outcome: 'done' });
  });

  it('stops waiting for an unknown dispatch reservation and leaves the send to recovery', async () => {
    const r = rig(at(19, 9, 0));
    await r.deps.redis.hset(key(r, KEY.status), { outboxPending: 1 });
    const request = await browserRequest(r, '/api/status');
    const kicked = vi.fn();
    r.deps.waitUntil = kicked;
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => { started = resolve; });
    const reserve = vi.spyOn(r.deps.scan, 'reserveDispatch').mockImplementation(() => {
      vi.useFakeTimers();
      started();
      return new Promise(() => {});
    });
    const result = status(request, r.deps);
    await waiting;
    await vi.advanceTimersByTimeAsync(RESERVATION_BUDGET_MS);
    expect((await result).status).toBe(200);
    expect(reserve).toHaveBeenCalledExactlyOnceWith(r.clock.t + RESERVATION_BUDGET_MS);
    expect(kicked).not.toHaveBeenCalled();
  });

  it('bounds dispatch reservations per UTC day', async () => {
    const r = rig(at(19, 9, 0));
    const day = Math.floor(r.clock.t / 86_400_000);
    await r.deps.redis.hset(key(r, KEY.status), { outboxPending: 1, dispatchDay: day, dispatchCount: DISPATCH_DAILY_LIMIT - 1 });
    expect(await r.deps.scan.reserveDispatch()).toBe(true);
    r.clock.t += 60_000;
    expect(await r.deps.scan.reserveDispatch()).toBe(false);
    r.clock.t += 86_400_000;
    expect(await r.deps.scan.reserveDispatch()).toBe(true);
  });

  it('stops admission at the absolute deadline and starts no fallback', async () => {
    const r = rig(at(19, 9, 0));
    vi.useFakeTimers();
    const admit = vi.spyOn(r.deps.scan, 'admit').mockImplementation(() => new Promise(() => {}));
    const result = runScan(r.deps, schedule(r.clock.t), noSleep);
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS);
    await expect(result).resolves.toEqual({ admission: 'failed', reason: 'deadline' });
    expect(admit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deadline: r.clock.t + MAX_WAIT_MS }));
  });

  it('bounds the final write and does not send another write after an unknown result', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    await manual(r);
    await r.deps.redis.del(key(r, KEY.snapVansh));
    r.feed.fail('vansh', 503);
    let started!: () => void;
    const terminal = new Promise<void>((resolve) => { started = resolve; });
    const finish = vi.spyOn(r.deps.scan, 'finishFailure').mockImplementation(() => {
      vi.useFakeTimers();
      started();
      return new Promise(() => {});
    });
    const result = manual(r);
    await terminal;
    await vi.advanceTimersByTimeAsync(LEASE_DEADLINE_MS);
    await expect(result).resolves.toMatchObject({ reason: 'deadline' });
    expect(finish).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    expect((await r.deps.scan.readStatus())['lease.token']).toBeDefined();
  });

  it('skips fetch and terminal writes once the scan phase has expired', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    const real = r.deps.scan.readForScan.bind(r.deps.scan);
    vi.spyOn(r.deps.scan, 'readForScan').mockImplementationOnce(async () => {
      const data = await real();
      r.clock.t += LEASE_DEADLINE_MS;
      return data;
    });
    const finish = vi.spyOn(r.deps.scan, 'finishFailure');
    expect(await manual(r)).toMatchObject({ reason: 'deadline' });
    expect(r.feed.requests).toEqual([]);
    expect(finish).not.toHaveBeenCalled();
  });

  it('recovers the same request after terminating a real worker during fetch', async () => {
    const r = rig(at(19, 10, 2));
    rows(r, simplifyRow(1));
    const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    if (q.kind !== 'ok') throw new Error(q.kind);
    const bundle = await rolldown({
      input: 'worker-fixture',
      platform: 'node',
      external: ['@upstash/redis', 'web-push'],
      plugins: [{
        name: 'worker-fixture',
        resolveId(id) { if (id === 'worker-fixture') return '\0worker-fixture'; },
        load(id) {
          if (id !== '\0worker-fixture') return;
          return `
            import { Redis } from '@upstash/redis';
            import { makeDeps } from ${JSON.stringify(resolve('lib/deps.ts'))};
            import { runScan } from ${JSON.stringify(resolve('lib/scan.ts'))};
            const [url, token, prefix, start] = process.argv.slice(2);
            const deps = makeDeps(new Redis({ url, token, automaticDeserialization: false }), { manualDailyCap: 8, testMode: true }, { prefix, clock: () => Number(start) });
            let waiting = false;
            deps.fetchImpl = () => {
              if (!waiting) {
                waiting = true;
                process.stdout.write('fetching\\n');
              }
              return new Promise(() => {});
            };
            setInterval(() => {}, 1000);
            await runScan(deps, { kind: 'manual' });
          `;
        },
      }],
    });
    const { output } = await bundle.generate({ format: 'esm' });
    await bundle.close();
    const code = output.find((item) => item.type === 'chunk')?.code;
    if (!code) throw new Error('worker bundle is empty');
    // Linux permits 128 KB for one argument, and the bundle is larger.
    const worker = spawn(process.execPath, ['--input-type=module', '-', LOCAL_URL, LOCAL_TOKEN, r.prefix, String(r.clock.t)], { stdio: 'pipe' });
    worker.stdin.end(code);
    const exited = once(worker, 'exit');
    try {
      const ready = await Promise.race([once(worker.stdout, 'data').then(([data]) => String(data)), once(worker.stderr, 'data').then(([data]) => String(data)), exited]);
      expect(ready).toBe('fetching\n');
      const running = await r.deps.scan.readCoord(q.id);
      expect(running.request).toMatchObject({ state: 'running', attempts: 1 });
      worker.kill('SIGKILL');
      expect((await exited)[1]).toBe('SIGKILL');
      r.clock.t += LEASE_LIFETIME_MS + 1000;
      expect(await runScan(r.deps, schedule(at(19, 10, 0)), noSleep)).toMatchObject({ outcome: 'done' });
      expect((await r.deps.scan.readCoord(q.id)).request).toMatchObject({ state: 'done', attempts: 2 });
      expect(await r.deps.redis.hget(key(r, KEY.run), `${running.lastRun?.runId}.outcome`)).toBe('abandoned');
    } finally {
      worker.kill('SIGKILL');
      await exited.catch(() => undefined);
    }
  });
});
