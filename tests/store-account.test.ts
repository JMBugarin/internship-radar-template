import { beforeAll, describe, expect, it } from 'vitest';
import { AccountStore, parseSettingsBody } from '../lib/store-account.js';
import { MAX_SUBSCRIPTIONS, PushStore } from '../lib/store-push.js';
import { ViewStore } from '../lib/store-view.js';
import { DEFAULT_WATCHLIST } from '../lib/types.js';
import { localAvailable, localRedis, testPrefix } from './helpers/redis.js';

const up = await localAvailable();

describe('settings body validation (SPEC 11.4)', () => {
  it('trims, de-duplicates and bounds entries', () => {
    expect(parseSettingsBody({ version: 2, watchlist: [' Google ', 'google', ''], blocklist: [] })).toEqual({ version: 2, watchlist: ['Google'], blocklist: [] });
    expect(parseSettingsBody({ version: 0, watchlist: Array(101).fill('x'), blocklist: [] })).toBeUndefined();
    expect(parseSettingsBody({ version: 0, watchlist: ['x'.repeat(81)], blocklist: [] })).toBeUndefined();
    expect(parseSettingsBody({ version: 'a', watchlist: [], blocklist: [] })).toBeUndefined();
  });
});

describe.skipIf(!up)('account store against the local store', () => {
  let s: AccountStore;
  beforeAll(() => {
    s = new AccountStore(localRedis(), testPrefix());
  });

  it('starts with the default watchlist and applies compare-and-set', async () => {
    const v = new ViewStore(localRedis(), testPrefix());
    const first = await v.getSettings();
    expect(first).toEqual({ version: 1, watchlist: DEFAULT_WATCHLIST, blocklist: [] });
    const w = await v.casSettings({ version: first.version, watchlist: ['Stripe'], blocklist: ['Acme'] });
    expect(w).toEqual({ ok: true, settings: { version: 2, watchlist: ['Stripe'], blocklist: ['Acme'] } });
    const stale = await v.casSettings({ version: 0, watchlist: ['Other'], blocklist: [] });
    expect(stale).toEqual({ ok: false, settings: { version: 2, watchlist: ['Stripe'], blocklist: ['Acme'] } });
  });

  it('throttles 5 attempts per IP and 30 in total', async () => {
    for (let i = 0; i < 5; i++) expect(await s.countLogin('1.1.1.1')).toBe(true);
    expect(await s.countLogin('1.1.1.1')).toBe(false);
    await s.clearLoginIp('1.1.1.1');
    expect(await s.countLogin('1.1.1.1')).toBe(true);
    let allowed = 0;
    for (let i = 0; i < 40; i++) if (await s.countLogin(`2.2.2.${i}`)) allowed++;
    expect(allowed).toBe(30 - 7);
  });

  it('takes back one attempt, keeps both windows and never goes below zero', async () => {
    const r = localRedis();
    const prefix = testPrefix();
    const a = new AccountStore(r, prefix);
    const keys = [`${prefix}login:ip:3.3.3.3`, `${prefix}login:all`] as const;
    await a.uncountLogin('3.3.3.3');
    expect(await r.exists(...keys)).toBe(0);
    for (let i = 0; i < 3; i++) await a.countLogin('3.3.3.3');
    for (const k of keys) await r.pexpire(k, 60_000);
    for (const left of ['2', '1', '0', '0']) {
      await a.uncountLogin('3.3.3.3');
      expect(await r.mget<string[]>(...keys)).toEqual([left, left]);
    }
    for (const k of keys) {
      const ttl = await r.pttl(k);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60_000);
    }
    for (let i = 0; i < 5; i++) expect(await a.countLogin('3.3.3.3')).toBe(true);
    expect(await a.countLogin('3.3.3.3')).toBe(false);
  });

  it('keeps at most 20 sessions, evicting the oldest, and signs out everywhere', async () => {
    const t0 = Date.UTC(2026, 11, 9);
    for (let i = 0; i < 22; i++) await s.createSession(`id${i}`, t0 + i * 1000, 3600, 20);
    expect(await s.sessionCount()).toBe(20);
    expect(await s.hasSession('id0')).toBe(false);
    expect(await s.hasSession('id1')).toBe(false);
    expect(await s.hasSession('id21')).toBe(true);
    await s.deleteSession('id21');
    expect(await s.hasSession('id21')).toBe(false);
    expect(await s.deleteAllSessions()).toBe(19);
    expect(await s.hasSession('id20')).toBe(false);
    expect(await s.sessionCount()).toBe(0);
  });

  it('stores push subscriptions per endpoint hash with registration IDs and a cap', async () => {
    const p = new PushStore(localRedis(), testPrefix());
    const sub = { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } };
    const a = await p.subscribe('h1', sub, 1);
    const b = await p.subscribe('h1', sub, 2);
    if (!a.ok || !b.ok) throw new Error('subscribe failed');
    expect(a.registrationId).not.toBe(b.registrationId);
    expect(Object.keys((await p.read()).subs)).toEqual(['h1']);
    expect(await p.unsubscribe('h1', a.registrationId)).toBe(false);
    expect(await p.unsubscribe('h1', b.registrationId)).toBe(true);
    for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) expect((await p.subscribe(`e${i}`, sub, 3)).ok).toBe(true);
    expect((await p.subscribe('one-more', sub, 3)).ok).toBe(false);
    expect((await p.subscribe('e0', sub, 4)).ok).toBe(true);
    expect((await p.read()).subsVersion).toBe(MAX_SUBSCRIPTIONS + 4);
  });
});
