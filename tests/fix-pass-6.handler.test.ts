import { execFileSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { describe, expect, it } from 'vitest';
import { newSessionToken, SESSION_COOKIE, sessionId } from '../lib/auth.js';
import { storeError } from '../lib/http.js';
import { KEY } from '../lib/lua.js';
import { listings } from '../lib/routes/radar.js';
import { pacificDay } from '../lib/time.js';
import { at, rig } from './helpers/rig.js';
import { localAvailable } from './helpers/redis.js';

// Replay the released writers, including their key and argument conventions.
async function releasedScripts(revision: '964612c' | 'bf31e85') {
  const source = (name: string) => execFileSync('git', ['show', revision + ':lib/' + name + '.ts'], { encoding: 'utf8' });
  const moduleUrl = (ts: string) => 'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(ts)).toString('base64');
  const scripts = source('scan-scripts').replace('./lua.js', moduleUrl(source('lua'))).replace('./time.js', moduleUrl(source('time')));
  return await import(/* @vite-ignore */ moduleUrl(scripts)) as { ADMIT: string; ENQUEUE: string };
}

describe.skipIf(!(await localAvailable()))('store upgrades', () => {
  it.each(['unmarked', 'format 2'])('recovers pre-upgrade starts from the %s writer', async (format) => {
    const r = rig(at(1, 9, 0));
    const redis = r.deps.redis;
    const keys = (...names: string[]) => names.map((x) => r.prefix + x);
    const old = await releasedScripts('964612c');
    const { start, end } = pacificDay(r.clock.t);
    const enqueue = (script: string, id: string, format2 = false) => redis.eval(script,
      keys(KEY.status, KEY.req, KEY.reqs, KEY.starts, ...(format2 ? [KEY.manualStarts] : [])),
      [r.clock.t, id, start, end, 8]);
    const admit = (mode: string, run: string, script = old.ADMIT, format2 = false) => redis.eval(script,
      keys(KEY.status, KEY.req, KEY.slot, KEY.run, KEY.exec, KEY.slots, KEY.reqs, KEY.starts, KEY.sched, KEY.execs, KEY.pendSlots, ...(format2 ? [KEY.manualStarts] : [])),
      [r.clock.t, mode, run, 'token', 'slot', r.clock.t, r.clock.t + 900000, 'delivery', '0', '', start, end]);
    expect(await admit('scheduled', 'scheduled-run')).toContain('admitted');
    r.clock.t += 600000;
    expect(await enqueue(old.ENQUEUE, 'req')).toContain('ok');
    expect(await admit('manual', 'manual-run')).toContain('admitted');
    const indexed = [];
    if (format === 'format 2') {
      r.clock.t += 600000;
      const marked = await releasedScripts('bf31e85');
      expect(await enqueue(marked.ENQUEUE, 'next', true)).toContain('ok');
      expect(await admit('manual', 'indexed-manual', marked.ADMIT, true)).toContain('admitted');
      indexed.push('indexed-manual');
      expect(await redis.hget(r.prefix + KEY.status, 'storeFormat')).toBe('2');
    }
    expect(await redis.zrange(r.prefix + KEY.manualStarts, 0, -1)).toEqual(indexed);
    // A scheduled start whose short-lived evidence has expired is unclassified.
    await redis.zadd(r.prefix + KEY.starts, { member: 'unknown', score: r.clock.t - 3 * 86400000 });
    if (format === 'format 2') await r.deps.scan.admit({ mode: 'reconcile', closed: [] });
    else await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
    expect(await redis.zrange(r.prefix + KEY.manualStarts, 0, -1)).toEqual(['unknown', 'manual-run', ...indexed]);
    expect((await r.deps.scan.readStatus()).storeFormat).toBe('3');
  });

  it.each(['99', '2', 'unmarked'])('refuses layout-dependent reads, writes and recovery on %s history', async (format) => {
    const r = rig(at(1, 9, 0));
    const { redis, account, scan, view } = r.deps;
    const token = newSessionToken();
    await account.createSession(sessionId(token), r.clock.t, 3600, 10);
    const settings = await view.getSettings();
    await redis.hset(r.prefix + KEY.status, { ...(format === 'unmarked' ? {} : { storeFormat: format }), 'run.id': 'prior', pending: 'req', outboxPending: '1' });
    await redis.hset(r.prefix + KEY.req, { 'req.state': 'queued' });
    await redis.hset(r.prefix + KEY.hides, { action: 'opening' });
    const before = await redis.hgetall(r.prefix + KEY.status);
    const req = new Request('https://radar.example/api/listings', { headers: { cookie: SESSION_COOKIE + '=' + token } });
    const refused = await listings(req, r.deps).catch(storeError);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: 'store-format' });
    await expect(scan.readForScan()).rejects.toThrow('store-format');
    await expect(r.deps.push.read()).rejects.toThrow('store-format');
    await expect(view.getSettings()).rejects.toThrow('store-format');
    await expect(view.casSettings(settings)).rejects.toThrow('store-format');
    await expect(view.hide('opening', 0, r.clock.t + 1000)).rejects.toThrow('store-format');
    await expect(view.unhideAction('action')).rejects.toThrow('store-format');
    expect(await scan.reserveKick()).toBeUndefined();
    expect(await scan.reserveDispatch()).toBe(false);
    expect(await redis.hgetall(r.prefix + KEY.status)).toEqual(before);
    expect(await redis.hget(r.prefix + KEY.hides, 'action')).toBe('opening');
  });
});
