/** Compressed values, source snapshots and identity encoding (SPEC 6.6, 13). */
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { compactRow, expandRow, type CompactRow, type Display, type Row } from './candidates.js';
import { emptyIdentity, type IdentityState } from './identity.js';
import type { LowTracker } from './candidates.js';
import type { SourceName } from './types.js';

export const SNAPSHOT_SCHEMA = 1;

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export function pack(value: unknown): string {
  return gzipSync(Buffer.from(JSON.stringify(value)), { level: 9 }).toString('base64');
}

export function unpack<T>(raw: string): T {
  return JSON.parse(gunzipSync(Buffer.from(raw, 'base64')).toString('utf8')) as T;
}

export interface Snapshot {
  source: SourceName;
  etag: string | null;
  acceptedAt: number;
  /** Active and visible count of the accepted body (shrink baseline). */
  baseline: number;
  /** The parse revision that produced the rows; absent before revisions were recorded. */
  parser?: number;
  rows: Row[];
}

interface SnapshotPayload {
  v: number;
  source: SourceName;
  etag: string | null;
  acceptedAt: number;
  baseline: number;
  parser?: number;
  rows: CompactRow[];
  display: Record<string, Display>;
}

/**
 * Encode a snapshot. Only members in `keepDisplay` keep their display payload; every other
 * row is stored compact (SPEC 6.6).
 */
export function encodeSnapshot(s: Snapshot, keepDisplay: ReadonlySet<string>): string {
  const display: Record<string, Display> = {};
  for (const r of s.rows) if (r.display && keepDisplay.has(r.member)) display[r.member] = r.display;
  const payload: SnapshotPayload = {
    v: SNAPSHOT_SCHEMA,
    source: s.source,
    etag: s.etag,
    acceptedAt: s.acceptedAt,
    baseline: s.baseline,
    ...(s.parser !== undefined ? { parser: s.parser } : {}),
    rows: [...s.rows].sort((a, b) => (a.member < b.member ? -1 : 1)).map(compactRow),
    display,
  };
  const text = JSON.stringify(payload);
  return gzipSync(Buffer.from(`${sha256(text)}\n${text}`), { level: 9 }).toString('base64');
}

/** Decode a snapshot, or undefined when it does not parse, match its digest or schema. */
export function decodeSnapshot(raw: string | null | undefined, source: SourceName): Snapshot | undefined {
  if (!raw) return undefined;
  try {
    const text = gunzipSync(Buffer.from(raw, 'base64')).toString('utf8');
    const nl = text.indexOf('\n');
    const digest = text.slice(0, nl);
    const body = text.slice(nl + 1);
    if (nl !== 64 || sha256(body) !== digest) return undefined;
    const p = JSON.parse(body) as SnapshotPayload;
    if (p.v !== SNAPSHOT_SCHEMA || p.source !== source || !Array.isArray(p.rows)) return undefined;
    const rows = p.rows.map((c) => {
      const r = expandRow(c);
      const d = p.display[r.member];
      return d ? { ...r, display: d } : r;
    });
    return { source, etag: typeof p.etag === 'string' ? p.etag : null, acceptedAt: p.acceptedAt, baseline: p.baseline, ...(typeof p.parser === 'number' ? { parser: p.parser } : {}), rows };
  } catch {
    return undefined;
  }
}

export function encodeIdentity(st: IdentityState): string {
  return pack(st);
}

export function decodeIdentity(raw: string | null | undefined): IdentityState {
  if (!raw) return emptyIdentity();
  const st = unpack<IdentityState>(raw);
  if (st.v !== 3) throw new Error('identity schema');
  return st;
}

/** Per-source status kept in the `status` hash (SPEC 9, 13). */
export interface SourceState {
  /** First accepted 200. */
  initializedAt?: number;
  lastOkAt?: number;
  lastAttemptAt?: number;
  /** Last outcome: ok, not-modified, failed:<code>, backoff or disabled. */
  outcome?: string;
  failedAt?: number;
  error?: string;
  backoffUntil?: number;
  /** Active and visible count of the last accepted body. */
  baseline?: number;
  low?: LowTracker;
  /** Candidate count currently in the snapshot. */
  count?: number;
  /** Force an unconditional GET on the next scan. */
  unconditional?: boolean;
}

export type SourcesState = Partial<Record<SourceName, SourceState>>;
