/** Alert delivery on the local store: claim once, no retry, device removal (SPEC 10.3). */
import { describe, expect, it } from 'vitest';
import { DELIVERY_RESERVE_MS, dispatch, SEND_CONCURRENCY, STORE_CALL_MS } from '../lib/alerts.js';
import { DISPATCH_BUDGET_MS } from '../lib/scan.js';
import { filler, simplifyRow } from './helpers/fixtures.js';
import { localAvailable } from './helpers/redis.js';
import { at, device, manual, published, rig, type Rig } from './helpers/rig.js';

const up = await localAvailable();
const d = describe.skipIf(!up);

const strong = (n: number) => simplifyRow(n, { title: 'Backend Go Engineer Intern' });

/** Bootstrap, then publish two new strong openings while no transport is attached. */
async function twoPending(r: Rig) {
  await r.deps.push.subscribe('hash-a', device('a'), r.clock.t);
  await r.deps.push.subscribe('hash-b', device('b'), r.clock.t);
  r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
  r.feed.set('vansh', filler(60, 'v'));
  await manual(r);
  r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), strong(2), strong(3)]);
  await manual(r);
  const outbox = Object.values((await r.deps.push.read()).outbox);
  expect(outbox.map((e) => e.state)).toEqual(['pending', 'pending', 'pending', 'pending']);
  return outbox;
}

function attach(r: Rig) {
  r.deps.sendPush = async (sub, payload) => {
    r.sent.push({ endpoint: sub.endpoint, payload });
    return { status: r.reply.status };
  };
}

const states = async (r: Rig) => Object.values((await r.deps.push.read()).outbox).map((e) => e.state).sort();

d('alert dispatch on the local store', () => {
  it('sends each reserved delivery once: two openings and two devices make four sends', async () => {
    const r = rig(at(10, 9, 0), { push: false });
    const outbox = await twoPending(r);
    expect(new Set(outbox.map((e) => e.meta.oid)).size).toBe(2);
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 4, failed: 0 });
    expect(r.sent.map((s) => s.endpoint).sort()).toEqual([device('a').endpoint, device('a').endpoint, device('b').endpoint, device('b').endpoint]);
    // A duplicate worker and a later unchanged scan send nothing more.
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0 });
    await manual(r);
    expect(r.sent).toHaveLength(4);
  });

  it('does not retry a claimed delivery whose send failed', async () => {
    const r = rig(at(10, 10, 0), { push: false });
    await twoPending(r);
    attach(r);
    r.reply.status = 500;
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, failed: 4 });
    r.reply.status = 201;
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, failed: 0 });
    expect(r.sent).toHaveLength(4);
    expect(await states(r)).toEqual(['attempted', 'attempted', 'attempted', 'attempted']);
  });

  it('removes a device the push service reports gone and keeps the other', async () => {
    const r = rig(at(10, 11, 0), { push: false });
    await twoPending(r);
    r.deps.sendPush = async (sub, payload) => {
      r.sent.push({ endpoint: sub.endpoint, payload });
      return { status: sub.endpoint === device('a').endpoint ? 410 : 201 };
    };
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 2, failed: 2 });
    expect(Object.keys((await r.deps.push.read()).subs)).toEqual(['hash-b']);

    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), strong(2), strong(3), strong(4)]);
    await manual(r);
    expect(r.sent.slice(4).map((s) => s.endpoint)).toEqual([device('b').endpoint]);
  });

  it('cancels deliveries for a card hidden or blocked before sending', async () => {
    const r = rig(at(10, 12, 0), { push: false });
    await twoPending(r);
    const pub = await published(r);
    const two = pub.cards.find((c) => c.company === 'Company 2')!;
    expect((await r.deps.view.hide(two.oid, Number(pub.status.pubVersion), two.expiresAt)).kind).toBe('ok');
    const settings = await r.deps.view.getSettings();
    expect((await r.deps.view.casSettings({ ...settings, blocklist: ['Company 3'] })).ok).toBe(true);
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, cancelled: 4 });
    expect(r.sent).toEqual([]);
    expect(await states(r)).toEqual(['cancelled', 'cancelled', 'cancelled', 'cancelled']);
  });

  it('lets a delivery lapse after its send-by time', async () => {
    const r = rig(at(10, 13, 0), { push: false });
    const outbox = await twoPending(r);
    r.clock.t = Math.max(...outbox.map((e) => e.meta.sendBy)) + 1;
    attach(r);
    const report = await dispatch(r.deps, DISPATCH_BUDGET_MS);
    expect(report.sent).toBe(0);
    expect(r.sent).toEqual([]);
    expect(await states(r)).toEqual(['expired', 'expired', 'expired', 'expired']);
  });

  it('stops claiming when too little time is left and bounds a hanging send (M08)', async () => {
    const r = rig(at(10, 15, 0), { push: false });
    await twoPending(r);
    let started = 0;
    r.deps.sendPush = () => {
      started++;
      return new Promise(() => {}); // never answers
    };
    const t0 = Date.now();
    // Room for exactly one claim and send.
    const report = await dispatch(r.deps, DELIVERY_RESERVE_MS + 500);
    const took = Date.now() - t0;
    expect(started).toBe(SEND_CONCURRENCY);
    expect(report.failed).toBe(SEND_CONCURRENCY);
    expect(took).toBeLessThan(DELIVERY_RESERVE_MS + 500);
    // Each hung send was claimed once, in parallel, and is not retried.
    expect(await states(r)).toEqual(['attempted', 'attempted', 'attempted', 'attempted']);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, failed: 0 });
  }, 20_000);

  it('never sends after a claim whose store call ran out of time (M08)', async () => {
    const r = rig(at(10, 16, 0), { push: false });
    await twoPending(r);
    attach(r);
    const settle = r.deps.push.settle.bind(r.deps.push);
    r.deps.push.settle = async (...args) => {
      await new Promise((res) => setTimeout(res, STORE_CALL_MS + 300));
      return settle(...args);
    };
    const report = await dispatch(r.deps, DISPATCH_BUDGET_MS);
    expect(r.sent).toHaveLength(0);
    expect(report.sent).toBe(0);
    expect(report.skipped).toBe(4);
  }, 30_000);
});
