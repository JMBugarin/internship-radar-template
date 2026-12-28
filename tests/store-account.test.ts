import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
    for (let i = 0; i < 5; i++) expect(await s.countLogin('1.1.1.1')).toBeTruthy();
    for (let i = 0; i < 40; i++) expect(await s.countLogin('1.1.1.1')).toBeFalsy();
    await s.clearLoginIp('1.1.1.1');
    expect(await s.countLogin('1.1.1.1')).toBeTruthy();
    let allowed = 0;
    for (let i = 0; i < 40; i++) if (await s.countLogin(`2.2.2.${i}`)) allowed++;
    expect(allowed).toBe(30 - 6);
  });

  describe('taking back an attempt', () => {
    const IP = '4.4.4.4';
    let r: ReturnType<typeof localRedis>;
    let a: AccountStore;
    let keys: () => Promise<Record<'ip' | 'all', string>>;
    let others: number;
    beforeEach(() => {
      const prefix = testPrefix();
      r = localRedis();
      a = new AccountStore(r, prefix);
      others = 0;
      keys = async () => {
        const all = await r.keys(`${prefix}*`);
        return { ip: all.find((k) => k.endsWith(`:${IP}`))!, all: all.find((k) => k.endsWith(':all'))! };
      };
    });
    /** Makes n attempts, from one address or each from its own, and returns how many were allowed. */
    const attempt = async (n: number, from: 'address' | 'total') => {
      let allowed = 0;
      for (let i = 0; i < n; i++) if (await a.countLogin(from === 'address' ? IP : `4.4.5.${others++}`)) allowed++;
      return allowed;
    };
    const end = async (...names: ('ip' | 'all')[]) => {
      const k = await keys();
      for (const name of names) await r.pexpire(k[name], 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
    };

    it('gives back one place once and keeps both windows', async () => {
      const first = (await a.countLogin(IP))!;
      expect(await attempt(4, 'address')).toBe(4);
      const k = await keys();
      for (const key of Object.values(k)) await r.pexpire(key, 60_000);
      for (let i = 0; i < 3; i++) await a.uncountLogin(IP, first);
      for (const key of Object.values(k)) {
        const ttl = await r.pttl(key);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(60_000);
      }
      expect(await attempt(2, 'address')).toBe(1);
      expect(await attempt(26, 'total')).toBe(25);
    });

    describe.each(['address', 'total'] as const)('in the %s window', (window) => {
      it.each([
        ['the address window ended', () => end('ip'), { address: 0, total: 1 }],
        ['the total window ended', () => end('all'), { address: 1, total: 0 }],
        ['both windows ended', () => end('ip', 'all'), { address: 0, total: 0 }],
        ['the owner signed in at the address', () => a.clearLoginIp(IP), { address: 0, total: 1 }],
      ] as const)('gives a place back only if it still holds the attempt: %s', async (_, happen, places) => {
        const late = (await a.countLogin(IP))!;
        await happen();
        const room = { address: 5, total: 30 }[window] - places[window];
        expect(await attempt(room, window)).toBe(room);
        await a.uncountLogin(IP, late);
        expect(await attempt(places[window] + 1, window)).toBe(places[window]);
      });
    });

    it('frees nothing when 30 late take-backs meet two new full windows', async () => {
      const six = Array.from({ length: 30 }, (_, i) => `4.4.6.${i % 6}`);
      const late = await Promise.all(six.map((ip) => a.countLogin(ip)));
      expect(late.every(Boolean)).toBe(true);
      await r.del(...await r.keys((await keys()).all.replace(/all$/, '*')));
      for (const ip of six) expect(await a.countLogin(ip)).toBeTruthy();
      await Promise.all(six.map((ip, i) => a.uncountLogin(ip, late[i]!)));
      expect(await attempt(1, 'total')).toBe(0);
      for (const ip of six) expect(await a.countLogin(ip)).toBeFalsy();
    });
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
