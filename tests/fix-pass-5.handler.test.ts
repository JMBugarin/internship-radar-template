import { afterEach, describe, expect, it, vi } from 'vitest';
import { newSessionToken, SESSION_COOKIE, sessionId } from '../lib/auth.js';
import { KEY } from '../lib/lua.js';
import { LISTINGS_BURST, LISTINGS_PER_DAY, listings, refresh } from '../lib/routes/radar.js';
import { runScan } from '../lib/scan.js';
import { BUDGET_STARTS, BUDGET_WINDOW_MS, DAILY_SCAN_COMMANDS, MANUAL_STARTS, SCHEDULED_START_RESERVE } from '../lib/scan-scripts.js';
import { ADMIT_CALL_RESERVE_MS, LEASE_LIFETIME_MS, MAX_WAIT_MS, type Lease } from '../lib/store-scan.js';
import { closedSlots, pacificDay, scheduleOf, slotClose, slotKey, slotsOfDay } from '../lib/time.js';
import { filler, simplifyRow } from './helpers/fixtures.js';
import { localAvailable } from './helpers/redis.js';
import { at, manual, published, rig, type Rig } from './helpers/rig.js';

const up = await localAvailable();
const noSleep = { sleep: async () => {} };
const schedule = (t: number) => ({ kind: 'scheduled' as const, scheduleId: scheduleOf(t), scheduledAt: t, executionId: `execution-${t}` });
const key = (r: Rig, name: string) => r.prefix + name;
const rows = (r: Rig, ...jobs: ReturnType<typeof simplifyRow>[]) => {
  r.feed.set('simplify', [...filler(60, 's'), ...jobs]);
  r.feed.set('vansh', filler(60, 'v'));
};
const slotOf = (nominal: number, executionId: string) => ({ id: slotKey(scheduleOf(nominal), nominal), scheduledAt: nominal, closeAt: slotClose(nominal), executionId });

async function post(r: Rig, path: string): Promise<Request> {
  const token = newSessionToken();
  await r.deps.account.createSession(sessionId(token), r.clock.t, 3600, 10);
  return new Request(`https://radar.example${path}`, {
    method: 'POST',
    headers: { origin: 'https://radar.example', 'x-real-ip': '10.1.0.1', 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
    body: '{}',
  });
}

/** Every key this rig owns, with its contents, for comparing a store before and after a refused call. */
async function snapshot(r: Rig): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const name of Object.values(KEY)) {
    const k = key(r, name);
    const type = await r.deps.redis.type(k);
    if (type === 'none') continue;
    if (type === 'hash') out[name] = await r.deps.redis.hgetall(k);
    else if (type === 'zset') out[name] = await r.deps.redis.zrange(k, 0, -1, { withScores: true });
    else out[name] = await r.deps.redis.get(k);
  }
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(!up)('store format adoption', () => {
  it('refuses a store that has base-format history, with no write and no feed request', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    // The base format kept coverage in run.* and recorded slots, but never coverageSince.
    await r.deps.redis.hset(key(r, KEY.status), { 'run.id': 'base-run', 'run.startedAt': at(19, 8, 0), 'run.outcome': 'done', 'run.usable': '1', scheduleSince: at(18, 8, 0), ledgerAt: at(19, 8, 30) });
    const before = await snapshot(r);
    expect(await runScan(r.deps, schedule(r.clock.t), noSleep)).toEqual({ admission: 'failed', reason: 'store-format' });
    expect(await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8)).toEqual({ kind: 'store-format' });
    const res = await refresh(await post(r, '/api/refresh'), r.deps);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'store-format' });
    expect(r.feed.requests).toEqual([]);
    expect(await snapshot(r)).toEqual(before);
  });

  it.each([
    ['an empty store', {}],
    ['a store that already tracks coverage starts', { coverageSince: String(at(18, 9, 0)), 'run.id': 'r', scheduleSince: String(at(18, 8, 0)), ledgerAt: String(at(19, 8, 30)) }],
  ])('adopts %s and marks it', async (_, fields) => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    if (Object.keys(fields).length) await r.deps.redis.hset(key(r, KEY.status), fields);
    expect(await runScan(r.deps, schedule(r.clock.t), noSleep)).toMatchObject({ admission: 'admitted', outcome: 'done' });
    expect((await r.deps.scan.readStatus()).storeFormat).toBe('3');
  });

  it('refuses an unknown marker', async () => {
    const r = rig(at(19, 9, 0));
    await r.deps.redis.hset(key(r, KEY.status), { storeFormat: '99' });
    expect(await r.deps.scan.admit({ mode: 'scheduled', slot: slotOf(at(19, 9, 0), 'x'), closed: [] })).toEqual({ kind: 'failed', reason: 'store-format' });
    expect(await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8)).toEqual({ kind: 'store-format' });
  });

  it('resumes a current-format store after a multi-day gap', async () => {
    const r = rig(at(16, 9, 0));
    rows(r, simplifyRow(1));
    expect(await runScan(r.deps, schedule(r.clock.t), noSleep)).toMatchObject({ outcome: 'done' });
    r.clock.t = at(18, 9, 30);
    expect(closedSlots(r.clock.t).length).toBe(58);
    rows(r, simplifyRow(1), simplifyRow(2));
    expect(await runScan(r.deps, schedule(r.clock.t), noSleep)).toMatchObject({ admission: 'admitted', outcome: 'done', changed: true });
    expect((await published(r)).cards).toHaveLength(2);
  });
});

