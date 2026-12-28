import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDeps, type Deps } from '../lib/deps.js';
import { JOBRIGHT_KEEP_MS, leftOut, liveItems, liveJobright } from '../lib/biz/board.js';
import { parseCoawp, parseHeadcount, parseJobright } from '../lib/biz/parse.js';
import { BIZ_MAX_MS, BIZ_MIN_MS, BIZ_RESERVE_MS, BIZ_FETCH_MS, BIZ_BOARD_CAP, BIZ_ROWS_CAP, fitRows, isBizSlot, runBizScan } from '../lib/biz/scan.js';
import type { BizBoard, BizRow, BizSourceId } from '../lib/biz/types.js';
import { encodeMeta, prepare, type BuildInput, type Metadata } from '../lib/biz/prepare.js';
import { hashPairs } from '../lib/lua.js';
import { pack, unpack } from '../lib/codec.js';
import { BIZ_SOURCES } from '../lib/biz/types.js';
import { pacificToUtc } from '../lib/time.js';
import { BIZ_FIXTURES, COAWP_BUSINESS, HEADCOUNT, JOBRIGHT_BA, jobrightReadme } from '../dev/biz-fixtures.js';
import { localAvailable, localRedis, testPrefix } from './helpers/redis.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

const up = await localAvailable();
const T0 = pacificToUtc(2026, 12, 18, 9, 0);
const BA = BIZ_SOURCES.find((s) => s.id === 'jobright-ba')!.url;
const COAWP = BIZ_SOURCES.find((s) => s.id === 'coawp-business')!.url;

/** Serves fixture bodies with ETags, answers 304 to a matching If-None-Match, and records requests. */
function feeds(bodies: Record<string, string>) {
  const calls: { url: string; etag?: string }[] = [];
  const failing = new Map<string, number>();
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const etag = (init?.headers as Record<string, string> | undefined)?.['If-None-Match'];
    calls.push(etag ? { url, etag } : { url });
    const fail = failing.get(url);
    if (fail) return new Response('', { status: fail });
    const body = bodies[url];
    if (body === undefined) return new Response('', { status: 404 });
    const tag = `"${body.length}-${body.charCodeAt(body.length - 2)}"`;
    if (etag === tag) return new Response(null, { status: 304 });
    return new Response(body, { status: 200, headers: { etag: tag } });
  }) as typeof fetch;
  return { calls, fetchImpl, failing, bodies };
}

