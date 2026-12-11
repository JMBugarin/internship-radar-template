/**
 * Scan coordination: refresh requests, slot ledger, admission, the fenced commit and
 * failure recording (SPEC 8). All time comparisons use store time. The scripts are in
 * `scan-scripts.ts`.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { Redis } from '@upstash/redis';
import { formatGuard, hashPairs, readLayoutStatus, requireFormat, hmgetFields, KEY, strs } from './lua.js';
import { enabledSources, purgePending } from './policy.js';
import { ADMIT, COMMIT, DISPATCH_KICK, ENQUEUE, FINISH_FAILURE, KICK, REQ_FIELDS, SET_POLICY } from './scan-scripts.js';
import { pacificDay, type NominalSlot } from './time.js';
import { SOURCES, type SourceName } from './types.js';

export {
  ADMIT_CALL_RESERVE_MS,
  BUDGET_STARTS,
  BUDGET_WINDOW_MS,
  COOLDOWN_MS,
  KICK_QUIET_MS,
  KICK_RESERVE_MS,
  LEASE_DEADLINE_MS,
  LEASE_LIFETIME_MS,
  MAX_MANUAL_ATTEMPTS,
  MAX_SLOT_WAITS,
  MANUAL_STARTS,
  MAX_WAIT_MS,
  REQUEST_TTL_MS,
  STORE_FORMAT,
} from './scan-scripts.js';

export const COMMIT_LIMIT_BYTES = 2_000_000;

export type EnqueueResult =
  | { kind: 'ok'; id: string; cooldownEndsAt: number; now: number }
  | { kind: 'cooldown'; retryAt: number }
  | { kind: 'pending'; id: string }
  | { kind: 'daily-limit'; resetAt: number }
  | { kind: 'scan-budget'; resetAt: number }
  | { kind: 'store-format' };

export interface Lease {
  runId: string;
  token: string;
  trigger: 'scheduled' | 'manual';
  startedAt: number;
  deadlineAt: number;
  requestId?: string;
  slotId?: string;
}

export type AdmitResult = (
  | { kind: 'admitted'; lease: Lease }
  | { kind: 'blocked'; reason: 'too-early' | 'contention' | 'spacing' | 'budget'; until: number; waitUntil?: number }
  | { kind: 'terminal'; state: string; reason: string }
  | { kind: 'running'; runId: string }
  | { kind: 'nothing' }
  | { kind: 'failed'; reason: string }
  | { kind: 'reconciled' }
) & {
  /** Alert deliveries still pending in the outbox, for dispatch recovery (SPEC 10.3). */
  outboxPending?: number;
  manualPending?: boolean;
};

export interface CommitInput {
  firstAttempt?: boolean;
  lease: Lease;
  versions: { pubVersion: number; policyVersion: number; settingsVersion: number; hiddenVersion: number; subsVersion: number; outboxVersion: number };
  /** '' keeps the stored value; '-' deletes it. */
  snapSimplify: string;
  snapVansh: string;
  identity: string;
  published: string;
  /** Replace the compact hide lookup when the publication changes. */
  hideCards?: string[];
  changed: boolean;
  outcome: 'done' | 'partial' | 'failed';
  usable: boolean;
  sources: Record<string, string>;
  newCount: number;
  status: Record<string, string>;
  hides: { op: 'move' | 'drop'; actionId: string; oid: string }[];
  outbox: { id: string; state: string; meta: string }[];
}

export type CommitResult = { kind: 'ok'; pubVersion: number; at: number } | { kind: 'fence' } | { kind: 'conflict'; what: string } | { kind: 'invalid'; what: string };

/** The scan worker's read: everything but the user view and push state. */
export interface ScanRead {
  snapSimplify: string | null;
  snapVansh: string | null;
  identity: string | null;
  published: string | null;
  status: Record<string, string>;
}

export interface RequestRecord {
  id: string;
  state: string;
  requestedAt: number;
  expiresAt: number;
  attempts: number;
  runId?: string;
  reason?: string;
  finishedAt?: number;
  version?: number;
  newCount?: number;
  changed?: boolean;
}

export interface RunRecord {
  runId: string;
  trigger: string;
  startedAt: number;
  finishedAt?: number;
  outcome?: string;
  reason?: string;
  usable?: boolean;
  committed?: boolean;
  changed?: boolean;
  version?: number;
  sources?: Record<string, string>;
  newCount?: number;
}

export interface SlotRecord {
  id: string;
  state: string;
  scheduledAt: number;
  closeAt: number;
  reason?: string;
  runId?: string;
  coveredBy?: string;
}

export interface CoordView {
  /** The status hash: coordination fields and the summary. */
  coord: Record<string, string>;
  /** The request asked for by ID. */
  request?: RequestRecord;
  /** The pending request, when the summary holds it. */
  pending?: RequestRecord;
  /** The latest request in the summary. */
  summaryRequest?: RequestRecord;
  lastRun?: RunRecord;
  lastSlot?: SlotRecord;
}

/** Fields of one record from the summary in the status hash (`req.*`, `run.*`, `slot.*`). */
function summaryFields(st: Record<string, string>, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(st)) if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  return out;
}

/** Coordination view from the status hash alone. */
export function summaryOf(st: Record<string, string>): CoordView {
  const view: CoordView = { coord: st };
  const reqId = st['req.id'];
  if (reqId) {
    const rec = requestOf(reqId, summaryFields(st, 'req.'));
    if (rec) {
      view.summaryRequest = rec;
      if (st.pending === reqId) view.pending = rec;
    }
  }
  const runId = st['run.id'];
  if (runId) {
    const run = runOf(runId, summaryFields(st, 'run.'));
    if (run) view.lastRun = run;
  }
  const slotId = st['slot.id'];
  if (slotId && st['slot.state']) {
    const slot: SlotRecord = { id: slotId, state: st['slot.state'], scheduledAt: Number(st['slot.scheduledAt'] ?? 0), closeAt: Number(st['slot.closeAt'] ?? 0) };
    if (st['slot.reason']) slot.reason = st['slot.reason'];
    view.lastSlot = slot;
  }
  return view;
}

function fieldsOf(h: Record<string, string>, id: string, names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = h[`${id}.${n}`];
    if (v !== undefined) out[n] = v;
  }
  return out;
}

const optNum = (v: string | undefined) => (v === undefined || v === '' ? undefined : Number(v));

export function requestOf(id: string, f: Record<string, string>): RequestRecord | undefined {
  if (!f.state) return undefined;
  const r: RequestRecord = { id, state: f.state, requestedAt: Number(f.requestedAt ?? 0), expiresAt: Number(f.expiresAt ?? 0), attempts: Number(f.attempts ?? 0) };
  if (f.runId) r.runId = f.runId;
  if (f.reason) r.reason = f.reason;
  if (f.finishedAt) r.finishedAt = Number(f.finishedAt);
  if (f.version) r.version = Number(f.version);
  if (f.newCount) r.newCount = Number(f.newCount);
  if (f.changed) r.changed = f.changed === '1';
  return r;
}

export function runOf(id: string, f: Record<string, string>): RunRecord | undefined {
  if (!f.startedAt) return undefined;
  const r: RunRecord = { runId: id, trigger: f.trigger ?? 'manual', startedAt: Number(f.startedAt) };
  const fin = optNum(f.finishedAt);
  if (fin !== undefined) r.finishedAt = fin;
  if (f.outcome) r.outcome = f.outcome;
  if (f.reason) r.reason = f.reason;
  if (f.usable) r.usable = f.usable === '1';
  if (f.committed) r.committed = f.committed === '1';
  if (f.changed) r.changed = f.changed === '1';
  if (f.version) r.version = Number(f.version);
  if (f.newCount) r.newCount = Number(f.newCount);
  if (f.sources) {
    try {
      r.sources = JSON.parse(f.sources) as Record<string, string>;
    } catch {
      /* ignore */
    }
  }
  return r;
}

export class ScanStore {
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

  async enqueueRefresh(day: { start: number; end: number }, cap: number): Promise<EnqueueResult | { kind: 'reclock'; now: number }> {
    const id = randomUUID();
    const res = strs(
      await this.r.eval(ENQUEUE, [this.k(KEY.status), this.k(KEY.req), this.k(KEY.reqs), this.k(KEY.starts), this.k(KEY.manualStarts), this.k(KEY.sched)], [this.clockArg(), id, String(day.start), String(day.end), String(cap)]),
    );
    switch (res[0]) {
      case 'ok':
        return { kind: 'ok', id: res[1]!, cooldownEndsAt: Number(res[2]), now: Number(res[3]) };
      case 'cooldown':
        return { kind: 'cooldown', retryAt: Number(res[1]) };
      case 'pending':
        return { kind: 'pending', id: res[1]! };
      case 'daily-limit':
        return { kind: 'daily-limit', resetAt: Number(res[1]) };
      case 'scan-budget':
        return { kind: 'scan-budget', resetAt: Number(res[1]) };
      case 'reclock':
        return { kind: 'reclock', now: Number(res[1]) };
      case 'store-format':
        return { kind: 'store-format' };
      default:
        throw new Error(`unexpected enqueue reply ${res[0]}`);
    }
  }

  async admit(input: {
    mode: 'scheduled' | 'manual' | 'reconcile';
    slot?: { id: string; scheduledAt: number; closeAt: number; executionId: string };
    allowWait?: boolean;
    deadline?: number;
    closed: NominalSlot[];
  }): Promise<AdmitResult> {
    const runId = randomUUID();
    const token = randomBytes(24).toString('base64url');
    const day = pacificDay(this.testClock?.() ?? Date.now());
    const args = [
      this.clockArg(),
      input.mode,
      runId,
      token,
      input.slot?.id ?? '',
      String(input.slot?.scheduledAt ?? 0),
      String(input.slot?.closeAt ?? 0),
      input.slot?.executionId ?? '',
      input.allowWait ? '1' : '0',
      input.deadline === undefined ? '' : String(input.deadline),
      String(day.start), String(day.end),
      ...input.closed.flatMap((s) => [s.id, String(s.scheduledAt), String(s.closeAt)]),
    ];
    const keys = [KEY.status, KEY.req, KEY.slot, KEY.run, KEY.exec, KEY.slots, KEY.reqs, KEY.starts, KEY.sched, KEY.execs, KEY.pendSlots, KEY.manualStarts].map((x) => this.k(x));
    let all = strs(await this.r.eval(ADMIT, keys, args));
    if (all[0] === 'reclock') {
      const current = pacificDay(Number(all[1]));
      args.splice(10, 2, String(current.start), String(current.end));
      all = strs(await this.r.eval(ADMIT, keys, args));
    }
    const outboxPending = Number(all.pop() ?? 0);
    const manualPending = all.pop() === '1';
    const res = all;
    let out: AdmitResult;
    switch (res[0]) {
      case 'admitted': {
        const lease: Lease = { runId: res[1]!, token: res[2]!, trigger: res[3] as Lease['trigger'], startedAt: Number(res[4]), deadlineAt: Number(res[5]) };
        if (res[6]) lease.requestId = res[6];
        if (res[7]) lease.slotId = res[7];
        out = { kind: 'admitted', lease };
        break;
      }
      case 'blocked': {
        const b: AdmitResult = { kind: 'blocked', reason: res[1] as 'contention', until: Number(res[2]) };
        if (res[3]) b.waitUntil = Number(res[3]);
        out = b;
        break;
      }
      case 'terminal':
        out = { kind: 'terminal', state: res[1]!, reason: res[2] ?? '' };
        break;
      case 'running':
        out = { kind: 'running', runId: res[1] ?? '' };
        break;
      case 'failed':
        out = { kind: 'failed', reason: res[1]! };
        break;
      case 'reconciled':
        out = { kind: 'reconciled' };
        break;
      default:
        out = { kind: 'nothing' };
    }
    if (manualPending && out.kind !== 'admitted') out.manualPending = true;
    if (outboxPending > 0) out.outboxPending = outboxPending;
    return out;
  }

  /** Reserve a recovery kick for a stalled request (SPEC 8.3). */
  async reserveKick(deadline?: number): Promise<string | undefined> {
    const res = strs(await this.r.eval(KICK, [this.k(KEY.status), this.k(KEY.req)], [this.clockArg(), deadline === undefined ? '' : String(deadline)]));
    return res[0] === 'kick' ? res[1] : undefined;
  }

  /** Reserve one bounded alert-dispatch run while deliveries are pending and no scan holds the lease. */
  async reserveDispatch(deadline?: number): Promise<boolean> {
    const res = strs(await this.r.eval(DISPATCH_KICK, [this.k(KEY.status)], [this.clockArg(), deadline === undefined ? '' : String(deadline)]));
    return res[0] === 'kick';
  }

  async readForScan(): Promise<ScanRead> {
    const keys = [KEY.status, KEY.snapSimplify, KEY.snapVansh, KEY.identity, KEY.published].map((key) => this.k(key));
    const [vals, status] = await this.r.eval(`${readLayoutStatus('KEYS[1]')}
return {redis.call('MGET', unpack(KEYS, 2)), status}`, keys, []) as [(string | null)[], unknown];
    return { snapSimplify: vals[0] ?? null, snapVansh: vals[1] ?? null, identity: vals[2] ?? null, published: vals[3] ?? null, status: hashPairs(status) };
  }

  async readPublished(): Promise<{ published: string | null; status: Record<string, string> }> {
    const [pub, status] = await this.r.eval(`${readLayoutStatus('KEYS[1]')}
return {redis.call('GET', KEYS[2]), status}`, [this.k(KEY.status), this.k(KEY.published)], []) as [string | null, unknown];
    return { published: pub ?? null, status: hashPairs(status) };
  }