describe.skipIf(!up)('rolling start partition', () => {
  it('reserves enough starts for every scheduled slot', () => {
    expect(SCHEDULED_START_RESERVE).toBeGreaterThanOrEqual(32 * 29);
    expect(MANUAL_STARTS + SCHEDULED_START_RESERVE).toBe(BUDGET_STARTS);
  });

  it('keeps all scheduled slots after 27 days of maximum manual retries', async () => {
    // The audit 4 workload: every day has 29 committed scheduled scans and 8 refreshes,
    // each losing two leases before a third, successful attempt.
    const r = rig(at(1, 0, 0));
    rows(r, simplifyRow(1));
    const manualByDay: number[] = [];
    const scheduledByDay: number[] = [];
    const workByDay: number[] = [];
    let refusedEnqueue: { kind: string; resetAt?: number } | undefined;
    for (let d = 1; d <= 27; d++) {
      const day = pacificDay(at(d, 12, 0));
      let manualStarts = 0;
      for (let n = 0; n < 8; n++) {
        r.clock.t = day.start + n * 20 * 60_000;
        const q = await r.deps.scan.enqueueRefresh(day, 8);
        if (q.kind !== 'ok') {
          expect(q.kind).toBe('scan-budget');
          refusedEnqueue ??= q as { kind: string; resetAt: number };
          continue;
        }
        let refused = false;
        for (let attempt = 1; attempt <= 2 && !refused; attempt++) {
          const a = await r.deps.scan.admit({ mode: 'manual', closed: closedSlots(r.clock.t) });
          if (a.kind === 'admitted') manualStarts++;
          else {
            expect(a).toEqual({ kind: 'failed', reason: 'budget' });
            refused = true;
          }
          r.clock.t += LEASE_LIFETIME_MS + 1;
        }
        if (refused) continue;
        const last = await runScan(r.deps, { kind: 'manual' }, noSleep);
        if (last.admission === 'admitted') {
          manualStarts++;
          expect(last).toMatchObject({ outcome: 'done' });
        } else expect(last).toEqual({ admission: 'failed', reason: 'budget' });
      }
      let scheduledStarts = 0;
      for (const nominal of slotsOfDay(day.start)) {
        r.clock.t = nominal;
        const out = await runScan(r.deps, schedule(nominal), noSleep);
        if (out.admission === 'admitted' && out.outcome === 'done') scheduledStarts++;
      }
      manualByDay.push(manualStarts);
      scheduledByDay.push(scheduledStarts);
      const st = await r.deps.scan.readStatus();
      expect(Number(st.scanWorkDay)).toBe(day.start);
      workByDay.push(Number(st.scanWorkUsed));
    }
    expect(Math.max(...workByDay)).toBeLessThanOrEqual(DAILY_SCAN_COMMANDS);
    expect(manualByDay.reduce((a, b) => a + b, 0)).toBe(MANUAL_STARTS);
    expect(manualByDay.at(-1)).toBe(0);
    expect(scheduledByDay).toEqual(Array(27).fill(29));
    const oldest = await r.deps.redis.zrange(key(r, KEY.manualStarts), 0, 0, { withScores: true });
    expect(refusedEnqueue).toEqual({ kind: 'scan-budget', resetAt: Number(oldest[1]) + BUDGET_WINDOW_MS });
  }, 600_000);

  it.each([-1, 0, 1])('expires a start at the advertised reset (%i ms)', async (offset) => {
    const t0 = at(1, 10, 0);
    const r = rig(t0 + BUDGET_WINDOW_MS - 30_000);
    const members = Array.from({ length: MANUAL_STARTS }, (_, i) => ({ score: t0 + i * 60_000, member: `m${i}` }));
    for (const index of [KEY.starts, KEY.manualStarts]) {
      await r.deps.redis.zadd(key(r, index), members[0]!, ...members.slice(1));
    }
    const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    expect(q).toEqual({ kind: 'scan-budget', resetAt: t0 + BUDGET_WINDOW_MS });
    if (q.kind !== 'scan-budget') throw new Error('expected a rolling hold');
    r.clock.t = q.resetAt + offset;
    const next = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    if (offset < 0) expect(next).toEqual(q);
    else {
      expect(next.kind).toBe('ok');
      expect(await r.deps.scan.admit({ mode: 'manual', closed: [] })).toMatchObject({ kind: 'admitted' });
    }
  });
});

