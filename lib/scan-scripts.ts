/**
 * Scan coordination scripts (SPEC 8, 13.2). The `status` hash holds the coordination fields
 * and a summary of the latest request, run and slot, so a status read is one HGETALL.
 *
 * Every script reads through a cache and buffers its writes. All checks run first and
 * `flush()` applies the writes at the end, so a rejected proposal or a wrong record type
 * leaves no partial write (SPEC 8.4). Each affected hash or index is read or type-checked.
 */
import { CLOCK, FORMAT_FIELDS, formatGuard, luaFormatFields, STORE_FORMAT, WRITE_CHECKS } from './lua.js';
import { LEDGER_MS, SPACING_MS } from './time.js';

export const LEASE_LIFETIME_MS = 240_000;
export const LEASE_DEADLINE_MS = 200_000;
export const COOLDOWN_MS = 5 * 60_000;
export const REQUEST_TTL_MS = 10 * 60_000;
export const MAX_MANUAL_ATTEMPTS = 3;
export const BUDGET_STARTS = 1400;
export const BUDGET_WINDOW_MS = 31 * 24 * 3_600_000;
/**
 * Scans claim at most one start per nominal slot: 29 a Pacific day, and a 31-day window
 * intersects slot hours on at most 32 Pacific dates. Manual starts, including recovery attempts, may use
 * only the rest, so worker loss on refreshes never holds back a scheduled slot.
 */
export const SCHEDULED_START_RESERVE = 32 * 29;
export const MANUAL_STARTS = BUDGET_STARTS - SCHEDULED_START_RESERVE;
export const MAX_WAIT_MS = 60_000;
/** A granted wait ends this long before the admission phase does, leaving room for the second call. */
export const ADMIT_CALL_RESERVE_MS = 10_000;
/**
 * The store layout these scripts read. An unmarked store is adopted only when it is empty
 * or already has the coverage summary that this layout introduced; any other store is
 * refused with `store-format` and must be reset by the operator.
 */
export { STORE_FORMAT };
export const MAX_SLOT_WAITS = 2;
export const KICK_QUIET_MS = 20_000;
export const KICK_RESERVE_MS = 60_000;
export const DISPATCH_KICK_MS = 60_000;
export const DISPATCH_DAILY_LIMIT = 24;
export const DAILY_DELIVERY_ATTEMPTS = 64;
export const SCHEDULE_ADMISSIONS_PER_DAY = 29 * (2 + MAX_SLOT_WAITS);
export const DAILY_SCAN_COMMANDS = 6000;
const ADMIT_COMMAND_LIMIT = 64;
const COMMIT_COMMAND_LIMIT = 64;
const FAILURE_COMMAND_LIMIT = 24;
// Two fifteen-command reads, one early conflict, and one full commit. Rejections
// that can still settle through FINISH_FAILURE spend less than a full commit.
const READ_COMMANDS = 15;
const CONFLICT_COMMANDS = 8;
const SCAN_COMMAND_RESERVATION = 2 * READ_COMMANDS + CONFLICT_COMMANDS + COMMIT_COMMAND_LIMIT;
/** Retention pruning runs at most this often. */
export const PRUNE_EVERY_MS = 3_600_000;

export const REQ_FIELDS = ['state', 'requestedAt', 'expiresAt', 'attempts', 'runId', 'reason', 'finishedAt', 'version', 'newCount', 'changed', 'lastAttemptAt'];
export const SLOT_FIELDS = ['state', 'scheduledAt', 'closeAt', 'reason', 'runId', 'waits', 'waitUntil', 'finishedAt', 'usable', 'coveredBy', 'startedAt', 'attempts'];
export const RUN_FIELDS = ['trigger', 'startedAt', 'finishedAt', 'outcome', 'reason', 'usable', 'committed', 'changed', 'version', 'sources', 'requestId', 'slotId', 'newCount'];
export const LEASE_FIELDS = ['lease.token', 'lease.runId', 'lease.trigger', 'lease.startedAt', 'lease.deadlineAt', 'lease.until', 'lease.requestId', 'lease.slotId', 'lease.requestAttempt', 'lease.slotAttempt', 'lease.workDay'];
/** Summary of the latest request, run and slot, kept in the status hash. */
export const SUMMARY_REQ = ['state', 'requestedAt', 'expiresAt', 'attempts', 'reason', 'finishedAt', 'version', 'changed', 'newCount'];
export const SUMMARY_RUN = ['trigger', 'startedAt', 'finishedAt', 'outcome', 'reason', 'usable', 'committed', 'changed', 'sources', 'newCount'];
const COORD_FIELDS = [
  ...LEASE_FIELDS,
  'pending',
  'scanWorkDay',
  'scanWorkUsed',
  'scheduledDay',
  'scheduledCalls',
  'coverageSince',
  'coverageStarts',
  'scheduleSince',
  'ledgerAt',
  'prunedAt',
  'runsPrunedTo',
  'paused',
  'pausedUntil',
  'cooldownUntil',
  'storeFormat',
  'dayStart',
  'dayCount',
  'lastProgress',
  'kickUntil',
  'outboxPending',
  'req.id',
  'run.id',
  'slot.id',
  'slot.scheduledAt',
];

const luaList = (xs: string[]) => `{${xs.map((x) => `'${x}'`).join(', ')}}`;

