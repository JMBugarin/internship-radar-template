import { beforeAll, describe, expect, it } from 'vitest';
import { KEY } from '../lib/lua.js';
import { ADMIT_CALL_RESERVE_MS, COOLDOWN_MS, LEASE_DEADLINE_MS, LEASE_LIFETIME_MS, ScanStore, type CommitInput, type Lease } from '../lib/store-scan.js';
import { ViewStore } from '../lib/store-view.js';
import { closedSlots, pacificDay, pacificToUtc, slotClose, slotKey } from '../lib/time.js';
import { localAvailable, localRedis, testPrefix } from './helpers/redis.js';

const up = await localAvailable();
const d = describe.skipIf(!up);
const redis = up ? localRedis() : (undefined as never);

function setup(start: number) {
  const clock = { t: start };
  const prefix = testPrefix();
  return { clock, prefix, store: new ScanStore(redis, prefix, () => clock.t), view: new ViewStore(redis, prefix, () => clock.t) };
}

const base: Omit<CommitInput, 'lease'> = {
  versions: { pubVersion: 0, policyVersion: 0, settingsVersion: 0, hiddenVersion: 0, subsVersion: 0, outboxVersion: 0 },
  snapSimplify: '',
  snapVansh: '',
  identity: 'id-blob',
  published: 'pub-blob',
  changed: true,
  outcome: 'done',
  usable: true,
  sources: { simplify: 'ok', vansh: 'ok' },
  newCount: 2,
  status: { sources: '{}' },
  hides: [],
  outbox: [],
};

async function admitManual(store: ScanStore): Promise<Lease> {
  const r = await store.admit({ mode: 'manual', closed: [] });
  if (r.kind !== 'admitted') throw new Error(`not admitted: ${JSON.stringify(r)}`);
  return r.lease;
}

// Wednesday 2026-12-09 in Pacific time.
const at = (h: number, m: number) => pacificToUtc(2026, 12, 9, h, m);

d('manual refresh queue', () => {
  it('applies cooldown, pending and daily cap in order', async () => {
    const { clock, store } = setup(at(9, 0));
    const day = pacificDay(clock.t);
    const first = await store.enqueueRefresh(day, 2);
    expect(first).toMatchObject({ kind: 'ok', cooldownEndsAt: clock.t + COOLDOWN_MS });
    expect(await store.enqueueRefresh(day, 2)).toMatchObject({ kind: 'cooldown', retryAt: clock.t + COOLDOWN_MS });
    clock.t += COOLDOWN_MS;
    expect(await store.enqueueRefresh(day, 2)).toMatchObject({ kind: 'pending', id: (first as { id: string }).id });
    const lease = await admitManual(store);
    expect(await store.commit({ ...base, lease })).toMatchObject({ kind: 'ok', pubVersion: 1 });
    expect((await store.enqueueRefresh(day, 2)).kind).toBe('ok');
    clock.t += COOLDOWN_MS;
    const l2 = await admitManual(store);
    await store.commit({ ...base, lease: l2, versions: { ...base.versions, pubVersion: 1 } });
    expect(await store.enqueueRefresh(day, 2)).toEqual({ kind: 'daily-limit', resetAt: day.end });
  });

  it('asks for a new day when the store clock is in another Pacific day', async () => {
    const { clock, store } = setup(at(23, 59));
    expect(await store.enqueueRefresh(pacificDay(clock.t - 24 * 3_600_000), 8)).toMatchObject({ kind: 'reclock' });
  });

  it('expires a queued request after ten minutes', async () => {
    const { clock, store } = setup(at(9, 0));
    await store.enqueueRefresh(pacificDay(clock.t), 8);
    clock.t += 10 * 60_000;
    expect(await store.admit({ mode: 'manual', closed: [] })).toEqual({ kind: 'nothing' });
    expect((await store.enqueueRefresh(pacificDay(clock.t), 8)).kind).toBe('ok');
  });
});

d('fenced commit', () => {
  it('rejects a wrong token, a replaced lease and a commit at the deadline', async () => {
    const { clock, store } = setup(at(9, 0));
    await store.enqueueRefresh(pacificDay(clock.t), 8);
    const lease = await admitManual(store);
    expect(await store.commit({ ...base, lease: { ...lease, token: 'nope' } })).toEqual({ kind: 'fence' });
    clock.t = lease.startedAt + LEASE_DEADLINE_MS;
    expect(await store.commit({ ...base, lease })).toEqual({ kind: 'fence' });
    expect(await store.finishFailure(lease, 'x', {}, {})).toBe(false);
  });

  it('detects version conflicts and validates the proposal', async () => {
    const { clock, store, view } = setup(at(9, 0));
    await store.enqueueRefresh(pacificDay(clock.t), 8);
    const lease = await admitManual(store);
    await view.casSettings({ version: 1, watchlist: [], blocklist: [] });
    expect(await store.commit({ ...base, lease })).toEqual({ kind: 'conflict', what: 'view' });
    const fixed = { ...base, lease, versions: { ...base.versions, settingsVersion: 2 } };
    expect(await store.commit({ ...fixed, hides: [{ op: 'bad' as 'move', actionId: 'a', oid: 'o' }] })).toEqual({ kind: 'invalid', what: 'hide-op' });
    expect(await store.commit(fixed)).toMatchObject({ kind: 'ok' });
    const pub = await store.readPublished();
    expect(pub.published).toBe('pub-blob');
    expect(pub.status.pubVersion).toBe('1');
    expect(pub.status.listingsUpdatedAt).toBe(String(clock.t));
  });

  it('records a terminal request result and releases the lease', async () => {
    const { clock, store } = setup(at(9, 0));
    const q = await store.enqueueRefresh(pacificDay(clock.t), 8);
    const lease = await admitManual(store);
    await store.commit({ ...base, lease, outcome: 'partial', usable: false });
    const c = await store.readCoord((q as { id: string }).id);
    expect(c.request).toMatchObject({ state: 'partial', version: 1, attempts: 1, newCount: 2 });
    expect(c.coord['lease.token']).toBeUndefined();
    expect(c.lastRun).toMatchObject({ outcome: 'partial', committed: true, usable: false });
  });
});

