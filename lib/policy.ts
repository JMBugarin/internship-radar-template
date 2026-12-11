/** Source policy and per-source status kept in the `status` hash (SPEC 3, 9). */
import type { SourcesState } from './codec.js';
import { SOURCES, type SourceName } from './types.js';

/** Enabled-source flags; a source is enabled unless the operator turned it off. */
export function enabledSources(status: Record<string, string>): Record<SourceName, boolean> {
  let flags: Partial<Record<SourceName, boolean>> = {};
  try {
    flags = status.enabled ? (JSON.parse(status.enabled) as Partial<Record<SourceName, boolean>>) : {};
  } catch {
    flags = {};
  }
  return Object.fromEntries(SOURCES.map((s) => [s, flags[s] !== false])) as Record<SourceName, boolean>;
}

/** Sources turned off since their last fenced purge; they stay out until purged (SPEC 3). */
export function purgePending(status: Record<string, string>): SourceName[] {
  try {
    const list = status.purge ? (JSON.parse(status.purge) as unknown) : [];
    return Array.isArray(list) ? SOURCES.filter((s) => list.includes(s)) : [];
  } catch {
    return [];
  }
}

/** Sources whose data may be read or used now: enabled and not awaiting a purge. */
export function usableSources(status: Record<string, string>): Record<SourceName, boolean> {
  const on = enabledSources(status);
  const purge = purgePending(status);
  return Object.fromEntries(SOURCES.map((s) => [s, on[s] && !purge.includes(s)])) as Record<SourceName, boolean>;
}

export function sourcesState(status: Record<string, string>): SourcesState {
  try {
    return status.sources ? (JSON.parse(status.sources) as SourcesState) : {};
  } catch {
    return {};
  }
}