/** Cached reads and buffered writes. */
const BUFFER = `
local commands = 2 -- EVAL and the production clock
local commandLimit
local redisCall = redis.call
local redis = {call = function(...)
  if commandLimit and commands >= commandLimit then error('script command limit') end
  commands = commands + 1
  return redisCall(...)
end}
${WRITE_CHECKS}
local function num(v) return tonumber(v or '0') or 0 end
local RC, W, WK, OPS, Z, ZK, CHECKED = {}, {}, {}, {}, {}, {}, {}
local function check(k, expected)
  if CHECKED[k] and CHECKED[k] ~= expected then error('conflicting key type') end
  if not CHECKED[k] then
    key_type(k, expected)
    CHECKED[k] = expected
  end
end
local function load(k, fields)
  local c = RC[k]
  if not c then c = {}; RC[k] = c end
  local need = {}
  for _, f in ipairs(fields) do if c[f] == nil then table.insert(need, f) end end
  for i = 1, #need, 512 do
    local last = math.min(i + 511, #need)
    local vals = redis.call('HMGET', k, unpack(need, i, last))
    CHECKED[k] = 'hash'
    for j = i, last do c[need[j]] = vals[j - i + 1] end
  end
end
local function g(k, f)
  local w = W[k]
  if w and w[f] ~= nil then
    if w[f] == false then return nil end
    return w[f]
  end
  local c = RC[k]
  if not c then c = {}; RC[k] = c end
  if c[f] == nil then
    c[f] = redis.call('HGET', k, f)
    CHECKED[k] = 'hash'
  end
  if c[f] == false then return nil end
  return c[f]
end
local function s(k, f, v)
  local w = W[k]
  if not w then w = {}; W[k] = w; table.insert(WK, k) end
  if v == false then w[f] = false else w[f] = tostring(v) end
end
local function z(k, id, score)
  local w = Z[k]
  if not w then w = {}; Z[k] = w; table.insert(ZK, k) end
  local n = tonumber(score)
  if score ~= false and (not n or n ~= n or math.abs(n) == math.huge) then error('invalid score') end
  w[id] = score
end
local function op(...) table.insert(OPS, {...}) end
local function batch(plan, cmd, key, values)
  for i = 1, #values, 512 do
    local last = math.min(i + 511, #values)
    if key then table.insert(plan, {cmd, key, unpack(values, i, last)})
    else table.insert(plan, {cmd, unpack(values, i, last)}) end
  end
end
local function flush(charge)
  for _, k in ipairs(WK) do check(k, 'hash') end
  for _, k in ipairs(ZK) do check(k, 'zset') end
  for _, o in ipairs(OPS) do
    if o[1] == 'ZREMRANGEBYSCORE' then check(o[2], 'zset') end
  end
  local plan = {}
  for _, o in ipairs(OPS) do
    if o[1] == 'MSET' or o[1] == 'DEL' then batch(plan, o[1], nil, o[2])
    else table.insert(plan, o) end
  end
  for _, k in ipairs(ZK) do
    local adds, rems = {}, {}
    for id, score in pairs(Z[k]) do
      if score == false then table.insert(rems, id) else table.insert(adds, score); table.insert(adds, id) end
    end
    batch(plan, 'ZADD', k, adds)
    batch(plan, 'ZREM', k, rems)
  end
  for _, k in ipairs(WK) do
    local sets, dels = {}, {}
    for f, v in pairs(W[k]) do
      if v == false then table.insert(dels, f) else table.insert(sets, f); table.insert(sets, v) end
    end
    batch(plan, 'HSET', k, sets)
    batch(plan, 'HDEL', k, dels)
  end
  if charge then table.insert(plan, charge(commands + #plan + 1)) end
  if commandLimit and commands + #plan > commandLimit then error('script command limit') end
  for _, o in ipairs(plan) do redis.call(unpack(o)) end
end
`;

const COVERAGE = `
local function spacing_ok(started)
  local prev = redis.call('ZREVRANGEBYSCORE', ZSCHED, '(' .. started, '-inf', 'WITHSCORES', 'LIMIT', 0, 1)
  return #prev == 0 or started - tonumber(prev[2]) >= SPACING
end

-- Coverage uses the same committed starts as the status projection. The summary holds
-- every usable start since the store was created, so no slot needs an index read.
local function covering_run(sa, ca)
  for at, rid in string.gmatch(g(C, 'coverageStarts') or '', '(%d+):([^,]+)') do
    local started = tonumber(at)
    if started >= sa and started < ca then return rid end
  end
  return nil
end
`;