describe.skipIf(!up)('business scan (local store)', () => {
  let deps: Deps;
  let clock: { t: number };
  beforeEach(() => {
    clock = { t: T0 };
    deps = makeDeps(localRedis(), { manualDailyCap: 8, testMode: true }, { prefix: testPrefix(), clock: () => clock.t });
  });
  const scan = (gen = clock.t) => runBizScan(deps, gen, Date.now() + 60_000, { anySlot: true });

  it('builds a board from every source', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    expect(await scan()).toBe('done');
    const board = (await deps.biz.board())!;
    expect(board.builtAt).toBe(T0);
    expect(board.sources.every((s) => s.state === 'ok')).toBe(true);
    expect(board.items.map((i) => i.company).sort()).toEqual(['Synthetic Audit, LLP', 'Synthetic Bank', 'Synthetic Brands', 'Synthetic Freight Co', 'Synthetic Retail', 'Synthetic Retail']);
    expect(leftOut(board, T0)).toBe(0);
    expect(f.calls).toHaveLength(BIZ_SOURCES.length);
  });

  it('sends ETags and leaves the store alone when nothing changed', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    clock.t += 1_800_000;
    await scan();
    expect(f.calls.slice(BIZ_SOURCES.length).every((c) => c.etag)).toBe(true);
    expect((await deps.biz.board())!.builtAt).toBe(T0);
  });

  it('keeps the last rows of a failed source and reports it', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    f.failing.set(COAWP, 500);
    clock.t += 1_800_000;
    await scan();
    const board = (await deps.biz.board())!;
    const src = board.sources.find((s) => s.id === 'coawp-business')!;
    expect(src).toMatchObject({ state: 'failed', error: 'http-500', okAt: T0 });
    expect(board.items.some((i) => i.company === 'Synthetic Brands')).toBe(true);
  });

  it('treats a changed format or an empty list as a failure and keeps the last rows', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    f.bodies[COAWP] = '{"changed":true}';
    f.bodies[BA] = jobrightReadme([]);
    clock.t += 1_800_000;
    await scan();
    const board = (await deps.biz.board())!;
    expect(board.sources.find((s) => s.id === 'coawp-business')).toMatchObject({ state: 'failed', error: 'format' });
    expect(board.sources.find((s) => s.id === 'jobright-ba')).toMatchObject({ state: 'failed', error: 'empty' });
    expect(board.items.some((i) => i.company === 'Synthetic Retail')).toBe(true);
  });

  /** Leaves the store as versions without revisions, marks and exact counts did. */
  const downgrade = async () => {
    const meta = hashPairs(await deps.redis.hgetall(deps.biz.key('meta')));
    for (const { id } of BIZ_SOURCES) {
      const { rev: _, ...old } = JSON.parse(meta[id]!);
      await deps.redis.hset(deps.biz.key('meta'), { [id]: JSON.stringify(old.capped ? { ...old, capped: old.capped + 7 } : old) });
    }
    for (const [id, value] of Object.entries(await deps.biz.rows())) {
      const rows = unpack<{ rows: BizRow[] }>(value).rows.map(({ gone: _, ...row }) => row);
      await deps.redis.hset(deps.biz.key('rows'), { [id]: pack({ rows }) });
    }
    const { over: _, overExpires: __, ...board } = (await deps.biz.board())!;
    await deps.redis.set(deps.biz.key('board'), pack(board));
  };
  /** A list whose newest 100 rows do not all fit, after 60 other rows have left it. */
  const longList = async (f: ReturnType<typeof feeds>) => {
    const row = (seed: string, posted: string) => (_: unknown, i: number) => {
      const name = createHash('shake256', { outputLength: 140 }).update(seed + i).digest('hex');
      return `| **[${name}](https://co.example)** | **[Sales Intern](https://jobright.ai/jobs/info/${name.slice(0, 24)})** | Austin, TX | On Site | ${posted} |`;
    };
    f.bodies[BA] = jobrightReadme(Array.from({ length: 30 }, row('old', 'Dec 17')));
    await scan();
    f.bodies[BA] = jobrightReadme(Array.from({ length: 100 }, row('new', 'Dec 16')));
    clock.t += 7_200_000;
    await scan();
    const kept = unpack<{ rows: BizRow[] }>((await deps.biz.rows())['jobright-ba']!).rows;
    expect(kept.filter((r) => r.gone)).toHaveLength(30);
    return 100 - (kept.length - 30);
  };

  it('rebuilds a board from an older version once, also when no list has changed', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    const left = await longList(f);
    expect(left).toBeGreaterThan(0);
    expect(leftOut(await deps.biz.board(), clock.t)).toBe(left);
    await downgrade();
    expect(leftOut(await deps.biz.board(), clock.t)).toBeUndefined();
    const sent = async (at: number) => {
      f.calls.length = 0;
      clock.t = at;
      const result = await scan();
      return [result, f.calls.filter((c) => c.etag).length, f.calls.length];
    };
    expect(await sent(clock.t + 7_200_000)).toEqual(['done', 0, 9]);
    expect(leftOut(await deps.biz.board(), clock.t)).toBe(left);
    expect(await sent(clock.t + 7_200_000)).toEqual(['unchanged', 9, 9]);
  });

  it('has no count until it has read each list that an older version stored', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    const left = await longList(f);
    await downgrade();
    for (const status of [503, 429]) {
      f.failing.set(COAWP, status);
      clock.t += 1_200_000;
      expect(await scan()).toBe('done');
      expect(leftOut(await deps.biz.board(), clock.t)).toBeUndefined();
    }
    f.failing.clear();
    f.calls.length = 0;
    clock.t += 1_200_000;
    expect(await scan()).toBe('done');
    expect(f.calls.filter((c) => !c.etag).map((c) => c.url)).toEqual([COAWP]);
    expect(leftOut(await deps.biz.board(), clock.t)).toBe(left);
  });

  it('counts without a list that it could never read', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    f.failing.set(COAWP, 503);
    const left = await longList(f);
    expect(leftOut(await deps.biz.board(), clock.t)).toBe(left);
  });

  it('waits out a 429 backoff without fetching that source', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    f.failing.set(COAWP, 429);
    await scan();
    const before = f.calls.filter((c) => c.url === COAWP).length;
    clock.t += 60_000;
    await scan();
    expect(f.calls.filter((c) => c.url === COAWP).length).toBe(before);
  });

  it('carries Jobright rows that left its seven-day list until 30 days after posting', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    f.bodies[BA] = jobrightReadme(['| **[Synthetic New](https://n.example)** | **[Marketing Intern](https://jobright.ai/jobs/info/new1)** | Austin, TX, United States | On Site | Dec 18 |']);
    clock.t += 3_600_000;
    await scan();
    let titles = (await deps.biz.board())!.items.map((i) => i.title);
    expect(titles).toContain('Business Insights Intern');
    expect(titles).toContain('Marketing Intern');
    clock.t = T0 + JOBRIGHT_KEEP_MS;
    f.bodies[BA] = jobrightReadme(['| **[Synthetic New](https://n.example)** | **[Marketing Intern](https://jobright.ai/jobs/info/new1)** | Austin, TX, United States | On Site | Dec 18 |', '| **[Synthetic Later](https://l.example)** | **[Sales Intern](https://jobright.ai/jobs/info/new2)** | Austin, TX, United States | On Site | Jan 17 |']);
    await scan();
    titles = (await deps.biz.board())!.items.map((i) => i.title);
    expect(titles).not.toContain('Business Insights Intern');
    expect(titles).toContain('Marketing Intern');
  });

  it('attempts each generation once and never publishes an older one', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    expect(await scan(T0)).toBe('done');
    const n = f.calls.length;
    expect(await scan(T0)).toBe('skipped');
    expect(await scan(T0 - 1)).toBe('skipped');
    expect(f.calls).toHaveLength(n);
    expect((await deps.biz.board())!.gen).toBe(T0);
  });

  it('refuses a stale publish after a newer slot has published', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    deps.fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!held) {
        held = true;
        await gate;
      }
      return f.fetchImpl(input, init);
    }) as typeof fetch;
    const slow = scan(T0);
    await new Promise((r) => setTimeout(r, 50));
    deps.fetchImpl = feeds({ ...BIZ_FIXTURES }).fetchImpl;
    expect(await scan(T0 + 7_200_000)).toBe('done');
    release();
    expect(await slow).toBe('superseded');
    expect((await deps.biz.board())!.gen).toBe(T0 + 7_200_000);
  });

  it('runs only on business slots and only with enough time left', async () => {
    deps.fetchImpl = feeds({ ...BIZ_FIXTURES }).fetchImpl;
    expect([BIZ_MIN_MS, BIZ_MAX_MS, BIZ_RESERVE_MS, BIZ_FETCH_MS, BIZ_BOARD_CAP]).toEqual([15_000, 45_000, 6_000, 12_000, 160_000]);
    expect(isBizSlot(pacificToUtc(2026, 12, 18, 8, 0))).toBe(true);
    expect(isBizSlot(pacificToUtc(2026, 12, 18, 20, 0))).toBe(true);
    expect(isBizSlot(pacificToUtc(2026, 12, 18, 9, 0))).toBe(false);
    expect(isBizSlot(pacificToUtc(2026, 12, 18, 10, 30))).toBe(false);
    expect(isBizSlot(pacificToUtc(2026, 12, 18, 21, 45))).toBe(false);
    expect(await runBizScan(deps, T0, Date.now() + 60_000)).toBe('not-slot');
    expect(await runBizScan(deps, T0, Date.now() + 10_000, { anySlot: true })).toBe('no-time');
    expect(await deps.biz.board()).toBeUndefined();
  });

  it('stops at the deadline and publishes nothing', async () => {
    deps.fetchImpl = (() => new Promise(() => {})) as typeof fetch;
    const t = Date.now();
    expect(await runBizScan(deps, T0, Date.now() + 22_000, { anySlot: true })).toBe('deadline');
    expect(Date.now() - t).toBeLessThan(17_000);
    expect(await deps.biz.board()).toBeUndefined();
  }, 30_000);

  it('writes nothing when every source answers 304', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    const r = localRedis();
    const rowsBefore = await r.hgetall(deps.biz.key('rows'));
    clock.t += 7_200_000;
    expect(await scan()).toBe('unchanged');
    expect(await r.hgetall(deps.biz.key('rows'))).toEqual(rowsBefore);
    expect((await deps.biz.board())!.gen).toBe(T0);
  });

  it('keeps a crashed attempt closed and accepts the next generation', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    expect(await deps.biz.begin(T0, Date.now() + 60_000)).toBeDefined();
    expect(await scan()).toBe('skipped');
    expect(f.calls).toHaveLength(0);
    expect(await scan(T0 + 1)).toBe('done');
  });

  it('rejects older work even when it publishes before the newer reader', async () => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    const publish = deps.biz.publish.bind(deps.biz);
    const ready = [deferred(), deferred()];
    const release = [deferred(), deferred()];
    deps.biz.publish = async (...args) => {
      const i = args[0] - T0 - 1;
      ready[i]!.resolve();
      await release[i]!.promise;
      return publish(...args);
    };
    f.bodies[COAWP] = COAWP_BUSINESS.replace('Synthetic Brands', 'New Brands');
    const older = scan(T0 + 1);
    await ready[0]!.promise;
    f.bodies[COAWP] = COAWP_BUSINESS;
    f.bodies[BA] = JOBRIGHT_BA.replace('Synthetic Retail', 'Another Shop');
    const newer = scan(T0 + 2);
    await ready[1]!.promise;
    release[0]!.resolve();
    expect(await older).toBe('superseded');
    release[1]!.resolve();
    expect(await newer).toBe('done');
    expect((await deps.biz.board())!.items.some((item) => item.company === 'Synthetic Brands')).toBe(true);
    expect(await scan(T0 + 3)).toBe('unchanged');
  });

  it('requires the same publication baseline seen at begin', async () => {
    const end = Date.now() + 60_000;
    const begun = (await deps.biz.begin(T0, end))!;
    await deps.redis.hset(deps.biz.key('meta'), { _gen: String(T0 - 1) });
    expect(await deps.biz.publish(T0, end, begun.baseline, { meta: {}, rows: {}, board: 'changed' })).toBe(false);
    expect(await deps.redis.get(deps.biz.key('board'))).toBeNull();
  });

  it.each(['rows', 'board'] as const)('preflights a wrong-type %s after reading the old snapshot', async (key) => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    const meta = async () => hashPairs(await deps.redis.hgetall(deps.biz.key('meta')));
    const before = await meta();
    const rows = deps.biz.rows.bind(deps.biz);
    const saved = await rows();
    deps.biz.rows = async () => {
      if (key === 'rows') await deps.redis.set(deps.biz.key(key), 'wrong');
      else {
        await deps.redis.del(deps.biz.key(key));
        await deps.redis.hset(deps.biz.key(key), { wrong: 'type' });
      }
      return saved;
    };
    f.bodies[COAWP] = COAWP_BUSINESS.replace('Synthetic Brands', 'New Brands');
    await expect(scan(T0 + 1)).rejects.toThrow(/WRONGTYPE/);
    expect(await meta()).toEqual({ ...before, _try: String(T0 + 1) });
    if (key === 'board') expect(await rows()).toEqual(saved);
    else expect((await deps.biz.board())!.gen).toBe(T0);
  });

  it('rejects a publish delivered to the store after the caller timed out', async () => {
    deps.fetchImpl = feeds({ ...BIZ_FIXTURES }).fetchImpl;
    const publish = deps.biz.publish.bind(deps.biz);
    const release = deferred();
    const finished = deferred();
    let rejected = false;
    const deadline = Date.now() + 15_500;
    deps.biz.publish = async (...args) => {
      await release.promise;
      try {
        return await publish(...args);
      } catch (e) {
        rejected = true;
        throw e;
      } finally {
        finished.resolve();
      }
    };
    expect(await runBizScan(deps, T0, deadline, { anySlot: true })).toBe('deadline');
    expect(Date.now()).toBeLessThan(deadline - 5_000);
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline + 100 - Date.now())));
    release.resolve();
    await finished.promise;
    expect(rejected).toBe(true);
    expect(await deps.biz.board()).toBeUndefined();
    expect(await deps.biz.rows()).toEqual({});
    expect(hashPairs(await deps.redis.hgetall(deps.biz.key('meta')))).toEqual({ _try: String(T0) });
  }, 22_000);

  it.each([
    ['coawp-business', COAWP_BUSINESS.replace('Synthetic Brands', ' ')],
    ['coawp-business', COAWP_BUSINESS.replace('cb-2', ' ')],
    ['coawp-business', COAWP_BUSINESS.replace('2026-12-10', '2026-02-31 ')],
    ['coawp-business', COAWP_BUSINESS.replace('Student Ambassador', ' ')],
    ['headcount', HEADCOUNT.replace('"Austin, TX"', '"Austin, TX"x')],
    ['headcount', HEADCOUNT.replace('Freight', 'Fre"ight')],
    ['headcount', HEADCOUNT.replace('2026-12-18T00:00Z', 'invalid')],
    ['jobright-ba', JOBRIGHT_BA.replace(' | Hybrid', ' | London, UK | Hybrid')],
  ] as const)('retains %s rows and validator on malformed input %# without republishing', async (id, invalid) => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    const previous = await deps.biz.rows();
    const meta = async () => JSON.parse((await deps.redis.hget<string>(deps.biz.key('meta'), id))!);
    const { etag } = await meta();
    const url = BIZ_SOURCES.find((s) => s.id === id)!.url;
    f.bodies[url] = invalid;
    expect(await scan(++clock.t)).toBe('done');
    expect(await meta()).toMatchObject({ error: 'format', state: 'failed', etag, okAt: T0 });
    expect(await deps.biz.rows()).toEqual(previous);
    expect(await scan(++clock.t)).toBe('unchanged');
    expect(f.calls.filter((c) => c.url === url).at(-1)!.etag).toBeUndefined();
    expect((await deps.biz.board())!.gen).toBe(T0 + 1);
  });

  it.each(['fresh', '304', 'failed'])('excludes expired %s contributions before grouping', async (mode) => {
    const f = feeds({ ...BIZ_FIXTURES });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    clock.t += 32 * 86_400_000;
    if (mode === 'failed') f.failing.set(BA, 500);
    if (mode === 'fresh') f.bodies[BA] = JOBRIGHT_BA + '\n';
    const company = 'Synthetic Retail';
    const title = 'Business Insights Intern';
    f.bodies[COAWP] = JSON.stringify([{ ...JSON.parse(COAWP_BUSINESS)[0], company, title, locations: ['United States'], posted: '2027-01-18' }]);
    expect(await scan()).toBe('done');
    const board = (await deps.biz.board())!;
    expect(board.items.find((item) => item.title === title)).toMatchObject({
      sources: ['coawp-business'], remote: false, postedAt: pacificToUtc(2027, 1, 18, 12, 0),
    });
    expect(board.items.some((item) => item.sources.includes('jobright-ba'))).toBe(false);
  });

  it('measures both REST budgets with every stored field filled to its limit', async () => {
    const meta: Record<string, string> = {};
    const rows: Record<string, string> = {};
    for (const { id } of BIZ_SOURCES) {
      const m = { state: 'ok' as const, count: 600, okAt: T0, etag: '""' };
      const left = 240 - Buffer.byteLength(JSON.stringify(encodeMeta(m)));
      meta[id] = encodeMeta({ ...m, etag: '"' + 'a'.repeat(left) + '"' });
      expect(Buffer.byteLength(JSON.stringify(meta[id]))).toBe(240);
      rows[id] = 'A'.repeat(BIZ_ROWS_CAP[id]);
    }
    const publication = { meta, rows, board: 'A'.repeat(160_000) };
    const end = Date.now() + 60_000;
    await deps.biz.begin(T0, end);
    expect(await deps.biz.publish(T0, end, '0', publication)).toBe(true);
    const http = globalThis.fetch;
    const sizes: number[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const response = await http(input, init);
      sizes.push(Buffer.byteLength(String(init?.body)) + (await response.clone().arrayBuffer()).byteLength);
      return response;
    });
    try {
      const begun = (await deps.biz.begin(T0 + 1, end))!;
      await deps.biz.rows();
      expect(await deps.biz.publish(T0 + 1, end, begun.baseline, publication)).toBe(true);
      expect(sizes).toHaveLength(3);
      expect(sizes[0]! + sizes[1]!).toBeLessThanOrEqual(252_000);
      expect(sizes[2]!).toBeLessThanOrEqual(415_000);
    } finally {
      spy.mockRestore();
    }
  });

  it('bounds dense feeds and drops oversized and heavily escaped validators', async () => {
    const bodies: Record<string, string> = {};
    for (const src of BIZ_SOURCES) {
      const names = Array.from({ length: 600 }, (_, i) => createHash('shake256', { outputLength: 140 }).update(src.id + i).digest('hex'));
      if (src.format === 'coawp') {
        const row = JSON.parse(COAWP_BUSINESS)[0];
        bodies[src.url] = JSON.stringify(names.map((company, i) => ({ ...row, id: String(i), company })));
      } else if (src.format === 'headcount') {
        const [head, first] = HEADCOUNT.split('\n');
        bodies[src.url] = [head, ...names.map((company, i) => first!.replace('Synthetic Freight Co', company).replace('hc-1', String(i)))].join('\n');
      } else {
        bodies[src.url] = jobrightReadme(names.map((company, i) =>
          '| **[' + company + '](https://co.example)** | **[Sales Intern](https://jobright.ai/jobs/info/job' + i + ')** | Austin, TX | On Site | Dec 17 |'));
      }
    }
    let previous: string | null = null;
    for (const value of ['a'.repeat(120), 'b'.repeat(2048), '\\'.repeat(14500), 'c'.repeat(64)]) {
      const tag = '"' + value + '"';
      const sent: (string | null)[] = [];
      deps.fetchImpl = async (input, init) => {
        sent.push(new Headers(init?.headers).get('if-none-match'));
        return new Response(bodies[String(input)], { headers: { etag: tag } });
      };
      expect(await scan(++clock.t)).toBe('done');
      expect(sent).toEqual(Array(9).fill(previous));
      previous = value.length <= 120 ? tag : null;
      const board = (await deps.redis.get<string>(deps.biz.key('board')))!;
      expect(board.length).toBeGreaterThan(158_000);
      expect(board.length).toBeLessThanOrEqual(160_000);
      const stored = await deps.biz.rows();
      for (const { id } of BIZ_SOURCES) {
        expect(stored[id]!.length).toBeGreaterThan(BIZ_ROWS_CAP[id] - 500);
        expect(stored[id]!.length).toBeLessThanOrEqual(BIZ_ROWS_CAP[id]);
      }
    }
  }, 30_000);

  it('holds a sharp shrink until it repeats three times', async () => {
    const many = Array.from({ length: 60 }, (_, i) => `| **[Co ${i}](https://c.example)** | **[Sales Intern ${i}](https://jobright.ai/jobs/info/s${i})** | Austin, TX, United States | On Site | Dec 17 |`);
    const f = feeds({ ...BIZ_FIXTURES, [BA]: jobrightReadme(many) });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    f.bodies[BA] = jobrightReadme(many.slice(0, 10));
    const view = async () => (await deps.biz.board())!.sources.find((s) => s.id === 'jobright-ba')!;
    clock.t += 7_200_000;
    await scan();
    expect(await view()).toMatchObject({ state: 'failed', error: 'shrink' });
    clock.t += 7_200_000;
    await scan();
    expect(await view()).toMatchObject({ state: 'failed', error: 'shrink' });
    clock.t += 7_200_000;
    await scan();
    expect((await view()).state).toBe('ok');
  });

  it('keeps each stored source within its exact cap and reports the rest', async () => {
    const big = JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({ id: `x${i}`, company: `Company ${i} ${'z'.repeat(i % 40)}`, company_slug: `c${i}`, title: `Marketing Intern ${i}`, type: 'internship', category: 'marketing_communications', field: 'business', terms: ['Summer 2027'], lengths: [], locations: [`City${i}, TX`], work_mode: 'onsite', majors: ['any'], posted: '2026-12-1' + (i % 8), apply_url: `https://jobs.example/${i}/${Math.random().toString(36)}` })));
    const f = feeds({ ...BIZ_FIXTURES, [COAWP]: big });
    deps.fetchImpl = f.fetchImpl;
    await scan();
    const raw = (await localRedis().hget<string>(deps.biz.key('rows'), 'coawp-business'))!;
    expect(raw.length).toBeLessThanOrEqual(BIZ_ROWS_CAP['coawp-business']);
    const kept = unpack<{ rows: BizRow[] }>(raw).rows;
    const src = (await deps.biz.board())!.sources.find((s) => s.id === 'coawp-business')!;
    expect(src.capped).toBe(4000 - kept.length);
    expect(kept.every((r, i) => i === 0 || (kept[i - 1]!.postedAt ?? 0) >= (r.postedAt ?? 0))).toBe(true);
  });
});

