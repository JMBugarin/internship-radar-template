/** The scan worker: admission, fetch, filter, identity, fenced commit and dispatch (SPEC 4, 8, 9). */
import { randomUUID } from 'node:crypto';
import { beforeDeadline, canSend, DeadlineError, dispatch, reconcileOutbox, reserveAlerts, type OutboxOp } from './alerts.js';
import { FeedRejected, PARSE_REVISION, parseBody, shrinkCheck, type Row } from './candidates.js';
import { decodeIdentity, decodeSnapshot, encodeIdentity, encodeSnapshot, type Snapshot, type SourcesState, type SourceState } from './codec.js';
import type { Deps } from './deps.js';
import { FEED_URL, fetchFeed, FETCH_TIMEOUT_MS, MIN_BACKOFF_MS } from './feed.js';
import { advance, contributingSources, type AdvanceResult, type Card, type IdentityState, type SourceInput } from './identity.js';
import { hashBytes, resultBytes } from './lua.js';
import { normCompany } from './normalize.js';
import { purgePending, sourcesState, usableSources } from './policy.js';
import { loadProfile, onList, type LoadedProfile } from './profile.js';
import { buildPublished, decodePublished, encodePublished } from './publish.js';
import { ADMIT_CALL_RESERVE_MS, COMMIT_LIMIT_BYTES, MAX_WAIT_MS, ScanStore, type AdmitResult, type CommitInput, type Lease } from './store-scan.js';
import { MAX_SUBSCRIPTIONS, parsePush, slimDelivery, SUBSCRIPTION_BYTES, type Delivery, type OutboxEntry, type PushState } from './store-push.js';
import { BLOCK_FIELD, HIDE_LIMIT, listMirror, parseView, SETTINGS_BYTES, WATCH_FIELD, type ViewState } from './store-view.js';
import { closedSlots, slotClose, slotKey } from './time.js';
import { SOURCES, type SourceName } from './types.js';

export const PROPOSAL_TARGET_BYTES = 1_000_000;
export const READ_TARGET_BYTES = 1_200_000;
// Bucket by UUID prefix so the lookup is replaced in one batched HSET.
export function hideBuckets(cards: readonly Card[], watchlist: readonly string[], blocklist: readonly string[]): string[] {
  const buckets = new Map<string, string[]>();
  for (const card of cards) {
    const prefix = card.oid.slice(0, 2);
    const entries = buckets.get(prefix) ?? [];
    const watch = card.watch ? `;${card.watch.join('|')}` : '';
    entries.push(`\n${card.oid} ${[card.expiresAt, ...contributingSources(card)].join(',')};${normCompany(card.company)}${watch}`);
    buckets.set(prefix, entries);
  }
  // An empty publication has nothing to hide, so it writes no lookup fields at all.
  if (buckets.size === 0) return [];
  return [...Array.from(buckets).flatMap(([prefix, entries]) => [prefix, entries.join('')]), WATCH_FIELD, listMirror(watchlist), BLOCK_FIELD, listMirror(blocklist)];
}

export const PUBLISHED_LIMIT_BYTES = 300_000;
export const DISPATCH_BUDGET_MS = 20_000;
export const RESERVATION_BUDGET_MS = 2_000;
/** Local work stops this long before the store deadline so the commit can arrive in time. */
const COMMIT_MARGIN_MS = 15_000;

export type Trigger =
  | { kind: 'scheduled'; scheduleId: string; scheduledAt: number; executionId: string }
  | { kind: 'manual' };