describe.skipIf(!up)('admission wait reserve', () => {
  it('admits a scheduled scan after a manual lease ends during its wait', async () => {
    const r = rig(at(19, 9, 54));
    rows(r, simplifyRow(1));
    expect((await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8)).kind).toBe('ok');
    r.clock.t = at(19, 9, 59);
    const held = await r.deps.scan.admit({ mode: 'manual', closed: closedSlots(r.clock.t) });
    expect(held.kind).toBe('admitted');
    const lease = (held as { lease: Lease }).lease;
    r.clock.t = at(19, 10, 0);
    const pauses: number[] = [];
    const out = await runScan(r.deps, schedule(r.clock.t), {
      sleep: async (ms) => {
        pauses.push(ms);
        r.clock.t += ms;
        expect(await r.deps.scan.finishFailure(lease, 'internal', {}, {})).toBe(true);
      },
    });
    expect(pauses).toEqual([MAX_WAIT_MS - ADMIT_CALL_RESERVE_MS]);
    expect(out).toMatchObject({ admission: 'admitted', outcome: 'done' });
  });
});

describe.skipIf(!up)('listings read', () => {
  it('reads the publication and its overlays in one script call', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    await manual(r);
    const token = newSessionToken();
    await r.deps.account.createSession(sessionId(token), r.clock.t, 3600, 10);
    // The client pipelines commands automatically, so observe what reaches the store.
    const sent: string[][] = [];
    const fetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '[]')) as unknown[];
      const commands = (Array.isArray(body[0]) ? body : [body]) as unknown[][];
      sent.push(...commands.map((c) => c.map(String)));
      return fetch(input, init);
    });
    const res = await listings(new Request('https://radar.example/api/listings', { headers: { cookie: `${SESSION_COOKIE}=${token}` } }), r.deps);
    expect(res.status).toBe(200);
    const payload = [KEY.published, KEY.status, KEY.view, KEY.hides].map((k) => key(r, k));
    const reads = sent.filter((c) => c.some((arg) => payload.includes(arg)));
    expect(reads).toHaveLength(1);
    expect(reads[0]![0]).toMatch(/^EVAL/i);
    expect(reads[0]!.slice(2)).toEqual(['4', ...payload]);
  });
});

describe.skipIf(!up)('refused reads', () => {
  it('give the server time with the reset', async () => {
    const r = rig(at(19, 9, 0));
    await r.deps.redis.set(key(r, 'allow:listings'), r.clock.t + LISTINGS_BURST * Math.ceil(86_400_000 / LISTINGS_PER_DAY));
    const token = newSessionToken();
    await r.deps.account.createSession(sessionId(token), r.clock.t, 3600, 10);
    const res = await listings(new Request('https://radar.example/api/listings', { headers: { cookie: `${SESSION_COOKIE}=${token}` } }), r.deps);
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body).toMatchObject({ error: 'read-limit', now: r.clock.t });
    expect(body.resetAt).toBeGreaterThan(r.clock.t);
  });
});

describe.skipIf(!up)('Undo of a merged opening', () => {
  it('reports that another action still hides the opening', async () => {
    const r = rig(at(19, 9, 0));
    rows(r, simplifyRow(1));
    await manual(r);
    const [card] = (await published(r)).cards;
    const first = await r.deps.view.hide(card!.oid, 1, card!.expiresAt);
    expect(first).toMatchObject({ kind: 'ok' });
    // A second action for the same opening, as a regrouped card would leave behind.
    const second = '00000000-1234-4321-8123-123456789abc';
    await r.deps.redis.hset(key(r, KEY.hides), { [second]: card!.oid });
    await r.deps.redis.hset(key(r, KEY.hiddenAt), { [second]: String(r.clock.t) });
    const undo = await r.deps.view.unhideAction((first as { actionId: string }).actionId);
    expect(undo).toMatchObject({ removed: 1, oid: card!.oid, hidden: true });
  });
});
