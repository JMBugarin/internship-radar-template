/** Settings and hide actions in the `view` keys (SPEC 11.3, 11.4, 13). */
import { randomUUID } from 'node:crypto';
import type { Redis } from '@upstash/redis';
import { CLOCK, checkFormatArray, luaFormatFields, formatGuard, READ_HASHES, hashPairs, hmgetFields, KEY, restBytes, strs, WRITE_CHECKS } from './lua.js';
import { companyMatches, normCompany } from './normalize.js';
import { DEFAULT_WATCHLIST, SETTINGS_DEFAULTS, SETTINGS_LIST_LIMIT, WATCHLIST_ADDITIONS, type Settings } from './types.js';

export const HIDE_LIMIT = 1000;
export const SETTINGS_BYTES = 24_000;

export interface SettingsRecord extends Settings {
  version: number;
}

export interface HideAction {
  actionId: string;
  oid: string;
  createdAt: number;
}

export interface ViewState {
  settings: SettingsRecord;
  hiddenVersion: number;
  actions: HideAction[];
}

/** Normalized company lists in the Hide lookup hash (SPEC 6.8, 11.3). */
export const WATCH_FIELD = 'w';
export const BLOCK_FIELD = 'b';

/** A company list as normalized names joined by `|`; normalized names never contain it. */
export function listMirror(list: readonly string[]): string {
  return [...new Set(list.map(normCompany).filter(Boolean))].join('|');
}

// Versions are mirrored into the status hash, so a status poll is one read (SPEC 13.2). The
// watchlist and blocklist are mirrored into the Hide lookup, so Hide needs no settings read.
// KEYS: view, status, Hide lookup. ARGV: clock, version, settings JSON, watchlist mirror,
// mode ('save' | 'upgrade'), defaults revision, blocklist mirror. Settings saved before the current defaults
// revision accept only the upgrade write, so a form loaded before the upgrade conflicts
// instead of dropping the added names (SPEC 11.4).
const SETTINGS_CAS = `${WRITE_CHECKS}${formatGuard('KEYS[2]')}
if #KEYS ~= 3 or #ARGV ~= 7 then return {0, 0, '', ''} end
local cur = redis.call('HMGET', KEYS[1], 'settingsVersion', 'settingsDefaults')
local v = tonumber(cur[1] or '0')
-- Unsaved revision-two defaults use form version 1. The stored scan fence stays 0 until a write.
local formVersion = math.max(v, 1)
if formVersion ~= tonumber(ARGV[2]) then
  return {0, formVersion, redis.call('HGET', KEYS[1], 'settings') or '', cur[2] or ''}
end
if ARGV[5] ~= 'upgrade' and v > 0 and cur[2] ~= ARGV[6] then
  return {0, v, redis.call('HGET', KEYS[1], 'settings') or '', cur[2] or '', 'legacy'}
end
v = v == 0 and '2' or next_version(KEYS[1], 'settingsVersion')
key_type(KEYS[2], 'hash')
key_type(KEYS[3], 'hash')
redis.call('HSET', KEYS[1], 'settings', ARGV[3], 'settingsVersion', v, 'settingsDefaults', ARGV[6])
redis.call('HSET', KEYS[2], 'settingsVersion', v)
redis.call('HSET', KEYS[3], '${WATCH_FIELD}', ARGV[4], '${BLOCK_FIELD}', ARGV[7])
return {1, v, ARGV[3], ARGV[6]}
`;

// KEYS: view, hides, hiddenAt, status. ARGV: clock, oid, new actionId, publication version,
// expiresAt, policy version, settings version (the watchlist that kept the card, SPEC 6.8).
const HIDE = `${CLOCK}${WRITE_CHECKS}
if #KEYS ~= 4 or #ARGV ~= 7 then return {'stale'} end
local now = clock()
local versions = redis.call('HMGET', KEYS[4], 'pubVersion', 'policyVersion', 'settingsVersion', ${luaFormatFields})
${checkFormatArray('versions', 3)}
local pv = versions[1] or '0'
if (versions[2] or '0') ~= ARGV[6] or (versions[3] or '0') ~= ARGV[7] then return {'stale', pv} end
if pv ~= ARGV[4] or now >= tonumber(ARGV[5]) then return {'stale', pv} end
local all = redis.call('HGETALL', KEYS[2])
for i = 1, #all, 2 do
  if all[i + 1] == ARGV[2] then
    return {'exists', all[i], redis.call('HGET', KEYS[1], 'hiddenVersion') or '0'}
  end
end
if #all >= 2 * ${HIDE_LIMIT} then return {'limit'} end
key_type(KEYS[3], 'hash')
local v = next_version(KEYS[1], 'hiddenVersion')
redis.call('HSET', KEYS[2], ARGV[3], ARGV[2])
redis.call('HSET', KEYS[3], ARGV[3], tostring(now))
redis.call('HSET', KEYS[1], 'hiddenVersion', v)
redis.call('HSET', KEYS[4], 'hiddenVersion', v)
return {'ok', ARGV[3], tostring(v)}
`;