d('worker loss', () => {
  it('requeues an abandoned request and fails it after three attempts', async () => {
    const { clock, store } = setup(at(9, 0));
    const q = await store.enqueueRefresh(pacificDay(clock.t), 8);
    const id = (q as { id: string }).id;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const lease = await admitManual(store);
      expect(lease.requestId).toBe(id);
      clock.t += LEASE_LIFETIME_MS;
      // The old worker loses the fence once its lease is gone.
      if (attempt === 1) {
        await store.admit({ mode: 'reconcile', closed: [] });
        expect(await store.commit({ ...base, lease })).toEqual({ kind: 'fence' });
      }
    }
    await store.admit({ mode: 'reconcile', closed: [] });
    const c = await store.readCoord(id, undefined);
    expect(c.request).toMatchObject({ state: 'failed', reason: 'attempt-limit', attempts: 3 });
    expect(c.pending).toBeUndefined();
  });
});

d('scheduled slots', () => {
  const slot = (h: number, m: number, exec: string) => {
    const s = at(h, m);
    return { id: slotKey('scan-halfhourly', s), scheduledAt: s, closeAt: slotClose(s), executionId: exec };
  };

  it('admits within the window, shares duplicates and reports late deliveries', async () => {
    const { clock, store } = setup(at(9, 5));
    const s = slot(9, 0, 'e1');
    const r = await store.admit({ mode: 'scheduled', slot: s, closed: [] });
    expect(r).toMatchObject({ kind: 'admitted', lease: { trigger: 'scheduled', slotId: s.id } });
    expect(await store.admit({ mode: 'scheduled', slot: { ...s, executionId: 'e2' }, closed: [] })).toMatchObject({ kind: 'running' });
    await store.commit({ ...base, lease: (r as { lease: Lease }).lease });
    expect(await store.admit({ mode: 'scheduled', slot: { ...s, executionId: 'e3' }, closed: [] })).toEqual({ kind: 'terminal', state: 'done', reason: '' });
    clock.t = at(9, 46);
    expect(await store.admit({ mode: 'scheduled', slot: slot(9, 30, 'e4'), closed: [] })).toEqual({ kind: 'terminal', state: 'late', reason: 'late' });
  });

  it('enforces spacing at the last slot and grants one bounded wait', async () => {
    const { clock, store } = setup(at(21, 40));
    const r1 = await store.admit({ mode: 'scheduled', slot: slot(21, 30, 'a'), closed: [] });
    await store.commit({ ...base, lease: (r1 as { lease: Lease }).lease });
    clock.t = at(21, 46);
    const last = { id: slotKey('scan-last', at(21, 45)), scheduledAt: at(21, 45), closeAt: slotClose(at(21, 45)), executionId: 'b' };
    expect(last.closeAt).toBe(at(22, 0));
    const blocked = await store.admit({ mode: 'scheduled', slot: last, allowWait: true, closed: [] });
    expect(blocked).toEqual({ kind: 'blocked', reason: 'spacing', until: at(21, 55), waitUntil: at(21, 47) - ADMIT_CALL_RESERVE_MS });
    const again = await store.admit({ mode: 'scheduled', slot: last, allowWait: true, closed: [] });
    expect(again).toMatchObject({ kind: 'blocked', reason: 'spacing' });
    expect((again as { waitUntil?: number }).waitUntil).toBeUndefined();
    clock.t = at(21, 55);
    expect(await store.admit({ mode: 'scheduled', slot: last, closed: [] })).toMatchObject({ kind: 'admitted' });
  });

  it('holds new scans and refreshes during an operator pause, which lapses on time', async () => {
    const { clock, store } = setup(at(10, 5));
    await store.setPause(at(11, 0));
    expect(await store.enqueueRefresh(pacificDay(clock.t), 8)).toEqual({ kind: 'scan-budget', resetAt: at(11, 0) });
    expect(await store.admit({ mode: 'scheduled', slot: slot(10, 0, 'p1'), closed: [] })).toMatchObject({ kind: 'blocked', reason: 'budget' });
    clock.t = at(11, 1);
    expect(await store.admit({ mode: 'scheduled', slot: slot(11, 0, 'p2'), closed: [] })).toMatchObject({ kind: 'admitted' });

    await store.setPause(at(23, 0));
    await store.setPause(null);
    clock.t = at(11, 30);
    expect((await store.enqueueRefresh(pacificDay(clock.t), 8)).kind).not.toBe('scan-budget');
  });

  it('covers a pending slot with a usable manual run and marks missed slots', async () => {
    const { clock, store } = setup(at(10, 2));
    // A lease blocks the slot, so it stays pending.
    const q = await store.enqueueRefresh(pacificDay(clock.t), 8);
    const manual = await admitManual(store);
    const s = slot(10, 0, 'x');
    expect(await store.admit({ mode: 'scheduled', slot: s, closed: [] })).toMatchObject({ kind: 'blocked', reason: 'contention' });
    await store.commit({ ...base, lease: manual });
    expect(await store.admit({ mode: 'scheduled', slot: { ...s, executionId: 'y' }, closed: [] })).toEqual({ kind: 'terminal', state: 'covered', reason: '' });
    void q;
    clock.t = at(11, 20);
    await store.admit({ mode: 'reconcile', closed: closedSlots(clock.t) });
    const c = await store.readCoord(undefined, undefined);
    expect(c.lastSlot).toMatchObject({ state: 'missed', reason: 'no-delivery', scheduledAt: at(11, 0) });
  });

  it('does not treat a failed run as coverage', async () => {
    const { clock, store } = setup(at(10, 2));
    await store.enqueueRefresh(pacificDay(clock.t), 8);
    const manual = await admitManual(store);
    const s = slot(10, 0, 'x');
    await store.admit({ mode: 'scheduled', slot: s, closed: [] });
    await store.commit({ ...base, lease: manual, outcome: 'failed', usable: false });
    clock.t = at(10, 16);
    expect(await store.admit({ mode: 'scheduled', slot: { ...s, executionId: 'z' }, closed: [] })).toEqual({ kind: 'terminal', state: 'missed', reason: 'contention' });
  });
});