export interface ScanReport {
  admission: AdmitResult['kind'];
  leaseKind?: Lease['trigger'];
  slotId?: string;
  reason?: string;
  runId?: string;
  outcome?: string;
  changed?: boolean;
  pubVersion?: number;
  sources?: Record<string, string>;
  /** Deliveries left pending by the commit. */
  pendingAlerts?: number;
  dispatched?: Awaited<ReturnType<typeof dispatch>>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

type ScanOptions = { sleep?: (ms: number) => Promise<void> };

/**
 * Admit a scan for the trigger, waiting at most once within the same phase. A wait ends
 * ADMIT_CALL_RESERVE_MS before the phase does, so the second admission call always fits.
 */
async function admitFor(deps: Deps, trigger: Trigger, opts: ScanOptions) {
  const wait = opts.sleep ?? sleep;
  const deadline = deps.now() + MAX_WAIT_MS;
  const waitEnd = deadline - ADMIT_CALL_RESERVE_MS;
  const request = async (input: Omit<Parameters<ScanStore['admit']>[0], 'deadline'>) => {
    const sentAt = deps.now();
    const result = await beforeDeadline(deps.now, deadline, () => deps.scan.admit({ ...input, deadline }));
    return { result, sentAt };
  };
  const pause = (until: number) => beforeDeadline(deps.now, deadline, () => wait(Math.min(until, waitEnd) - deps.now()));
  const closed = closedSlots(deps.now());
  if (trigger.kind === 'scheduled') {
    const slot = { id: slotKey(trigger.scheduleId, trigger.scheduledAt), scheduledAt: trigger.scheduledAt, closeAt: slotClose(trigger.scheduledAt), executionId: trigger.executionId };
    let r = await request({ mode: 'scheduled', slot, allowWait: true, closed });
    if (r.result.kind === 'blocked' && r.result.waitUntil) {
      await pause(r.result.waitUntil);
      r = await request({ mode: 'scheduled', slot, allowWait: false, closed: closedSlots(deps.now()) });
    }
    if (!r.result.manualPending || r.result.kind === 'admitted' || r.result.kind === 'failed') return r;
    const m = await request({ mode: 'manual', closed: [] });
    return m.result.kind === 'admitted' ? m : r;
  }
  let r = await request({ mode: 'manual', closed });
  if (r.result.kind === 'blocked' && r.result.reason === 'contention') {
    await pause(r.result.until);
    r = await request({ mode: 'manual', closed: [] });
  }
  return r;
}

export function reserveDispatch(deps: Deps, deadline: number): Promise<boolean> {
  const stop = Math.min(deadline, deps.now() + RESERVATION_BUDGET_MS);
  return beforeDeadline(deps.now, stop, () => deps.scan.reserveDispatch(stop)).catch(() => false);
}

async function recoverAlerts(deps: Deps, pending: number | undefined, deadline: number) {
  if (!pending || !canSend(deps) || !(await reserveDispatch(deps, deadline))) return;
  const left = deadline - deps.now();
  if (left > 0) return dispatch(deps, left).catch(() => undefined);
}

/** Run a scan end to end. Unknown store results are reconciled by a later worker. */
export async function runScan(deps: Deps, trigger: Trigger, opts: ScanOptions = {}): Promise<ScanReport> {
  let admission: Awaited<ReturnType<typeof admitFor>>;
  try {
    admission = await admitFor(deps, trigger, opts);
  } catch (e) {
    if (e instanceof DeadlineError) return { admission: 'failed', reason: 'deadline' };
    throw e;
  }
  const { result: admitted, sentAt } = admission;
  if (admitted.kind !== 'admitted') {
    const report: ScanReport = { admission: admitted.kind, ...('reason' in admitted ? { reason: admitted.reason } : {}) };
    const dispatched = await recoverAlerts(deps, admitted.outboxPending, deps.now() + DISPATCH_BUDGET_MS);
    return dispatched ? { ...report, dispatched } : report;
  }
  const lease = admitted.lease;
  const origin = { leaseKind: lease.trigger, ...(lease.slotId ? { slotId: lease.slotId } : {}) };
  // Use time at receipt for observation timestamps and time at send for the conservative
  // local deadline. Time spent waiting for admission may already have used the lease.
  const receivedAt = deps.now();
  const storeNow = () => lease.startedAt + (deps.now() - receivedAt);
  const deadline = sentAt + (lease.deadlineAt - lease.startedAt);
  let unknownWrite = false;
  const write = async <T>(work: () => Promise<T>): Promise<T> => {
    const result = await beforeDeadline(deps.now, deadline, () => {
      unknownWrite = true;
      return work();
    });
    unknownWrite = false;
    return result;
  };
  const finish = (reason: string, outcomes: Record<string, string> = {}, status: Record<string, string> = {}) =>
    write(() => deps.scan.finishFailure(lease, reason, outcomes, status));
  try {
    const report = await scanUnderLease(deps, lease, storeNow, deadline, finish, (commit) => write(() => deps.scan.commit(commit)));
    const dispatched = await recoverAlerts(deps, report.pendingAlerts ?? admitted.outboxPending, deps.now() + DISPATCH_BUDGET_MS);
    return { ...report, ...origin, ...(dispatched ? { dispatched } : {}) };
  } catch (e) {
    const timedOut = e instanceof DeadlineError;
    const settled = !unknownWrite && await finish(timedOut ? 'deadline' : 'internal').catch(() => false);
    if (settled) await recoverAlerts(deps, admitted.outboxPending, deps.now() + DISPATCH_BUDGET_MS);
    if (timedOut) return { ...origin, admission: 'admitted', runId: lease.runId, outcome: 'failed', reason: 'deadline' };
    throw e;
  }
}

interface Fetched {
  source: SourceName;
  outcome: string;
  /** An initialized source whose stored snapshot is gone and that has no usable body yet. */
  lost?: boolean;
  /** A usable body for an initialized source whose snapshot was lost: it must commit. */
  recovering?: boolean;
  input: SourceInput;
  /** Accepted bodies: the new snapshot. Others: the stored one, if any. */
  snapshot?: Snapshot;
  previous?: Snapshot;
  state: SourceState;
}

async function fetchSources(
  deps: Deps,
  read: Awaited<ReturnType<ScanStore['readForScan']>>,
  sources: SourcesState,
  enabled: Record<SourceName, boolean>,
  now: number,
  deadline: number,
): Promise<Fetched[]> {
  const raw: Record<SourceName, string | null> = { simplify: read.snapSimplify, vansh: read.snapVansh };
  const out = await Promise.all(
    SOURCES.map(async (source): Promise<Fetched> => {
      const prevState: SourceState = { ...(sources[source] ?? {}) };
      const snap = decodeSnapshot(raw[source], source);
      // An initialized snapshot that is missing or unreadable is never read as removal:
      // the last publication stays until this source returns a usable body (SPEC 6.6).
      const lostSnap = prevState.initializedAt !== undefined && !snap;
      if (!enabled[source]) {
        // A disabled source keeps no fetch history, so re-enabling it bootstraps afresh (SPEC 3).
        return { source, outcome: 'disabled', input: { source, status: 'disabled', rows: [] }, state: { outcome: 'disabled' } };
      }
      const keep = (outcome: string, extra: Partial<SourceState> = {}): Fetched => {
        if (lostSnap) {
          return {
            source,
            outcome: 'failed:snapshot-lost',
            lost: true,
            input: { source, status: 'failed', rows: [] },
            state: { ...prevState, ...extra, error: extra.error ?? prevState.error ?? 'snapshot-lost', outcome: 'failed:snapshot-lost', unconditional: true },
          };
        }
        return {
          source,
          outcome,
          input: { source, status: 'failed', rows: snap?.rows ?? [] },
          ...(snap ? { snapshot: snap } : {}),
          state: { ...prevState, ...extra, outcome },
        };
      };
      if (prevState.backoffUntil && now < prevState.backoffUntil) return keep('backoff');
      // A snapshot from another parse revision lacks derived evidence: refetch in full (SPEC 6.6).
      const conditional = snap && snap.etag && snap.parser === PARSE_REVISION && !prevState.unconditional ? snap.etag : undefined;
      const res = await fetchFeed(deps.feedUrls?.[source] ?? FEED_URL[source], { now, timeoutMs: Math.max(1, Math.min(FETCH_TIMEOUT_MS, deadline - deps.now())), ...(conditional ? { etag: conditional } : {}), ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) });
      const attempted = { lastAttemptAt: now };
      if (res.kind === 'failed') {
        const extra: Partial<SourceState> = { ...attempted, failedAt: now, error: res.code };
        if (res.backoffUntil) extra.backoffUntil = Math.max(res.backoffUntil, now + MIN_BACKOFF_MS);
        return keep(`failed:${res.code}`, { ...extra, unconditional: true });
      }
      if (res.kind === 'not-modified') {
        if (!snap) return keep('failed:http-304', { ...attempted, failedAt: now, error: 'http-304', unconditional: true });
        return {
          source,
          outcome: 'not-modified',
          input: { source, status: 'not-modified', rows: snap.rows },
          snapshot: snap,
          state: { ...prevState, ...attempted, outcome: 'not-modified', lastOkAt: now, count: snap.rows.length, unconditional: false },
        };
      }
      let parsed;
      try {
        parsed = parseBody(source, res.body);
      } catch (e) {
        const code = e instanceof FeedRejected ? e.code : 'parse';
        return keep(`failed:${code}`, { ...attempted, failedAt: now, error: code });
      }
      const shrink = shrinkCheck(parsed.activeVisible, prevState.initializedAt ? prevState.baseline : undefined, prevState.low, now);
      if (!shrink.ok) {
        const extra: Partial<SourceState> = { ...attempted, failedAt: now, error: shrink.code };
        if (shrink.low) extra.low = shrink.low;
        return keep(`failed:${shrink.code}`, extra);
      }
      const snapshot: Snapshot = { source, etag: res.etag ?? null, acceptedAt: now, baseline: parsed.activeVisible, parser: PARSE_REVISION, rows: parsed.rows };
      const { low: _low, error: _err, backoffUntil: _b, ...rest } = prevState;
      return {
        source,
        outcome: 'ok',
        ...(lostSnap ? { recovering: true } : {}),
        input: { source, status: 'accepted', rows: parsed.rows, ...(snap ? { previous: snap.rows } : {}) },
        snapshot,
        ...(snap ? { previous: snap } : {}),
        state: { ...rest, ...attempted, outcome: 'ok', lastOkAt: now, initializedAt: prevState.initializedAt ?? now, baseline: parsed.activeVisible, count: parsed.rows.length, unconditional: false },
      };
    }),
  );
  return out;
}