/** Coordination helpers. Expects C (the status hash), RQ, SL, RN, ZPEND, ZSTARTS, ZSCHED and now. */
const COMMON = `${BUFFER}
local RETENTION, SPACING = ${LEDGER_MS}, ${SPACING_MS}
${COVERAGE}
local LEASE_FIELDS = ${luaList(LEASE_FIELDS)}
local SUMMARY_REQ = ${luaList(SUMMARY_REQ)}
local SUMMARY_RUN = ${luaList(SUMMARY_RUN)}
load(C, ${luaList(COORD_FIELDS)})

-- Adopt an empty store, or one that already has the coverage summary; refuse anything else.
local function format_ok()
  local f = g(C, 'storeFormat')
  if f then return f == '${STORE_FORMAT}' or f == '2' end
  if g(C, 'coverageSince') then return true end
  return not (g(C, 'run.id') or g(C, 'scheduleSince') or g(C, 'ledgerAt'))
end
local function mark_format()
  if g(C, 'storeFormat') == '${STORE_FORMAT}' then return end
  if g(C, 'storeFormat') or g(C, 'coverageSince') then
    -- A retained scheduled start is known. Any other start consumes the manual share.
    -- Install the index and marker together, even when this admission is later refused.
    check(ZMANUAL, 'zset')
    redis.call('ZDIFFSTORE', ZMANUAL, 2, ZSTARTS, ZSCHED)
    redis.call('HSET', C, 'storeFormat', '${STORE_FORMAT}')
  else
    s(C, 'storeFormat', '${STORE_FORMAT}')
  end
end

local function paused_now()
  if g(C, 'paused') ~= '1' then return false end
  local u = g(C, 'pausedUntil')
  return (not u) or now < num(u)
end

local function finish_req(id, state, reason)
  s(RQ, id .. '.state', state)
  s(RQ, id .. '.reason', reason)
  s(RQ, id .. '.finishedAt', now)
  if g(C, 'pending') == id then s(C, 'pending', false) end
  if g(C, 'req.id') == id then
    s(C, 'req.state', state)
    s(C, 'req.reason', reason)
    s(C, 'req.finishedAt', now)
  end
end

-- Mirror a slot into the summary when it is the latest one known.
local function note_slot(id, sa, ca, state, reason)
  if g(C, 'slot.id') == id or sa >= num(g(C, 'slot.scheduledAt')) then
    s(C, 'slot.id', id)
    s(C, 'slot.scheduledAt', sa)
    s(C, 'slot.closeAt', ca)
    s(C, 'slot.state', state)
    s(C, 'slot.reason', reason or '')
  end
end

local function finish_slot(id, state, reason)
  s(SL, id .. '.state', state)
  s(SL, id .. '.reason', reason)
  s(SL, id .. '.finishedAt', now)
  z(ZPEND, id, false)
  if g(C, 'slot.id') == id then
    s(C, 'slot.state', state)
    s(C, 'slot.reason', reason)
  end
end

-- Settle pending slots (indexed in ZPEND): coverage first, then missed at close.
local NEWPEND = {}
local function settle_slots()
  local ids = redis.call('ZRANGE', ZPEND, 0, -1)
  for _, id in ipairs(NEWPEND) do table.insert(ids, id) end
  local fields = {}
  for _, id in ipairs(ids) do
    if not W[SL] or W[SL][id .. '.state'] == nil then
      for _, name in ipairs({'state', 'scheduledAt', 'closeAt', 'reason'}) do table.insert(fields, id .. '.' .. name) end
    end
  end
  load(SL, fields)
  for _, id in ipairs(ids) do
    if g(SL, id .. '.state') ~= 'pending' then
      z(ZPEND, id, false)
    else
      local sa, ca = num(g(SL, id .. '.scheduledAt')), num(g(SL, id .. '.closeAt'))
      local rid = covering_run(sa, ca)
      if rid then
        finish_slot(id, 'covered', '')
        s(SL, id .. '.coveredBy', rid)
        s(SL, id .. '.usable', '1')
      elseif now >= ca then
        finish_slot(id, 'missed', g(SL, id .. '.reason') or 'no-delivery')
      end
    end
  end
end

local function register_pending(id, sa, ca, reason)
  s(SL, id .. '.state', 'pending')
  s(SL, id .. '.scheduledAt', sa)
  s(SL, id .. '.closeAt', ca)
  s(SL, id .. '.reason', reason)
  s(SL, id .. '.waits', 0)
  z(ZSLOTS, id, sa)
  z(ZPEND, id, sa)
  table.insert(NEWPEND, id)
  note_slot(id, sa, ca, 'pending', reason)
end

local function release_lease()
  for _, f in ipairs(LEASE_FIELDS) do s(C, f, false) end
  s(C, 'lastProgress', now)
end

-- Check the exact records a lease claimed (SPEC 8.4).
local function claims_ok(rid)
  local lreq, lslot = g(C, 'lease.requestId') or '', g(C, 'lease.slotId') or ''
  load(RN, {rid .. '.startedAt', rid .. '.outcome'})
  if not g(RN, rid .. '.startedAt') or g(RN, rid .. '.outcome') then return false end
  if lreq ~= '' then
    load(RQ, {lreq .. '.state', lreq .. '.runId', lreq .. '.attempts'})
    if g(RQ, lreq .. '.state') ~= 'running' or g(RQ, lreq .. '.runId') ~= rid
      or not g(C, 'lease.requestAttempt') or g(RQ, lreq .. '.attempts') ~= g(C, 'lease.requestAttempt') then return false end
  end
  if lslot ~= '' then
    load(SL, {lslot .. '.state', lslot .. '.runId', lslot .. '.attempts'})
    if g(SL, lslot .. '.state') ~= 'running' or g(SL, lslot .. '.runId') ~= rid
      or not g(C, 'lease.slotAttempt') or g(SL, lslot .. '.attempts') ~= g(C, 'lease.slotAttempt') then return false end
  end
  return true, lreq, lslot
end
`;

