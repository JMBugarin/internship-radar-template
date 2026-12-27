import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassphrase } from '../lib/auth.js';
import type { Deps } from '../lib/deps.js';
import { login, logout, logoutAll, pushKey, pushSubscribe, pushUnsubscribe, settings } from '../lib/routes/account.js';
import { makeDeps } from '../lib/deps.js';
import { localAvailable, localRedis, testPrefix } from './helpers/redis.js';

const up = await localAvailable();
const ORIGIN = 'https://radar.example';

function req(method: string, path: string, body?: unknown, opts: { cookie?: string; origin?: string | null; type?: string; ip?: string } = {}): Request {
  const headers: Record<string, string> = { 'x-real-ip': opts.ip ?? '10.0.0.1' };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  if (body !== undefined) headers['content-type'] = opts.type ?? 'application/json';
  if (opts.cookie) headers.cookie = opts.cookie;
  return new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

function cookieFrom(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  return set.split(';')[0]!;
}

describe.skipIf(!up)('account routes (handler tests on the local store)', () => {
  let deps: Deps;
  beforeAll(async () => {
    const redis = localRedis();
    deps = makeDeps(redis, { passHash: await hashPassphrase('synthetic passphrase'), vapidPublic: 'BPublicKeyForTests', manualDailyCap: 8, testMode: true }, { prefix: testPrefix() });
  });

  it('rejects cross-origin, non-JSON and missing-origin writes with 403', async () => {
    expect((await login(req('POST', '/api/login', { passphrase: 'x' }, { origin: 'https://evil.example' }), deps)).status).toBe(403);
    expect((await login(req('POST', '/api/login', { passphrase: 'x' }, { type: 'text/plain' }), deps)).status).toBe(403);
    expect((await login(req('POST', '/api/login', { passphrase: 'x' }, { origin: null }), deps)).status).toBe(403);
  });

  it('signs in, sets a host-only cookie and answers with no-store', async () => {
    const bad = await login(req('POST', '/api/login', { passphrase: 'wrong' }, { ip: '10.0.0.2' }), deps);
    expect(bad.status).toBe(401);
    const res = await login(req('POST', '/api/login', { passphrase: 'synthetic passphrase' }, { ip: '10.0.0.2' }), deps);
    expect(res.status).toBe(200);
    const [session, role] = res.headers.getSetCookie();
    expect(session).toMatch(/^__Host-radar_session=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=15552000$/);
    expect(role).toBe('__Host-radar_role=; Secure; SameSite=Lax; Path=/; Max-Age=0');
    expect(res.headers.get('cache-control')).toBe('no-store, private');
    expect(res.headers.get('vary')).toBe('Cookie');
  });

  it('throttles the sixth attempt from one IP before hashing', async () => {
    for (let i = 0; i < 5; i++) await login(req('POST', '/api/login', { passphrase: 'wrong' }, { ip: '10.0.0.3' }), deps);
    expect((await login(req('POST', '/api/login', { passphrase: 'synthetic passphrase' }, { ip: '10.0.0.3' }), deps)).status).toBe(429);
  });

  it('requires a session for settings and push, and applies compare-and-set', async () => {
    expect((await settings(req('GET', '/api/settings'), deps)).status).toBe(401);
    expect((await pushKey(req('GET', '/api/push/key'), deps)).status).toBe(401);
    const cookie = cookieFrom(await login(req('POST', '/api/login', { passphrase: 'synthetic passphrase' }, { ip: '10.0.0.4' }), deps));
    const cur = (await (await settings(req('GET', '/api/settings', undefined, { cookie }), deps)).json()) as { version: number };
    const ok = await settings(req('PUT', '/api/settings', { version: cur.version, watchlist: ['Stripe'], blocklist: [] }, { cookie }), deps);
    expect(ok.status).toBe(200);
    const conflict = await settings(req('PUT', '/api/settings', { version: cur.version, watchlist: ['Other'], blocklist: [] }, { cookie }), deps);
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { watchlist: string[] }).watchlist).toEqual(['Stripe']);
    expect((await settings(req('PUT', '/api/settings', { version: 1, watchlist: ['x'.repeat(81)], blocklist: [] }, { cookie }), deps)).status).toBe(400);
    expect(await (await pushKey(req('GET', '/api/push/key', undefined, { cookie }), deps)).json()).toEqual({ publicKey: 'BPublicKeyForTests' });
    const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } };
    expect((await pushSubscribe(req('POST', '/api/push/subscribe', { subscription: sub }, { cookie }), deps)).status).toBe(200);
    expect((await pushSubscribe(req('POST', '/api/push/subscribe', { subscription: { ...sub, endpoint: 'https://evil.example/x' } }, { cookie }), deps)).status).toBe(400);
    expect(Object.keys((await deps.push.read()).subs)).toHaveLength(1);
    expect((await pushUnsubscribe(req('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }, { cookie }), deps)).status).toBe(200);
    expect((await deps.push.read()).subs).toEqual({});
  });

  it('signs out this session, then every session', async () => {
    const a = cookieFrom(await login(req('POST', '/api/login', { passphrase: 'synthetic passphrase' }, { ip: '10.0.0.5' }), deps));
    const b = cookieFrom(await login(req('POST', '/api/login', { passphrase: 'synthetic passphrase' }, { ip: '10.0.0.5' }), deps));
    expect((await logout(req('POST', '/api/logout', {}, { cookie: a }), deps)).status).toBe(200);
    expect((await settings(req('GET', '/api/settings', undefined, { cookie: a }), deps)).status).toBe(401);
    expect((await settings(req('GET', '/api/settings', undefined, { cookie: b }), deps)).status).toBe(200);
    expect((await logoutAll(req('POST', '/api/logout-all', {}, { cookie: b }), deps)).status).toBe(200);
    expect((await settings(req('GET', '/api/settings', undefined, { cookie: b }), deps)).status).toBe(401);
  });
});
