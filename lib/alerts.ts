/** Alert reservation, merge reconciliation and dispatch (SPEC 10). */
import { randomUUID } from 'node:crypto';
import { sendNotification } from 'web-push';
import type { Deps } from './deps.js';
import { usableSources } from './policy.js';
import { decodePublished } from './publish.js';
import type { Card, IdentityState } from './identity.js';
import { keeps, loadProfile, onList, scoreOpening, type LoadedProfile } from './profile.js';
import { alertMessage, validEndpoint } from './push.js';
import type { Delivery, OutboxEntry, PushState, StoredSub } from './store-push.js';
import type { ViewState } from './store-view.js';
import { cardLive, onMain } from './view.js';

export const SEND_WINDOW_MS = 24 * 3_600_000;
export const SEND_TIMEOUT_MS = 5_000;
export const SEND_CONCURRENCY = 4;
export const MAX_DISPATCH_ENTRIES = 20;
/** Upper bound for one store call made while dispatching. */
export const STORE_CALL_MS = 2_000;
/** Time a delivery needs once claimed: the claim, the send and a possible removal. */
export const DELIVERY_RESERVE_MS = SEND_TIMEOUT_MS + 2 * STORE_CALL_MS;

export class DeadlineError extends Error {}

/** Settle with `p`, or reject once `ms` of wall-clock time has passed. */
export function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  if (ms <= 0) return Promise.reject(new DeadlineError('deadline'));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineError('deadline')), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** Do not start work after its phase ends, or use a reply that arrives after it. */
export async function beforeDeadline<T>(now: () => number, deadline: number, work: () => Promise<T>): Promise<T> {
  const left = deadline - now();
  if (left <= 0) throw new DeadlineError('deadline');
  const result = await withDeadline(work(), left);
  if (now() >= deadline) throw new DeadlineError('deadline');
  return result;
}

export interface OutboxOp {
  id: string;
  state: string;
  meta: string;
}

/** Whether a card may alert now: unexpired, not a repost, on Main, strong, unblocked and unhidden. */
export function alertEligible(card: Card, view: ViewState, hidden: ReadonlySet<string>, profile: LoadedProfile, now: number): boolean {
  if (now >= card.expiresAt || hidden.has(card.oid) || card.repostOf !== undefined) return false;
  const { watchlist, blocklist } = view.settings;
  if (onList(card.company, blocklist) || !onMain(card, watchlist)) return false;
  return scoreOpening(profile, card, watchlist, now).strong;
}

export function cardLocation(card: Card): string {
  const preferred = card.locs.find((l) => l.us && l.preferred) ?? card.locs.find((l) => l.us);
  return preferred?.text ?? '';
}

/**
 * Reserve one alert per newly discovered eligible opening, with a delivery per current
 * subscriber. Mutates `identity` with the reservation markers (SPEC 10.2).
 */
export function reserveAlerts(input: {
  cards: readonly Card[];
  discoveries: readonly string[];
  identity: IdentityState;
  view: ViewState;
  hidden: ReadonlySet<string>;
  profile: LoadedProfile | undefined;
  subs: Record<string, StoredSub>;
  now: number;
}): OutboxOp[] {
  const { identity, profile, now } = input;
  const subs = Object.entries(input.subs);
  if (!profile || subs.length === 0) return [];
  const byOid = new Map(input.cards.map((c) => [c.oid, c]));
  const ops: OutboxOp[] = [];
  for (const oid of input.discoveries) {
    const card = byOid.get(oid);
    const id = identity.ids[oid];
    if (!card || !id || id.alertId) continue;
    if (!alertEligible(card, input.view, input.hidden, profile, now)) continue;
    // The reservation window is fixed. The fenced claim applies the current card boundary.
    const sendBy = now + SEND_WINDOW_MS;
    const alertId = randomUUID();
    id.alertId = alertId;
    id.alertAt = now;
    const payload = alertMessage({ oid, company: card.company, title: card.title, location: cardLocation(card) });
    for (const [endpointHash, sub] of subs) {
      const d: Delivery = {
        id: `${alertId}:${endpointHash}`,
        alertId,
        oid,
        endpointHash,
        registrationId: sub.registrationId,
        sendBy,
        reservedAt: now,
        sources: [...card.sources],
        payload,
      };
      ops.push({ id: d.id, state: 'pending', meta: JSON.stringify(d) });
    }
  }
  return ops;
}

/**
 * Outbox changes for verified merges: deliveries move to the surviving identity. Per device,
 * keep at most the earliest pending delivery, and cancel all pending ones if either identity
 * already attempted that device. Also drop records of pruned identities.
 */
export function reconcileOutbox(outbox: Record<string, OutboxEntry>, merges: readonly { from: string; to: string }[], live: IdentityState): OutboxOp[] {
  const ops = new Map<string, OutboxOp>();
  const target = new Map(merges.map((m) => [m.from, m.to]));
  const resolve = (oid: string) => {
    let cur = oid;
    for (let i = 0; i < 8 && target.has(cur); i++) cur = target.get(cur)!;
    return cur;
  };
  const groups = new Map<string, { id: string; e: OutboxEntry }[]>();
  for (const [id, e] of Object.entries(outbox)) {
    const oid = resolve(e.meta.oid);
    if (!live.ids[oid]) {
      ops.set(id, { id, state: '', meta: '' });
      continue;
    }
    if (oid !== e.meta.oid) {
      const meta = { ...e.meta, oid };
      ops.set(id, { id, state: e.state, meta: JSON.stringify(meta) });
    }
    const k = `${oid}\u0000${e.meta.endpointHash}`;
    const list = groups.get(k) ?? [];
    list.push({ id, e });
    groups.set(k, list);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const attempted = list.some((x) => x.e.state === 'attempted');
    const pending = list.filter((x) => x.e.state === 'pending').sort((a, b) => a.e.meta.reservedAt - b.e.meta.reservedAt || (a.id < b.id ? -1 : 1));
    const cancel = attempted ? pending : pending.slice(1);
    for (const x of cancel) {
      const prev = ops.get(x.id);
      const meta = prev?.meta || x.e.raw;
      ops.set(x.id, { id: x.id, state: 'cancelled', meta: slim(meta) });
    }
  }
  return [...ops.values()];
}

function slim(meta: string): string {
  const { payload: _p, ...rest } = JSON.parse(meta) as Delivery;
  return JSON.stringify(rest);
}

export interface DispatchReport {
  sent: number;
  failed: number;
  cancelled: number;
  skipped: number;
}

export type SendFn = NonNullable<Deps['sendPush']>;

/** The default transport: web-push with a short timeout; redirects are failures. */
export function webPushSender(env: Deps['env']): SendFn | undefined {
  if (!env.vapidPublic || !env.vapidPrivate) return undefined;
  const subject = env.vapidSubject ?? 'https://localhost';
  return async (sub, payload) => {
    try {
      const res = await sendNotification(sub, payload, {
        TTL: 6 * 3600,
        timeout: SEND_TIMEOUT_MS,
        urgency: 'high',
        vapidDetails: { subject, publicKey: env.vapidPublic!, privateKey: env.vapidPrivate! },
      });
      return { status: res.statusCode };
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      return { status: typeof status === 'number' ? status : 0 };
    }
  };
}

/** Whether a push transport is configured; without one, dispatch is never started. */
export function canSend(deps: Deps): boolean {
  return !!(deps.sendPush ?? (deps.env.vapidPublic && deps.env.vapidPrivate));
}

/**
 * Drain pending deliveries within `budgetMs` of wall-clock time. Each is checked against
 * the current publication and view, claimed in the store, then sent once (SPEC 10.3). A
 * delivery is claimed only while enough time remains to finish it, and every store call
 * and send has its own wall-clock limit.
 */
export async function dispatch(deps: Deps, budgetMs: number): Promise<DispatchReport> {
  const report: DispatchReport = { sent: 0, failed: 0, cancelled: 0, skipped: 0 };
  const send = deps.sendPush ?? webPushSender(deps.env);
  const stop = Date.now() + budgetMs;
  const left = () => stop - Date.now();
  const store = <T>(p: Promise<T>) => withDeadline(p, Math.min(STORE_CALL_MS, left()));
  const push = await store(deps.push.read());
  const pending = Object.values(push.outbox).filter((e) => e.state === 'pending');
  if (pending.length === 0 || !send) return report;
  const [pub, view] = await store(Promise.all([deps.scan.readPublished(), deps.view.read()]));
  const published = decodePublished(pub.published);
  const usable = usableSources(pub.status);
  const cards = new Map(published.cards.map((c) => [c.oid, c]));
  const hidden = new Set(view.actions.map((a) => a.oid));
  const versions = {
    pubVersion: Number(pub.status.pubVersion ?? 0),
    hiddenVersion: view.hiddenVersion,
    settingsVersion: view.settings.version,
    policyVersion: Number(pub.status.policyVersion ?? 0),
  };
  const now = deps.now();
  let profile: LoadedProfile | undefined;
  try {
    profile = loadProfile(deps.env.profileB64);
  } catch {
    profile = undefined;
  }

  const queue = [...pending].sort((a, b) => a.meta.reservedAt - b.meta.reservedAt).slice(0, MAX_DISPATCH_ENTRIES);
  const worker = async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      if (left() < STORE_CALL_MS) {
        report.skipped++;
        continue;
      }
      const card = cards.get(e.meta.oid);
      const sub = push.subs[e.meta.endpointHash];
      const removed =
        !card ||
        !cardLive(card, view.settings.watchlist, now) ||
        hidden.has(card.oid) ||
        card.repostOf !== undefined ||
        onList(card.company, view.settings.blocklist) ||
        card.sources.some((s) => !usable[s]) ||
        (e.meta.sources ?? []).some((s) => !usable[s]) ||
        !profile;
      if (removed || !sub || !validEndpoint(sub.endpoint)) {
        const r = await store(deps.push.settle(e, versions, 'cancel')).catch(() => 'timeout' as const);
        if (r === 'limit') return;
        if (r === 'cancelled') report.cancelled++;
        else report.skipped++;
        continue;
      }
      // Claim only with time left to finish the send; an unknown claim result is never
      // followed by a send (at most once).
      if (left() < DELIVERY_RESERVE_MS) {
        report.skipped++;
        continue;
      }
      const deadline = keeps(card, view.settings.watchlist) ? e.meta.sendBy : Math.min(e.meta.sendBy, card.expiresAt);
      const r = await store(deps.push.settle(e, versions, 'claim', deadline)).catch(() => 'timeout' as const);
      if (r === 'limit') return;
      if (r !== 'claimed') {
        if (r === 'cancelled' || r === 'expired') report.cancelled++;
        else report.skipped++;
        continue;
      }
      // Text comes from the current card, never a stale reservation (SPEC 3, 10.3).
      const payload = alertMessage({ oid: card.oid, company: card.company, title: card.title, location: cardLocation(card) });
      const res = await withDeadline(send({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload)), Math.min(SEND_TIMEOUT_MS, left() - STORE_CALL_MS)).catch(() => ({ status: 0 }));
      if (res.status >= 200 && res.status < 300) report.sent++;
      else {
        report.failed++;
        if (res.status === 404 || res.status === 410) await store(deps.push.unsubscribe(e.meta.endpointHash, e.meta.registrationId)).catch(() => false);
      }
    }
  };
  await Promise.all(Array.from({ length: SEND_CONCURRENCY }, worker));
  return report;
}

export type { PushState };