describe('fitRows', () => {
  it('returns the largest newest-first prefix under the cap', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ key: `k${i}`, company: `C${i}`, title: `T${i} ${Math.random()}`, url: `https://x.example/${i}`, postedAt: i * 1000, locations: [], terms: [], family: 'general' }) as unknown as BizRow);
    const fit = fitRows(rows, 2_000);
    expect(fit.value.length).toBeLessThanOrEqual(2_000);
    expect(pack({ rows: [...rows].reverse().slice(0, fit.kept + 1) }).length).toBeGreaterThan(2_000);
    const kept = unpack<{ rows: BizRow[] }>(fit.value).rows;
    expect(kept).toHaveLength(fit.kept);
    expect(kept[0]!.postedAt).toBe(299_000);
  });
});

describe('rows left out by the size limits', () => {
  const DAY = 86_400_000;
  type Bodies = Partial<Record<BizSourceId, string>>;
  const JOBRIGHT = BIZ_SOURCES.filter((s) => s.format === 'jobright').map((s) => s.id);
  const failed = { kind: 'failed', code: 'http-503' } as const;
  // Long random names leave gzip little to save, so few rows fit.
  const names = (seed: string, n: number) => Array.from({ length: n }, (_, i) => createHash('shake256', { outputLength: 140 }).update(seed + i).digest('hex'));
  const day = (i: number) => new Date(T0 - Math.floor(i / 12) * DAY).toISOString().slice(0, 10);
  const base = JSON.parse(COAWP_BUSINESS)[0];
  const coawp = (companies: string[]) => JSON.stringify(companies.map((company, i) => ({ ...base, id: String(i), company, posted: day(i) })));
  const headcount = (companies: string[]) => {
    const [head, first] = HEADCOUNT.split('\n');
    return [head, ...companies.map((c, i) => first!.replace('Synthetic Freight Co', c).replace('hc-1', String(i)))].join('\n');
  };
  /** The title is that of the other lists, so rows with the same company join. */
  const jobright = (companies: string[], posted: string | ((i: number) => string)) => jobrightReadme(companies.map((c, i) =>
    `| **[${c}](https://co.example)** | **[Supply Chain Intern](https://jobright.ai/jobs/info/${c.slice(0, 24)})** | Austin, TX | On Site | ${typeof posted === 'string' ? posted : posted(i)} |`));
  const each = (body: (id: BizSourceId) => string): Bodies => Object.fromEntries(JOBRIGHT.map((id) => [id, body(id)]));
  // The second list has the same openings in reverse, so the oldest ones, which the board bound cuts, have two rows.
  const others = (): Bodies => ({ 'coawp-business': coawp(names('coawp', 300)), 'coawp-finance': coawp(names('coawp', 300).reverse()), headcount: headcount(names('headcount', 300)) });

  /** Scans over the same store. Each list answers with a body, fails, or has not changed. */
  function store() {
    const meta: Metadata = {};
    const rows: Record<string, string> = {};
    const listed: Partial<Record<BizSourceId, BizRow[]>> = {};
    let board!: BizBoard;
    const scan = (answers: Partial<Record<BizSourceId, string | typeof failed>>, now = T0) => {
      const results: BuildInput['results'] = {};
      for (const { id, format } of BIZ_SOURCES) {
        const a = answers[id];
        results[id] = a === undefined ? { kind: 'not-modified' } : typeof a === 'string' ? { kind: 'ok', body: a, bytes: a.length } : a;
        if (typeof a === 'string') listed[id] = format === 'coawp' ? parseCoawp(a) : format === 'headcount' ? parseHeadcount(a) : parseJobright(a, now);
      }
      const next = prepare({ gen: 1, now, keepMs: JOBRIGHT_KEEP_MS, hasBoard: false, prevMeta: { ...meta }, results, stored: { ...rows } })!;
      Object.assign(rows, next.rows);
      for (const [id, m] of Object.entries(next.meta)) meta[id as BizSourceId] = JSON.parse(m);
      board = unpack<BizBoard>(next.board);
      return board;
    };
    const kept = (id: BizSourceId) => (rows[id] ? unpack<{ rows: BizRow[] }>(rows[id]).rows : []);
    /** Listed rows that the store or the board does not have. Each company is one opening. */
    const missing = (now = T0) => {
      const shown = new Set(liveItems(board.items, now).map((i) => i.company));
      return BIZ_SOURCES.flatMap(({ id, format }) => {
        const stored = new Set(kept(id).map((r) => r.company));
        return (listed[id] ?? []).filter((r) => (format !== 'jobright' || liveJobright(r, now)) && !(stored.has(r.company) && shown.has(r.company)));
      }).length;
    };
    return { scan, kept, missing };
  }

  it('counts every listed row that is behind no opening on the board', () => {
    const s = store();
    const board = s.scan({ ...others(), ...each((id) => jobright(names(id, 100), 'Dec 17')) });
    expect(board.sources.every((v) => v.state === 'ok')).toBe(true);
    const capped = board.sources.reduce((n, v) => n + (v.capped ?? 0), 0);
    const openings = board.total - board.items.length;
    expect(capped).toBeGreaterThan(0);
    expect(openings).toBeGreaterThan(0);
    expect(s.missing()).toBeGreaterThan(capped + openings);
    expect(leftOut(board, T0)).toBe(s.missing());
  });

  it.each([
    ['its own opening', (id: BizSourceId) => names(`old${id}`, 100)],
    ['an opening that other lists still have', (id: BizSourceId) => names('coawp', 300).slice(50 * JOBRIGHT.indexOf(id)).slice(0, 50)],
  ])('does not count a row that left its Jobright list, with %s', (_, before) => {
    const s = store();
    s.scan(each((id) => jobright(before(id), 'Nov 20')));
    const full = s.scan({ ...others(), ...each((id) => jobright(names(id, 40), 'Dec 17')) });
    expect(full.total).toBeGreaterThan(full.items.length);
    expect(leftOut(full, T0)).toBe(s.missing());
    for (const answers of [{}, { 'jobright-sales': failed }, { headcount: failed }, { 'coawp-business': coawp(names('coawp', 290)) }]) {
      const board = s.scan(answers);
      for (const id of JOBRIGHT) expect(s.kept(id).length).toBeGreaterThan(40);
      expect(leftOut(board, T0)).toBe(s.missing());
    }
  });

  it('counts a Jobright row again when its list has it again', () => {
    const s = store();
    const rows = names('back', 100);
    expect(leftOut(s.scan({ 'jobright-sales': jobright(rows, 'Dec 10') }), T0)).toBe(100 - s.kept('jobright-sales').length);
    const gone = s.scan({ 'jobright-sales': jobright(names('new', 45), 'Dec 17') });
    expect(gone.items.length).toBeGreaterThan(45);
    expect(gone.sources.find((v) => v.id === 'jobright-sales')).toMatchObject({ count: 45 });
    expect(leftOut(gone, T0)).toBe(0);
    const back = s.scan({ 'jobright-sales': jobright(rows, 'Dec 10') });
    expect(leftOut(back, T0)).toBe(s.missing());
    expect(leftOut(back, T0)).toBeGreaterThan(0);
  });

  it.each([
    ['a list cap', { 'jobright-sales': 100 }, [0, 0, 20, 20, 40]],
    ['the board bound', { 'coawp-business': 300, 'coawp-finance': 200, headcount: 170, 'jobright-ba': 50, 'jobright-sales': 50, 'jobright-management': 50 }, [0, 0, 30, 30, 60]],
  ])('counts Jobright rows that %s left out only until they expire', (_, sizes, expired) => {
    const s = store();
    const board = s.scan(Object.fromEntries(Object.entries(sizes).map(([id, n]) => {
      const all = names(id, n);
      if (id === 'headcount') return [id, headcount(all)];
      if (id.startsWith('coawp')) return [id, JSON.stringify(all.map((company, i) => ({ ...base, id: String(i), company })))];
      // A fifth from Dec 8, a fifth from Dec 9, the rest from Dec 10.
      return [id, jobright(all, (i) => `Dec ${8 + Math.min(2, Math.floor((5 * i) / n))}`)];
    })));
    const [first, second] = [8, 9].map((d) => pacificToUtc(2026, 12, d, 12, 0) + JOBRIGHT_KEEP_MS) as [number, number];
    const times = [T0, first - 1, first, second - 1, second];
    const counts = times.map((t) => leftOut(board, t)!);
    expect(counts.map((n) => counts[0]! - n)).toEqual(expired);
    expect(counts).toEqual(times.map((t) => s.missing(t)));
    for (const t of times) expect(leftOut(s.scan({ headcount: failed }, t), t)).toBe(s.missing(t));
  });

  it('accounts for every row at the bound of 2,000 openings, also after an expired row splits one', () => {
    const row = (company: string, id: string, location = 'Austin, TX') => ({ ...base, id, company, locations: [location], apply_url: `https://jobs.example/${id}` });
    const rows = [row('Split', 'a'), row('Split', 'b', 'Remote in USA'), ...Array.from({ length: 1_999 }, (_, i) => row(`Co ${i}`, String(i)))];
    const bridge = '| **[Split](https://co.example)** | **[Supply Chain Intern](https://jobright.ai/jobs/info/split)** | Austin, TX | Remote | Dec 17 |';
    const s = store();
    const board = s.scan({ 'coawp-business': JSON.stringify(rows), 'jobright-sales': jobrightReadme([bridge]) });
    expect([board.items.length, board.total, leftOut(board, T0)]).toEqual([2_000, 2_000, 0]);
    const later = T0 + JOBRIGHT_KEEP_MS;
    expect([liveItems(board.items, later).length, leftOut(board, later)]).toEqual([2_001, 0]);
    const over = s.scan({ 'coawp-business': JSON.stringify([...rows, ...Array.from({ length: 5 }, (_, i) => ({ ...row(`Old ${i}`, `old${i}`), posted: '2026-12-01' }))]) });
    expect([over.items.length, over.total, leftOut(over, T0)]).toEqual([2_000, 2_005, 5]);
  });
});
