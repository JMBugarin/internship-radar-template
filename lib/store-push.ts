/** Push subscriptions and the alert outbox (SPEC 10, 13). */
import { randomUUID } from 'node:crypto';
import type { Redis } from '@upstash/redis';
import { CLOCK, checkFormatArray, luaFormatFields, formatGuard, READ_HASHES, hashPairs, KEY, restBytes, strs, WRITE_CHECKS } from './lua.js';
import { DAILY_DELIVERY_ATTEMPTS } from './scan-scripts.js';
import type { PushSub } from './push.js';
import type { SourceName } from './types.js';

export const MAX_SUBSCRIPTIONS = 20;
export const SUBSCRIPTION_BYTES = 2048;

export interface StoredSub extends PushSub {
  registrationId: string;
  createdAt: number;
}

export interface Delivery {
  id: string;
  alertId: string;
  oid: string;
  endpointHash: string;
  registrationId: string;
  sendBy: number;
  reservedAt: number;
  /** Sources behind the card when the alert was reserved; a withdrawn source cancels it. */
  sources?: SourceName[];
  /** Notification text; dropped once the delivery is finished. */
  payload?: { title: string; body: string; tag: string };
}

export type DeliveryState = 'pending' | 'attempted' | 'cancelled' | 'expired';

export interface OutboxEntry {
  state: DeliveryState;
  meta: Delivery;
  /** The exact stored meta string, for compare-and-set. */
  raw: string;
}

export interface PushState {
  subsVersion: number;
  outboxVersion: number;
  subs: Record<string, StoredSub>;
  outbox: Record<string, OutboxEntry>;
}

// KEYS: subs, regs, meta. ARGV: clock, endpointHash, registrationId, sub JSON, cap.
const SUBSCRIBE = `${WRITE_CHECKS}${formatGuard('KEYS[4]')}
if #KEYS ~= 4 or #ARGV ~= 5 then return {'limit'} end
if redis.call('HEXISTS', KEYS[2], ARGV[2]) == 0 and redis.call('HLEN', KEYS[2]) >= tonumber(ARGV[5]) then
  return {'limit'}
end
local v = next_version(KEYS[3], 'subsVersion')
key_type(KEYS[1], 'hash')
redis.call('HSET', KEYS[1], ARGV[2], ARGV[4])
redis.call('HSET', KEYS[2], ARGV[2], ARGV[3])
redis.call('HSET', KEYS[3], 'subsVersion', v)
return {'ok', ARGV[3]}
`;

// KEYS: subs, regs, meta. ARGV: clock, endpointHash, registrationId ('' = any).
const UNSUBSCRIBE = `${WRITE_CHECKS}${formatGuard('KEYS[4]')}
if #KEYS ~= 4 or #ARGV ~= 3 then return 0 end
local reg = redis.call('HGET', KEYS[2], ARGV[2])
if not reg then return 0 end
if ARGV[3] ~= '' and reg ~= ARGV[3] then return 0 end
local v = next_version(KEYS[3], 'subsVersion')
key_type(KEYS[1], 'hash')
redis.call('HDEL', KEYS[1], ARGV[2])
redis.call('HDEL', KEYS[2], ARGV[2])
redis.call('HSET', KEYS[3], 'subsVersion', v)
return 1
`;

// KEYS: outbox, outboxMeta, regs, meta, status, view.
// ARGV: clock, id, meta, endpointHash, registrationId, effective deadline, pubVersion, hiddenVersion,
//       settingsVersion, policyVersion, slim meta, action ('claim' | 'cancel').
const CLAIM = `${CLOCK}${WRITE_CHECKS}
if #KEYS ~= 6 or #ARGV ~= 12 or not natural(ARGV[6]) then return {'changed'} end
local now = clock()
local budget = redis.call('HMGET', KEYS[5], 'deliveryDay', 'deliveryCount', ${luaFormatFields})
${checkFormatArray('budget', 2)}
local day = tostring(math.floor(now / 86400000))
local used = budget[1] == day and (natural(budget[2]) or 0) or 0
if used >= ${DAILY_DELIVERY_ATTEMPTS} then return {'limit'} end
local function skip(reply)
  redis.call('HSET', KEYS[5], 'deliveryDay', day, 'deliveryCount', used + 1)
  return reply
end
local state = redis.call('HGET', KEYS[1], ARGV[2])
if state ~= 'pending' then return skip({'not-pending', state or ''}) end
if redis.call('HGET', KEYS[2], ARGV[2]) ~= ARGV[3] then return skip({'changed'}) end
if (redis.call('HGET', KEYS[5], 'pubVersion') or '0') ~= ARGV[7]
  or (redis.call('HGET', KEYS[6], 'hiddenVersion') or '0') ~= ARGV[8]
  or (redis.call('HGET', KEYS[6], 'settingsVersion') or '0') ~= ARGV[9]
  or (redis.call('HGET', KEYS[5], 'policyVersion') or '0') ~= ARGV[10] then
  return skip({'stale'})
end
local outcome
if ARGV[12] == 'cancel' then
  outcome = 'cancelled'
elseif now >= tonumber(ARGV[6]) then
  outcome = 'expired'
elseif redis.call('HGET', KEYS[3], ARGV[4]) ~= ARGV[5] then
  outcome = 'cancelled'
else
  outcome = 'attempted'
end
local v = next_version(KEYS[4], 'outboxVersion')
local count = natural(redis.call('HGET', KEYS[5], 'outboxPending') or '0')
if not count then error('invalid pending count') end
redis.call('HSET', KEYS[1], ARGV[2], outcome)
redis.call('HSET', KEYS[2], ARGV[2], ARGV[11])
redis.call('HSET', KEYS[4], 'outboxVersion', v)
-- The status count lets a status poll see that deliveries are waiting (SPEC 10.3).
redis.call('HSET', KEYS[5], 'outboxPending', math.max(0, count - 1), 'deliveryDay', day, 'deliveryCount', used + 1)
if outcome == 'attempted' then return {'claimed'} end
return {outcome}
`;

