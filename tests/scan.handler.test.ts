import { describe, expect, it } from 'vitest';
import { decodePublished } from '../lib/publish.js';
import { runScan, type Trigger } from '../lib/scan.js';
import { decodeIdentity } from '../lib/codec.js';
import { pacificDay, pacificToUtc } from '../lib/time.js';
import { EXPIRY_MS } from '../lib/identity.js';
import { filler, simplifyRow, vanshRow } from './helpers/fixtures.js';
import { localAvailable } from './helpers/redis.js';
import { at, manual, published, rig } from './helpers/rig.js';

const up = await localAvailable();
const d = describe.skipIf(!up);

d('scan worker on the local store', () => {
  it('bootstraps silently, then alerts once for a new strong Main opening', async () => {
    const r = rig(at(9, 9, 0));
    const sub = { endpoint: 'https://web.push.apple.com/device-a', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } };
    await r.deps.push.subscribe('hash-a', sub, r.clock.t);
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), simplifyRow(2, { locations: ['Austin, TX'], title: 'Data Scientist Intern', category: 'Data Science' })]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(1), vanshRow(3, { title: 'Platform Engineer Intern', company_name: 'Other Co' })]);
    const boot = await manual(r);
    expect(boot).toMatchObject({ admission: 'admitted', outcome: 'done', changed: true, pubVersion: 1 });
    const p1 = await published(r);
    expect(p1.cards.map((c) => [c.company, c.sources])).toEqual(expect.arrayContaining([['Company 1', ['simplify', 'vansh']], ['Other Co', ['vansh']]]));
    expect(p1.cards).toHaveLength(2);
    expect(r.sent).toHaveLength(0);

    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), simplifyRow(4, { title: 'Backend Go Engineer Intern' })]);
    const next = await manual(r);
    expect(next).toMatchObject({ outcome: 'done', changed: true, pubVersion: 2 });
    expect(r.sent).toHaveLength(1);
    expect(JSON.parse(r.sent[0]!.payload)).toMatchObject({ title: 'New strong match', body: 'Company 4: Backend Go Engineer Intern (Seattle, WA)' });

    const again = await manual(r);
    expect(again).toMatchObject({ outcome: 'done', changed: false });
    expect(r.sent).toHaveLength(1);
    expect(r.feed.requests.slice(-2).every((q) => q.etag)).toBe(true);
  });

  it('keeps the last good results when a source fails and reports a partial run', async () => {
    const r = rig(at(9, 10, 0));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(7, { company_name: 'Seven' })]);
    await manual(r);
    r.feed.fail('simplify', 503);
    const res = await manual(r);
    expect(res).toMatchObject({ outcome: 'partial', sources: { simplify: 'failed:http-503', vansh: 'not-modified' } });
    const p = await published(r);
    expect(p.cards).toHaveLength(2);
    const states = JSON.parse(p.status.sources!) as Record<string, { outcome: string; unconditional?: boolean }>;
    expect(states.simplify).toMatchObject({ outcome: 'failed:http-503', unconditional: true });
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    await manual(r);
    expect(r.feed.requests.filter((q) => q.source === 'simplify').at(-1)!.etag).toBeUndefined();
  });

  it('backs off after a 429 and does not fetch that source again within the window', async () => {
    const r = rig(at(9, 11, 0));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    r.feed.fail('vansh', 429, { 'retry-after': '60' });
    await manual(r);
    const before = r.feed.requests.filter((q) => q.source === 'vansh').length;
    const res = await manual(r);
    expect(res.sources).toMatchObject({ vansh: 'backoff' });
    expect(r.feed.requests.filter((q) => q.source === 'vansh').length).toBe(before);
  });

  it('expires openings at the 72-hour boundary and keeps them out when re-dated', async () => {
    const r = rig(at(9, 9, 0));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const card = (await published(r)).cards[0]!;
    r.clock.t = card.expiresAt;
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1, { date_posted: Math.floor(r.clock.t / 1000) })]);
    await manual(r);
    expect((await published(r)).cards).toEqual([]);
    const st = decodeIdentity((await r.deps.scan.readForScan()).identity);
    expect(Object.values(st.members).some((m) => m.expiredAt !== undefined)).toBe(true);
    void EXPIRY_MS;
  });

  it('rebuilds once when a hide lands during the scan', async () => {
    const r = rig(at(9, 12, 0));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const card = (await published(r)).cards[0]!;
    const realRead = r.deps.push.readHashes.bind(r.deps.push);
    let once = true;
    r.deps.push.readHashes = async () => {
      const v = await realRead();
      if (once) {
        once = false;
        await r.deps.view.hide(card.oid, 1, card.expiresAt);
      }
      return v;
    };
    const res = await manual(r);
    expect(res).toMatchObject({ outcome: 'done', pubVersion: 2 });
    expect((await r.deps.view.read()).actions.map((a) => a.oid)).toEqual([card.oid]);
  });

  it('runs a scheduled delivery and records the slot outcome', async () => {
    const r = rig(at(9, 13, 3));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', filler(60, 'v'));
    const t: Trigger = { kind: 'scheduled', scheduleId: 'scan-halfhourly', scheduledAt: at(9, 13, 0), executionId: 'exec-1' };
    const res = await runScan(r.deps, t, { sleep: async () => {} });
    expect(res).toMatchObject({ admission: 'admitted', outcome: 'done' });
    const dup = await runScan(r.deps, { ...t, executionId: 'exec-2' }, { sleep: async () => {} });
    expect(dup).toMatchObject({ admission: 'terminal' });
    const c = await r.deps.scan.readCoord(undefined, undefined);
    expect(c.lastSlot).toMatchObject({ state: 'done' });
  });

  it('moves a hide through a verified merge and keeps a second action after Undo', async () => {
    const r = rig(at(9, 14, 0));
    const a = simplifyRow(1);
    const b = simplifyRow(2, { company_name: 'Company 1', url: 'https://careers.company1.example/jobs?id=77' });
    r.feed.set('simplify', [...filler(60, 's'), a, b]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const cards = (await published(r)).cards;
    expect(cards).toHaveLength(2);
    const ca = cards.find((c) => c.keys.length === 1)!;
    const cb = cards.find((c) => c.keys.length === 0)!;
    const hb = (await r.deps.view.hide(cb.oid, 1, cb.expiresAt)) as { actionId: string };
    const ha = (await r.deps.view.hide(ca.oid, 1, ca.expiresAt)) as { actionId: string };
    r.feed.set('simplify', [...filler(60, 's'), a, { ...b, url: a.url }]);
    await manual(r);
    const merged = (await published(r)).cards;
    expect(merged.map((c) => c.oid)).toEqual([ca.oid]);
    const v = await r.deps.view.read();
    expect(v.actions.map((x) => x.oid).sort()).toEqual([ca.oid, ca.oid]);
    await r.deps.view.unhideAction(hb.actionId);
    expect((await r.deps.view.read()).actions.map((x) => x.actionId)).toEqual([ha.actionId]);
  });

  it('keeps an alias hide on its own identity when the shortlink later stands alone', async () => {
    const r = rig(at(9, 15, 0));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    r.feed.set('vansh', [...filler(60, 'v'), vanshRow(5, { company_name: 'Five' })]);
    await manual(r);
    const five = (await published(r)).cards.find((c) => c.company === 'Five')!;
    await r.deps.view.hide(five.oid, 1, five.expiresAt);
    // Absorbed: two Simplify groups match the shortlink, so it has no card.
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1), simplifyRow(50, { company_name: 'Five' }), simplifyRow(51, { company_name: 'Five' })]);
    await manual(r);
    expect((await published(r)).cards.some((c) => c.oid === five.oid)).toBe(false);
    // Restored: its own placement and hide come back.
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1)]);
    await manual(r);
    const back = (await published(r)).cards.find((c) => c.oid === five.oid);
    expect(back).toBeDefined();
    expect((await r.deps.view.read()).actions.map((x) => x.oid)).toEqual([five.oid]);
  });

  it('advances the publication clock only on material change; a withdrawn opening returns on its old clock', async () => {
    const r = rig(at(10, 9, 0));
    const one = simplifyRow(1);
    r.feed.set('simplify', [...filler(60, 's'), one, simplifyRow(2)]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const first = await published(r);
    const stamp1 = Number(first.status.listingsUpdatedAt);
    const card1 = first.cards.find((c) => c.company === 'Company 1')!;

    // Same requisition ID, new title: a material change with the same identity.
    r.feed.set('simplify', [...filler(60, 's'), { ...one, title: 'Backend Platform Engineer Intern' }, simplifyRow(2)]);
    await manual(r);
    const edited = await published(r);
    const stamp2 = Number(edited.status.listingsUpdatedAt);
    expect(stamp2).toBeGreaterThan(stamp1);
    expect(edited.cards.find((c) => c.oid === card1.oid)).toMatchObject({ title: 'Backend Platform Engineer Intern', firstSeenAt: card1.firstSeenAt, expiresAt: card1.expiresAt });

    // No material change: the clock stays.
    r.feed.set('simplify', [...filler(60, 's'), { ...one, title: 'Backend Platform Engineer Intern' }, simplifyRow(2), { ...simplifyRow(99), active: false }]);
    expect(await manual(r)).toMatchObject({ changed: false });
    expect(Number((await published(r)).status.listingsUpdatedAt)).toBe(stamp2);

    // Withdrawn, then relisted before expiry: same identity and times.
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(2)]);
    await manual(r);
    expect((await published(r)).cards.some((c) => c.oid === card1.oid)).toBe(false);
    r.clock.t += 6 * 3_600_000;
    r.feed.set('simplify', [...filler(60, 's'), { ...one, title: 'Backend Platform Engineer Intern' }, simplifyRow(2)]);
    await manual(r);
    expect((await published(r)).cards.find((c) => c.oid === card1.oid)).toMatchObject({ firstSeenAt: card1.firstSeenAt, expiresAt: card1.expiresAt });
  });
});
