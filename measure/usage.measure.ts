/**
 * Redis command counts for each request path, measured on the local store with
 * CONFIG RESETSTAT and INFO commandstats. Script-internal calls are counted, as Upstash
 * bills them, and pipeline members count one each (SPEC 13.2). Run alone: npm run measure.
 */
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { StatusResponse } from '../lib/api-types.js';
import { hashPassphrase } from '../lib/auth.js';
import { login, settings } from '../lib/routes/account.js';
import { hide, LISTINGS_BURST, LISTINGS_PER_DAY, listings, refresh, scheduleTrigger, STATUS_DAILY_UNITS, status, unhide } from '../lib/routes/radar.js';
import { KEY, resultBytes } from '../lib/lua.js';
import { decodePublished } from '../lib/publish.js';
import { PROPOSAL_TARGET_BYTES, PUBLISHED_LIMIT_BYTES, runScan } from '../lib/scan.js';
import { pacificDate, pacificDay, scheduleOf } from '../lib/time.js';
import { filler, simplifyRow, vanshRow } from '../tests/helpers/fixtures.js';
import { LOCAL_TOKEN, LOCAL_URL, localAvailable } from '../tests/helpers/redis.js';
import { at, device, manual, rig, type Rig } from '../tests/helpers/rig.js';

const up = await localAvailable();
const ORIGIN = 'https://radar.example';
interface Usage {
  commands: number;
  productionCommands: number;
  requestBytes: number;
  responseBytes: number;
  by: Record<string, number>;
}
const results: Record<string, Usage> = {};
const counters = (x: Usage) => [x.commands, x.productionCommands, x.requestBytes, x.responseBytes];

