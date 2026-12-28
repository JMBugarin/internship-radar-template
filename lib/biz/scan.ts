import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Redis } from '@upstash/redis';
import { unpack } from '../codec.js';
import { fetchFeed, type FeedOptions } from '../feed.js';
import { hashPairs, WRITE_CHECKS } from '../lua.js';
import { pacificParts } from '../time.js';
import { JOBRIGHT_KEEP_MS } from './board.js';
import { META_BYTES, BIZ_BOARD_CAP, BIZ_ROWS_CAP, ROWS_REVISION, type BizMeta, type BuildInput, type Metadata, type Publication } from './prepare.js';
import { BIZ_SOURCES, type BizBoard, type BizSource } from './types.js';
export { BIZ_BOARD_CAP, BIZ_ROWS_CAP, fitRows } from './prepare.js';

/** Pacific hours whose :00 slot also scans the business lists: 7 a day. */
export const BIZ_HOURS: readonly number[] = [8, 10, 12, 14, 16, 18, 20];
/** Least remaining invocation time to start, and the most one business scan may use. */
export const BIZ_MIN_MS = 15_000;
export const BIZ_MAX_MS = 45_000;
/** Time kept back for the store write and the function's return. */
export const BIZ_RESERVE_MS = 6_000;
export const BIZ_FETCH_MS = 12_000;
export const BIZ_MAX_BYTES: Record<BizSource['format'], number> = { coawp: 3_000_000, headcount: 1_000_000, jobright: 512_000 };

export function isBizSlot(scheduledAt: number): boolean {
  const p = pacificParts(scheduledAt);
  return p.minute === 0 && BIZ_HOURS.includes(p.hour);
}

const TIME_CHECK = `
local t = redis.call('TIME')
if t[1] * 1000 + math.floor(t[2] / 1000) >= tonumber(ARGV[2]) then return -1 end
`;

const BEGIN = `
local gen = tonumber(ARGV[1])
local done = redis.call('HGET', KEYS[1], '_gen') or '0'
local tried = redis.call('HGET', KEYS[1], '_try') or '0'
if not gen or gen <= tonumber(done) or gen <= tonumber(tried) then return 0 end
${TIME_CHECK}
redis.call('HSET', KEYS[1], '_try', ARGV[1])
return {done, redis.call('EXISTS', KEYS[2]), redis.call('HGETALL', KEYS[1])}
`;

// ARGV: generation, deadline, baseline, metadata count, metadata pairs, row pairs, board.
const PUBLISH = `${WRITE_CHECKS}
if #KEYS ~= 3 or #ARGV < 5 or not natural(ARGV[1]) or not natural(ARGV[2]) or not natural(ARGV[3]) then return 0 end
local n = natural(ARGV[4])
local r = (#ARGV - 5) / 2
if not n or n > 9 or r < n or r > n + 9 or r ~= math.floor(r) then return 0 end
if redis.call('HGET', KEYS[1], '_try') ~= ARGV[1] or
  (redis.call('HGET', KEYS[1], '_gen') or '0') ~= ARGV[3] or tonumber(ARGV[1]) <= tonumber(ARGV[3]) then return 0 end
key_type(KEYS[2], 'hash')
key_type(KEYS[3], 'string')
local meta = {'_gen', ARGV[1]}
local rows = {}
for i = 1, r do
  local out = i <= n and meta or rows
  local field, value = ARGV[3 + 2*i], ARGV[4 + 2*i]
  if not string.match(field, '^[a-z%-]+$') or value == '' then return 0 end
  table.insert(out, field)
  table.insert(out, value)
end
if ARGV[#ARGV] == '' then return 0 end
${TIME_CHECK}
if #rows > 0 then redis.call('HSET', KEYS[2], unpack(rows)) end
redis.call('HSET', KEYS[1], unpack(meta))
redis.call('SET', KEYS[3], ARGV[#ARGV])
return 1
`;

class BizDeadline extends Error {}

export class BizStore {
  constructor(
    private readonly r: Redis,
    private readonly prefix = '',
  ) {}

  key(name: 'meta' | 'rows' | 'board'): string {
    return `${this.prefix}biz:${name}`;
  }

  async begin(gen: number, end: number) {
    const res = await this.r.eval(BEGIN, [this.key('meta'), this.key('board')], [String(gen), String(end)]);
    if (res === -1) throw new BizDeadline();
    if (!Array.isArray(res)) return;
    const raw = hashPairs(res[2]);
    const meta: Metadata = {};
    for (const { id } of BIZ_SOURCES) {
      if (raw[id]) meta[id] = JSON.parse(raw[id]) as BizMeta;
    }
    return { baseline: String(res[0]), hasBoard: Number(res[1]) === 1, meta };
  }

  async rows() {
    return hashPairs(await this.r.hgetall(this.key('rows')));
  }