// KEYS: status, req, slot, run, exec, slots, reqs, starts, sched, execs, pending slots, manual starts.
// ARGV: clock, mode, runId, token, slotId, scheduledAt, closeAt, executionId, allowWait, deadline,
//       then nominal closed slot triples (id, scheduledAt, closeAt).
// Every reply ends with the number of pending alert deliveries.
export const ADMIT = `${CLOCK}
local now = clock()
local C, RQ, SL, RN, EX, ZSLOTS, ZREQS, ZSTARTS, ZSCHED, ZEXECS, ZPEND, ZMANUAL = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6], KEYS[7], KEYS[8], KEYS[9], KEYS[10], KEYS[11], KEYS[12]
${COMMON}
if #KEYS ~= 12 or #ARGV < 12 or (#ARGV - 12) % 3 ~= 0 then return {'failed', 'invalid', '0', '0'} end
if ARGV[10] ~= '' and now >= num(ARGV[10]) then return {'failed', 'deadline', '0', '0'} end
local mode, runId, token = ARGV[2], ARGV[3], ARGV[4]
if mode ~= 'manual' and mode ~= 'scheduled' and mode ~= 'reconcile' then return {'failed', 'invalid', '0', '0'} end
local slotId, schedAt, closeAt, execId = ARGV[5], num(ARGV[6]), num(ARGV[7]), ARGV[8]
local allowWait = ARGV[9] == '1'
local BUDGET, BUDGET_WINDOW, MAX_ATTEMPTS = ${BUDGET_STARTS}, ${BUDGET_WINDOW_MS}, ${MAX_MANUAL_ATTEMPTS}
local LIFETIME, DEADLINE, MAX_WAIT, MAX_WAITS = ${LEASE_LIFETIME_MS}, ${LEASE_DEADLINE_MS}, ${MAX_WAIT_MS}, ${MAX_SLOT_WAITS}
commandLimit = ${ADMIT_COMMAND_LIMIT}
local workDay = ARGV[11]
if now < num(workDay) or now >= num(ARGV[12]) then return {'reclock', tostring(now), '0', '0'} end
if not format_ok() then return {'failed', 'store-format', '0', '0'} end
local workUsed = g(C, 'scanWorkDay') == workDay and num(g(C, 'scanWorkUsed')) or 0
if workUsed + ${ADMIT_COMMAND_LIMIT} > ${DAILY_SCAN_COMMANDS} then return {'failed', 'budget', '0', '0'} end
mark_format()
local function reply(t)
  local reserve = t[1] == 'admitted' and ${SCAN_COMMAND_RESERVATION} or 0
  table.insert(t, g(C, 'pending') and '1' or '0')
  table.insert(t, tostring(num(g(C, 'outboxPending'))))
  flush(function(cost)
    return {'HSET', C, 'scanWorkDay', workDay, 'scanWorkUsed', tostring(workUsed + reserve + cost)}
  end)
  return t
end

if mode == 'scheduled' then
  local day = workDay
  local count = g(C, 'scheduledDay') == day and num(g(C, 'scheduledCalls')) or 0
  if count >= ${SCHEDULE_ADMISSIONS_PER_DAY} then return {'failed', 'delivery-budget', '0', '0'} end
  s(C, 'scheduledDay', day)
  s(C, 'scheduledCalls', count + 1)
end

-- 1. Retention of terminal records, at most hourly.
if now - num(g(C, 'prunedAt')) >= ${PRUNE_EVERY_MS} then
  local cut = now - RETENTION
  local function drop(h, id, fields)
    for _, n in ipairs(fields) do s(h, id .. '.' .. n, false) end
  end
  for _, id in ipairs(redis.call('ZRANGEBYSCORE', ZREQS, '-inf', '(' .. cut)) do
    if g(C, 'pending') ~= id then
      drop(RQ, id, ${luaList(REQ_FIELDS)})
      z(ZREQS, id, false)
    end
  end
  for _, id in ipairs(redis.call('ZRANGEBYSCORE', ZSLOTS, '-inf', '(' .. cut)) do
    drop(SL, id, ${luaList(SLOT_FIELDS)})
    z(ZSLOTS, id, false)
    z(ZPEND, id, false)
  end
  local from = num(g(C, 'runsPrunedTo'))
  if from < cut then
    for _, id in ipairs(redis.call('ZRANGEBYSCORE', ZSTARTS, from, '(' .. cut)) do
      if g(C, 'lease.runId') ~= id then drop(RN, id, ${luaList(RUN_FIELDS)}) end
    end
    s(C, 'runsPrunedTo', cut)
  end
  for _, id in ipairs(redis.call('ZRANGEBYSCORE', ZEXECS, '-inf', '(' .. cut)) do
    s(EX, id, false)
    s(EX, id .. '.waited', false)
    z(ZEXECS, id, false)
  end
  op('ZREMRANGEBYSCORE', ZSCHED, '-inf', '(' .. cut)
  op('ZREMRANGEBYSCORE', ZSTARTS, '-inf', now - BUDGET_WINDOW)
  op('ZREMRANGEBYSCORE', ZMANUAL, '-inf', now - BUDGET_WINDOW)
  s(C, 'prunedAt', now)
end

-- 2. Worker loss: an expired lease abandons its run and recovers its claims.
local lt = g(C, 'lease.token')
if lt and num(g(C, 'lease.until')) <= now then
  local lrun, lreq, lslot = g(C, 'lease.runId'), g(C, 'lease.requestId') or '', g(C, 'lease.slotId') or ''
  if not g(RN, lrun .. '.outcome') then
    s(RN, lrun .. '.outcome', 'abandoned')
    s(RN, lrun .. '.finishedAt', now)
    if g(C, 'run.id') == lrun then
      s(C, 'run.outcome', 'abandoned')
      s(C, 'run.finishedAt', now)
    end
  end
  if lreq ~= '' then
    load(RQ, {lreq .. '.state', lreq .. '.runId', lreq .. '.attempts', lreq .. '.expiresAt'})
    if g(RQ, lreq .. '.state') == 'running' and g(RQ, lreq .. '.runId') == lrun then
      if num(g(RQ, lreq .. '.attempts')) >= MAX_ATTEMPTS then
        finish_req(lreq, 'failed', 'attempt-limit')
      elseif now >= num(g(RQ, lreq .. '.expiresAt')) then
        finish_req(lreq, 'failed', 'request-expired')
      else
        s(RQ, lreq .. '.state', 'queued')
        if g(C, 'req.id') == lreq then s(C, 'req.state', 'queued') end
      end
    end
  end
  if lslot ~= '' then
    load(SL, {lslot .. '.state', lslot .. '.runId'})
    if g(SL, lslot .. '.state') == 'running' and g(SL, lslot .. '.runId') == lrun then
      finish_slot(lslot, 'missed', 'worker-lost')
    end
  end
  release_lease()
  lt = nil
end

-- 3. Request timeouts.
local pend = g(C, 'pending')
if pend then
  load(RQ, {pend .. '.state', pend .. '.expiresAt', pend .. '.attempts'})
  local st = g(RQ, pend .. '.state')
  if st == 'queued' and now >= num(g(RQ, pend .. '.expiresAt')) then
    finish_req(pend, 'failed', 'request-expired')
    pend = nil
  elseif st ~= 'queued' and st ~= 'running' then
    s(C, 'pending', false)
    pend = nil
  end
end

if not g(C, 'coverageSince') then s(C, 'coverageSince', now) end

-- 4. Slot ledger: record closed nominal slots since scheduling began, past the watermark.
if mode == 'scheduled' and not g(C, 'scheduleSince') then s(C, 'scheduleSince', schedAt) end
local since = g(C, 'scheduleSince')
if since then
  local mark, top = num(g(C, 'ledgerAt')), num(g(C, 'ledgerAt'))
  local fields = {}
  for i = 13, #ARGV, 3 do
    local sa = num(ARGV[i + 1])
    if sa > mark and sa >= num(since) then table.insert(fields, ARGV[i] .. '.state') end
  end
  load(SL, fields)
  for i = 13, #ARGV, 3 do
    local id, sa, ca = ARGV[i], num(ARGV[i + 1]), num(ARGV[i + 2])
    if sa > mark and sa >= num(since) then
      if not g(SL, id .. '.state') then register_pending(id, sa, ca, 'no-delivery') end
      if sa > top then top = sa end
    end
  end
  if top > mark then s(C, 'ledgerAt', top) end
end
settle_slots()

local function budget_full(manual)
  if paused_now() or workUsed + ${ADMIT_COMMAND_LIMIT} + ${SCAN_COMMAND_RESERVATION} > ${DAILY_SCAN_COMMANDS} then return true end
  if manual and redis.call('ZCOUNT', ZMANUAL, '(' .. (now - BUDGET_WINDOW), '+inf') >= ${MANUAL_STARTS} then return true end
  return redis.call('ZCOUNT', ZSTARTS, '(' .. (now - BUDGET_WINDOW), '+inf') >= BUDGET
end

local function admit(trigger, reqId, sid)
  local deadlineAt, untilAt = now + DEADLINE, now + LIFETIME
  -- Read the run record first so a wrong record type fails before any write.
  load(RN, {runId .. '.startedAt'})
  if reqId ~= '' then load(RQ, {reqId .. '.attempts'}) end
  if sid ~= '' then load(SL, {sid .. '.state', sid .. '.attempts'}) end
  s(C, 'lease.workDay', workDay)
  s(C, 'lease.token', token)
  s(C, 'lease.runId', runId)
  s(C, 'lease.trigger', trigger)
  s(C, 'lease.startedAt', now)
  s(C, 'lease.deadlineAt', deadlineAt)
  s(C, 'lease.until', untilAt)
  s(C, 'lease.requestId', reqId)
  s(C, 'lease.slotId', sid)
  s(C, 'lastProgress', now)
  s(RN, runId .. '.trigger', trigger)
  s(RN, runId .. '.startedAt', now)
  s(RN, runId .. '.requestId', reqId)
  s(RN, runId .. '.slotId', sid)
  for _, f in ipairs(SUMMARY_RUN) do s(C, 'run.' .. f, false) end
  s(C, 'run.id', runId)
  s(C, 'run.trigger', trigger)
  s(C, 'run.startedAt', now)
  z(ZSTARTS, runId, now)
  if trigger == 'manual' then z(ZMANUAL, runId, now) end
  if sid ~= '' then
    z(ZSCHED, runId, now)
    z(ZPEND, sid, false)
    s(SL, sid .. '.state', 'running')
    s(SL, sid .. '.runId', runId)
    s(SL, sid .. '.startedAt', now)
    local attempt = num(g(SL, sid .. '.attempts')) + 1
    s(SL, sid .. '.attempts', attempt)
    s(C, 'lease.slotAttempt', attempt)
    if g(C, 'slot.id') == sid then s(C, 'slot.state', 'running') end
  end
  if reqId ~= '' then
    s(RQ, reqId .. '.state', 'running')
    s(RQ, reqId .. '.runId', runId)
    s(RQ, reqId .. '.lastAttemptAt', now)
    s(RQ, reqId .. '.attempts', num(g(RQ, reqId .. '.attempts')) + 1)
    s(C, 'lease.requestAttempt', g(RQ, reqId .. '.attempts'))
    if g(C, 'req.id') == reqId then
      s(C, 'req.state', 'running')
      s(C, 'req.attempts', num(g(RQ, reqId .. '.attempts')))
    end
  end
  return reply({'admitted', runId, token, trigger, tostring(now), tostring(deadlineAt), reqId, sid})
end

if mode == 'reconcile' then return reply({'reconciled', tostring(now)}) end

if mode == 'manual' then
  if not pend or g(RQ, pend .. '.state') ~= 'queued' then return reply({'nothing', tostring(now)}) end
  if lt then return reply({'blocked', 'contention', g(C, 'lease.until'), ''}) end
  if budget_full(true) then
    finish_req(pend, 'failed', 'budget')
    return reply({'failed', 'budget'})
  end
  if num(g(RQ, pend .. '.attempts')) >= MAX_ATTEMPTS then
    finish_req(pend, 'failed', 'attempt-limit')
    return reply({'failed', 'attempt-limit'})
  end
  return admit('manual', pend, '')
end

-- Scheduled delivery. An execution stays bound to the first slot it named.
local bound = g(EX, execId)
if bound and bound ~= slotId then return reply({'terminal', 'rejected', 'execution-mismatch'}) end
if not bound then
  s(EX, execId, slotId)
  z(ZEXECS, execId, now)
end
load(SL, {slotId .. '.state', slotId .. '.waits', slotId .. '.waitUntil', slotId .. '.runId', slotId .. '.reason'})
local st = g(SL, slotId .. '.state')
if not st then
  s(SL, slotId .. '.scheduledAt', schedAt)
  s(SL, slotId .. '.closeAt', closeAt)
  z(ZSLOTS, slotId, schedAt)
  if now >= closeAt then
    s(SL, slotId .. '.state', 'late')
    s(SL, slotId .. '.reason', 'late')
    s(SL, slotId .. '.finishedAt', now)
    note_slot(slotId, schedAt, closeAt, 'late', 'late')
    return reply({'terminal', 'late', 'late'})
  end
  -- A usable run that already started in this slot's window covers it (SPEC 8.3).
  local rid = covering_run(schedAt, closeAt)
  if rid then
    s(SL, slotId .. '.state', 'covered')
    s(SL, slotId .. '.reason', '')
    s(SL, slotId .. '.coveredBy', rid)
    s(SL, slotId .. '.usable', '1')
    s(SL, slotId .. '.finishedAt', now)
    note_slot(slotId, schedAt, closeAt, 'covered', '')
    return reply({'terminal', 'covered', ''})
  end
  s(SL, slotId .. '.state', 'pending')
  s(SL, slotId .. '.waits', 0)
  z(ZPEND, slotId, schedAt)
  note_slot(slotId, schedAt, closeAt, 'pending', '')
  st = 'pending'
end
if st == 'running' then return reply({'running', g(SL, slotId .. '.runId') or ''}) end
if st ~= 'pending' then return reply({'terminal', st, g(SL, slotId .. '.reason') or ''}) end

local reason, untilAt = nil, 0
if now < schedAt then
  reason, untilAt = 'too-early', schedAt
elseif lt then
  reason, untilAt = 'contention', num(g(C, 'lease.until'))
else
  local prev = redis.call('ZREVRANGEBYSCORE', ZSCHED, '+inf', '-inf', 'WITHSCORES', 'LIMIT', 0, 1)
  if #prev > 0 and now - tonumber(prev[2]) < SPACING then
    reason, untilAt = 'spacing', tonumber(prev[2]) + SPACING
  elseif budget_full(false) then
    reason = 'budget'
  end
end
if not reason then
  local reqId = ''
  if pend and g(RQ, pend .. '.state') == 'queued' then reqId = pend end
  return admit('scheduled', reqId, slotId)
end

if reason ~= 'too-early' then
  s(SL, slotId .. '.reason', reason)
  if g(C, 'slot.id') == slotId then s(C, 'slot.reason', reason) end
end
local waitUntil = ''
if allowWait and reason ~= 'budget' and g(EX, execId .. '.waited') ~= '1'
  and num(g(SL, slotId .. '.waits')) < MAX_WAITS and num(g(SL, slotId .. '.waitUntil')) <= now then
  local w = math.min(untilAt, now + MAX_WAIT - ${ADMIT_CALL_RESERVE_MS}, closeAt)
  if w > now then
    waitUntil = tostring(w)
    s(EX, execId .. '.waited', '1')
    s(SL, slotId .. '.waits', num(g(SL, slotId .. '.waits')) + 1)
    s(SL, slotId .. '.waitUntil', w)
  end
end
return reply({'blocked', reason, tostring(untilAt), waitUntil})
`;