/** Source states to record when a scan ends without committing its bodies. */
function failureStates(inputs: Inputs, fetched: Fetched[], now: number, capacity: ReadonlySet<SourceName> = new Set()): SourcesState {
  const prev = sourcesState(inputs.read.status);
  const out: SourcesState = { ...prev };
  for (const f of fetched) {
    if (f.lost || f.outcome.startsWith('failed') || f.outcome === 'backoff') out[f.source] = f.state;
    else if (capacity.has(f.source)) {
      out[f.source] = { ...(prev[f.source] ?? {}), lastAttemptAt: now, failedAt: now, error: 'capacity', outcome: 'failed:capacity', unconditional: true };
    } else if (f.outcome !== 'disabled') {
      // A usable body that did not commit changes no validator, baseline or absence evidence.
      out[f.source] = { ...(prev[f.source] ?? {}), lastAttemptAt: now };
    }
  }
  return out;
}

/** Evaluate the complete next Redis read in its wire shape, including mutable-state capacity. */
export function proposalFits(
  commit: CommitInput,
  inputs: Inputs,
  store: ScanStore,
  limits: { proposal?: number; published?: number; read?: number } = {},
): { ok: true } | { ok: false; why: 'commit' | 'published' | 'read' } {
  const commitLimit = Math.min(limits.proposal ?? PROPOSAL_TARGET_BYTES, COMMIT_LIMIT_BYTES);
  if (store.commitBytes(commit) > commitLimit) return { ok: false, why: 'commit' };
  if (resultBytes(commit.published) > (limits.published ?? PUBLISHED_LIMIT_BYTES)) return { ok: false, why: 'published' };

  const { view, hides: oldHides, at: oldAt } = inputs.viewHashes;
  const { meta, subs, regs, states: oldStates, deliveries: oldDeliveries } = inputs.pushHashes;
  const hides = { ...oldHides }, at = { ...oldAt };
  for (const op of commit.hides) {
    if (op.op === 'move') {
      if (hides[op.actionId] !== undefined) hides[op.actionId] = op.oid;
    } else {
      delete hides[op.actionId];
      delete at[op.actionId];
    }
  }
  const states = { ...oldStates }, deliveries = { ...oldDeliveries };
  for (const op of commit.outbox) {
    if (op.state) {
      states[op.id] = op.state;
      deliveries[op.id] = op.meta;
    } else {
      delete states[op.id];
      delete deliveries[op.id];
    }
  }
  const snap = (next: string, stored: string | null) => next === '-' ? null : next || stored;
  const read =
    3 + // Opening bracket of each result array.
    resultBytes([snap(commit.snapSimplify, inputs.read.snapSimplify), snap(commit.snapVansh, inputs.read.snapVansh), commit.identity, commit.published]) +
    Math.max(16_000, hashBytes({ ...inputs.read.status, ...commit.status }) + 2048) +
    Math.max(SETTINGS_BYTES + 256, hashBytes(view) + 64) +
    Math.max(16 + 78 * HIDE_LIMIT, hashBytes(hides)) +
    Math.max(16 + 56 * HIDE_LIMIT, hashBytes(at)) +
    Math.max(256, hashBytes(meta) + 64) +
    Math.max(16 + (SUBSCRIPTION_BYTES + 70) * MAX_SUBSCRIPTIONS, hashBytes(subs)) +
    Math.max(16 + 106 * MAX_SUBSCRIPTIONS, hashBytes(regs)) +
    hashBytes(states) + hashBytes(deliveries);
  if (read > (limits.read ?? READ_TARGET_BYTES)) return { ok: false, why: 'read' };
  return { ok: true };
}

