/** Deployment isolation: Preview has no authority and fixtures exist only locally (SPEC 12). */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { envFrom, makeDeps } from '../lib/deps.js';
import { route } from '../lib/routes/handler.js';
import { localRedis } from './helpers/redis.js';

const STORE = { UPSTASH_REDIS_REST_URL: 'https://example.upstash.io', UPSTASH_REDIS_REST_TOKEN: 'synthetic' };
const never = async (): Promise<Response> => {
  throw new Error('handler must not run');
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}

describe('deployment isolation (SPEC 12)', () => {
  it('answers 503 on Preview even when store credentials are present', async () => {
    for (const VERCEL_ENV of ['preview', 'development']) {
      const res = await route(never, { ...STORE, VERCEL_ENV, RADAR_TEST_MODE: '1' })(new Request('https://radar.example/api/listings'));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'unavailable' });
      expect(res.headers.get('cache-control')).toBe('no-store, private');
      expect(res.headers.get('vary')).toBe('Cookie');
    }
  });

  it('answers 503 where no store is configured', async () => {
    const res = await route(never, { VERCEL_ENV: 'production' })(new Request('https://radar.example/api/status'));
    expect(res.status).toBe(503);
  });

  it('never enables test mode on a Vercel deployment, so the test clock is ignored', () => {
    expect(envFrom({ RADAR_TEST_MODE: '1', VERCEL_ENV: 'production' }).testMode).toBe(false);
    expect(envFrom({ RADAR_TEST_MODE: '1', VERCEL_ENV: 'preview' }).testMode).toBe(false);
    expect(envFrom({ RADAR_TEST_MODE: 'true' }).testMode).toBe(false);
    expect(envFrom({ RADAR_TEST_MODE: '1' }).testMode).toBe(true);
    const deps = makeDeps(localRedis(), envFrom({ VERCEL_ENV: 'production', RADAR_TEST_MODE: '1' }), { clock: () => 0 });
    expect(deps.now()).toBeGreaterThan(0);
  });

  it('has no fixture route among the deployed functions', () => {
    const deployed = files('api').map((f) => f.replace(/\\/g, '/'));
    expect(deployed.some((f) => /\/test\b|fixture/i.test(f))).toBe(false);
    for (const f of deployed) expect(readFileSync(f, 'utf8')).not.toMatch(/api\/test|local-server|RADAR_TEST_MODE/);
    const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as { rewrites: { source: string; destination: string }[] };
    expect(vercel.rewrites.every((r) => !r.source.includes('api') && !r.destination.includes('api'))).toBe(true);
  });

  it('refuses a deployed build with test mode set', () => {
    const run = (env: Record<string, string>) => spawnSync(process.execPath, ['scripts/check-env.mjs'], { env: { PATH: process.env.PATH ?? '', ...env } }).status;
    expect(run({ VERCEL: '1', VERCEL_ENV: 'preview', RADAR_TEST_MODE: '1' })).toBe(1);
    expect(run({ VERCEL: '1', VERCEL_ENV: 'production', RADAR_TEST_MODE: '1' })).toBe(1);
    expect(run({ VERCEL: '1', VERCEL_ENV: 'production' })).toBe(0);
    expect(run({ RADAR_TEST_MODE: '1' })).toBe(0);
  });
});