// KEYS: status, req, reqs, starts, manual starts. ARGV: clock, id, dayStart, dayEnd, cap.
export const ENQUEUE = `${CLOCK}
local now = clock()
local C, RQ, ZREQS, ZSTARTS, ZMANUAL = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5]
local SL, RN, ZSLOTS, ZSCHED, ZPEND = '', '', '', KEYS[6], ''
${COMMON}
if #KEYS ~= 6 or #ARGV ~= 5 then return {'invalid'} end
if not format_ok() then return {'store-format'} end
mark_format()
local id, dayStart, dayEnd, cap = ARGV[2], ARGV[3], num(ARGV[4]), num(ARGV[5])
if now < num(dayStart) or now >= dayEnd then return {'reclock', tostring(now)} end
local cd = num(g(C, 'cooldownUntil'))
if now < cd then return {'cooldown', tostring(cd)} end
local pend = g(C, 'pending')
if pend then
  load(RQ, {pend .. '.state', pend .. '.expiresAt'})
  local st = g(RQ, pend .. '.state')
  local leaseLive = g(C, 'lease.token') and num(g(C, 'lease.until')) > now
  if st == 'queued' and now >= num(g(RQ, pend .. '.expiresAt')) then
    finish_req(pend, 'failed', 'request-expired')
    pend = nil
  elseif st == 'running' and not leaseLive and now >= num(g(RQ, pend .. '.expiresAt')) then
    finish_req(pend, 'failed', 'request-expired')
    pend = nil
  elseif st ~= 'queued' and st ~= 'running' then
    s(C, 'pending', false)
    pend = nil
  end
end
local function done(t)
  flush()
  return t
end
if pend then return done({'pending', pend}) end
local count = num(g(C, 'dayCount'))
if g(C, 'dayStart') ~= dayStart then count = 0 end
if count >= cap then return done({'daily-limit', tostring(dayEnd)}) end
if paused_now() then return done({'scan-budget', g(C, 'pausedUntil') or '0'}) end
local workDay = dayStart
if g(C, 'scanWorkDay') == workDay and num(g(C, 'scanWorkUsed')) + ${ADMIT_COMMAND_LIMIT} + ${SCAN_COMMAND_RESERVATION} > ${DAILY_SCAN_COMMANDS} then
  return done({'scan-budget', tostring(dayEnd)})
end
-- Manual starts have their own share of the rolling limit (SCHEDULED_START_RESERVE).
local lower = '(' .. (now - ${BUDGET_WINDOW_MS})
local reset
for _, lim in ipairs({{ZMANUAL, ${MANUAL_STARTS}}, {ZSTARTS, ${BUDGET_STARTS}}}) do
  local count = redis.call('ZCOUNT', lim[1], lower, '+inf')
  if count >= lim[2] then
    local first = redis.call('ZRANGEBYSCORE', lim[1], lower, '+inf', 'WITHSCORES', 'LIMIT', count - lim[2], 1)
    reset = math.max(reset or 0, tonumber(first[2]) + ${BUDGET_WINDOW_MS})
  end
end
if reset then return done({'scan-budget', tostring(reset)}) end
load(RQ, {id .. '.state'})
s(C, 'dayStart', dayStart)
s(C, 'dayCount', count + 1)
s(RQ, id .. '.state', 'queued')
s(RQ, id .. '.requestedAt', now)
s(RQ, id .. '.expiresAt', now + ${REQUEST_TTL_MS})
s(RQ, id .. '.attempts', 0)
z(ZREQS, id, now)
s(C, 'pending', id)
s(C, 'cooldownUntil', now + ${COOLDOWN_MS})
for _, f in ipairs(SUMMARY_REQ) do s(C, 'req.' .. f, false) end
s(C, 'req.id', id)
s(C, 'req.state', 'queued')
s(C, 'req.requestedAt', now)
s(C, 'req.expiresAt', now + ${REQUEST_TTL_MS})
s(C, 'req.attempts', 0)
return done({'ok', id, tostring(now + ${COOLDOWN_MS}), tostring(now)})
`;