interface Inputs {
  read: Awaited<ReturnType<ScanStore['readForScan']>>;
  viewHashes: Awaited<ReturnType<Deps['view']['readHashes']>>;
  pushHashes: Awaited<ReturnType<Deps['push']['readHashes']>>;
  view: ViewState;
  push: PushState;
}

async function readInputs(deps: Deps): Promise<Inputs> {
  const [read, viewHashes, pushHashes] = await Promise.all([deps.scan.readForScan(), deps.view.readHashes(), deps.push.readHashes()]);
  return { read, viewHashes, pushHashes, view: parseView(viewHashes.view, viewHashes.hides, viewHashes.at), push: parsePush(pushHashes) };
}

/** Build the commit proposal for one choice of accepted fresh bodies (SPEC 13.1). */
function propose(
  lease: Lease,
  inputs: Inputs,
  fetched: Fetched[],
  accept: ReadonlySet<SourceName>,
  prior: IdentityState,
  profile: LoadedProfile | undefined,
  now: number,
): { commit: CommitInput; result: AdvanceResult } {
  // Follow the source policy read for this proposal: a source disabled since the fetch is
  // purged, and one enabled since then contributes nothing until the next scan. A source
  // still awaiting its purge counts as disabled even if it was turned back on (SPEC 3).
  const policy = usableSources(inputs.read.status);
  const current = fetched.map((f): Fetched => {
    if (!policy[f.source] && f.outcome !== 'disabled') {
      return { source: f.source, outcome: 'disabled', input: { source: f.source, status: 'disabled', rows: [] }, state: { outcome: 'disabled' } };
    }
    if (policy[f.source] && f.outcome === 'disabled') {
      return { source: f.source, outcome: 'failed:policy', input: { source: f.source, status: 'failed', rows: [] }, state: { ...f.state, outcome: 'failed:policy', unconditional: true } };
    }
    return f;
  });
  // Sources whose fresh body does not fit are treated as capacity failures on their old snapshot.
  const eff = current.map((f): Fetched => {
    if (f.outcome !== 'ok' || accept.has(f.source)) return f;
    const old = f.previous;
    return {
      source: f.source,
      outcome: 'failed:capacity',
      input: { source: f.source, status: 'failed', rows: old?.rows ?? [] },
      ...(old ? { snapshot: old } : {}),
      state: { ...(sourcesState(inputs.read.status)[f.source] ?? {}), lastAttemptAt: now, failedAt: now, error: 'capacity', outcome: 'failed:capacity', unconditional: true },
    };
  });
  // Openings at watchlist companies stay published past their boundary
  // while listed (SPEC 6.8). The commit fences settingsVersion, so this watchlist is in force.
  const watchlist = inputs.view.settings.watchlist;
  const result = advance(prior, eff.map((f) => f.input), now, randomUUID, (company) => onList(company, watchlist));
  const hidden = new Set(inputs.view.actions.map((a) => a.oid));
  const published = buildPublished([...result.cards, ...result.held]);
  const outboxOps = cancelDeliveries(
    [
      ...reconcileOutbox(inputs.push.outbox, result.merges, result.state),
      ...reserveAlerts({ cards: result.cards, discoveries: result.discoveries, identity: result.state, view: inputs.view, hidden, profile, subs: inputs.push.subs, now }),
    ],
    inputs.push.outbox,
    policy,
    new Set(published.cards.filter((c) => c.repostOf !== undefined).map((c) => c.oid)),
  );

  const snaps: Record<SourceName, string> = { simplify: '', vansh: '' };
  const states: SourcesState = {};
  for (const f of eff) {
    const st: SourceState = { ...f.state };
    if (f.outcome === 'disabled') snaps[f.source] = '-';
    else if (f.snapshot) {
      // Accepted bodies are new; others are re-encoded only when compaction changes them.
      const enc = encodeSnapshot(f.snapshot, result.hot);
      const stored = f.source === 'simplify' ? inputs.read.snapSimplify : inputs.read.snapVansh;
      if (enc !== stored) snaps[f.source] = enc;
    }
    if (result.rehydrate.has(f.source) && f.outcome === 'not-modified') st.unconditional = true;
    states[f.source] = st;
  }

  const prevPublished = decodePublished(inputs.read.published);
  const prevOids = new Set(prevPublished.cards.map((c) => c.oid));
  const changed = published.digest !== (inputs.read.status.digest ?? prevPublished.digest) || !inputs.read.published;
  const enabledList = SOURCES.filter((s) => policy[s]);
  const usableCount = eff.filter((f) => policy[f.source] && (f.outcome === 'ok' || f.outcome === 'not-modified')).length;
  const outcome = usableCount === 0 ? 'failed' : usableCount === enabledList.length ? 'done' : 'partial';

  const hides: CommitInput['hides'] = [];
  const mergeTo = new Map(result.merges.map((m) => [m.from, m.to]));
  const pruned = new Set(result.pruned);
  for (const a of inputs.view.actions) {
    const to = mergeTo.get(a.oid);
    if (to) hides.push({ op: 'move', actionId: a.actionId, oid: to });
    else if (pruned.has(a.oid)) hides.push({ op: 'drop', actionId: a.actionId, oid: a.oid });
  }

  const commit: CommitInput = {
    lease,
    versions: {
      pubVersion: Number(inputs.read.status.pubVersion ?? 0),
      policyVersion: Number(inputs.read.status.policyVersion ?? 0),
      settingsVersion: inputs.view.settings.version,
      hiddenVersion: inputs.view.hiddenVersion,
      subsVersion: inputs.push.subsVersion,
      outboxVersion: inputs.push.outboxVersion,
    },
    snapSimplify: snaps.simplify,
    snapVansh: snaps.vansh,
    identity: encodeIdentity(result.state),
    published: encodePublished(published),
    ...(changed || inputs.read.status.hideIndex !== '3' ? {
      hideCards: hideBuckets(published.cards, watchlist, inputs.view.settings.blocklist),
    } : {}),
    changed,
    outcome,
    usable: usableCount > 0 && usableCount === enabledList.length,
    sources: Object.fromEntries(eff.map((f) => [f.source, f.outcome])),
    // Held openings are never new (SPEC 6.8, 10.2).
    newCount: result.cards.filter((c) => !prevOids.has(c.oid) && c.repostOf === undefined).length,
    status: {
      digest: published.digest,
      sources: JSON.stringify(states),
      cards: String(published.cards.length),
      outboxPending: String(pendingAfter(inputs.push.outbox, outboxOps)),
      // Every source awaiting a purge is purged by this commit; the policy version fences it.
      ...(purgePending(inputs.read.status).length > 0 ? { purge: '[]' } : {}),
    },
    hides,
    outbox: outboxOps,
  };
  return { commit, result };
}

