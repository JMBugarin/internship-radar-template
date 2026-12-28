/** Runtime dependencies for route handlers, built from the environment or injected by tests. */
import { Redis } from '@upstash/redis';
import { AccountStore } from './store-account.js';
import { BizStore } from './biz/scan.js';
import type { BizSourceId } from './biz/types.js';
import { PushStore } from './store-push.js';
import { ScanStore } from './store-scan.js';
import { ViewStore } from './store-view.js';

export interface Env {
  passHash?: string;
  /** Guest passphrase hash: guests read only the business board. */
  guestPassHash?: string;
  vapidPublic?: string;
  vapidPrivate?: string;
  vapidSubject?: string;
  profileB64?: string;
  manualDailyCap: number;
  testMode: boolean;
}

export interface Deps {
  redis: Redis;
  account: AccountStore;
  view: ViewStore;
  push: PushStore;
  scan: ScanStore;
  biz: BizStore;
  bizForScan?: (signal: AbortSignal) => BizStore;
  now: () => number;
  env: Env;
  /** Feed transport; tests and the local fixture runner inject a local feed service. */
  fetchImpl?: typeof fetch;
  /** Push transport; the local fixture runner injects a fake. */
  sendPush?: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<{ status: number }>;
  /** Feed URLs; only the local fixture runner overrides them. */
  feedUrls?: Partial<Record<'simplify' | 'vansh', string>>;
  /** Business feed URLs; only tests and the local fixture runner override them. */
  bizFeedUrls?: Partial<Record<BizSourceId, string>>;
  /** Commit size target in bytes; only tests lower it to exercise capacity recovery. */
  proposalBytes?: number;
  /** Publication and next-scan read limits in bytes; only tests lower them (SPEC 13.1). */
  publishedBytes?: number;
  readBytes?: number;
  /** Background work after the response (Vercel waitUntil). */
  waitUntil?: (p: Promise<unknown>) => void;
}

export class ConfigError extends Error {}

/** Store credentials: the Upstash integration's variable names, or the legacy KV names. */
export function redisFromEnv(env: NodeJS.ProcessEnv = process.env, signal?: AbortSignal): Redis {
  const url = env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN;
  if (!url || !token) throw new ConfigError('store not configured');
  return new Redis({ url, token, automaticDeserialization: false, retry: false, signal });
}

/**
 * Stores sharing one prefix. `clock` is the local fixture clock passed to the scripts; it is
 * never set outside test mode, so Production always uses Redis time.
 */
export function makeDeps(redis: Redis, env: Env, opts: { prefix?: string; clock?: () => number } = {}): Deps {
  const prefix = opts.prefix ?? '';
  const clock = env.testMode ? opts.clock : undefined;
  return {
    redis,
    account: new AccountStore(redis, prefix),
    view: new ViewStore(redis, prefix, clock),
    push: new PushStore(redis, prefix, clock),
    scan: new ScanStore(redis, prefix, clock),
    biz: new BizStore(redis, prefix),
    now: clock ?? (() => Date.now()),
    env,
  };
}

export function envFrom(env: NodeJS.ProcessEnv = process.env): Env {
  const cap = Number(env.RADAR_MANUAL_DAILY_CAP ?? '8');
  return {
    passHash: env.RADAR_PASS_HASH,
    guestPassHash: env.RADAR_GUEST_PASS_HASH,
    vapidPublic: env.VAPID_PUBLIC_KEY,
    vapidPrivate: env.VAPID_PRIVATE_KEY,
    vapidSubject: env.VAPID_SUBJECT,
    profileB64: env.RADAR_PROFILE,
    manualDailyCap: Number.isInteger(cap) && cap >= 0 && cap <= 48 ? cap : 8,
    // Fail closed on deployed environments (SPEC 12).
    testMode: env.RADAR_TEST_MODE === '1' && !env.VERCEL_ENV,
  };
}

let cached: Deps | undefined;
export function depsFromEnv(env: NodeJS.ProcessEnv = process.env): Deps {
  if (cached) return cached;
  cached = makeDeps(redisFromEnv(env), envFrom(env));
  cached.bizForScan = (signal) => new BizStore(redisFromEnv(env, signal));
  return cached;
}
