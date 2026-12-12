/** Held watchlist openings through the scan worker, listings, Hide, delivery and settings on the local store (SPEC 6.8, 10, 11). */
import { describe, expect, it } from 'vitest';
import { dispatch } from '../lib/alerts.js';
import type { ListingsResponse, SettingsBody } from '../lib/api-types.js';
import { newSessionToken, SESSION_COOKIE, sessionId } from '../lib/auth.js';
import { EXPIRY_MS } from '../lib/identity.js';
import { KEY } from '../lib/lua.js';
import { settings as settingsRoute } from '../lib/routes/account.js';
import { hide, listings } from '../lib/routes/radar.js';
import { DISPATCH_BUDGET_MS } from '../lib/scan.js';
import { listMirror } from '../lib/store-view.js';
import { DEFAULT_WATCHLIST, WATCHLIST_ADDITIONS } from '../lib/types.js';
import { filler, simplifyRow, vanshRow } from './helpers/fixtures.js';
import { localAvailable } from './helpers/redis.js';
import { at, device, manual, published, rig, type Rig } from './helpers/rig.js';

const up = await localAvailable();
const DAY = 86_400_000;
const MIN = 60_000;
const key = (r: Rig, name: string) => r.prefix + name;

async function request(r: Rig, path: string, method: 'GET' | 'POST' | 'PUT', body?: unknown): Promise<Request> {
  const token = newSessionToken();
  await r.deps.account.createSession(sessionId(token), r.clock.t, 3600, 10);
  return new Request(`https://radar.example${path}`, {
    method,
    headers: { origin: 'https://radar.example', 'x-real-ip': '10.2.0.1', cookie: `${SESSION_COOKIE}=${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

const posted = (r: Rig, ms: number) => Math.floor((r.clock.t - ms) / 1000);
const read = async (r: Rig) => (await (await listings(await request(r, '/api/listings', 'GET'), r.deps)).json()) as ListingsResponse;
const hideOid = async (r: Rig, oid: string) => (await hide(await request(r, '/api/hide', 'POST', { oid }), r.deps)).status;

function attach(r: Rig) {
  r.deps.sendPush = async (sub, payload) => {
    r.sent.push({ endpoint: sub.endpoint, payload });
    return { status: r.reply.status };
  };
}

async function withoutMeta(r: Rig) {
  const s = await r.deps.view.getSettings();
  expect((await r.deps.view.casSettings({ ...s, watchlist: s.watchlist.filter((n) => n !== 'Meta') })).ok).toBe(true);
}

/** Bootstrap, then discover a strong Meta role whose 72-hour boundary is ten minutes away. */
async function nearBoundary(r: Rig) {
  await r.deps.push.subscribe('hash-a', device('device-a'), r.clock.t);
  r.feed.set('simplify', filler(60, 's'));
  r.feed.set('vansh', filler(60, 'v'));
  await manual(r);
  // manual() advances five minutes before scanning.
  const ageRef = posted(r, EXPIRY_MS - 15 * MIN) * 1000;
  const meta = simplifyRow(1, { company_name: 'Meta', title: 'Backend Go Engineer Intern', date_posted: ageRef / 1000 });
  r.feed.set('simplify', [...filler(60, 's'), meta]);
  const scanned = await manual(r);
  expect(scanned).toMatchObject({ outcome: 'done', changed: true });
  const card = (await published(r)).cards.find((c) => c.company === 'Meta')!;
  expect(card.expiresAt).toBe(ageRef + EXPIRY_MS);
  const outbox = Object.values((await r.deps.push.read()).outbox);
  expect(outbox.map((e) => [e.state, e.meta.oid])).toEqual([['pending', card.oid]]);
  // The delivery deadline is the 24-hour window, not the 72-hour boundary.
  expect(outbox[0]!.meta.sendBy).toBe(outbox[0]!.meta.reservedAt + DAY);
  return card;
}

describe.skipIf(!up)('held watchlist openings on the local store', () => {
  it('publishes an old watchlist opening, keeps it out of New and alerts, and lets it be hidden', async () => {
    const r = rig(at(9, 9, 0));
    await r.deps.push.subscribe('hash-a', device('device-a'), r.clock.t);
    const meta = simplifyRow(1, { company_name: 'Meta', title: 'Software Engineer Intern', date_posted: posted(r, 60 * DAY) });
    const old = simplifyRow(2, { date_posted: posted(r, 60 * DAY) });
    r.feed.set('simplify', [...filler(60, 's'), meta, old]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const boot = await published(r);
    expect(boot.cards.map((c) => [c.company, c.watch])).toEqual([['Meta', undefined]]);
    expect(boot.cards[0]!.expiresAt).toBeLessThan(r.clock.t);

    // A later scan with a newly found old Meta posting and a fresh ordinary one.
    const meta2 = simplifyRow(3, { company_name: 'Meta', title: 'Production Engineer Intern', date_posted: posted(r, 40 * DAY) });
    const fresh = simplifyRow(4, { title: 'Backend Go Engineer Intern' });
    r.feed.set('simplify', [...filler(60, 's'), meta, old, meta2, fresh]);
    const next = await manual(r);
    expect(next).toMatchObject({ outcome: 'done', changed: true });
    const run = await r.deps.scan.readCoord(undefined, undefined);
    expect(run.lastRun?.newCount).toBe(1);
    expect(r.sent.map((s) => JSON.parse(s.payload).body)).toEqual(['Company 4: Backend Go Engineer Intern (Seattle, WA)']);

    const body = await read(r);
    const main = body.main.map((i) => [i.company, i.keep ?? false, i.expiresAt <= r.clock.t]);
    expect(main).toEqual(expect.arrayContaining([['Meta', true, true], ['Meta', true, true], ['Company 4', false, false]]));
    expect(main).toHaveLength(3);

    const target = body.main.find((i) => i.keep)!;
    expect(await hideOid(r, target.oid)).toBe(200);
    expect((await r.deps.view.read()).actions.map((a) => a.oid)).toEqual([target.oid]);
  });

  it('drops held openings when the company leaves the watchlist, and restores them after a full body', async () => {
    const r = rig(at(10, 9, 0));
    const meta = simplifyRow(1, { company_name: 'Meta', date_posted: posted(r, 60 * DAY) });
    r.feed.set('simplify', [...filler(60, 's'), meta]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    expect((await published(r)).cards).toHaveLength(1);

    // Remove Meta: the next scan drops the held card and compacts its display fields.
    await withoutMeta(r);
    await manual(r);
    expect((await published(r)).cards).toEqual([]);

    // Add it back: the unchanged body is not modified and lacks display fields, so the
    // scan asks for a full body, and the one after publishes the card again.
    const s2 = await r.deps.view.getSettings();
    expect((await r.deps.view.casSettings({ ...s2, watchlist: [...s2.watchlist, 'Meta'] })).ok).toBe(true);
    await manual(r);
    expect((await published(r)).cards).toEqual([]);
    await manual(r);
    const last = r.feed.requests.filter((q) => q.source === 'simplify').at(-1)!;
    expect(last.etag).toBeUndefined();
    expect((await published(r)).cards.map((c) => [c.company, c.watch])).toEqual([['Meta', undefined]]);
  });

  it('keeps a listed watchlist role visible and hideable across its boundary without a scan, until the watchlist drops it', async () => {
    const r = rig(at(10, 10, 0));
    r.feed.set('simplify', filler(60, 's'));
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const ageRef = posted(r, EXPIRY_MS - 15 * MIN) * 1000;
    const rows = [1, 2, 3].map((n) => simplifyRow(n, { company_name: n === 3 ? 'Acme' : 'Meta', date_posted: ageRef / 1000 }));
    r.feed.set('simplify', [...filler(60, 's'), ...rows]);
    await manual(r);
    const boundary = ageRef + EXPIRY_MS;

    r.clock.t = boundary - 1000;
    expect((await read(r)).main.map((i) => [i.company, i.keep ?? false]).sort()).toEqual([['Acme', false], ['Meta', true], ['Meta', true]]);
    r.clock.t = boundary + 1000;
    const after = (await read(r)).main;
    expect(after.map((i) => i.company)).toEqual(['Meta', 'Meta']);
    expect(after.every((i) => i.keep && i.expiresAt === boundary)).toBe(true);
    expect(await hideOid(r, after[0]!.oid)).toBe(200);

    // The unlisted ordinary card is past its boundary and cannot be hidden.
    const acme = (await published(r)).cards.find((c) => c.company === 'Acme')!;
    expect(await hideOid(r, acme.oid)).toBe(409);

    // The hide script fences the settings version the lookup was checked against.
    const st = await r.deps.scan.readStatus();
    const fenced = await r.deps.view.hide(after[1]!.oid, Number(st.pubVersion), Number.MAX_SAFE_INTEGER, Number(st.policyVersion ?? 0), Number(st.settingsVersion ?? 0) - 1);
    expect(fenced).toEqual({ kind: 'stale' });

    // Without Meta on the watchlist, the other one disappears and a stale Hide is refused.
    await withoutMeta(r);
    expect((await read(r)).main).toEqual([]);
    expect(await hideOid(r, after[1]!.oid)).toBe(409);
    expect((await r.deps.view.read()).actions.map((a) => a.oid)).toEqual([after[0]!.oid]);
  });

  it('delivers a reserved alert after its opening becomes held, within the 24-hour window', async () => {
    const r = rig(at(10, 12, 0), { push: false });
    const card = await nearBoundary(r);
    r.clock.t = card.expiresAt + 10 * MIN;
    // An unchanged scan publishes the same opening as held.
    expect(await manual(r)).toMatchObject({ outcome: 'done', changed: false });
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 1, cancelled: 0 });
    expect(JSON.parse(r.sent[0]!.payload).body).toBe('Meta: Backend Go Engineer Intern (Seattle, WA)');
  });

  it('cancels a pending alert for a held opening once its company leaves the watchlist', async () => {
    const r = rig(at(10, 14, 0), { push: false });
    const card = await nearBoundary(r);
    r.clock.t = card.expiresAt + 10 * MIN;
    await withoutMeta(r);
    expect((await read(r)).main).toEqual([]);
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, cancelled: 1 });
    expect(r.sent).toEqual([]);
  });

  it('upgrades legacy settings once, so a form loaded before the upgrade conflicts and later removals persist', async () => {
    const r = rig(at(10, 16, 0));
    r.feed.set('simplify', filler(60, 's'));
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    // Settings saved before the change: version 4, no defaults revision.
    const legacy = async () => {
      await r.deps.redis.hset(key(r, KEY.view), { settings: JSON.stringify({ watchlist: ['Google'], blocklist: [] }), settingsVersion: '4' });
      await r.deps.redis.hdel(key(r, KEY.view), 'settingsDefaults');
      await r.deps.redis.hset(key(r, KEY.status), { settingsVersion: '4' });
    };
    const put = async (body: SettingsBody) => settingsRoute(await request(r, '/api/settings', 'PUT', body), r.deps);
    const get = async () => (await (await settingsRoute(await request(r, '/api/settings', 'GET'), r.deps)).json()) as SettingsBody;
    const merged = ['Google', ...WATCHLIST_ADDITIONS];

    // A form loaded before the upgrade saves first: it gets the merged lists in a conflict.
    await legacy();
    const stale = await put({ version: 4, watchlist: ['Google'], blocklist: ['Acme'] });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ version: 5, watchlist: merged, blocklist: [] });
    expect(await r.deps.redis.hget(key(r, KEY.view), 'settingsDefaults')).toBe('2');
    expect(await r.deps.redis.hget(key(r, KEY.hideCards), 'w')).toBe(listMirror(merged));

    // The first read upgrades instead, and the old form still conflicts.
    await legacy();
    expect(await get()).toEqual({ version: 5, watchlist: merged, blocklist: [] });
    expect(await get()).toEqual({ version: 5, watchlist: merged, blocklist: [] });
    expect((await put({ version: 4, watchlist: ['Google'], blocklist: [] })).status).toBe(409);

    // A freshly loaded form can remove an added name for good.
    const kept = merged.filter((n) => n !== 'Robinhood');
    const saved = await put({ version: 5, watchlist: kept, blocklist: [] });
    expect(saved.status).toBe(200);
    expect(await get()).toEqual({ version: 6, watchlist: kept, blocklist: [] });
    expect((await r.deps.view.read()).settings.watchlist).toEqual(kept);
    expect(await r.deps.redis.hget(key(r, KEY.hideCards), 'w')).toBe(listMirror(kept));
  });

  it('conflicts a version-zero first PUT, then accepts an intentional removal from freshly read defaults', async () => {
    const r = rig(at(10, 17, 0));
    const put = async (body: SettingsBody) => settingsRoute(await request(r, '/api/settings', 'PUT', body), r.deps);
    const get = async () => (await (await settingsRoute(await request(r, '/api/settings', 'GET'), r.deps)).json()) as SettingsBody;
    const stale = await put({ version: 0, watchlist: DEFAULT_WATCHLIST.slice(0, 12), blocklist: ['Other'] });
    expect(stale.status).toBe(409);
    const defaults = { version: 1, watchlist: DEFAULT_WATCHLIST, blocklist: [] };
    expect(await stale.json()).toEqual(defaults);
    const fresh = await get();
    expect(fresh).toEqual(defaults);
    const watchlist = fresh.watchlist.filter((c) => c !== 'Robinhood');
    expect((await put({ ...fresh, watchlist })).status).toBe(200);
    expect(await get()).toEqual({ ...defaults, version: 2, watchlist });
  });

  it('uses the stored version for scan, claim and Hide after reading unsaved settings', async () => {
    const r = rig(at(10, 12, 0), { push: false });
    const form = await settingsRoute(await request(r, '/api/settings', 'GET'), r.deps);
    expect(await form.json()).toEqual({ version: 1, watchlist: DEFAULT_WATCHLIST, blocklist: [] });
    const card = await nearBoundary(r);
    r.clock.t = card.expiresAt;
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 1, cancelled: 0 });
    expect(await hideOid(r, card.oid)).toBe(200);
    expect((await r.deps.view.read()).actions.map((a) => a.oid)).toEqual([card.oid]);
    expect(await r.deps.redis.hget(key(r, KEY.view), 'settingsVersion')).toBeNull();
    expect((await r.deps.scan.readStatus()).settingsVersion).toBeUndefined();
  });

  it.each([
    { blocklist: ['Meta'], status: 409 },
    { blocklist: [], status: 200 },
  ])('refuses Hide on an older index with a missing mirror, then honors blocklist $blocklist at index 3', async ({ blocklist, status }) => {
    const r = rig(at(10, 12, 0));
    const s = await r.deps.view.getSettings();
    expect((await r.deps.view.casSettings({ ...s, blocklist })).ok).toBe(true);
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1, { company_name: 'Meta' })]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const [card] = (await published(r)).cards;
    const lookup = key(r, KEY.hideCards);
    await r.deps.redis.hset(key(r, KEY.status), { hideIndex: '2' });
    await r.deps.redis.hset(lookup, { [card!.oid.slice(0, 2)]: `\n${card!.oid} ${card!.expiresAt},simplify;meta` });
    await r.deps.redis.hdel(lookup, 'b');
    expect(await hideOid(r, card!.oid)).toBe(409);
    expect(await manual(r)).toMatchObject({ outcome: 'done', changed: false });
    expect((await r.deps.scan.readStatus()).hideIndex).toBe('3');
    expect(await r.deps.redis.hget(lookup, 'b')).toBe(listMirror(blocklist));
    expect(await hideOid(r, card!.oid)).toBe(status);
  });

  it('uses the store clock at claim when a removed company reaches its boundary', async () => {
    const r = rig(at(10, 14, 0), { push: false });
    const card = await nearBoundary(r);
    await withoutMeta(r);
    r.clock.t = card.expiresAt - 1;
    const settle = r.deps.push.settle.bind(r.deps.push);
    r.deps.push.settle = (...args) => {
      r.clock.t = card.expiresAt;
      return settle(...args);
    };
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 0, cancelled: 1 });
    expect(Object.values((await r.deps.push.read()).outbox).map((e) => e.state)).toEqual(['expired']);
  });

  it('applies a block before Hide lookup and fences a block during Hide', async () => {
    const r = rig(at(10, 14, 0));
    r.feed.set('simplify', [...filler(60, 's'), simplifyRow(1, { company_name: 'Meta Labs', date_posted: posted(r, 5 * DAY) })]);
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const oid = (await read(r)).main[0]!.oid;
    const write = r.deps.view.hide.bind(r.deps.view);
    r.deps.view.hide = async (...args) => {
      const s = await r.deps.view.getSettings();
      expect((await r.deps.view.casSettings({ ...s, blocklist: ['Meta Inc'] })).ok).toBe(true);
      return write(...args);
    };
    expect(await hideOid(r, oid)).toBe(409);
    r.deps.view.hide = write;
    expect((await read(r)).main).toEqual([]);
    expect(await hideOid(r, oid)).toBe(409);
    expect((await r.deps.view.read()).actions).toEqual([]);
  });

  it.each([false, true])('keeps a deciding company added between scans for listings, Hide and delivery (mixed group %s)', async (mixed) => {
    const r = rig(at(10, 12, 0), { push: false });
    await r.deps.push.subscribe('hash-a', device('device-a'), r.clock.t);
    r.feed.set('simplify', filler(60, 's'));
    r.feed.set('vansh', filler(60, 'v'));
    await manual(r);
    const direct = simplifyRow(1, { company_name: 'Acme', title: 'Backend Go Engineer Intern', date_posted: posted(r, EXPIRY_MS - 15 * MIN) });
    const second = { ...direct, id: simplifyRow(2).id, company_name: 'Other Labs' };
    r.feed.set('simplify', [...filler(60, 's'), direct, ...(mixed ? [second] : [])]);
    await manual(r);
    const [card] = (await published(r)).cards;
    const watch = mixed && card!.company === 'Acme' ? 'Other' : 'Acme';
    const s = await r.deps.view.getSettings();
    expect((await r.deps.view.casSettings({ ...s, watchlist: [watch] })).ok).toBe(true);
    expect((await read(r)).main[0]).toMatchObject({ oid: card!.oid, keep: true });
    r.clock.t = card!.expiresAt;
    expect((await read(r)).main[0]).toMatchObject({ oid: card!.oid, keep: true });
    attach(r);
    expect(await dispatch(r.deps, DISPATCH_BUDGET_MS)).toMatchObject({ sent: 1 });
    expect(await hideOid(r, card!.oid)).toBe(200);
  });

  it('requests the compacted alias before expiry and publishes the direct card while its body is delayed', async () => {
    const r = rig(at(10, 10, 0));
    const direct = simplifyRow(1, { company_name: 'Acme', date_posted: posted(r, EXPIRY_MS - 30 * MIN) });
    const alias = vanshRow(1, { company_name: 'Acme', date_posted: posted(r, 5 * DAY) });
    const aliases = [...filler(60, 'v'), alias];
    r.feed.set('simplify', [...filler(60, 's'), direct]);
    r.feed.set('vansh', aliases);
    await manual(r);
    const [card] = (await published(r)).cards;
    const s = await r.deps.view.getSettings();
    expect((await r.deps.view.casSettings({ ...s, watchlist: ['Acme'] })).ok).toBe(true);
    await manual(r);
    expect(r.feed.requests.filter((q) => q.source === 'vansh').at(-1)?.etag).toBeTruthy();
    r.feed.fail('vansh', 503);
    await manual(r);
    expect(r.clock.t).toBeLessThan(card!.expiresAt);
    expect(r.feed.requests.filter((q) => q.source === 'vansh').at(-1)).toEqual({ source: 'vansh' });
    r.clock.t = card!.expiresAt - 5 * MIN;
    await manual(r);
    expect(r.clock.t).toBe(card!.expiresAt);
    expect((await published(r)).cards).toMatchObject([{ oid: card!.oid, applyUrl: direct.url, sources: ['simplify'] }]);
    r.feed.set('vansh', aliases);
    r.clock.t += DAY;
    await manual(r);
    expect((await published(r)).cards).toMatchObject([{ oid: card!.oid, applyUrl: direct.url, sources: ['simplify', 'vansh'] }]);
  });
});