const recoveryFormat = `if g(C, 'storeFormat') ~= '${STORE_FORMAT}' and (${FORMAT_FIELDS.map((f) => `g(C, '${f}')`).join(' or ')}) then return {'none'} end`;

// KEYS: status, req. ARGV: clock, deadline.
export const KICK = `${CLOCK}
local now = clock()
local C, RQ = KEYS[1], KEYS[2]
if #KEYS ~= 2 or #ARGV ~= 2 then return {'invalid'} end
${BUFFER}
if ARGV[2] ~= '' and now >= num(ARGV[2]) then return {'none'} end
load(C, {${luaFormatFields}, 'pending', 'lease.token', 'lease.until', 'lastProgress', 'kickUntil'})
${recoveryFormat}
local pend = g(C, 'pending')
if not pend then return {'none'} end
if g(C, 'lease.token') and num(g(C, 'lease.until')) > now then return {'busy'} end
load(RQ, {pend .. '.state', pend .. '.requestedAt', pend .. '.lastAttemptAt'})
local st = g(RQ, pend .. '.state')
if st ~= 'queued' and st ~= 'running' then return {'none'} end
local last = math.max(num(g(RQ, pend .. '.requestedAt')), num(g(RQ, pend .. '.lastAttemptAt')), num(g(C, 'lastProgress')))
if now - last < ${KICK_QUIET_MS} then return {'quiet'} end
if num(g(C, 'kickUntil')) > now then return {'reserved'} end
redis.call('HSET', C, 'kickUntil', now + ${KICK_RESERVE_MS})
return {'kick', pend}
`;

