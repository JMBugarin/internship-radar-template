/** A scan worker rig on the local store: injected clock, feed service and push transport. */
import { expect } from 'vitest';
import { makeDeps, type Deps } from '../../lib/deps.js';
import { decodePublished } from '../../lib/publish.js';
import { runScan } from '../../lib/scan.js';
import { pacificDay, pacificToUtc } from '../../lib/time.js';
import { feedService, PROFILE_B64, type FeedService } from './fixtures.js';
import { localRedis, testPrefix } from './redis.js';

export const at = (day: number, h: number, m: number) => pacificToUtc(2026, 12, day, h, m);

export interface Rig {
  deps: Deps;
  prefix: string;
  clock: { t: number };
  feed: FeedService;
  sent: { endpoint: string; payload: string }[];
  /** Status returned by the fake push service; 201 unless a test changes it. */
  reply: { status: number };
}

export function rig(start: number, opts: { push?: boolean } = {}): Rig {
  const clock = { t: start };
  const feed = feedService();
  const sent: Rig['sent'] = [];
  const reply = { status: 201 };
  const prefix = testPrefix();
  const deps = makeDeps(localRedis(), { profileB64: PROFILE_B64, manualDailyCap: 8, testMode: true }, { prefix, clock: () => clock.t });
  deps.fetchImpl = feed.fetch;
  if (opts.push !== false) {
    deps.sendPush = async (sub, payload) => {
      sent.push({ endpoint: sub.endpoint, payload });
      return { status: reply.status };
    };
  }
  return { deps, prefix, clock, feed, sent, reply };
}

/** Advance past the cooldown, queue a refresh and run it. */
export async function manual(r: Rig) {
  r.clock.t += 5 * 60_000;
  const q = await r.deps.scan.enqueueRefresh(pacificDay(r.clock.t), 8);
  expect(q.kind).toBe('ok');
  return runScan(r.deps, { kind: 'manual' }, { sleep: async () => {} });
}

export async function published(r: Rig) {
  const p = await r.deps.scan.readPublished();
  return { cards: decodePublished(p.published).cards, status: p.status };
}

export const device = (name: string) => ({ endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } });
