/** Listings, status, refresh, hide and the scheduled scan (SPEC 8, 10.3, 11, 13.2). */
import type { HideResponse, ListingsResponse, RefreshResponse, RequestView, SourceView, StatusResponse, UnhideResponse } from '../api-types.js';
import type { SourceState } from '../codec.js';
import type { Deps } from '../deps.js';
import { errors, json, readJsonWrite } from '../http.js';
import { beforeDeadline, canSend, dispatch } from '../alerts.js';
import { contributingSources, type Card } from '../identity.js';
import { checkFormatArray, FORMAT_FIELDS, readLayoutStatus, hashPairs, hmgetFields, KEY } from '../lua.js';
import { enabledSources, purgePending, sourcesState, usableSources } from '../policy.js';
import { loadProfile, type LoadedProfile } from '../profile.js';
import { decodePublished } from '../publish.js';
import { DISPATCH_BUDGET_MS, RESERVATION_BUDGET_MS, reserveDispatch, runScan, type Trigger } from '../scan.js';
import { KICK_QUIET_MS, type RequestRecord, type SlotRecord } from '../store-scan.js';
import { BLOCK_FIELD, parseView, WATCH_FIELD } from '../store-view.js';
import { closedSlots, nextScanWindow, pacificDate, pacificDay, SCHEDULE_IDS, scheduleOf, slotsOfDay } from '../time.js';
import { SOURCES, type SourceName } from '../types.js';
import { buildView } from '../view.js';
import { sessionOf } from './account.js';

export const STATUS_DAILY_UNITS = 5200;
export const LISTINGS_BURST = 240;
export const LISTINGS_PER_DAY = 90;
export const HIDE_BURST = 240;
export const HIDES_PER_DAY = 40;

function profileOf(deps: Deps): LoadedProfile | undefined {
  try {
    return loadProfile(deps.env.profileB64);
  } catch {
    return undefined;
  }
}

/** A refused read names its reset and the server time, so a client without a clock reading can wait for it. */
function readLimit(resetAt: number, now: number): Response {
  return json({ error: 'read-limit', resetAt, now }, 429);
}

/** Cards that contain a disabled source, or one awaiting its purge, are omitted until a rebuild (SPEC 3). */
export function readableCards(cards: Card[], status: Record<string, string>): Card[] {
  const usable = usableSources(status);
  return cards.filter((c) => contributingSources(c).every((s) => usable[s]));
}

/**
 * One snapshot of the publication, the status versions and the view (SPEC 8.4, 11.3). A
 * script runs atomically, so a commit can never land between the cards and their version.
 */
const READ_LISTINGS = `
${readLayoutStatus('KEYS[2]')}local pub = redis.call('GET', KEYS[1])
return {pub or '', status, redis.call('HGETALL', KEYS[3]), redis.call('HGETALL', KEYS[4])}
`;

export async function listings(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'GET') return errors.method();
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  const now = deps.now();
  const resetAt = await deps.account.reserveRead('listings', now, LISTINGS_BURST, LISTINGS_PER_DAY);
  if (resetAt) return readLimit(resetAt, now);
  const keys = [deps.scan.key(KEY.published), deps.scan.key(KEY.status), deps.view.key(KEY.view), deps.view.key(KEY.hides)];
  const [published, statusRaw, viewRaw, hidesRaw] = (await deps.redis.eval(READ_LISTINGS, keys, [])) as [string, unknown, unknown, unknown];
  const st = hashPairs(statusRaw);
  const view = parseView(hashPairs(viewRaw), hashPairs(hidesRaw), {});
  const profile = profileOf(deps);
  const cards = readableCards(decodePublished(published || null).cards, st);
  const lists = buildView({ cards, settings: view.settings, hidden: new Set(view.actions.map((a) => a.oid)), profile, now });
  const body: ListingsResponse = {
    now,
    version: Number(st.pubVersion ?? 0),
    hiddenVersion: view.hiddenVersion,
    settingsVersion: view.settings.version,
    policyVersion: Number(st.policyVersion ?? 0),
    profileOk: profile !== undefined,
    ...lists,
  };
  if (st.listingsUpdatedAt) body.listingsUpdatedAt = Number(st.listingsUpdatedAt);
  return json(body);
}

function sourceView(st: SourceState | undefined, enabled: boolean): SourceView {
  if (!enabled) return { state: 'disabled', lastGoodVisible: false };
  if (!st?.initializedAt && !st?.lastOkAt) {
    const v: SourceView = { state: 'never', lastGoodVisible: false };
    if (st?.lastAttemptAt) v.lastAttemptAt = st.lastAttemptAt;
    if (st?.error) v.error = st.error;
    return v;
  }
  const ok = st.outcome === 'ok' || st.outcome === 'not-modified';
  const v: SourceView = { state: ok ? 'ok' : 'unavailable', lastGoodVisible: !ok && (st.count ?? 0) > 0 };
  if (st.lastOkAt) v.lastOkAt = st.lastOkAt;
  if (st.lastAttemptAt) v.lastAttemptAt = st.lastAttemptAt;
  if (!ok && st.failedAt) v.failedAt = st.failedAt;
  if (!ok && st.error) v.error = st.error;
  if (st.backoffUntil) v.retryAfter = st.backoffUntil;
  if (st.count !== undefined) v.count = st.count;
  return v;
}

/** Overdue outcomes are shown as they will be recorded (SPEC 8.1). */
function requestView(r: RequestRecord, now: number, leaseLive: boolean): RequestView {
  const v: RequestView = { id: r.id, state: r.state, requestedAt: r.requestedAt };
  if (r.state === 'queued' && now >= r.expiresAt) {
    v.state = 'failed';
    v.reason = 'request-expired';
  } else if (r.state === 'running' && !leaseLive && now >= r.expiresAt) {
    v.state = 'failed';
    v.reason = 'request-expired';
  }
  if (r.finishedAt) v.finishedAt = r.finishedAt;
  if (r.reason) v.reason = r.reason;
  if (r.changed !== undefined) v.changed = r.changed;
  if (r.newCount !== undefined) v.newCount = r.newCount;
  return v;
}

/** Latest closed nominal slot outcome, including one with no delivery yet (SPEC 8.1, 8.3). */
async function latestSlot(
  deps: Deps, now: number, st: Record<string, string>, slot: SlotRecord | undefined,
): Promise<StatusResponse['lastSlot']> {
  const nominal = st.scheduleSince
    ? closedSlots(now).filter((n) => n.scheduledAt >= Number(st.scheduleSince)).pop()
    : undefined;
  if (slot && (!nominal || nominal.scheduledAt <= slot.scheduledAt) && slot.state !== 'pending') {
    return { scheduledAt: slot.scheduledAt, state: slot.state, ...(slot.reason ? { reason: slot.reason } : {}) };
  }
  const persisted = slot && (!nominal || nominal.scheduledAt <= slot.scheduledAt) ? slot : undefined;
  const target = persisted ?? nominal;
  if (!target) return;
  const { scheduledAt, closeAt } = target;
  const covered = (st.coverageStarts ?? '').split(',').some((entry) => {
    const startedAt = Number(entry.split(':', 1)[0]);
    return startedAt >= scheduledAt && startedAt < closeAt;
  });
  if (covered) return { scheduledAt, state: 'covered' };
  const state = now >= closeAt ? 'missed' : 'pending';
  const reason = persisted?.reason || (state === 'missed' ? 'no-delivery' : undefined);
  return { scheduledAt, state, ...(reason ? { reason } : {}) };
}