async function raw(cmd: string[]): Promise<unknown> {
  const res = await fetch(LOCAL_URL, { method: 'POST', headers: { Authorization: `Bearer ${LOCAL_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  return ((await res.json()) as { result: unknown }).result;
}

/** Commands the store executed while `fn` ran, excluding the measurement's own. */
async function measure<T>(name: string, fn: () => Promise<T>): Promise<T> {
  await raw(['CONFIG', 'RESETSTAT']);
  const fetch0 = globalThis.fetch;
  let requestBytes = 0;
  let responseBytes = 0;
  let timeCalls = 0;
  const measuring: typeof fetch = async (input, init) => {
    const requestBody = typeof init?.body === 'string' ? init.body : '';
    requestBytes += Buffer.byteLength(requestBody);
    if (requestBody.includes("redis.call('TIME')")) timeCalls++;
    const response = await fetch0(input, init);
    responseBytes += (await response.clone().arrayBuffer()).byteLength;
    return response;
  };
  let value: T;
  globalThis.fetch = measuring;
  try {
    value = await fn();
  } finally {
    globalThis.fetch = fetch0;
  }
  const info = String(await raw(['INFO', 'commandstats']));
  const by: Record<string, number> = {};
  for (const line of info.split(/\r?\n/)) {
    const m = /^cmdstat_([^:]+):calls=(\d+)/.exec(line);
    if (m && !/^(config|info)/.test(m[1]!)) by[m[1]!] = Number(m[2]);
  }
  const commands = Object.values(by).reduce((a, b) => a + b, 0);
  results[name] = { commands, productionCommands: commands + timeCalls, requestBytes, responseBytes, by };
  return value;
}

function request(method: string, path: string, cookie: string, body?: unknown): Request {
  const headers: Record<string, string> = { origin: ORIGIN, cookie, 'x-real-ip': '10.3.0.1' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`${ORIGIN}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
}

async function session(r: Rig): Promise<string> {
  (r.deps.env as { passHash?: string }).passHash = await hashPassphrase('synthetic passphrase');
  const res = await login(request('POST', '/api/login', '', { passphrase: 'synthetic passphrase' }), r.deps);
  return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
}

const delivery = (scheduledAt: number, executionId: string) => scheduleTrigger({ name: scheduleOf(scheduledAt), scheduledAt: new Date(scheduledAt), executionId })!;
const noSleep = { sleep: async () => {} };

describe.skipIf(!up)('measured Redis commands per path', () => {
  it('measures steady-state paths after two days of scheduled history', async () => {
    const r = rig(at(20, 7, 55));
    await r.deps.push.subscribe('hash-a', device('a'), r.clock.t);
    await r.deps.push.subscribe('hash-b', device('b'), r.clock.t);
    r.feed.set('simplify', [...filler(60, 's'), ...Array.from({ length: 40 }, (_, i) => simplifyRow(i + 1))]);
    r.feed.set('vansh', [...filler(60, 'v'), ...Array.from({ length: 20 }, (_, i) => vanshRow(100 + i, { company_name: `V ${i}` }))]);
    const cookie = await session(r);

    const slots = (day: number) => [
      ...Array.from({ length: 28 }, (_, i) => at(day, 8 + Math.floor(i / 2), 30 * (i % 2))),
      at(day, 21, 45),
    ];

    // Two complete days with duplicate deliveries fill the retained ledger.
    for (const day of [20, 21]) {
      for (const nominal of slots(day)) {
        r.clock.t = nominal + 60_000;
        await runScan(r.deps, delivery(nominal, `e-${nominal}`), noSleep);
        await runScan(r.deps, delivery(nominal, `e-${nominal}-dup`), noSleep);
      }
    }

    const admitted: Usage[] = [];
    const duplicates: Usage[] = [];
    for (const nominal of slots(22)) {
      r.clock.t = nominal + 60_000;
      const scan = await measure('one admitted delivery', () => runScan(r.deps, delivery(nominal, `d-${nominal}`), noSleep));
      expect(scan.outcome).toBe('done');
      admitted.push(results['one admitted delivery']!);
      const dup = await measure('one duplicate delivery', () => runScan(r.deps, delivery(nominal, `d-${nominal}-dup`), noSleep));
      expect(dup.admission).toBe('terminal');
      duplicates.push(results['one duplicate delivery']!);
      if (nominal === at(22, 21, 45)) results['scheduled delivery, 21:45'] = results['one admitted delivery']!;
    }
    delete results['one admitted delivery'];
    delete results['one duplicate delivery'];
    const mean = (samples: Usage[]): Usage => {
      const average = (i: number) => Math.ceil(samples.reduce((sum, value) => sum + counters(value)[i]!, 0) / samples.length);
      return { commands: average(0), productionCommands: average(1), requestBytes: average(2), responseBytes: average(3), by: {} };
    };
    results['scheduled delivery, admitted, both sources 304 (mean of 29)'] = mean(admitted);
    results['scheduled delivery, duplicate (mean of 29)'] = mean(duplicates);

    r.clock.t = at(23, 8, 1);
    await measure('scheduled delivery, admitted, first of the day (overnight pruning)', () => runScan(r.deps, delivery(at(23, 8, 0), 'a1'), noSleep));
    r.clock.t = at(23, 8, 3);
    await measure('scheduled delivery, duplicate (terminal)', () => runScan(r.deps, delivery(at(23, 8, 0), 'a1-dup'), noSleep));
    r.clock.t = at(23, 9, 31);
    r.feed.set('simplify', [...filler(60, 's'), ...Array.from({ length: 41 }, (_, i) => simplifyRow(i + 1))]);
    await measure('scheduled delivery, admitted, one accepted body', () => runScan(r.deps, delivery(at(23, 9, 30), 'a2'), noSleep));
    r.sent.length = 0;

    r.clock.t = at(23, 9, 40);
    await status(request('GET', '/api/status', cookie), r.deps); // the day's first read sets the allowance expiry
    const idle = await measure('status poll, idle', async () => (await status(request('GET', '/api/status', cookie), r.deps)).json() as Promise<StatusResponse>);
    expect(idle.lastRun?.outcome).toBe('done');
    await listings(request('GET', '/api/listings', cookie), r.deps);
    await measure('listings read', async () => (await listings(request('GET', '/api/listings', cookie), r.deps)).status);

    const kicked: Promise<unknown>[] = [];
    r.deps.waitUntil = (p) => kicked.push(p);
    const q = (await measure('refresh request', async () => {
      // Schedule work after measuring the request so its commands are counted once.
      delete r.deps.waitUntil;
      const response = await refresh(request('POST', '/api/refresh', cookie, {}), r.deps);
      expect(response.status).toBe(202);
      return response.json();
    })) as { requestId: string };
    await measure('manual scan, both sources 304', () => runScan(r.deps, { kind: 'manual' }, noSleep));
    await measure('status poll with the latest request', async () => (await status(request('GET', `/api/status?request=${q.requestId}`, cookie), r.deps)).status);
    r.clock.t = at(23, 9, 46);
    expect((await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8)).kind).toBe('ok');
    r.feed.set('simplify', [...filler(60, 's'), ...Array.from({ length: 42 }, (_, i) => simplifyRow(i + 1))]);
    await measure('manual scan, one accepted body', () => runScan(r.deps, { kind: 'manual' }, noSleep));
    await measure('status poll with an older request', async () => {
      const res = await status(request('GET', `/api/status?request=${q.requestId}`, cookie), r.deps);
      expect((await res.json()).request.id).toBe(q.requestId);
    });
    r.deps.waitUntil = (p) => kicked.push(p);

    const l = (await (await listings(request('GET', '/api/listings', cookie), r.deps)).json()) as { main: { oid: string }[]; outOfState: { oid: string }[] };
    const oid = (l.main[0] ?? l.outOfState[0])!.oid;
    const h = (await measure('hide', async () => (await hide(request('POST', '/api/hide', cookie, { oid }), r.deps)).json())) as { actionId: string };
    await measure('unhide (undo)', async () => (await unhide(request('POST', '/api/unhide', cookie, { actionId: h.actionId }), r.deps)).status);
    await measure('settings read', async () => (await settings(request('GET', '/api/settings', cookie), r.deps)).status);

    // A committed alert left pending is drained from a status poll.
    const pushSend = r.deps.sendPush;
    delete r.deps.sendPush;
    r.clock.t = at(23, 10, 1);
    r.feed.set('vansh', [...filler(60, 'v'), ...Array.from({ length: 20 }, (_, i) => vanshRow(100 + i, { company_name: `V ${i}` })), vanshRow(300, { company_name: 'Alert Co', title: 'Backend Go Engineer Intern' })]);
    await runScan(r.deps, delivery(at(23, 10, 0), 'a3'), noSleep);
    r.deps.sendPush = pushSend;
    r.clock.t = at(23, 10, 5);
    await measure('status poll that starts a dispatch (two devices)', async () => {
      await status(request('GET', '/api/status', cookie), r.deps);
      await Promise.all(kicked.splice(0));
    });
    expect(r.sent).toHaveLength(2);
    r.clock.t = at(23, 10, 31);
    r.feed.set('vansh', [...filler(60, 'v'), ...Array.from({ length: 20 }, (_, i) => vanshRow(100 + i, { company_name: `V ${i}` })),
      vanshRow(300, { company_name: 'Alert Co', title: 'Backend Go Engineer Intern' }),
      vanshRow(301, { company_name: 'Another Co', title: 'Backend Go Engineer Intern' }),
    ]);
    await measure('scheduled scan and dispatch (two devices)', () => runScan(r.deps, delivery(at(23, 10, 30), 'send'), noSleep));
    expect(r.sent).toHaveLength(4);

    r.clock.t = at(23, 11, 1);
    const commit = r.deps.scan.commit.bind(r.deps.scan);
    let retry = true;
    const open = (await r.deps.scan.readPublished()).status.pubVersion!;
    r.deps.scan.commit = async (input) => {
      if (retry) {
        retry = false;
        await r.deps.view.hide(oid, Number(open), r.clock.t + 3_600_000);
      }
      return commit(input);
    };
    const conflict = await measure('scheduled scan with a conflict reread', () => runScan(r.deps, delivery(at(23, 11, 0), 'retry'), noSleep));
    expect(conflict.outcome).toBe('done');
    expect(retry).toBe(false);
    r.deps.scan.commit = commit;

    const stored = Object.values((await r.deps.push.read()).outbox)[0]!;
    const ids = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`retained-delivery-${i}`, 'attempted']));
    const metas = Object.fromEntries(Object.keys(ids).map((id) => [id, JSON.stringify({ ...stored.meta, id })]));
    await r.deps.redis.hset(r.prefix + KEY.outbox, ids);
    await r.deps.redis.hset(r.prefix + KEY.outboxMeta, metas);
    await r.deps.redis.hset(r.prefix + KEY.outbox, { [stored.meta.id]: 'pending' });
    await r.deps.redis.hset(r.prefix + KEY.status, { outboxPending: 1 });
    r.clock.t = at(23, 11, 3);
    await measure('status dispatch with 900 retained outbox entries', async () => {
      await status(request('GET', '/api/status', cookie), r.deps);
      await Promise.all(kicked.splice(0));
    });
    expect((await r.deps.scan.readStatus()).outboxPending).toBe('0');

    // One published requisition with enough distinct names to exceed the Hide allowance
    // if the lookup returns its deciding companies. Include authentication and the write.
    const large = rig(at(23, 11, 30));
    const rows = Array.from({ length: 1200 }, (_, i) => simplifyRow(i, {
      company_name: `${i === 0 ? 'Meta' : 'Acme'} ${'x'.repeat(68)}${String(i).padStart(4, '0')}`,
      url: 'https://boards.greenhouse.io/shared/jobs/123456',
    }));
    large.feed.set('simplify', rows);
    large.feed.set('vansh', filler(60, 'v'));
    const commitLarge = large.deps.scan.commit.bind(large.deps.scan);
    large.deps.scan.commit = (input) => {
      const commitBytes = large.deps.scan.commitBytes(input);
      const publicationBytes = resultBytes(input.published);
      expect(commitBytes).toBeLessThanOrEqual(PROPOSAL_TARGET_BYTES);
      expect(publicationBytes).toBeLessThanOrEqual(PUBLISHED_LIMIT_BYTES);
      console.log('1,200-company publication and commit bytes', publicationBytes, commitBytes);
      return commitLarge(input);
    };
    expect(await manual(large)).toMatchObject({ outcome: 'done' });
    const cards = decodePublished((await large.deps.scan.readPublished()).published).cards;
    expect(cards).toHaveLength(1);
    expect(cards[0]!.watch).toHaveLength(1200);
    const settingsBefore = await large.deps.view.getSettings();
    expect((await large.deps.view.casSettings({ ...settingsBefore, watchlist: [...settingsBefore.watchlist, 'Acme'] })).ok).toBe(true);
    large.clock.t = cards[0]!.expiresAt;
    // The authenticated session must still be active at the boundary.
    const signedIn = await session(large);
    await measure('hide, watchlist opening', async () => {
      const res = await hide(request('POST', '/api/hide', signedIn, { oid: cards[0]!.oid }), large.deps);
      expect(res.status).toBe(200);
    });
    const largeHide = results['hide, watchlist opening']!;
    expect(largeHide.requestBytes + largeHide.responseBytes).toBeLessThanOrEqual(6000);

    for (const kind of ['listings', 'status'] as const) {
      if (kind === 'status') await r.deps.redis.set(r.deps.account.allowKey(kind, pacificDate(r.clock.t)), STATUS_DAILY_UNITS);
      else await r.deps.redis.set(r.prefix + 'allow:listings', r.clock.t + LISTINGS_BURST * Math.ceil(86_400_000 / LISTINGS_PER_DAY));
      await measure(`rejected ${kind} read`, async () => {
        const route = kind === 'listings' ? listings : status;
        expect((await route(request('GET', `/api/${kind}`, cookie), r.deps)).status).toBe(429);
      });
    }
    expect(results['rejected listings read']!.commands).toBe(3);
    expect(results['status poll with an older request']!.commands).toBe(6);
    expect(results['scheduled scan with a conflict reread']!.by.mget).toBe(2);
    expect(results['status dispatch with 900 retained outbox entries']!.responseBytes).toBeGreaterThan(200_000);
    await measure('login', async () => session(r));

    writeFileSync('measure/results.json', `${JSON.stringify(results, null, 2)}\n`);
    console.table(Object.fromEntries(Object.entries(results).map(([k, { commands, productionCommands, requestBytes, responseBytes }]) => [k, { commands, productionCommands, requestBytes, responseBytes }])));
  });
});