/** Cancel across the whole queue, using each delivery's post-merge identity (SPEC 3, 10.3). */
function cancelDeliveries(
  ops: OutboxOp[], outbox: Record<string, OutboxEntry>, usable: Record<SourceName, boolean>, reposts: ReadonlySet<string>,
): OutboxOp[] {
  const purge = SOURCES.some((s) => !usable[s]);
  if (!purge && !reposts.size) return ops;
  const byId = new Map(ops.map((o) => [o.id, o]));
  // An older delivery without a source list is treated as possibly affected by a purge.
  const withdrawn = (d: Delivery) => purge && (!Array.isArray(d.sources) || d.sources.some((s) => !usable[s]));
  for (const [id, e] of Object.entries(outbox)) {
    const op = byId.get(id);
    if ((op?.state ?? e.state) !== 'pending') continue;
    const d = op ? JSON.parse(op.meta) as Delivery : e.meta;
    if (!reposts.has(d.oid) && !withdrawn(d)) continue;
    byId.set(id, { id, state: 'cancelled', meta: slimDelivery(d) });
  }
  for (const op of ops) {
    if (!outbox[op.id] && op.state === 'pending' && withdrawn(JSON.parse(op.meta) as Delivery)) byId.delete(op.id);
  }
  return [...byId.values()];
}

