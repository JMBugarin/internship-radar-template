import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassphrase } from '../lib/auth.js';
import { makeDeps, type Deps } from '../lib/deps.js';
import { runBizScan } from '../lib/biz/scan.js';
import { JOBRIGHT_KEEP_MS } from '../lib/biz/board.js';
import { pack } from '../lib/codec.js';
import { login, logout, logoutAll, pushKey, settings } from '../lib/routes/account.js';
import { business, listingsOrBusiness } from '../lib/routes/business.js';
import { hide, listings, refresh, status } from '../lib/routes/radar.js';
import { BIZ_FIXTURES } from '../dev/biz-fixtures.js';
import { localAvailable, localRedis, testPrefix } from './helpers/redis.js';

const up = await localAvailable();
const ORIGIN = 'https://radar.example';
const OWNER = 'synthetic owner passphrase';
const GUEST = 'synthetic guest passphrase';
let ipSeq = 0;

function req(method: string, path: string, body?: unknown, cookie?: string, ip?: string): Request {
  const headers: Record<string, string> = { 'x-real-ip': ip ?? `10.9.0.${++ipSeq % 250}`, origin: ORIGIN };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  return new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function signIn(deps: Deps, pass: string): Promise<{ cookie: string; role: unknown; cookies: string[] }> {
  const res = await login(req('POST', '/api/login', { passphrase: pass }), deps);
  expect(res.status).toBe(200);
  const cookies = res.headers.getSetCookie();
  return { cookie: cookies.find((c) => c.startsWith('__Host-radar_session='))!.split(';')[0]!, role: ((await res.json()) as { role: unknown }).role, cookies };
}

const board = (cookie?: string, q = '') => req('GET', `/api/listings?board=business${q}`, undefined, cookie);

describe.skipIf(!up)('business board access (local store)', () => {
  let deps: Deps;
  beforeAll(async () => {
    deps = makeDeps(localRedis(), { passHash: await hashPassphrase(OWNER), guestPassHash: await hashPassphrase(GUEST), manualDailyCap: 8, testMode: true }, { prefix: testPrefix() });
    deps.fetchImpl = (async (input: string | URL | Request) => new Response(BIZ_FIXTURES[String(input)] ?? '', { status: BIZ_FIXTURES[String(input)] ? 200 : 404 })) as typeof fetch;
    await runBizScan(deps, Date.now(), Date.now() + 60_000, { anySlot: true });
  });

  it('signs guests in with their own role and owners with theirs', async () => {
    expect((await signIn(deps, GUEST)).role).toBe('guest');
    expect((await signIn(deps, OWNER)).role).toBe('owner');
    expect((await login(req('POST', '/api/login', { passphrase: 'wrong' }), deps)).status).toBe(401);
  });

  it('serves the board to both roles and refuses anyone signed out', async () => {
    const g = await signIn(deps, GUEST);
    const o = await signIn(deps, OWNER);
    const gr = await business(board(g.cookie), deps);
    expect(gr.status).toBe(200);
    const body = (await gr.json()) as { role: string; items: { company: string }[] };
    expect(body.role).toBe('guest');
    expect(body.items.length).toBeGreaterThan(0);
    expect(((await (await business(board(o.cookie), deps)).json()) as { role: string }).role).toBe('owner');
    expect((await business(board(), deps)).status).toBe(401);
    expect((await business(board('__Host-radar_session=' + 'A'.repeat(43)), deps)).status).toBe(401);
  });

  it('marks a guest sign-in with a readable role cookie and clears it for the owner', async () => {
    const g = await signIn(deps, GUEST);
    const role = g.cookies.find((c) => c.startsWith('__Host-radar_role='))!;
    expect(role).toMatch(/^__Host-radar_role=guest; Secure; SameSite=Lax; Path=\/; Max-Age=\d+$/);
    expect(role).not.toMatch(/HttpOnly/);
    const o = await signIn(deps, OWNER);
    expect(o.cookies.find((c) => c.startsWith('__Host-radar_role='))).toMatch(/Max-Age=0/);
    const out = await logout(req('POST', '/api/logout', {}, g.cookie), deps);
    expect(out.headers.getSetCookie().some((c) => c.startsWith('__Host-radar_role=;') && c.includes('Max-Age=0'))).toBe(true);
  });

  it('a good guest sign-in takes back its own attempt and leaves the wrong ones counted', async () => {
    const attempt = async (passphrase: string) => (await login(req('POST', '/api/login', { passphrase }, undefined, '10.77.0.1'), deps)).status;
    for (let i = 0; i < 4; i++) {
      expect(await attempt('wrong')).toBe(401);
      expect(await attempt(GUEST)).toBe(200);
    }
    expect(await attempt('wrong')).toBe(401);
    for (const pass of ['wrong', GUEST, OWNER]) expect(await attempt(pass)).toBe(429);
  });

  it('a slow guest sign-in leaves the wrong ones of the next window counted', async () => {
    const prefix = testPrefix();
    const d = makeDeps(localRedis(), deps.env, { prefix });
    const ip = '10.79.0.1';
    const attempt = async (passphrase: string) => (await login(req('POST', '/api/login', { passphrase }, undefined, ip), d)).status;
    const takeBack = d.account.uncountLogin.bind(d.account);
    d.account.uncountLogin = async (...args) => {
      const key = (await d.redis.keys(`${prefix}*`)).find((k) => k.endsWith(`:${ip}`))!;
      await d.redis.pexpire(key, 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await attempt('wrong')).toBe(401);
      await takeBack(...args);
    };
    expect(await attempt(GUEST)).toBe(200);
    for (let i = 0; i < 4; i++) expect(await attempt('wrong')).toBe(401);
    expect(await attempt('wrong')).toBe(429);
  });

  it('lets the owner sign in after 30 good guest sign-ins in an hour', async () => {
    const d = makeDeps(localRedis(), deps.env, { prefix: testPrefix() });
    const attempt = async (passphrase: string, ip: string) => (await login(req('POST', '/api/login', { passphrase }, undefined, ip), d)).status;
    for (let i = 0; i < 30; i++) expect(await attempt(GUEST, `10.78.0.${i}`)).toBe(200);
    expect(await attempt(OWNER, '10.78.1.0')).toBe(200);
  }, 30_000);

  it('routes board=business on the listings function', async () => {
    const g = await signIn(deps, GUEST);
    const res = await listingsOrBusiness(board(g.cookie), deps);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { role: string }).role).toBe('guest');
    expect((await listingsOrBusiness(req('GET', '/api/listings', undefined, g.cookie), deps)).status).toBe(401);
  });

  it('keeps guests out of every owner route', async () => {
    const g = await signIn(deps, GUEST);
    expect((await listings(req('GET', '/api/listings', undefined, g.cookie), deps)).status).toBe(401);
    expect((await status(req('GET', '/api/status', undefined, g.cookie), deps)).status).toBe(401);
    expect((await settings(req('GET', '/api/settings', undefined, g.cookie), deps)).status).toBe(401);
    expect((await settings(req('PUT', '/api/settings', { version: 0, watchlist: [], blocklist: [] }, g.cookie), deps)).status).toBe(401);
    expect((await refresh(req('POST', '/api/refresh', {}, g.cookie), deps)).status).toBe(401);
    expect((await hide(req('POST', '/api/hide', { oid: 'x' }, g.cookie), deps)).status).toBe(401);
    expect((await pushKey(req('GET', '/api/push/key', undefined, g.cookie), deps)).status).toBe(401);
    expect((await logoutAll(req('POST', '/api/logout-all', {}, g.cookie), deps)).status).toBe(401);
  });

  it('lets a guest sign out of its own session', async () => {
    const g = await signIn(deps, GUEST);
    expect((await logout(req('POST', '/api/logout', {}, g.cookie), deps)).status).toBe(200);
    expect((await business(board(g.cookie), deps)).status).toBe(401);
  });

  it("signs every guest out when the owner signs out everywhere", async () => {
    const g = await signIn(deps, GUEST);
    const o = await signIn(deps, OWNER);
    const g2 = await signIn(deps, GUEST);
    expect((await logoutAll(req('POST', '/api/logout-all', {}, o.cookie), deps)).status).toBe(200);
    expect((await business(board(g.cookie), deps)).status).toBe(401);
    expect((await business(board(g2.cookie), deps)).status).toBe(401);
    expect((await business(board(o.cookie), deps)).status).toBe(401);
    expect(await deps.account.sessionCount('guest')).toBe(0);
    expect(await deps.account.sessionCount('owner')).toBe(0);
  });

  it('drops expired Jobright-only openings on read without a new scan', async () => {
    let t = Date.UTC(2026, 11, 18, 18);
    const d2 = makeDeps(localRedis(), deps.env, { prefix: testPrefix(), clock: () => t });
    const item = (id: string, src: 'jobright-sales' | 'headcount', expiresAt?: number) => ({ id, company: 'C', title: 'Sales Intern', family: 'sales', locations: [], states: [], remote: false, terms: [], sources: [src], postedAt: t, ...(expiresAt ? { expiresAt } : {}) });
    const end = Date.now() + 60_000;
    await d2.biz.begin(1, end);
    await d2.biz.publish(1, end, '0', { meta: {}, rows: {}, board: pack({ gen: 1, builtAt: t, sources: [], items: [item('a', 'jobright-sales', t + JOBRIGHT_KEEP_MS), item('b', 'headcount')], total: 2 }) });
    const g = await signIn(d2, GUEST);
    const read = async () => (await (await business(board(g.cookie), d2)).json()) as { items: { id: string }[]; total: number };
    expect((await read()).items.map((i) => i.id)).toEqual(['a', 'b']);
    t += JOBRIGHT_KEEP_MS;
    const r = await read();
    expect(r.items.map((i) => i.id)).toEqual(['b']);
    expect(r.total).toBe(1);
  });

  it('reports the rows that a size limit left out, but no number from an older board', async () => {
    let t = Date.UTC(2026, 11, 18, 18);
    const d2 = makeDeps(localRedis(), deps.env, { prefix: testPrefix(), clock: () => t });
    const item = { id: 'a', company: 'C', title: 'Sales Intern', family: 'sales', locations: [], states: [], remote: false, terms: [], sources: ['headcount'], postedAt: t };
    const sources = [{ id: 'headcount', label: 'Headcount Labs', state: 'ok', count: 3, capped: 36 }];
    const end = Date.now() + 60_000;
    const g = await signIn(d2, GUEST);
    const read = async () => (await (await business(board(g.cookie), d2)).json()) as Record<string, unknown>;
    expect(await read()).not.toHaveProperty('left');
    let gen = 0;
    const publish = async (count: object) => {
      await d2.biz.begin(++gen, end);
      expect(await d2.biz.publish(gen, end, String(gen - 1), { meta: {}, rows: {}, board: pack({ gen, builtAt: t, sources, items: [item], total: 3, ...count }) })).toBe(true);
    };
    for (const older of [{}, { left: 41 }]) {
      await publish(older);
      expect(await read()).toMatchObject({ gen, total: 3 });
      expect(await read()).not.toHaveProperty('left');
    }
    await publish({ over: 41, overExpires: { [t + 1]: 5, [t + 2]: 6 } });
    for (const left of [41, 36, 30, 30]) {
      const body = await read();
      expect(body).toMatchObject({ gen, left });
      expect(body).not.toHaveProperty('over');
      expect(body).not.toHaveProperty('overExpires');
      t++;
    }
  });

  it('turns guest access off when the guest hash is removed', async () => {
    const g = await signIn(deps, GUEST);
    const off = { ...deps, env: { ...deps.env, guestPassHash: undefined } } as Deps;
    expect((await business(board(g.cookie), off)).status).toBe(401);
    expect((await login(req('POST', '/api/login', { passphrase: GUEST }), off)).status).toBe(401);
  });

  it('preserves both sessions and indexes on a second index error', async () => {
    const prefix = testPrefix();
    const d = makeDeps(localRedis(), deps.env, { prefix });
    const o = await signIn(d, OWNER);
    const g = await signIn(d, GUEST);
    const owners = await d.redis.hgetall(prefix + 'sessions');
    await d.redis.set(prefix + 'guest-sessions', 'invalid');
    await expect(logoutAll(req('POST', '/api/logout-all', {}, o.cookie), d)).rejects.toThrow(/WRONGTYPE/);
    expect(await d.redis.hgetall(prefix + 'sessions')).toEqual(owners);
    expect(await d.redis.get(prefix + 'guest-sessions')).toBe('invalid');
    for (const { cookie } of [o, g]) expect((await business(board(cookie), d)).status).toBe(200);
  });

  it('limits board reads to a burst of 20 then one per 3,456 seconds', async () => {
    let now = Date.now();
    const d2 = makeDeps(localRedis(), deps.env, { prefix: testPrefix(), clock: () => now });
    const g = await signIn(d2, GUEST);
    for (let i = 0; i < 20; i++) expect((await business(board(g.cookie), d2)).status).toBe(200);
    const res = await business(board(g.cookie), d2);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: 'read-limit', resetAt: now + 3_456_000 });
    now += 3_455_999;
    expect((await business(board(g.cookie), d2)).status).toBe(429);
    now++;
    expect((await business(board(g.cookie), d2)).status).toBe(200);
    expect((await business(board(g.cookie), d2)).status).toBe(429);
  });
});