  async publish(gen: number, end: number, baseline: string, { meta, rows, board }: Publication): Promise<boolean> {
    const keys = [this.key('meta'), this.key('rows'), this.key('board')];
    const args = [String(gen), String(end), baseline, String(Object.keys(meta).length), ...Object.entries(meta).flat(), ...Object.entries(rows).flat(), board];
    const valid = Object.keys(meta).concat(Object.keys(rows)).every((key) => BIZ_SOURCES.some(({ id }) => key === id))
      && BIZ_SOURCES.every(({ id }) => (!meta[id] || Buffer.byteLength(JSON.stringify(meta[id])) <= META_BYTES)
        && (!rows[id] || rows[id].length <= BIZ_ROWS_CAP[id]));
    if (!valid || board.length > BIZ_BOARD_CAP || Buffer.byteLength(JSON.stringify(['eval', PUBLISH, 3, ...keys, ...args])) > 414_900) {
      throw new Error('business publication too large');
    }
    const result = await this.r.eval(PUBLISH, keys, args);
    if (result === -1) throw new BizDeadline();
    return result === 1;
  }

  async board(): Promise<BizBoard | undefined> {
    const v = await this.r.get<string>(this.key('board'));
    if (typeof v !== 'string') return undefined;
    try {
      return unpack<BizBoard>(v);
    } catch {
      return undefined;
    }
  }
}

function before<T>(p: Promise<T>, at: number): Promise<T> {
  const ms = at - Date.now();
  if (ms <= 0) {
    void p.catch(() => {});
    return Promise.reject(new BizDeadline());
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BizDeadline()), ms);
    }),
  ]);
}

export interface BizScanDeps {
  biz: BizStore;
  bizForScan?: (signal: AbortSignal) => BizStore;
  now: () => number;
  fetchImpl?: typeof fetch;
  bizFeedUrls?: Partial<Record<BizSource['id'], string>>;
}

export type BizScanResult = 'done' | 'unchanged' | 'not-slot' | 'skipped' | 'no-time' | 'superseded' | 'deadline';

/**
 * `gen` is the slot's scheduled time. `deadline` is the wall-clock instant by which the
 * invocation must have finished its store work.
 */
export async function runBizScan(deps: BizScanDeps, gen: number, deadline: number, opts: { anySlot?: boolean; keepMs?: number } = {}): Promise<BizScanResult> {
  if (!Number.isSafeInteger(deadline)) return 'no-time';
  if (!opts.anySlot && !isBizSlot(gen)) return 'not-slot';
  const start = Date.now();
  if (deadline - start < BIZ_MIN_MS) return 'no-time';
  const end = Math.min(deadline - BIZ_RESERVE_MS, start + BIZ_MAX_MS);
  const signal = AbortSignal.timeout(Math.max(1, end - start));
  try {
    const biz = deps.bizForScan?.(signal) ?? deps.biz;
    const begun = await before(biz.begin(gen, end), end);
    if (!begun) return 'skipped';
    const now = deps.now();
    const results: BuildInput['results'] = {};
    await before(Promise.all(BIZ_SOURCES.map(async (src) => {
      const old = begun.meta[src.id];
      if (old?.backoffUntil !== undefined && old.backoffUntil > now) return;
      const options: FeedOptions = {
        now, signal, timeoutMs: Math.min(BIZ_FETCH_MS, Math.max(1, end - Date.now())), maxBytes: BIZ_MAX_BYTES[src.format],
      };
      if (old?.state === 'ok' && old.etag && old.rev === ROWS_REVISION) options.etag = old.etag;
      if (deps.fetchImpl) options.fetchImpl = deps.fetchImpl;
      results[src.id] = await fetchFeed(deps.bizFeedUrls?.[src.id] ?? src.url, options);
    })), end);
    if (Date.now() >= end) return 'deadline';
    if (begun.hasBoard && Object.values(results).every((r) => r.kind === 'not-modified')) return 'unchanged';
    const stored = await before(biz.rows(), end);
    const input: BuildInput = { gen, now, results, stored, keepMs: opts.keepMs ?? JOBRIGHT_KEEP_MS, prevMeta: begun.meta, hasBoard: begun.hasBoard };
    if (Date.now() >= end) return 'deadline';
    const worker = new Worker(resolve('lib/biz/worker.mjs'), { workerData: input, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    let publication: Publication | undefined;
    try {
      publication = await before(new Promise<Publication | undefined>((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', (code) => reject(new Error('business worker exited ' + code)));
      }), end);
    } finally {
      void worker.terminate();
    }
    if (signal.aborted || Date.now() >= end) return 'deadline';
    if (!publication) return 'unchanged';
    return (await before(biz.publish(gen, end, begun.baseline, publication), end)) ? 'done' : 'superseded';
  } catch (e) {
    if (e instanceof BizDeadline || signal.aborted || Date.now() >= end) return 'deadline';
    throw e;
  }
}
