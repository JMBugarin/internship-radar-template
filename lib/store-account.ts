/** Account-side storage: sessions and login throttling (SPEC 12, 13). */
import type { Redis } from '@upstash/redis';
import { WRITE_CHECKS } from './lua.js';
import type { SettingsRecord } from './store-view.js';
import { SETTINGS_LIST_LIMIT } from './types.js';

export const LOGIN_IP_LIMIT = 5;
export const LOGIN_IP_WINDOW_MS = 15 * 60_000;
export const LOGIN_ALL_LIMIT = 30;
export const LOGIN_ALL_WINDOW_MS = 60 * 60_000;

const LOGIN_COUNT = `${WRITE_CHECKS}
if #KEYS ~= 2 or #ARGV ~= 4 or not natural(ARGV[1]) or natural(ARGV[1]) == 0 or not natural(ARGV[2]) or natural(ARGV[2]) == 0
  or not natural(ARGV[3]) or not natural(ARGV[4]) then return 0 end
local ipNext = natural(redis.call('GET', KEYS[1]) or '0')
local allNext = natural(redis.call('GET', KEYS[2]) or '0')
if not ipNext or not allNext or ipNext >= 9007199254740991 or allNext >= 9007199254740991 then return 0 end
local ip, all = ipNext + 1, allNext + 1
if ip == 1 then redis.call('SET', KEYS[1], ip, 'PX', ARGV[1])
else redis.call('SET', KEYS[1], ip, 'KEEPTTL') end
if all == 1 then redis.call('SET', KEYS[2], all, 'PX', ARGV[2])
else redis.call('SET', KEYS[2], all, 'KEEPTTL') end
if ip > tonumber(ARGV[3]) or all > tonumber(ARGV[4]) then return 0 end
return 1
`;

// KEYS = the two counters above. A window that already ended stays empty.
const LOGIN_UNCOUNT = `${WRITE_CHECKS}
for _, key in ipairs(KEYS) do
  local n = natural(redis.call('GET', key) or '0')
  if n and n > 0 then redis.call('SET', key, n - 1, 'KEEPTTL') end
end
return 1
`;

// KEYS[1] = sessions hash. ARGV: session key prefix, id, nowSec, ttlSec, max.
const SESSION_CREATE = `${WRITE_CHECKS}
if #KEYS ~= 1 or #ARGV ~= 5 then return 0 end
local prefix, id, now, ttl, max = ARGV[1], ARGV[2], tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5])
if not natural(now) or not natural(ttl) or ttl < 1 or not natural(max) or max < 1 then return 0 end
local all = redis.call('HGETALL', KEYS[1])
local live, drop = {}, {}
for i = 1, #all, 2 do
  local exp = natural(all[i + 1])
  if not exp then return 0 end
  if exp <= now then
    table.insert(drop, all[i])
  else
    table.insert(live, {all[i], exp})
  end
end
table.sort(live, function(a, b) return a[2] < b[2] end)
local excess = #live - (max - 1)
for i = 1, excess do
  table.insert(drop, live[i][1])
end
for _, old in ipairs(drop) do
  redis.call('HDEL', KEYS[1], old)
  redis.call('DEL', prefix .. old)
end
redis.call('SET', prefix .. id, now, 'EX', ttl)
redis.call('HSET', KEYS[1], id, now + ttl)
return 1
`;

// KEYS[i] = a sessions hash, ARGV[i] = its session key prefix. All kinds go in one script.
const SESSION_DELETE_ALL = `
if #KEYS < 1 or #KEYS ~= #ARGV then return 0 end
local indexes = {}
for i = 1, #KEYS do indexes[i] = redis.call('HKEYS', KEYS[i]) end
local n = 0
for i, ids in ipairs(indexes) do
  for _, id in ipairs(ids) do redis.call('DEL', ARGV[i] .. id) end
  redis.call('DEL', KEYS[i])
  n = n + #ids
end
return n
`;