// KEYS: status. ARGV: clock, deadline. Reserve a bounded alert-dispatch run outside a scan (SPEC 10.3).
export const DISPATCH_KICK = `${CLOCK}
local now = clock()
local C = KEYS[1]
if #KEYS ~= 1 or #ARGV ~= 2 then return {'invalid'} end
${BUFFER}
if ARGV[2] ~= '' and now >= num(ARGV[2]) then return {'none'} end
load(C, {${luaFormatFields}, 'outboxPending', 'lease.token', 'lease.until', 'dispatchUntil', 'dispatchDay', 'dispatchCount', 'deliveryDay', 'deliveryCount'})
${recoveryFormat}
if num(g(C, 'outboxPending')) <= 0 then return {'none'} end
if g(C, 'lease.token') and num(g(C, 'lease.until')) > now then return {'busy'} end
if num(g(C, 'dispatchUntil')) > now then return {'reserved'} end
local day = tostring(math.floor(now / 86400000))
local count = g(C, 'dispatchDay') == day and num(g(C, 'dispatchCount')) or 0
if count >= ${DISPATCH_DAILY_LIMIT} or (g(C, 'deliveryDay') == day and num(g(C, 'deliveryCount')) >= ${DAILY_DELIVERY_ATTEMPTS}) then
  redis.call('HSET', C, 'dispatchUntil', (tonumber(day) + 1) * 86400000)
  return {'limit'}
end
redis.call('HSET', C, 'dispatchUntil', now + ${DISPATCH_KICK_MS}, 'dispatchDay', day, 'dispatchCount', count + 1)
return {'kick'}
`;

// KEYS: status, req, slot, run, slots, starts, sched, pending slots, view, hides, hiddenAt,
//       pushMeta, outbox, outboxMeta, snapSimplify, snapVansh, identity, published.
// ARGV: clock, token, runId, pubVersion, policyVersion, settingsVersion, hiddenVersion,
//       subsVersion, outboxVersion, snapSimplify, snapVansh, identity, published, changed,
//       outcome, usable, sources, newCount, firstAttempt, then: N status pairs, M hide ops (op, actionId,
//       oid), P outbox ops (id, state, meta).
export const COMMIT = `${CLOCK}
local now = clock()
local C, RQ, SL, RN, ZSLOTS, ZSTARTS, ZSCHED, ZPEND = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6], KEYS[7], KEYS[8]
local V, HIDES, HAT, PM, OB, OBM = KEYS[9], KEYS[10], KEYS[11], KEYS[12], KEYS[13], KEYS[14]
${COMMON}
commandLimit = ${COMMIT_COMMAND_LIMIT}
if g(C, 'storeFormat') ~= '${STORE_FORMAT}' then return {'fence'} end
load(C, {'pubVersion', 'policyVersion'})
if g(C, 'lease.token') ~= ARGV[2] or g(C, 'lease.runId') ~= ARGV[3] or now >= num(g(C, 'lease.deadlineAt')) then
  return {'fence'}
end
if (g(C, 'pubVersion') or '0') ~= ARGV[4] or (g(C, 'policyVersion') or '0') ~= ARGV[5] then return {'conflict', 'publication'} end
load(V, {'settingsVersion', 'hiddenVersion'})
if (g(V, 'settingsVersion') or '0') ~= ARGV[6] or (g(V, 'hiddenVersion') or '0') ~= ARGV[7] then return {'conflict', 'view'} end
load(PM, {'subsVersion', 'outboxVersion'})
if (g(PM, 'subsVersion') or '0') ~= ARGV[8] or (g(PM, 'outboxVersion') or '0') ~= ARGV[9] then return {'conflict', 'push'} end

-- Validate the proposal shape.
local i = 20
local nst = natural(ARGV[i])
if not nst then return {'invalid', 'status'} end
local stAt = i + 1
i = stAt + 2 * nst
local nh = natural(ARGV[i])
if not nh then return {'invalid', 'hides'} end
local hAt = i + 1
i = hAt + 3 * nh
local no = natural(ARGV[i])
if not no then return {'invalid', 'outbox'} end
local oAt = i + 1
i = oAt + 3 * no
local lookup = ARGV[i]
if #KEYS ~= 19 or (lookup ~= 'keep' and lookup ~= 'replace') or (#ARGV - i) % 2 ~= 0
  or (lookup == 'keep' and #ARGV ~= i) then return {'invalid', 'length'} end
if ARGV[15] ~= 'done' and ARGV[15] ~= 'partial' and ARGV[15] ~= 'failed' then return {'invalid', 'outcome'} end
for k = 0, nh - 1 do
  local o = ARGV[hAt + 3 * k]
  if o ~= 'move' and o ~= 'drop' then return {'invalid', 'hide-op'} end
end

-- The exact claimed request, slot and run.
local rid = ARGV[3]
local ok, lreq, lslot = claims_ok(rid)
if not ok then return {'invalid', 'claim'} end

-- Read the hide and outbox records this commit changes; a wrong type fails here.
local hideIds = {}
for k = 0, nh - 1 do table.insert(hideIds, ARGV[hAt + 3 * k + 1]) end
if nh > 0 then
  load(HIDES, hideIds)
  load(HAT, hideIds)
end

-- Build every change.
local mset, dels = {}, {}
local function blob(key, v)
  if v == '-' then table.insert(dels, key)
  elseif v ~= '' then
    table.insert(mset, key)
    table.insert(mset, v)
  end
end
blob(KEYS[15], ARGV[10])
blob(KEYS[16], ARGV[11])
blob(KEYS[17], ARGV[12])
blob(KEYS[18], ARGV[13])
if lookup == 'replace' then
  table.insert(dels, KEYS[19])
  for k = i + 1, #ARGV, 2 do s(KEYS[19], ARGV[k], ARGV[k + 1]) end
  s(C, 'hideIndex', '2')
end

local pv = num(g(C, 'pubVersion')) + 1
s(C, 'pubVersion', pv)
if ARGV[14] == '1' then s(C, 'listingsUpdatedAt', now) end
for k = 0, nst - 1 do s(C, ARGV[stAt + 2 * k], ARGV[stAt + 2 * k + 1]) end

local moved = false
for k = 0, nh - 1 do
  local o, aid, oid = ARGV[hAt + 3 * k], ARGV[hAt + 3 * k + 1], ARGV[hAt + 3 * k + 2]
  if o == 'move' then
    if g(HIDES, aid) then
      s(HIDES, aid, oid)
      moved = true
    end
  elseif g(HIDES, aid) or g(HAT, aid) then
    s(HIDES, aid, false)
    s(HAT, aid, false)
    moved = true
  end
end
if moved then
  local hv = num(g(V, 'hiddenVersion')) + 1
  s(V, 'hiddenVersion', hv)
  s(C, 'hiddenVersion', hv)
end

for k = 0, no - 1 do
  local id, state, meta = ARGV[oAt + 3 * k], ARGV[oAt + 3 * k + 1], ARGV[oAt + 3 * k + 2]
  if state == '' then
    s(OB, id, false)
    s(OBM, id, false)
  else
    s(OB, id, state)
    s(OBM, id, meta)
  end
end
if no > 0 then s(PM, 'outboxVersion', num(g(PM, 'outboxVersion')) + 1) end

local outcome = ARGV[15]
s(RN, rid .. '.committed', '1')
s(RN, rid .. '.outcome', outcome)
s(RN, rid .. '.usable', ARGV[16])
local started = num(g(RN, rid .. '.startedAt'))
if not g(C, 'coverageSince') then s(C, 'coverageSince', started) end
if ARGV[16] == '1' and spacing_ok(started) then
  local recent = {}
  for at, id in string.gmatch(g(C, 'coverageStarts') or '', '(%d+):([^,]+)') do
    if tonumber(at) >= started - RETENTION then table.insert(recent, at .. ':' .. id) end
  end
  table.insert(recent, tostring(started) .. ':' .. rid)
  s(C, 'coverageStarts', table.concat(recent, ','))
end
s(RN, rid .. '.finishedAt', now)
s(RN, rid .. '.changed', ARGV[14])
s(RN, rid .. '.version', pv)
s(RN, rid .. '.sources', ARGV[17])
s(RN, rid .. '.newCount', ARGV[18])
if g(C, 'run.id') == rid then
  s(C, 'run.committed', '1')
  s(C, 'run.outcome', outcome)
  s(C, 'run.usable', ARGV[16])
  s(C, 'run.finishedAt', now)
  s(C, 'run.changed', ARGV[14])
  s(C, 'run.sources', ARGV[17])
  s(C, 'run.newCount', ARGV[18])
end
if lreq ~= '' then
  finish_req(lreq, outcome, '')
  s(RQ, lreq .. '.version', pv)
  s(RQ, lreq .. '.changed', ARGV[14])
  s(RQ, lreq .. '.newCount', ARGV[18])
  if g(C, 'req.id') == lreq then
    s(C, 'req.version', pv)
    s(C, 'req.changed', ARGV[14])
    s(C, 'req.newCount', ARGV[18])
  end
end
if lslot ~= '' then
  finish_slot(lslot, outcome, '')
  s(SL, lslot .. '.usable', ARGV[16])
end
settle_slots()
local reservedDay = g(C, 'lease.workDay')
release_lease()

-- One write phase: blobs in one MSET, then the hash and index changes.
op('MSET', mset)
op('DEL', dels)
-- A first-try commit also releases the unused second read and early conflict.
local settled = ${COMMIT_COMMAND_LIMIT} + (ARGV[19] == '1' and ${READ_COMMANDS + CONFLICT_COMMANDS} or 0)
local used = reservedDay and reservedDay == g(C, 'scanWorkDay') and natural(g(C, 'scanWorkUsed'))
if used and used >= settled then
  flush(function(cost)
    return {'HSET', C, 'scanWorkUsed', tostring(used - settled + cost)}
  end)
else flush() end
return {'ok', tostring(pv), tostring(now)}
`;