export type ClaimResult = 'claimed' | 'cancelled' | 'expired' | 'stale' | 'changed' | 'not-pending' | 'limit';

export interface ClaimVersions {
  pubVersion: number;
  hiddenVersion: number;
  settingsVersion: number;
  policyVersion: number;
}

export function slimDelivery(d: Delivery): string {
  const { payload: _p, ...rest } = d;
  return JSON.stringify(rest);
}

export function parsePush({ meta, subs: rawSubs, regs, states, deliveries }: Awaited<ReturnType<PushStore['readHashes']>>): PushState {
  const subs: Record<string, StoredSub> = {};
  for (const [h, json] of Object.entries(rawSubs)) {
    try {
      const sub = JSON.parse(json) as StoredSub;
      if (regs[h] === sub.registrationId) subs[h] = sub;
    } catch {
      /* skip a damaged entry */
    }
  }
  const outbox: Record<string, OutboxEntry> = {};
  for (const [id, raw] of Object.entries(deliveries)) {
    const state = states[id] as DeliveryState | undefined;
    if (!state) continue;
    try {
      outbox[id] = { state, meta: JSON.parse(raw) as Delivery, raw };
    } catch {
      /* skip */
    }
  }
  return { subsVersion: Number(meta.subsVersion ?? 0), outboxVersion: Number(meta.outboxVersion ?? 0), subs, outbox };
}

export class PushStore {
  constructor(
    private readonly r: Redis,
    private readonly prefix = '',
    private readonly testClock?: () => number,
  ) {}

  private k(name: string): string {
    return this.prefix + name;
  }

  private clockArg(): string {
    return this.testClock ? String(this.testClock()) : '';
  }

  async readHashes() {
    const keys = [KEY.status, KEY.pushMeta, KEY.subs, KEY.regs, KEY.outbox, KEY.outboxMeta].map((key) => this.k(key));
    const [metaRaw, subsRaw, regsRaw, outRaw, outMetaRaw] = await this.r.eval(READ_HASHES, keys, []) as unknown[];
    return { meta: hashPairs(metaRaw), subs: hashPairs(subsRaw), regs: hashPairs(regsRaw), states: hashPairs(outRaw), deliveries: hashPairs(outMetaRaw) };
  }

  async read(): Promise<PushState> {
    return parsePush(await this.readHashes());
  }

  /** Store or replace a device subscription with a fresh registration ID. */
  async subscribe(endpointHash: string, sub: PushSub, now: number): Promise<{ ok: true; registrationId: string } | { ok: false }> {
    const registrationId = randomUUID();
    const stored: StoredSub = { ...sub, registrationId, createdAt: now };
    const json = JSON.stringify(stored);
    if (restBytes(json) > SUBSCRIPTION_BYTES) return { ok: false };
    const res = strs(
      await this.r.eval(SUBSCRIBE, [this.k(KEY.subs), this.k(KEY.regs), this.k(KEY.pushMeta), this.k(KEY.status)], [this.clockArg(), endpointHash, registrationId, json, String(MAX_SUBSCRIPTIONS)]),
    );
    return res[0] === 'ok' ? { ok: true, registrationId } : { ok: false };
  }

  /** Remove a subscription; with a registration ID, only if it is unchanged. */
  async unsubscribe(endpointHash: string, registrationId = ''): Promise<boolean> {
    const n = await this.r.eval(UNSUBSCRIBE, [this.k(KEY.subs), this.k(KEY.regs), this.k(KEY.pushMeta), this.k(KEY.status)], [this.clockArg(), endpointHash, registrationId]);
    return Number(n) === 1;
  }

  /** Claim (or cancel) a pending delivery under the version checks of SPEC 10.3. */
  async settle(entry: OutboxEntry, v: ClaimVersions, action: 'claim' | 'cancel', deadline = entry.meta.sendBy): Promise<ClaimResult> {
    const d = entry.meta;
    const res = strs(
      await this.r.eval(
        CLAIM,
        [this.k(KEY.outbox), this.k(KEY.outboxMeta), this.k(KEY.regs), this.k(KEY.pushMeta), this.k(KEY.status), this.k(KEY.view)],
        [
          this.clockArg(),
          d.id,
          entry.raw,
          d.endpointHash,
          d.registrationId,
          String(deadline),
          String(v.pubVersion),
          String(v.hiddenVersion),
          String(v.settingsVersion),
          String(v.policyVersion),
          slimDelivery(d),
          action,
        ],
      ),
    );
    return res[0] as ClaimResult;
  }
}
