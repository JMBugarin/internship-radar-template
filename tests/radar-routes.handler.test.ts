import { beforeAll, describe, expect, it } from 'vitest';
import type { ListingsResponse, StatusResponse } from '../lib/api-types.js';
import { hashPassphrase } from '../lib/auth.js';
import { makeDeps, type Deps } from '../lib/deps.js';
import { login } from '../lib/routes/account.js';
import { hide, listings, refresh, scheduleTrigger, status, unhide } from '../lib/routes/radar.js';
import { runScan } from '../lib/scan.js';
import { pacificToUtc } from '../lib/time.js';
import { feedService, filler, PROFILE_B64, simplifyRow, vanshRow } from './helpers/fixtures.js';
import { localAvailable, localRedis, testPrefix } from './helpers/redis.js';

const up = await localAvailable();
const ORIGIN = 'https://radar.example';

function req(method: string, path: string, body?: unknown, cookie?: string): Request {
  const headers: Record<string, string> = { origin: ORIGIN, 'x-real-ip': '10.1.0.1' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  return new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

describe.skipIf(!up)('radar routes on the local store', () => {
  const clock = { t: pacificToUtc(2026, 12, 9, 9, 0) };
  let deps: Deps;
  let cookie: string;
  const kicked: Promise<unknown>[] = [];
  beforeAll(async () => {
    deps = makeDeps(localRedis(), { passHash: await hashPassphrase('synthetic passphrase'), profileB64: PROFILE_B64, manualDailyCap: 8, testMode: true }, { prefix: testPrefix(), clock: () => clock.t });
    const feed = feedService();
    feed.set('simplify', [...filler(60, 's'), simplifyRow(1), simplifyRow(2, { locations: ['Denver, CO'] })]);
    feed.set('vansh', [...filler(60, 'v'), vanshRow(9, { company_name: 'Nine' })]);
    deps.fetchImpl = feed.fetch;
    deps.waitUntil = (p) => kicked.push(p);
    const res = await login(req('POST', '/api/login', { passphrase: 'synthetic passphrase' }), deps);
    cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  });

  it('requires a session', async () => {
    for (const r of [listings(req('GET', '/api/listings'), deps), status(req('GET', '/api/status'), deps), refresh(req('POST', '/api/refresh', {}), deps)]) {
      expect((await r).status).toBe(401);
    }
  });

  it('queues a refresh, applies the cooldown and reports the request', async () => {
    const res = await refresh(req('POST', '/api/refresh', {}, cookie), deps);
    expect(res.status).toBe(202);
    const body = (await res.json()) as { requestId: string; cooldownEndsAt: number };
    expect(body.cooldownEndsAt).toBe(clock.t + 5 * 60_000);
    expect(kicked).toHaveLength(1);
    await Promise.all(kicked);
    const again = await refresh(req('POST', '/api/refresh', {}, cookie), deps);
    expect(again.status).toBe(429);
    expect(await again.json()).toMatchObject({ error: 'cooldown' });
    const s = (await (await status(req('GET', `/api/status?request=${body.requestId}`, undefined, cookie), deps)).json()) as StatusResponse;
    expect(s.request).toMatchObject({ id: body.requestId, state: 'done', newCount: 3 });
    expect(s.refreshesLeftToday).toBe(7);
    expect(s.sources.simplify).toMatchObject({ state: 'ok', lastGoodVisible: false });
    expect(s.lastRun).toMatchObject({ outcome: 'done', trigger: 'manual' });
    expect(s.version).toBe(1);
  });

  it('routes cards to Main and Out of State with fit and flags', async () => {
    const l = (await (await listings(req('GET', '/api/listings', undefined, cookie), deps)).json()) as ListingsResponse;
    expect(l.main.map((i) => i.company).sort()).toEqual(['Company 1', 'Nine']);
    expect(l.outOfState.map((i) => i.company)).toEqual(['Company 2']);
    const item = l.main.find((i) => i.company === 'Company 1')!;
    expect(item).toMatchObject({ strong: false, tier: 3, platform: 'Greenhouse', sources: ['simplify'] });
    expect(item.explanation).toMatch(/^Backend & distributed role: Wrote a synthetic queue service\.$/);
    expect(item.flags.map((f) => f.code)).toEqual(['grad-window', 'degree-unknown']);
    expect(l.now).toBe(clock.t);
  });

  it('hides with an action ID, undoes that action and rejects stale cards', async () => {
    const l = (await (await listings(req('GET', '/api/listings', undefined, cookie), deps)).json()) as ListingsResponse;
    const oid = l.main.find((i) => i.company === 'Company 1')!.oid;
    const h = await hide(req('POST', '/api/hide', { oid }, cookie), deps);
    expect(h.status).toBe(200);
    const { actionId, hiddenVersion, created } = (await h.json()) as { actionId: string; hiddenVersion: number; created: boolean };
    expect(hiddenVersion).toBe(1);
    expect(created).toBe(true);
    // Hiding it again reports the existing action without claiming this request made the change.
    expect(await (await hide(req('POST', '/api/hide', { oid }, cookie), deps)).json()).toEqual({ actionId, hiddenVersion: 1, created: false });
    const after = (await (await listings(req('GET', '/api/listings', undefined, cookie), deps)).json()) as ListingsResponse;
    expect(after.hidden.map((i) => i.oid)).toEqual([oid]);
    expect(after.main.map((i) => i.oid)).not.toContain(oid);
    expect(await (await unhide(req('POST', '/api/unhide', { actionId }, cookie), deps)).json()).toEqual({ hiddenVersion: 2, removed: 1, oid, hidden: false });
    expect((await hide(req('POST', '/api/hide', { oid: '00000000-0000-4000-8000-000000000000' }, cookie), deps)).status).toBe(409);
    expect((await hide(req('POST', '/api/hide', { oid: 'not-an-id' }, cookie), deps)).status).toBe(400);
  });

  it('accepts schedule metadata only for known schedules and nominal slots', () => {
    const at = pacificToUtc(2026, 12, 9, 10, 30);
    expect(scheduleTrigger({ name: 'scan-halfhourly', scheduledAt: new Date(at), executionId: 'e' })).toMatchObject({ kind: 'scheduled', scheduledAt: at });
    expect(scheduleTrigger({ name: 'other', scheduledAt: new Date(at), executionId: 'e' })).toBeUndefined();
    expect(scheduleTrigger({ name: 'scan-halfhourly', scheduledAt: new Date(at + 60_000), executionId: 'e' })).toBeUndefined();
    void runScan;
  });
});