// KEYS: status, req, slot, run, slots, starts, sched, pending slots.
// ARGV: clock, token, runId, reason, sources, then N status pairs.
export const FINISH_FAILURE = `${CLOCK}
local now = clock()
local C, RQ, SL, RN, ZSLOTS, ZSTARTS, ZSCHED, ZPEND = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6], KEYS[7], KEYS[8]
${COMMON}
commandLimit = ${FAILURE_COMMAND_LIMIT}
if g(C, 'storeFormat') ~= '${STORE_FORMAT}' then return {'fence'} end
if g(C, 'lease.token') ~= ARGV[2] or g(C, 'lease.runId') ~= ARGV[3] or now >= num(g(C, 'lease.deadlineAt')) then
  return {'fence'}
end
local n = natural(ARGV[6])
if #KEYS ~= 8 or not n or #ARGV ~= 6 + 2 * n then return {'invalid'} end
local rid, reason = ARGV[3], ARGV[4]
local ok, lreq, lslot = claims_ok(rid)
if not ok then return {'invalid'} end
for k = 0, n - 1 do s(C, ARGV[7 + 2 * k], ARGV[8 + 2 * k]) end
s(RN, rid .. '.outcome', 'failed')
s(RN, rid .. '.reason', reason)
s(RN, rid .. '.finishedAt', now)
s(RN, rid .. '.sources', ARGV[5])
if g(C, 'run.id') == rid then
  s(C, 'run.outcome', 'failed')
  s(C, 'run.reason', reason)
  s(C, 'run.finishedAt', now)
  s(C, 'run.sources', ARGV[5])
end
if lreq ~= '' then finish_req(lreq, 'failed', reason) end
if lslot ~= '' then finish_slot(lslot, 'failed', reason) end
release_lease()
flush()
return {'ok', tostring(now)}
`;

// KEYS: status. ARGV: expected policyVersion, enabled-source flags as JSON, pending purges as JSON.
export const SET_POLICY = `${formatGuard('KEYS[1]')}
if #KEYS ~= 1 or #ARGV ~= 3 then return {'invalid'} end
local v = redis.call('HGET', KEYS[1], 'policyVersion') or '0'
if v ~= ARGV[1] then return {'conflict', v} end
local nv = tostring(tonumber(v) + 1)
redis.call('HSET', KEYS[1], 'enabled', ARGV[2], 'purge', ARGV[3], 'policyVersion', nv)
return {'ok', nv}
`;