d('hide actions', () => {
  it('creates, reuses, undoes and clears actions', async () => {
    const { clock, store, view } = setup(at(9, 0));
    await store.enqueueRefresh(pacificDay(clock.t), 8);
    await store.commit({ ...base, lease: await admitManual(store) });
    expect(await view.hide('o1', 0, clock.t + 1000)).toEqual({ kind: 'stale' });
    expect(await view.hide('o1', 1, clock.t)).toEqual({ kind: 'stale' });
    const h = await view.hide('o1', 1, clock.t + 1000);
    expect(h).toMatchObject({ kind: 'ok', hiddenVersion: 1 });
    const again = await view.hide('o1', 1, clock.t + 1000);
    expect(again).toMatchObject({ kind: 'exists', actionId: (h as { actionId: string }).actionId, hiddenVersion: 1 });
    expect((await view.read()).actions).toEqual([{ actionId: (h as { actionId: string }).actionId, oid: 'o1', createdAt: clock.t }]);
    expect(await view.unhideAction((h as { actionId: string }).actionId)).toEqual({ removed: 1, hiddenVersion: 2, oid: 'o1', hidden: false });
    // An unknown action names no opening.
    expect(await view.unhideAction((h as { actionId: string }).actionId)).toEqual({ removed: 0, hiddenVersion: 2 });
    await view.hide('o2', 1, clock.t + 1000);
    expect(await view.unhideOid('o2')).toEqual({ removed: 1, hiddenVersion: 4, oid: 'o2', hidden: false });
    expect(await view.unhideOid('o2')).toEqual({ removed: 0, hiddenVersion: 4, oid: 'o2', hidden: false });
  });

  it('moves an action to the surviving identity in a commit', async () => {
    const { clock, store, view } = setup(at(9, 0));
    await store.enqueueRefresh(pacificDay(clock.t), 8);
    await store.commit({ ...base, lease: await admitManual(store) });
    const h = (await view.hide('a', 1, clock.t + 1000)) as { actionId: string };
    clock.t += COOLDOWN_MS;
    await store.enqueueRefresh(pacificDay(clock.t), 8);
    const lease = await admitManual(store);
    const r = await store.commit({ ...base, lease, versions: { ...base.versions, pubVersion: 1, hiddenVersion: 1 }, hides: [{ op: 'move', actionId: h.actionId, oid: 'b' }] });
    expect(r.kind).toBe('ok');
    const v = await view.read();
    expect(v.actions.map((a) => a.oid)).toEqual(['b']);
    expect(v.hiddenVersion).toBe(2);
    expect(await view.unhideAction(h.actionId)).toMatchObject({ removed: 1 });
  });
});

d('store keys', () => {
  it('uses the declared key names', () => {
    expect(KEY.status).toBe('status');
    expect(KEY.pendSlots).toBe('coord:pending-slots');
  });
});