function cleanList(xs: unknown): string[] | undefined {
  if (!Array.isArray(xs) || xs.length > SETTINGS_LIST_LIMIT) return undefined;
  const out: string[] = [];
  for (const x of xs) {
    if (typeof x !== 'string') return undefined;
    const t = x.trim().replace(/\s+/g, ' ');
    if (t.length > 80) return undefined;
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}

/** Validate a settings write body. */
export function parseSettingsBody(b: Record<string, unknown>): SettingsRecord | undefined {
  const watchlist = cleanList(b.watchlist);
  const blocklist = cleanList(b.blocklist);
  if (!watchlist || !blocklist || typeof b.version !== 'number' || !Number.isInteger(b.version) || b.version < 0) return undefined;
  return { version: b.version, watchlist, blocklist };
}

/** Owner sessions reach every route. Guest sessions reach only the business board. */
export type SessionKind = 'owner' | 'guest';
const SESSION_KEYS: Record<SessionKind, { one: string; all: string }> = {
  owner: { one: 'session:', all: 'sessions' },
  guest: { one: 'guest-session:', all: 'guest-sessions' },
};

export class AccountStore {
  constructor(
    private readonly r: Redis,
    private readonly prefix = '',
  ) {}

  private k(name: string): string {
    return this.prefix + name;
  }

  /** Count a login attempt before hashing. False means throttled. */
  async countLogin(ip: string): Promise<boolean> {
    const ok = await this.r.eval<[string, string, string, string], number>(
      LOGIN_COUNT,
      [this.k(`login:ip:${ip}`), this.k('login:all')],
      [String(LOGIN_IP_WINDOW_MS), String(LOGIN_ALL_WINDOW_MS), String(LOGIN_IP_LIMIT), String(LOGIN_ALL_LIMIT)],
    );
    return ok === 1;
  }

  /** Permit a burst of interactive work, then refill one read per interval. */
  async reserveRead(kind: 'listings' | 'hide' | 'business', now: number, burst: number, perDay: number): Promise<number> {
    const interval = Math.ceil(86_400_000 / perDay);
    return this.r.eval(`
local now, interval, burst = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local due = math.max(now, tonumber(redis.call('GET', KEYS[1]) or '0'))
local next = due - (burst - 1) * interval
if now < next then return next end
redis.call('SET', KEYS[1], due + interval, 'PX', burst * interval)
return 0
`, [this.k(`allow:${kind}`)], [now, interval, burst]);
  }

  /** Key of the daily read allowance counter. */
  allowKey(kind: 'status', day: string): string {
    return this.k(`allow:${kind}:${day}`);
  }

  /** Count an authenticated read before fetching any data (SPEC 13.2). */
  async countRead(kind: 'status', day: string, limit: number, units: number): Promise<boolean> {
    const key = this.allowKey(kind, day);
    const n = await this.r.incrby(key, units);
    if (n === units) await this.r.pexpire(key, 48 * 3_600_000);
    return n <= limit;
  }

  async clearLoginIp(ip: string): Promise<void> {
    await this.r.del(this.k(`login:ip:${ip}`));
  }

  /** Take back one counted attempt. The others stay, so wrong passphrases still reach the limits. */
  async uncountLogin(ip: string): Promise<void> {
    await this.r.eval(LOGIN_UNCOUNT, [this.k(`login:ip:${ip}`), this.k('login:all')], []);
  }

  async createSession(id: string, nowMs: number, ttlS: number, max: number, kind: SessionKind = 'owner'): Promise<void> {
    const k = SESSION_KEYS[kind];
    await this.r.eval(SESSION_CREATE, [this.k(k.all)], [this.k(k.one), id, String(Math.floor(nowMs / 1000)), String(ttlS), String(max)]);
  }

  async hasSession(id: string, kind: SessionKind = 'owner'): Promise<boolean> {
    return (await this.r.exists(this.k(SESSION_KEYS[kind].one + id))) === 1;
  }

  async deleteSession(id: string, kind: SessionKind = 'owner'): Promise<void> {
    const k = SESSION_KEYS[kind];
    const p = this.r.pipeline();
    p.del(this.k(k.one + id));
    p.hdel(this.k(k.all), id);
    await p.exec();
  }

  async deleteAllSessions(kinds: readonly SessionKind[] = ['owner']): Promise<number> {
    return this.r.eval<string[], number>(
      SESSION_DELETE_ALL,
      kinds.map((k) => this.k(SESSION_KEYS[k].all)),
      kinds.map((k) => this.k(SESSION_KEYS[k].one)),
    );
  }

  async sessionCount(kind: SessionKind = 'owner'): Promise<number> {
    return this.r.hlen(this.k(SESSION_KEYS[kind].all));
  }
}
