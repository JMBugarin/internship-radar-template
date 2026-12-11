import type { StatusResponse } from '../../lib/api-types.js';
import { SOURCE_LABEL, SOURCES } from '../../lib/types.js';
import { clock, countdown, when } from '../format.js';

const ACTIVE = new Set(['queued', 'running']);

function requestText(s: StatusResponse): string | undefined {
  const r = s.request;
  if (!r) return undefined;
  if (r.state === 'queued') return 'Refresh queued…';
  if (r.state === 'running') return 'Scanning…';
  if (r.finishedAt && s.now - r.finishedAt > 10 * 60_000) return undefined;
  if (r.state === 'done') return `Refresh done${r.newCount !== undefined ? `: ${r.newCount} new` : ''}`;
  if (r.state === 'partial') return `Refresh done with a source unavailable${r.newCount !== undefined ? `: ${r.newCount} new` : ''}`;
  return `Refresh failed${r.reason === 'request-expired' ? ': it did not start in time' : r.reason === 'budget' ? ': scan budget reached' : ''}`;
}

export function isBusy(s: StatusResponse | undefined): boolean {
  return !!s && (!!s.lease || (!!s.request && ACTIVE.has(s.request.state)));
}

export function StatusBar(props: { status?: StatusResponse; now: number; onRefresh: () => void; refreshError?: string }) {
  const s = props.status;
  if (!s) return <section class="status">Loading status…</section>;
  const cooling = s.cooldownEndsAt !== undefined && s.cooldownEndsAt > props.now;
  const busy = isBusy(s);
  const req = requestText(s);
  const capped = s.refreshesLeftToday === 0;
  const down = SOURCES.filter((src) => s.sources[src]?.state === 'unavailable');
  const never = SOURCES.filter((src) => s.sources[src]?.state === 'never');

  return (
    <section class="status" aria-live="polite">
      <div class="status-row">
        <div class="status-text">
          <span>{s.listingsUpdatedAt ? `Listings updated ${when(s.listingsUpdatedAt, props.now)}` : 'No listings yet'}</span>
          {s.lastRun && (
            <span>
              Last scan {when(s.lastRun.startedAt, props.now)} ({s.lastRun.outcome})
            </span>
          )}
          {s.lease && <span>Scanning now ({s.lease.trigger})…</span>}
          {req && !s.lease && <span class="req">{req}</span>}
          {s.nextScan && (
            <span>
              Next scan between {clock(s.nextScan.start)} and {clock(s.nextScan.end)}
            </span>
          )}
        </div>
        <button type="button" class="btn btn-refresh" onClick={props.onRefresh} disabled={cooling || busy || capped}>
          {busy ? 'Scanning…' : cooling ? `Refresh in ${countdown(s.cooldownEndsAt! - props.now)}` : capped ? 'Daily limit reached' : 'Refresh'}
        </button>
      </div>
      {capped && !cooling && <p class="banner">Daily refresh limit reached. Resets {when(s.dailyResetAt, props.now)} Pacific.</p>}
      {s.budgetResetAt && <p class="banner banner-warn">Scans paused for the free-tier budget until {when(s.budgetResetAt, props.now)}.</p>}
      {s.lastSlot?.state === 'missed' && (
        <p class="banner">The {clock(s.lastSlot.scheduledAt)} scheduled scan was missed ({s.lastSlot.reason ?? 'no delivery'}).</p>
      )}
      {props.refreshError && <p class="banner banner-warn">{props.refreshError}</p>}
      {down.map((src) => {
        const v = s.sources[src];
        return (
          <p key={src} class="banner banner-warn">
            {SOURCE_LABEL[src]} unavailable{v.failedAt ? ` since ${when(v.failedAt, props.now)}` : ''}
            {v.error ? ` (${v.error})` : ''}
            {v.lastGoodVisible ? '. Its last good results are still shown.' : '. None of its results are shown.'}
          </p>
        );
      })}
      {never.length > 0 && down.length === 0 && (
        <p class="banner">Waiting for the first scan of {never.map((src) => SOURCE_LABEL[src]).join(' and ')}.</p>
      )}
      {!s.profileOk && <p class="banner banner-warn">Profile unavailable: listings show without fit or explanations.</p>}
    </section>
  );
}
