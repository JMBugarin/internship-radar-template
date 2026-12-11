/**
 * Shared pieces of the Redis scripts. Scripts use only `redis.call` with string and hash
 * values and core Lua; JSON and compression stay in Node (SPEC 13).
 */

export const STORE_FORMAT = '3';

// Before the first scan a fresh prefix can already have settings or subscriptions.
export const FORMAT_FIELDS = ['storeFormat', 'coverageSince', 'run.id', 'scheduleSince', 'ledgerAt'] as const;
export function requireFormat(st: Record<string, string>): Record<string, string> {
  if (st.storeFormat !== STORE_FORMAT && FORMAT_FIELDS.some((field) => st[field] !== undefined)) throw new Error('store-format');
  return st;
}

export const luaFormatFields = FORMAT_FIELDS.map((field) => `'${field}'`).join(', ');

/** Check the five format fields returned by HMGET, optionally after other fields. */
export function checkFormatArray(array: string, offset = 0): string {
  const fields = FORMAT_FIELDS.map((_, i) => `${array}[${offset + i + 1}]`);
  return `if ${fields[0]} ~= '${STORE_FORMAT}' and (${fields.join(' or ')}) then error('store-format') end
`;
}

export function formatGuard(statusKey: string): string {
  return `local format = redis.call('HMGET', ${statusKey}, ${luaFormatFields})
${checkFormatArray('format')}`;
}

/** Read and validate the full status returned alongside a publication. */
export function readLayoutStatus(key: string): string {
  return `local status = redis.call('HGETALL', ${key})
local fields = {}
for i = 1, #status, 2 do fields[status[i]] = status[i + 1] end
local format = {${FORMAT_FIELDS.map((f) => `fields['${f}']`).join(', ')}}
${checkFormatArray('format')}`;
}

/** KEYS[1] is status. Return all following hashes in the same snapshot. */
export const READ_HASHES = `${formatGuard('KEYS[1]')}
local hashes = {}
for i = 2, #KEYS do hashes[i - 1] = redis.call('HGETALL', KEYS[i]) end
return hashes`;

/** Store time in ms; ARGV[1] carries the local fixture clock and is always empty in Production. */
export const CLOCK = `
local function clock()
  if ARGV[1] ~= nil and ARGV[1] ~= '' then return tonumber(ARGV[1]) end
  local t = redis.call('TIME')
  return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end
`;

/** Write preflight shared by scripts that update more than one key. */
export const WRITE_CHECKS = `
local function natural(v)
  local n = tonumber(v)
  if n and n >= 0 and n == math.floor(n) and n < math.huge then return n end
end
local function key_type(k, expected)
  local actual = redis.call('TYPE', k).ok
  if actual ~= 'none' and actual ~= expected then error('WRONGTYPE ' .. expected .. ' expected') end
end
local function next_version(k, f)
  local v = natural(redis.call('HGET', k, f) or '0')
  if not v or v >= 9007199254740991 then error('invalid version') end
  return string.format('%.0f', v + 1)
end
`;

/** Store key names, relative to a deployment prefix. */
export const KEY = {
  view: 'view',
  hides: 'view:hides',
  hiddenAt: 'view:hidden-at',
  subs: 'push:subs',
  regs: 'push:regs',
  pushMeta: 'push:meta',
  outbox: 'push:outbox',
  outboxMeta: 'push:outbox:meta',
  /** Coordination fields, source status and the status summary. */
  status: 'status',
  req: 'coord:req',
  slot: 'coord:slot',
  run: 'coord:run',
  exec: 'coord:exec',
  runs: 'coord:runs',
  slots: 'coord:slots',
  reqs: 'coord:reqs',
  starts: 'coord:starts',
  manualStarts: 'coord:manual-starts',
  sched: 'coord:sched',
  execs: 'coord:execs',
  pendSlots: 'coord:pending-slots',
  snapSimplify: 'snap:simplify',
  snapVansh: 'snap:vansh',
  identity: 'identity',
  published: 'published',
  hideCards: 'published:hide-cards',
} as const;

/** Pairs from HGETALL with automatic deserialization off: a flat array or an object. */
export function hashPairs(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (let i = 0; i + 1 < raw.length; i += 2) out[String(raw[i])] = String(raw[i + 1]);
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) out[k] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return out;
}

/** A script's flat reply as strings. */
export function strs(x: unknown): string[] {
  return Array.isArray(x) ? x.map((v) => (v === null || v === undefined ? '' : String(v))) : [];
}

/** HMGET reply as a field map: an array in request order, or an object. */
export function hmgetFields(raw: unknown, fields: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    fields.forEach((f, i) => {
      const v = raw[i];
      if (v !== null && v !== undefined) out[f] = String(v);
    });
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) if (v !== null && v !== undefined) out[k] = String(v);
  }
  return out;
}

/** Redis REST JSON can escape non-ASCII UTF-16 units as well as JSON punctuation. */
export function restBytes(value: unknown): number {
  const json = JSON.stringify(value ?? null);
  return Buffer.byteLength(json.replace(/[^\x00-\x7f]/g, '\\u0000'), 'utf8');
}

/** A result in a pipeline, including its wrapper and one delimiter. */
export const resultBytes = (value: unknown): number => restBytes({ result: value }) + 1;

/** Hashes have the same delimiter count as a flat field/value reply when nonempty. */
export const hashBytes = (hash: Record<string, string>): number => resultBytes(hash);