// KEYS: view, hides, hiddenAt, status. ARGV: clock, mode ('action' | 'oid'), value.
// Replies with the removed count, the hidden version, the opening and whether another
// action still hides it (an action can share an opening after a verified merge).
const UNHIDE = `${WRITE_CHECKS}${formatGuard('KEYS[4]')}
if #KEYS ~= 4 or #ARGV ~= 3 then return {0, 0, '', '0'} end
local ids, oid, still = {}, '', '0'
if ARGV[2] == 'action' then
  oid = redis.call('HGET', KEYS[2], ARGV[3]) or ''
  if oid ~= '' then
    ids[1] = ARGV[3]
    local all = redis.call('HGETALL', KEYS[2])
    for i = 1, #all, 2 do
      if all[i] ~= ARGV[3] and all[i + 1] == oid then still = '1' end
    end
  end
elseif ARGV[2] == 'oid' then
  oid = ARGV[3]
  local all = redis.call('HGETALL', KEYS[2])
  for i = 1, #all, 2 do
    if all[i + 1] == ARGV[3] then table.insert(ids, all[i]) end
  end
end
if #ids == 0 then return {0, redis.call('HGET', KEYS[1], 'hiddenVersion') or '0', oid, still} end
local v = next_version(KEYS[1], 'hiddenVersion')
key_type(KEYS[3], 'hash')
key_type(KEYS[4], 'hash')
for i = 1, #ids, 512 do
  local last = math.min(i + 511, #ids)
  redis.call('HDEL', KEYS[2], unpack(ids, i, last))
  redis.call('HDEL', KEYS[3], unpack(ids, i, last))
end
redis.call('HSET', KEYS[1], 'hiddenVersion', v)
redis.call('HSET', KEYS[4], 'hiddenVersion', v)
return {tostring(#ids), v, oid, still}
`;

/**
 * Saved settings without the current defaults revision gain each approved addition that is
 * not already listed or blocked, up to the list limit. The first read or save stores the
 * merged lists with the revision, so a name removed afterwards stays removed (SPEC 11.4).
 */
export function withDefaults(watchlist: readonly string[], blocklist: readonly string[]): string[] {
  const out = [...watchlist];
  for (const name of WATCHLIST_ADDITIONS) {
    if (out.length >= SETTINGS_LIST_LIMIT) break;
    if (out.some((e) => normCompany(e) === normCompany(name))) continue;
    if (blocklist.some((e) => companyMatches(name, e))) continue;
    out.push(name);
  }
  return out;
}

/** Saved settings from before the current defaults revision (SPEC 11.4). */
function isLegacy(version: number, defaults: string | undefined): boolean {
  return version > 0 && defaults !== String(SETTINGS_DEFAULTS);
}

function decodeSettings(raw: string | undefined, version: number, defaults: string | undefined): SettingsRecord {
  let obj: Partial<Settings> | undefined;
  try {
    obj = raw ? (JSON.parse(raw) as Partial<Settings>) : undefined;
  } catch {
    obj = undefined;
  }
  const blocklist = Array.isArray(obj?.blocklist) ? obj.blocklist : [];
  if (!Array.isArray(obj?.watchlist)) return { version, watchlist: [...DEFAULT_WATCHLIST], blocklist };
  return { version, watchlist: isLegacy(version, defaults) ? withDefaults(obj.watchlist, blocklist) : obj.watchlist, blocklist };
}

export function parseView(view: Record<string, string>, hides: Record<string, string>, hiddenAt: Record<string, string>): ViewState {
  return {
    settings: decodeSettings(view.settings, Number(view.settingsVersion ?? 0), view.settingsDefaults),
    hiddenVersion: Number(view.hiddenVersion ?? 0),
    actions: Object.entries(hides)
      .map(([actionId, oid]) => ({ actionId, oid, createdAt: Number(hiddenAt[actionId] ?? 0) }))
      .sort((a, b) => a.createdAt - b.createdAt || (a.actionId < b.actionId ? -1 : 1)),
  };
}

/** `oid` and `hidden` are present when the opening is known: whether any action still hides it. */
export interface UnhideResult {
  removed: number;
  hiddenVersion: number;
  oid?: string;
  hidden?: boolean;
}

export type HideResult = { kind: 'ok' | 'exists'; actionId: string; hiddenVersion: number } | { kind: 'stale' } | { kind: 'limit' };

export class ViewStore {
  constructor(
    private readonly r: Redis,
    private readonly prefix = '',
    private readonly testClock?: () => number,
  ) {}

  /** Prefixed key name. */
  key(name: string): string {
    return this.prefix + name;
  }

  private k(name: string): string {
    return this.prefix + name;
  }

  private clockArg(): string {
    return this.testClock ? String(this.testClock()) : '';
  }