/** Pending deliveries once the commit's outbox changes apply. */
export function pendingAfter(outbox: Record<string, OutboxEntry>, ops: readonly OutboxOp[]): number {
  const state = new Map(Object.entries(outbox).map(([id, e]) => [id, e.state as string]));
  for (const op of ops) {
    if (op.state === '') state.delete(op.id);
    else state.set(op.id, op.state);
  }
  let n = 0;
  for (const v of state.values()) if (v === 'pending') n++;
  return n;
}

/**
 * Choices of fresh bodies to try, most accepted first, Simplify preferred on a tie. A body
 * that recovers a lost snapshot is the only copy of that source, so every choice keeps it.
 */
function acceptChoices(fetched: Fetched[]): Set<SourceName>[] {
  const fresh = fetched.filter((f) => f.outcome === 'ok').map((f) => f.source);
  const required = fetched.filter((f) => f.recovering).map((f) => f.source);
  const choices: Set<SourceName>[] = [new Set(fresh)];
  if (fresh.length === 2) choices.push(new Set<SourceName>(['simplify']), new Set<SourceName>(['vansh']));
  if (fresh.length > 0) choices.push(new Set());
  return choices.filter((c) => required.every((s) => c.has(s)));
}

async function scanUnderLease(
  deps: Deps, lease: Lease, storeNow: () => number, deadline: number,
  finish: (reason: string, outcomes?: Record<string, string>, status?: Record<string, string>) => Promise<boolean>,
  commit: ScanStore['commit'],
): Promise<ScanReport> {
  const localDeadline = deadline - COMMIT_MARGIN_MS;
  const read = () => beforeDeadline(deps.now, localDeadline, () => readInputs(deps));
  let inputs = await read();
  const enabled = usableSources(inputs.read.status);
  const fetched = await beforeDeadline(deps.now, localDeadline, () => fetchSources(deps, inputs.read, sourcesState(inputs.read.status), enabled, storeNow(), localDeadline));
  const base = { admission: 'admitted' as const, runId: lease.runId };
  const lost = fetched.filter((f) => f.lost);
  if (lost.length > 0) {
    // Keep the last publication; record the attempt, error and any backoff (SPEC 6.6).
    const outcomes = Object.fromEntries(lost.map((f) => [f.source, f.outcome]));
    await finish('snapshot-lost', outcomes, { sources: JSON.stringify(failureStates(inputs, fetched, storeNow())) });
    return { ...base, outcome: 'failed', reason: 'snapshot-lost', sources: outcomes };
  }
  let profile: LoadedProfile | undefined;
  try {
    profile = loadProfile(deps.env.profileB64);
  } catch {
    profile = undefined;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const prior = decodeIdentity(inputs.read.identity);
    let chosen: CommitInput | undefined;
    const limits = {
      ...(deps.proposalBytes !== undefined ? { proposal: deps.proposalBytes } : {}),
      ...(deps.publishedBytes !== undefined ? { published: deps.publishedBytes } : {}),
      ...(deps.readBytes !== undefined ? { read: deps.readBytes } : {}),
    };
    for (const accept of acceptChoices(fetched)) {
      if (deps.now() >= localDeadline) break;
      const { commit } = propose(lease, inputs, fetched, accept, prior, profile, storeNow());
      if (proposalFits(commit, inputs, deps.scan, limits).ok) {
        chosen = commit;
        break;
      }
    }
    if (!chosen) {
      const reason = deps.now() >= localDeadline ? 'deadline' : 'capacity';
      const fresh = new Set(fetched.filter((f) => f.outcome === 'ok').map((f) => f.source));
      const states = failureStates(inputs, fetched, storeNow(), reason === 'capacity' ? fresh : new Set());
      const outcomes = Object.fromEntries([...fresh].map((s) => [s, `failed:${reason}`]));
      await finish(reason, outcomes, { sources: JSON.stringify(states) });
      return { ...base, outcome: 'failed', reason };
    }
    const r = await commit({ ...chosen, firstAttempt: attempt === 0 });
    if (r.kind === 'ok') {
      return { ...base, outcome: chosen.outcome, changed: chosen.changed, pubVersion: r.pubVersion, sources: chosen.sources, pendingAlerts: Number(chosen.status.outboxPending ?? 0) };
    }
    if (r.kind !== 'conflict' || attempt === 1) {
      if (r.kind !== 'fence') await finish(r.kind === 'conflict' ? 'state-conflict' : `invalid:${r.what}`, chosen.sources);
      return { ...base, outcome: 'failed', reason: r.kind === 'conflict' ? 'state-conflict' : r.kind };
    }
    // Refresh the user view and push inputs and rebuild once within the same lease.
    inputs = await read();
  }
  return { ...base, outcome: 'failed', reason: 'state-conflict' };
}
