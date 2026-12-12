/** JSON shapes exchanged between the API and the browser. No server-only data appears here. */
import type { FlagCode, Platform, SourceName, Specialty } from './types.js';

export interface ItemLocation {
  text: string;
  state?: string;
  remote: boolean;
  preferred: boolean;
  us: boolean;
}

export interface Item {
  oid: string;
  company: string;
  title: string;
  locations: ItemLocation[];
  terms: string[];
  specialty: Specialty;
  platform: Platform;
  /** Validated employer (or shortlink) URL; absent means "No valid link". */
  applyUrl?: string;
  sources: SourceName[];
  /** Source posting date (ms), when a source states one. */
  postedAt?: number;
  /** A repost: the earliest posting date (ms) of the closed listing it re-lists (SPEC 6.9). */
  repostOf?: number;
  firstSeenAt: number;
  /** The opening's 72-hour boundary (age reference + 72 h). Past it, only a `keep` item stays. */
  expiresAt: number;
  /**
   * A watchlist company lists it, so it stays past `expiresAt` and from then on is a held
   * "Still open" opening until a scan no longer finds it listed (SPEC 6.8).
   */
  keep?: boolean;
  fresh: boolean;
  watchlist: boolean;
  tier: 1 | 2 | 3 | 4;
  fit?: number;
  strong?: boolean;
  explanation?: string;
  flags: { code: FlagCode; text: string }[];
}

export interface ListingsResponse {
  now: number;
  version: number;
  hiddenVersion: number;
  settingsVersion: number;
  /** Source policy version; a change means cards may have been withdrawn (SPEC 3). */
  policyVersion: number;
  listingsUpdatedAt?: number;
  profileOk: boolean;
  main: Item[];
  outOfState: Item[];
  hidden: Item[];
}

export type SourceOutcome = string; // ok | not-modified | failed:<code> | backoff | disabled

export interface RunSummary {
  runId: string;
  trigger: 'scheduled' | 'manual';
  startedAt: number;
  finishedAt?: number;
  outcome: string;
  reason?: string;
  sources?: Partial<Record<SourceName, SourceOutcome>>;
  changed?: boolean;
  newCount?: number;
}

export interface SourceView {
  state: 'ok' | 'unavailable' | 'never' | 'disabled';
  lastOkAt?: number;
  lastAttemptAt?: number;
  failedAt?: number;
  error?: string;
  retryAfter?: number;
  count?: number;
  /** The last good results from this source are still shown. */
  lastGoodVisible: boolean;
}

export interface RequestView {
  id: string;
  /** queued | running | done | partial | failed */
  state: string;
  requestedAt: number;
  finishedAt?: number;
  reason?: string;
  changed?: boolean;
  newCount?: number;
}

export interface SlotView {
  scheduledAt: number;
  /** pending | running | covered | done | partial | failed | missed | late */
  state: string;
  reason?: string;
}

export interface StatusResponse {
  now: number;
  version: number;
  hiddenVersion: number;
  settingsVersion: number;
  policyVersion: number;
  listingsUpdatedAt?: number;
  lastRun?: RunSummary;
  lease?: { trigger: string; startedAt: number };
  /** The pending request, or the one asked for with ?request=. */
  request?: RequestView;
  cooldownEndsAt?: number;
  refreshesLeftToday: number;
  dailyResetAt: number;
  budgetResetAt?: number;
  nextScan: { start: number; end: number };
  lastSlot?: SlotView;
  sources: Record<SourceName, SourceView>;
  profileOk: boolean;
}

export interface SettingsBody {
  version: number;
  watchlist: string[];
  blocklist: string[];
}

export interface HideResponse {
  actionId: string;
  hiddenVersion: number;
  /** False when the opening was already hidden: the version may include other devices' changes. */
  created: boolean;
}

export interface UnhideResponse {
  removed: number;
  hiddenVersion: number;
  /** The opening, when known, and whether another action still hides it. */
  oid?: string;
  hidden?: boolean;
}

export interface RefreshResponse {
  requestId?: string;
  cooldownEndsAt?: number;
  error?: string;
  retryAt?: number;
  resetAt?: number;
}