export async function status(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'GET') return errors.method();
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  const now = deps.now();
  const url = new URL(req.url);
  const asked = url.searchParams.get('request') ?? undefined;
  const requestId = asked && /^[0-9a-f-]{36}$/.test(asked) ? asked : undefined;
  if (!(await deps.account.countRead('status', pacificDate(now), STATUS_DAILY_UNITS, requestId ? 6 : 3))) return readLimit(pacificDay(now).end, now);
  const st = await deps.scan.readStatus();
  const coord = await deps.scan.readCoord(requestId, st);
  const leaseLive = !!st['lease.token'] && Number(st['lease.until'] ?? 0) > now;
  const enabled = enabledSources(st);
  const purge = purgePending(st);
  const states = sourcesState(st);
  const day = pacificDay(now);
  const used = st.dayStart === String(day.start) ? Number(st.dayCount ?? 0) : 0;

  const body: StatusResponse = {
    now,
    version: Number(st.pubVersion ?? 0),
    hiddenVersion: Number(st.hiddenVersion ?? 0),
    settingsVersion: Number(st.settingsVersion ?? 0),
    policyVersion: Number(st.policyVersion ?? 0),
    refreshesLeftToday: Math.max(0, deps.env.manualDailyCap - used),
    dailyResetAt: day.end,
    nextScan: nextScanWindow(now, coord.lastRun?.trigger === 'scheduled' ? coord.lastRun.startedAt : undefined),
    sources: Object.fromEntries(SOURCES.map((s) => [s, sourceView(states[s], enabled[s] && !purge.includes(s))])) as Record<SourceName, SourceView>,
    profileOk: profileOf(deps) !== undefined,
  };
  if (st.listingsUpdatedAt) body.listingsUpdatedAt = Number(st.listingsUpdatedAt);
  if (coord.lastRun) {
    const r = coord.lastRun;
    body.lastRun = { runId: r.runId, trigger: r.trigger === 'scheduled' ? 'scheduled' : 'manual', startedAt: r.startedAt, outcome: r.outcome ?? 'running' };
    if (r.finishedAt) body.lastRun.finishedAt = r.finishedAt;
    if (r.reason) body.lastRun.reason = r.reason;
    if (r.sources) body.lastRun.sources = r.sources;
    if (r.changed !== undefined) body.lastRun.changed = r.changed;
    if (r.newCount !== undefined) body.lastRun.newCount = r.newCount;
  }
  if (leaseLive) body.lease = { trigger: st['lease.trigger'] ?? 'manual', startedAt: Number(st['lease.startedAt'] ?? 0) };
  const req0 = coord.request ?? coord.pending;
  if (req0) body.request = requestView(req0, now, leaseLive);
  const cooldown = Number(st.cooldownUntil ?? 0);
  if (cooldown > now) body.cooldownEndsAt = cooldown;
  if (st.paused === '1' && st.pausedUntil && Number(st.pausedUntil) > now) body.budgetResetAt = Number(st.pausedUntil);
  const lastSlot = await latestSlot(deps, now, st, coord.lastSlot);
  if (lastSlot) body.lastSlot = lastSlot;

  if (deps.waitUntil && !leaseLive) {
    const deadline = now + RESERVATION_BUDGET_MS;
    if (coord.pending) {
      const progress = Math.max(coord.pending.requestedAt, Number(st.lastProgress ?? 0));
      if (progress + KICK_QUIET_MS <= now && Number(st.kickUntil ?? 0) <= now) {
        const kick = await beforeDeadline(deps.now, deadline, () => deps.scan.reserveKick(deadline)).catch(() => undefined);
        if (kick) deps.waitUntil(runScan(deps, { kind: 'manual' }).catch(() => undefined));
      }
    } else if (Number(st.outboxPending ?? 0) > 0 && Number(st.dispatchUntil ?? 0) <= now && canSend(deps) && (await reserveDispatch(deps, deadline))) {
      deps.waitUntil(dispatch(deps, Math.max(0, now + DISPATCH_BUDGET_MS - deps.now())).catch(() => undefined));
    }
  }
  return json(body);
}

export async function refresh(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return errors.method();
  const w = await readJsonWrite(req);
  if ('error' in w) return w.error;
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  let day = pacificDay(deps.now());
  let r = await deps.scan.enqueueRefresh(day, deps.env.manualDailyCap);
  if (r.kind === 'reclock') {
    day = pacificDay(r.now);
    r = await deps.scan.enqueueRefresh(day, deps.env.manualDailyCap);
  }
  let body: RefreshResponse;
  switch (r.kind) {
    case 'ok':
      deps.waitUntil?.(runScan(deps, { kind: 'manual' }).catch(() => undefined));
      return json({ requestId: r.id, cooldownEndsAt: r.cooldownEndsAt } satisfies RefreshResponse, 202);
    case 'cooldown':
      body = { error: 'cooldown', retryAt: r.retryAt };
      return json(body, 429);
    case 'pending':
      body = { error: 'refresh-pending', requestId: r.id };
      return json(body, 409);
    case 'daily-limit':
      body = { error: 'daily-limit', resetAt: r.resetAt };
      return json(body, 429);
    case 'scan-budget':
      body = { error: 'scan-budget', resetAt: r.resetAt };
      return json(body, 429);
    case 'store-format':
      return json({ error: 'store-format' }, 503);
    default:
      return json({ error: 'unavailable' }, 503);
  }
}

const OID = /^[0-9a-f-]{36}$/;