  async readHashes() {
    const keys = [KEY.status, KEY.view, KEY.hides, KEY.hiddenAt].map((key) => this.k(key));
    const [view, hides, at] = await this.r.eval(READ_HASHES, keys, []) as unknown[];
    return { view: hashPairs(view), hides: hashPairs(hides), at: hashPairs(at) };
  }

  async read(): Promise<ViewState> {
    const { view, hides, at } = await this.readHashes();
    return parseView(view, hides, at);
  }

  private async readSettings(): Promise<{ settings: SettingsRecord; raw: string | undefined; legacy: boolean }> {
    const fields = ['settings', 'settingsVersion', 'settingsDefaults'];
    const f = hmgetFields(await this.r.eval(`${formatGuard('KEYS[1]')}return redis.call('HMGET', KEYS[2], unpack(ARGV))`, [this.k(KEY.status), this.k(KEY.view)], fields), fields);
    const version = Number(f.settingsVersion ?? 0);
    return { settings: decodeSettings(f.settings, Math.max(version, 1), f.settingsDefaults), raw: f.settings, legacy: isLegacy(version, f.settingsDefaults) };
  }

  /** Current settings. The first read of legacy settings stores them merged (SPEC 11.4). */
  async getSettings(): Promise<SettingsRecord> {
    const r = await this.readSettings();
    return r.legacy ? (await this.upgrade(r.settings, r.raw)).settings : r.settings;
  }

  /**
   * Store legacy settings with the added names under a new version, so a form loaded
   * before now gets a conflict. Lists too large to merge are stored as they were.
   */
  private async upgrade(merged: SettingsRecord, raw: string | undefined): Promise<{ ok: boolean; settings: SettingsRecord }> {
    const r = await this.write(merged, 'upgrade');
    if (r.error !== 'capacity') return r;
    return this.write(decodeSettings(raw, merged.version, String(SETTINGS_DEFAULTS)), 'upgrade');
  }

  private async write(s: SettingsRecord, mode: 'save' | 'upgrade'): Promise<{ ok: boolean; settings: SettingsRecord; error?: 'capacity'; legacy?: true }> {
    const json = JSON.stringify({ watchlist: s.watchlist, blocklist: s.blocklist });
    if (restBytes(json) > SETTINGS_BYTES) return { ok: false, settings: (await this.readSettings()).settings, error: 'capacity' };
    const [ok, v, raw, defaults, legacy] = strs(
      await this.r.eval(SETTINGS_CAS, [this.k(KEY.view), this.k(KEY.status), this.k(KEY.hideCards)], [this.clockArg(), String(s.version), json, listMirror(s.watchlist), mode, String(SETTINGS_DEFAULTS), listMirror(s.blocklist)]),
    );
    return { ok: ok === '1', settings: decodeSettings(raw || undefined, Number(v), defaults || undefined), ...(legacy ? { legacy: true as const } : {}) };
  }

  /**
   * Compare-and-set on settingsVersion. A save over legacy settings upgrades them first and
   * returns the conflict with the merged lists (SPEC 11.4).
   */
  async casSettings(s: SettingsRecord): Promise<{ ok: boolean; settings: SettingsRecord; error?: 'capacity' }> {
    const r = await this.write(s, 'save');
    if (!r.legacy) return r;
    const current = await this.readSettings();
    if (!current.legacy) return { ok: false, settings: current.settings };
    return { ok: false, settings: (await this.upgrade(current.settings, current.raw)).settings };
  }

  /**
   * Hide a card checked against publication `pubVersion`, its effective expiry, the source
   * policy and the settings version whose watchlist kept it (SPEC 6.8, 11.3).
   */
  async hide(oid: string, pubVersion: number, expiresAt: number, policyVersion = 0, settingsVersion = 0): Promise<HideResult> {
    const res = strs(
      await this.r.eval(HIDE, [this.k(KEY.view), this.k(KEY.hides), this.k(KEY.hiddenAt), this.k(KEY.status)], [this.clockArg(), oid, randomUUID(), String(pubVersion), String(expiresAt), String(policyVersion), String(settingsVersion)]),
    );
    if (res[0] === 'stale' || res[0] === 'limit') return { kind: res[0] };
    return { kind: res[0] === 'exists' ? 'exists' : 'ok', actionId: res[1]!, hiddenVersion: Number(res[2]) };
  }

  async unhideAction(actionId: string): Promise<UnhideResult> {
    return this.unhide('action', actionId);
  }

  async unhideOid(oid: string): Promise<UnhideResult> {
    return this.unhide('oid', oid);
  }

  private async unhide(mode: 'action' | 'oid', value: string): Promise<UnhideResult> {
    const [n, v, oid, still] = strs(await this.r.eval(UNHIDE, [this.k(KEY.view), this.k(KEY.hides), this.k(KEY.hiddenAt), this.k(KEY.status)], [this.clockArg(), mode, value]));
    const out: UnhideResult = { removed: Number(n), hiddenVersion: Number(v) };
    if (oid) {
      out.oid = oid;
      out.hidden = still === '1';
    }
    return out;
  }
}