  /**
   * Operator control: turn a source on or off and advance the policy version in one step.
   * Turning a source off also records a pending purge that survives a later re-enable until
   * a fenced commit has purged it. Fetch, commit and delivery all check the version (SPEC 3).
   */
  async setSourcePolicy(source: SourceName, on: boolean): Promise<{ policyVersion: number; enabled: Record<SourceName, boolean>; purge: SourceName[] }> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const status = await this.readStatus();
      const enabled = { ...enabledSources(status), [source]: on };
      const purge = SOURCES.filter((s) => purgePending(status).includes(s) || (s === source && !on));
      const res = strs(await this.r.eval(SET_POLICY, [this.k(KEY.status)], [status.policyVersion ?? '0', JSON.stringify(enabled), JSON.stringify(purge)]));
      if (res[0] === 'ok') return { policyVersion: Number(res[1]), enabled, purge };
    }
    throw new Error('source policy kept changing; try again');
  }

  /** Operator control: pause new scans until `until` (store time), or resume with null (SPEC 13.2). */
  async setPause(until: number | null): Promise<void> {
    const C = this.k(KEY.status);
    await this.r.eval(`${formatGuard('KEYS[1]')}
if ARGV[1] == '' then return redis.call('HDEL', KEYS[1], 'paused', 'pausedUntil') end
return redis.call('HSET', KEYS[1], 'paused', '1', 'pausedUntil', ARGV[1])`, [C], [until === null ? '' : String(until)]);
  }

  async readStatus(): Promise<Record<string, string>> {
    return requireFormat(hashPairs(await this.r.hgetall(this.k(KEY.status))));
  }

  /** Coordination view from the status summary, plus one read for an older request ID. */
  async readCoord(requestId: string | undefined, status?: Record<string, string>): Promise<CoordView> {
    const st = status ?? (await this.readStatus());
    const view = summaryOf(st);
    if (requestId && requestId !== view.summaryRequest?.id) {
      const fields = REQ_FIELDS.map((x) => `${requestId}.${x}`);
      const raw = await this.r.eval(`${formatGuard('KEYS[1]')}return redis.call('HMGET', KEYS[2], unpack(ARGV))`, [this.k(KEY.status), this.k(KEY.req)], fields);
      const f = fieldsOf(hmgetFields(raw, fields), requestId, REQ_FIELDS);
      const rec = requestOf(requestId, f);
      if (rec) view.request = rec;
    } else if (requestId && view.summaryRequest) {
      view.request = view.summaryRequest;
    }
    return view;
  }

  async commit(c: CommitInput): Promise<CommitResult> {
    const { keys, args } = ScanStore.commitCall(c, (x) => this.k(x), this.clockArg());
    if (ScanStore.callBytes(keys, args) > COMMIT_LIMIT_BYTES) return { kind: 'invalid', what: 'capacity' };
    const res = strs(await this.r.eval(COMMIT, keys, args));
    if (res[0] === 'ok') return { kind: 'ok', pubVersion: Number(res[1]), at: Number(res[2]) };
    if (res[0] === 'conflict') return { kind: 'conflict', what: res[1]! };
    if (res[0] === 'invalid') return { kind: 'invalid', what: res[1]! };
    return { kind: 'fence' };
  }

  private static commitCall(c: CommitInput, k: (x: string) => string, clock: string): { keys: string[]; args: string[] } {
    const keys = [
      KEY.status,
      KEY.req,
      KEY.slot,
      KEY.run,
      KEY.slots,
      KEY.starts,
      KEY.sched,
      KEY.pendSlots,
      KEY.view,
      KEY.hides,
      KEY.hiddenAt,
      KEY.pushMeta,
      KEY.outbox,
      KEY.outboxMeta,
      KEY.snapSimplify,
      KEY.snapVansh,
      KEY.identity,
      KEY.published,
      KEY.hideCards,
    ].map(k);
    const v = c.versions;
    const status = Object.entries(c.status);
    const args = [
      clock,
      c.lease.token,
      c.lease.runId,
      String(v.pubVersion),
      String(v.policyVersion),
      String(v.settingsVersion),
      String(v.hiddenVersion),
      String(v.subsVersion),
      String(v.outboxVersion),
      c.snapSimplify,
      c.snapVansh,
      c.identity,
      c.published,
      c.changed ? '1' : '0',
      c.outcome,
      c.usable ? '1' : '0',
      JSON.stringify(c.sources),
      String(c.newCount),
      c.firstAttempt ? '1' : '0',
      String(status.length),
      ...status.flat(),
      String(c.hides.length),
      ...c.hides.flatMap((h) => [h.op, h.actionId, h.oid]),
      String(c.outbox.length),
      ...c.outbox.flatMap((o) => [o.id, o.state, o.meta]),
      c.hideCards ? 'replace' : 'keep', ...(c.hideCards ?? []),
    ];
    return { keys, args };
  }

  /** UTF-8 size of the commit request as sent, including the actual keys and clock. */
  commitBytes(c: CommitInput): number {
    return ScanStore.commitBytes(c, this.prefix, this.clockArg());
  }

  static commitBytes(c: CommitInput, prefix = '', clock = ''): number {
    const { keys, args } = ScanStore.commitCall(c, (x) => prefix + x, clock);
    return ScanStore.callBytes(keys, args);
  }

  private static callBytes(keys: string[], args: string[]): number {
    return Buffer.byteLength(JSON.stringify(['EVAL', COMMIT, String(keys.length), ...keys, ...args]), 'utf8');
  }

  async finishFailure(lease: Lease, reason: string, sources: Record<string, string>, status: Record<string, string>): Promise<boolean> {
    const keys = [KEY.status, KEY.req, KEY.slot, KEY.run, KEY.slots, KEY.starts, KEY.sched, KEY.pendSlots].map((x) => this.k(x));
    const pairs = Object.entries(status);
    const res = strs(await this.r.eval(FINISH_FAILURE, keys, [this.clockArg(), lease.token, lease.runId, reason, JSON.stringify(sources), String(pairs.length), ...pairs.flat()]));
    return res[0] === 'ok';
  }
}