export async function hide(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return errors.method();
  const w = await readJsonWrite(req);
  if ('error' in w) return w.error;
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  const oid = w.body.oid;
  if (typeof oid !== 'string' || !OID.test(oid)) return errors.badRequest('invalid-oid');
  const now = deps.now();
  const resetAt = await deps.account.reserveRead('hide', now, HIDE_BURST, HIDES_PER_DAY);
  if (resetAt) return readLimit(resetAt, now);
  const fields = ['pubVersion', 'policyVersion', 'enabled', 'purge', 'hideIndex', 'settingsVersion', ...FORMAT_FIELDS];
  const [rawStatus, metadata, kept] = await deps.redis.eval(`
local st = redis.call('HMGET', KEYS[1], unpack(ARGV, 2))
${checkFormatArray('st', 6)}
local function matches(companies, mirror)
  local entries = {}
  for name in string.gmatch(mirror or '', '[^|]+') do entries[name] = true end
  for company in string.gmatch(companies, '[^|]+') do
    if entries[company] then return true end
    for pos in string.gmatch(company, '() ') do
      if entries[string.sub(company, 1, pos - 1)] then return true end
    end
  end
  return false
end
local index = st[5]
local field = index == '1' and ARGV[1] or string.sub(ARGV[1], 1, 2)
local got = redis.call('HMGET', KEYS[2], field, '${WATCH_FIELD}', '${BLOCK_FIELD}')
local row = got[1]
if row and (index == '3' or index == '2') then
  local _, pos = string.find(row, '\\n' .. ARGV[1] .. ' ', 1, true)
  row = pos and string.match(row, '([^\\n]+)', pos + 1)
end
if not row then return {st, '', 0} end
local entry, display, companies
if index == '3' then
  local separator
  entry, display, separator, companies = string.match(row, '^([^;]+);([^;]*)(;?)(.*)$')
  if not entry or matches(display, got[3]) then return {st, '', 0} end
  if separator == '' then companies = display end
elseif (index == '1' or index == '2') and (got[3] == '' or (not got[3] and (st[6] or '0') == '0')) then
  -- Earlier indexes lack a display company. They are usable only with a known empty blocklist.
  entry, companies = string.match(row, '^([^;]+);?(.*)$')
else
  return {st, '', 0}
end
return {st, entry, matches(companies, got[2]) and 1 or 0}`, [deps.scan.key(KEY.status), deps.scan.key(KEY.hideCards)], [oid, ...fields]) as [unknown, string, number];
  const st = hmgetFields(rawStatus, fields);
  const [end, ...sources] = metadata.split(',');
  const usable = usableSources(st);
  const validSources = sources.length && sources.every((source) => SOURCES.some((s) => s === source && usable[s]));
  const expiry = validSources && (Number(kept) ? Number.MAX_SAFE_INTEGER : Number(end));
  if (!expiry || now >= expiry) return json({ error: 'stale' }, 409);
  const r = await deps.view.hide(oid, Number(st.pubVersion ?? 0), expiry, Number(st.policyVersion ?? 0), Number(st.settingsVersion ?? 0));
  if (r.kind === 'stale') return json({ error: 'stale' }, 409);
  if (r.kind === 'limit') return json({ error: 'hide-limit' }, 409);
  const body: HideResponse = { actionId: r.actionId, hiddenVersion: r.hiddenVersion, created: r.kind === 'ok' };
  return json(body);
}

export async function unhide(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return errors.method();
  const w = await readJsonWrite(req);
  if ('error' in w) return w.error;
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  const { actionId, oid } = w.body;
  if (typeof actionId === 'string' && OID.test(actionId)) {
    const body: UnhideResponse = await deps.view.unhideAction(actionId);
    return json(body);
  }
  if (typeof oid === 'string' && OID.test(oid)) {
    const body: UnhideResponse = await deps.view.unhideOid(oid);
    return json(body);
  }
  return errors.badRequest('invalid-unhide');
}

/** A schedule delivery is accepted only for a known schedule and one of its nominal slots. */
export function scheduleTrigger(meta: { name: string; scheduledAt: Date; executionId: string }): Trigger | undefined {
  const at = meta.scheduledAt.getTime();
  if (!Number.isFinite(at) || !meta.executionId || meta.executionId.length > 200) return undefined;
  const ids: string[] = [SCHEDULE_IDS.halfHourly, SCHEDULE_IDS.last];
  if (!ids.includes(meta.name)) return undefined;
  if (!slotsOfDay(at).includes(at) || scheduleOf(at) !== meta.name) return undefined;
  return { kind: 'scheduled', scheduleId: meta.name, scheduledAt: at, executionId: meta.executionId };
}
