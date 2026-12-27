import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { BusinessResponse } from '../lib/biz/types.js';
import type { Item, ListingsResponse, StatusResponse } from '../lib/api-types.js';
import { compareScored } from '../lib/order.js';
import { api, HttpError, setUnauthorizedHandler, Unauthorized } from './api.js';
import { isBusy, StatusBar } from './components/StatusBar.js';
import { type Filters, filtersToSearch, parseFilters } from './filters.js';
import { BusinessPage } from './business.js';
import { HiddenPage, ListPage, Login, SettingsPage } from './pages.js';
import { when } from './format.js';
import { navigate, onRoute, replaceSearch } from './router.js';

type Auth = 'unknown' | 'in' | 'out';
interface Toast {
  text: string;
  undo?: () => void;
  until: number;
}

const POLL_IDLE = 120_000;
const POLL_BUSY = 20_000;
/** Busy polling lasts at most ten minutes per request (SPEC 8.4). */
const BUSY_WINDOW = 10 * 60_000;
const TOAST_MS = 10_000;

/** Server time from the last response plus local elapsed time. */
let skew = 0;
const serverNow = () => Date.now() + skew;
function syncClock(serverTime: number): void {
  skew = serverTime - Date.now();
}

/** Server time before which a refused read is not retried (SPEC 13.2). Kept in memory. */
const readHold = { status: 0, listings: 0 };
function heldUntil(error: unknown): number | undefined {
  if (!(error instanceof HttpError) || error.status !== 429) return;
  const body = error.body as { error?: unknown; resetAt?: unknown; now?: unknown } | undefined;
  if (typeof body?.now === 'number') syncClock(body.now);
  return body?.error === 'read-limit' && typeof body.resetAt === 'number' ? body.resetAt : serverNow() + POLL_IDLE;
}

/** Visible tabs on this device share status results and sign-outs over a broadcast channel. */
const channel: BroadcastChannel | undefined = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('radar-status');
type Message = { type: 'status'; status: StatusResponse; requestId?: string } | { type: 'signed-out' };

/** A poll by any tab within this window, for the same request, stands in for this tab's poll. */
const SHARED_POLL_MS = 5_000;
/**
 * The last status this tab saw, from its own poll or a peer's broadcast. Kept in memory:
 * the theme is the only localStorage entry (SPEC 11).
 */
const lastSeen = { at: 0, requestId: '' };
function noteSeen(requestId: string | undefined): void {
  lastSeen.at = Date.now();
  lastSeen.requestId = requestId ?? '';
}

/**
 * Run `poll` as this device's only status poller for the moment: one tab polls at a time
 * (Web Locks) and broadcasts before releasing the lock, and a poll a peer just shared for
 * the same request is reused.
 */
async function asPollOwner<T>(requestId: string | undefined, poll: () => Promise<T>, share: (v: T) => void): Promise<T | 'shared'> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  const run = async (): Promise<T | 'shared'> => {
    const recent = Date.now() - lastSeen.at < SHARED_POLL_MS && lastSeen.at <= Date.now() && lastSeen.requestId === (requestId ?? '');
    if (recent) return 'shared';
    const v = await poll();
    share(v);
    return v;
  };
  if (!locks) return run();
  let out: T | 'shared' = 'shared';
  await locks.request('radar-status-poll', { ifAvailable: true }, async (lock) => {
    if (lock) out = await run();
  });
  return out;
}

/** Main holds a preferred area, an unclear location or a watchlist company (the server's rule). */
function onMain(item: Item): boolean {
  return item.locations.some((l) => l.us && l.preferred) || item.flags.some((f) => f.code === 'location-unclear') || item.watchlist;
}

/** Move one opening into or out of Hidden in loaded data, leaving everything else as it was. */
function place(d: ListingsResponse, oid: string, hidden: boolean): ListingsResponse {
  if (hidden) {
    const item = [...d.main, ...d.outOfState].find((i) => i.oid === oid);
    if (!item) return d;
    return { ...d, main: d.main.filter((i) => i.oid !== oid), outOfState: d.outOfState.filter((i) => i.oid !== oid), hidden: [item, ...d.hidden].sort(compareScored) };
  }
  const item = d.hidden.find((i) => i.oid === oid);
  if (!item) return d;
  const rest = { ...d, hidden: d.hidden.filter((i) => i.oid !== oid) };
  return onMain(item) ? { ...rest, main: [item, ...rest.main].sort(compareScored) } : { ...rest, outOfState: [item, ...rest.outOfState].sort(compareScored) };
}

const NAV: [string, string][] = [
  ['/', 'Main'],
  ['/out-of-state', 'Out of State'],
  ['/hidden', 'Hidden'],
  ['/business', 'Business'],
  ['/settings', 'Settings'],
];

function actionError(error: unknown, fallback: string): string {
  if (!(error instanceof HttpError) || !error.body || typeof error.body !== 'object' || !('error' in error.body)) return fallback;
  const body = error.body;
  if (body.error === 'stale') return 'That opening changed. Checking the latest listings.';
  if (body.error === 'hide-limit') return 'Hidden is full. Unhide an opening to make room.';
  if (error.status === 429 && body.error === 'read-limit') {
    const next = 'resetAt' in body && typeof body.resetAt === 'number' ? ` Try again ${when(body.resetAt, serverNow())} Pacific.` : ' Try again later.';
    return 'Read limit reached.' + next;
  }
  return fallback;
}

export function App(props: { onGuest: (board?: BusinessResponse) => void }) {
  const [auth, setAuth] = useState<Auth>('unknown');
  const [path, setPath] = useState(location.pathname);
  /** The business tab reads only the business board: no software listings, no status polls. */
  const onBiz = path === '/business';
  const authRef = useRef<Auth>('unknown');
  authRef.current = auth;
  const [filters, setFilters] = useState<Filters>(() => parseFilters(location.search));
  const [data, setData] = useState<ListingsResponse>();
  const [moves, setMoves] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [status, setStatus] = useState<StatusResponse>();
  const [now, setNow] = useState(serverNow());
  const requestRef = useRef<{ id: string; at: number } | undefined>(undefined);
  const [toast, setToast] = useState<Toast>();
  /** Server time until which a refused listings read is held, shown while nothing is loaded. */
  const [listingsHeld, setListingsHeld] = useState<number>();
  const [refreshError, setRefreshError] = useState<string>();
  const dataRef = useRef<ListingsResponse | undefined>(undefined);
  dataRef.current = data;
  const statusRef = useRef<StatusResponse | undefined>(undefined);
  statusRef.current = status;
  /**
   * Session generation: advanced on sign-in, sign-out and any 401. A private response
   * is applied only if no such change happened while it was in flight (SPEC 12).
   */
  const genRef = useRef(0);
  /** Request an immediate status poll through the ordinary owner. */
  const pollRef = useRef<(() => void) | undefined>(undefined);

  const stale = useRef(false);
  const dropPrivate = useCallback(() => {
    genRef.current++;
    stale.current = false;
    requestRef.current = undefined;
    dataRef.current = undefined;
    readHold.status = readHold.listings = 0;
    setListingsHeld(undefined);
    setMoves(new Map());
    setData(undefined);
    setStatus(undefined);
    setToast(undefined);
    setAuth('out');
  }, []);
  const signedOut = useCallback(() => {
    // Drop every in-memory listing on sign-out or any 401, here and in other tabs (SPEC 12).
    dropPrivate();
    channel?.postMessage({ type: 'signed-out' } satisfies Message);
  }, [dropPrivate]);
  useEffect(() => setUnauthorizedHandler(signedOut), [signedOut]);
  useEffect(() => {
    const onMessage = (e: MessageEvent<Message>) => {
      if (e.data?.type === 'signed-out') dropPrivate();
    };
    channel?.addEventListener('message', onMessage);
    return () => channel?.removeEventListener('message', onMessage);
  }, [dropPrivate]);

  useEffect(
    () =>
      onRoute(() => {
        setPath(location.pathname);
        setFilters(parseFilters(location.search));
      }),
    [],
  );

  const readListings = useCallback(async (gen: number) => {
    // A refused read waits for its reset, with or without loaded data; a timer or the next
    // status poll after it retries.
    if (serverNow() < readHold.listings) return;
    try {
      const d = await api.listings();
      if (gen !== genRef.current) return;
      setListingsHeld(undefined);
      const loaded = dataRef.current;
      if (loaded && (loaded.version > d.version || loaded.hiddenVersion > d.hiddenVersion ||
        loaded.settingsVersion > d.settingsVersion || loaded.policyVersion > d.policyVersion)) return;
      dataRef.current = d;
      syncClock(d.now);
      setNow(serverNow());
      setData(d);
      setAuth('in');
    } catch (e) {
      const until = heldUntil(e);
      if (until !== undefined && gen === genRef.current) {
        readHold.listings = until;
        setListingsHeld(until);
      }
      if (!(e instanceof Unauthorized)) throw e;
    }
  }, []);

  const reading = useRef<{ gen: number; promise: Promise<void> } | undefined>(undefined);
  const loadListings = useCallback(() => {
    if (location.pathname === '/business') {
      stale.current = true;
      return Promise.resolve();
    }
    stale.current = false;
    const gen = genRef.current;
    if (reading.current?.gen === gen) return reading.current.promise;
    const promise = readListings(gen).finally(() => {
      if (reading.current?.gen === gen) reading.current = undefined;
    });
    reading.current = { gen, promise };
    return promise;
  }, [readListings]);

  // The first software read decides whether a session exists. On the business tab the board
  // read decides instead: a 401 there signs out.
  useEffect(() => {
    if (onBiz) {
      if (authRef.current === 'unknown') setAuth('in');
      return;
    }
    if ((dataRef.current && !stale.current) || authRef.current === 'out') return;
    const gen = genRef.current;
    loadListings().catch(() => {
      if (gen === genRef.current) setAuth('in');
    });
  }, [onBiz, loadListings]);

  // The login succeeded, so the session exists even if the first read is refused.
  const signedIn = useCallback(() => {
    genRef.current++;
    setAuth('in');
    if (location.pathname === '/business') return Promise.resolve();
    return loadListings().catch(() => undefined);
  }, [loadListings]);

  // With nothing loaded, retry a refused listings read when its hold ends.
  useEffect(() => {
    if (listingsHeld === undefined || auth !== 'in' || onBiz) return;
    const id = setTimeout(() => {
      if (!dataRef.current) void loadListings().catch(() => undefined);
    }, Math.min(Math.max(0, listingsHeld - serverNow()) + 50, 2 ** 31 - 1));
    return () => clearTimeout(id);
  }, [listingsHeld, auth, onBiz, loadListings]);

  // Status polling: 120 s while visible, 20 s for up to ten minutes while a request is active,
  // paused when hidden, and shared with other visible tabs on this device.
  useEffect(() => {
    if (auth !== 'in' || onBiz) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const intervalFor = (s: StatusResponse) => {
      const r = requestRef.current;
      const active = isBusy(s) && (!r || serverNow() - r.at < BUSY_WINDOW);
      return active ? POLL_BUSY : POLL_IDLE;
    };
    const apply = (s: StatusResponse) => {
      syncClock(s.now);
      setNow(serverNow());
      setStatus(s);
      if (s.request?.id === requestRef.current?.id && s.request &&
        ['done', 'partial', 'failed'].includes(s.request.state)) requestRef.current = undefined;
      const d = dataRef.current;
      if (
        !d ||
        d.version < s.version ||
        d.hiddenVersion < s.hiddenVersion ||
        d.settingsVersion < s.settingsVersion ||
        d.policyVersion < s.policyVersion
      ) {
        void loadListings().catch(() => undefined);
      }
    };
    const schedule = (ms: number) => {
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(tick, ms);
    };
    let polling = false;
    let urgent = false;
    const tick = async () => {
      clearTimeout(timer);
      if (stopped || document.hidden || polling || location.pathname === '/business') return;
      polling = true;
      const gen = genRef.current;
      // The receipt and busy indicator both expire after ten minutes.
      if (requestRef.current && serverNow() - requestRef.current.at >= BUSY_WINDOW) requestRef.current = undefined;
      const selection = requestRef.current;
      const requestId = selection?.id;
      const current = () => !stopped && gen === genRef.current && selection === requestRef.current;
      const immediate = urgent;
      urgent = false;
      let next = POLL_IDLE;
      if (serverNow() < readHold.status) {
        polling = false;
        schedule(readHold.status - serverNow());
        return;
      }
      try {
        const s = await asPollOwner(
          requestId,
          () => api.status(requestId),
          (v) => {
            if (!current()) return;
            noteSeen(requestId);
            channel?.postMessage({ type: 'status', status: v, ...(requestId ? { requestId } : {}) } satisfies Message);
          },
        );
        if (s === 'shared') {
          // Another tab is polling or just polled; its broadcast resets this timer.
          const seenForRequest = lastSeen.at > 0 && lastSeen.requestId === (requestId ?? '') && Date.now() - lastSeen.at < SHARED_POLL_MS;
          next = immediate && !seenForRequest ? 500 : statusRef.current ? intervalFor(statusRef.current) : SHARED_POLL_MS + 500;
          urgent ||= immediate && !seenForRequest;
        } else if (current()) {
          apply(s);
          next = intervalFor(s);
        }
      } catch (e) {
        // Keep the last good data on a transient error. A refused read waits for its reset.
        const until = heldUntil(e);
        if (until !== undefined) {
          readHold.status = until;
          next = Math.max(POLL_IDLE, until - serverNow());
        }
      } finally {
        polling = false;
      }
      schedule(urgent && next !== 500 ? 0 : next);
    };
    const onMessage = (e: MessageEvent<Message>) => {
      const m = e.data;
      if (stopped || document.hidden || m?.type !== 'status' || typeof m.status?.now !== 'number') return;
      // A peer's result for a different request keeps this tab's own request view, and this
      // tab keeps its own schedule so that request is still followed.
      const mine = requestRef.current?.id;
      if (m.requestId !== mine) {
        const prev = statusRef.current;
        const merged: StatusResponse = { ...m.status };
        if (mine && prev?.request?.id === mine) merged.request = prev.request;
        else delete merged.request;
        apply(merged);
        return;
      }
      noteSeen(m.requestId);
      apply(m.status);
      schedule(intervalFor(m.status));
    };
    const onFocus = () => {
      if (!document.hidden) {
        setNow(serverNow());
        tick();
      }
    };
    pollRef.current = () => {
      urgent = true;
      if (!polling) void tick();
    };
    channel?.addEventListener('message', onMessage);
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('pageshow', onFocus);
    window.addEventListener('focus', onFocus);
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
      pollRef.current = undefined;
      channel?.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('pageshow', onFocus);
      window.removeEventListener('focus', onFocus);
    };
  }, [auth, onBiz, loadListings]);

  // Recheck at the earliest displayed expiry and at the next 24-hour New boundary.
  useEffect(() => {
    if (!data) return;
    const all = [...data.main, ...data.outOfState, ...data.hidden];
    const times = all.flatMap((i) => [i.expiresAt, i.firstSeenAt + 24 * 3_600_000]).filter((t) => t > now);
    if (times.length === 0) return;
    const id = setTimeout(() => setNow(serverNow()), Math.min(Math.min(...times) - now + 50, 2 ** 31 - 1));
    return () => clearTimeout(id);
  }, [data, now]);

  // Clock for countdowns and client-side expiry.
  useEffect(() => {
    const cooling = status?.cooldownEndsAt !== undefined && status.cooldownEndsAt > now;
    const id = setInterval(() => setNow(serverNow()), cooling || toast ? 1_000 : 30_000);
    return () => clearInterval(id);
  }, [status, toast, now]);

  useEffect(() => {
    if (toast && toast.until <= now) setToast(undefined);
  }, [toast, now]);

  const changeFilters = (f: Filters) => {
    setFilters(f);
    replaceSearch(filtersToSearch(f));
  };

  const refresh = async () => {
    setRefreshError(undefined);
    const gen = genRef.current;
    try {
      const r = await api.refresh();
      if (gen !== genRef.current) return;
      if (r.requestId) requestRef.current = { id: r.requestId, at: serverNow() };
    } catch (e) {
      if (gen !== genRef.current) return;
      if (e instanceof HttpError) {
        const body = (e.body ?? {}) as { error?: string; requestId?: string; resetAt?: number; retryAt?: number };
        if (body.error === 'refresh-pending' && body.requestId) requestRef.current = { id: body.requestId, at: serverNow() };
        else if (body.error === 'daily-limit') setRefreshError(`Daily refresh limit reached. Resets ${body.resetAt ? when(body.resetAt, serverNow()) : 'at midnight'} Pacific. Scheduled scans continue.`);
        else if (body.error === 'scan-budget') setRefreshError(`Scan budget reached until ${body.resetAt ? when(body.resetAt, serverNow()) : 'later'}. The last results stay visible.`);
        else if (body.error === 'cooldown') setRefreshError('Refresh is cooling down.');
        else setRefreshError('Refresh could not be queued.');
      } else if (!(e instanceof Unauthorized)) {
        setRefreshError('Refresh could not be queued.');
      }
    }
    pollRef.current?.();
  };

  // Pending moves affect only the projection. Removing one restores the latest server data,
  // including changes from polls and other in-flight actions.
  const visibleData = data && moves.size ? {
    ...data,
    main: data.main.filter((i) => !moves.get(i.oid)),
    outOfState: data.outOfState.filter((i) => !moves.get(i.oid)),
    hidden: [...data.hidden.filter((i) => moves.get(i.oid) !== false),
      ...[...data.main, ...data.outOfState].filter((i) => moves.get(i.oid))].sort(compareScored),
  } : data;

  const notify = (text: string) => setToast({ text, until: serverNow() + TOAST_MS });
  const reloadAfterAction = async (gen: number) => {
    try {
      await loadListings();
    } catch (e) {
      if (gen === genRef.current) notify(actionError(e, 'Listings could not be refreshed.'));
    }
  };
  /**
   * Show a server-confirmed placement at once. The local version advances only when this
   * request made the single change since the loaded data; otherwise the intervening
   * changes are fetched, and a refused fetch keeps the confirmed placement until a later
   * poll reloads (SPEC 11.3).
   */
  const confirm = async (gen: number, oid: string, hidden: boolean, made: boolean, hiddenVersion: number) => {
    const d = dataRef.current;
    if (d && hiddenVersion < d.hiddenVersion) return;
    if (!d || ![...d.main, ...d.outOfState, ...d.hidden].some((item) => item.oid === oid)) return reloadAfterAction(gen);
    const inSync = made && hiddenVersion === d.hiddenVersion + 1;
    const next = { ...place(d, oid, hidden), hiddenVersion: inSync ? hiddenVersion : d.hiddenVersion };
    dataRef.current = next;
    setData(next);
    if (!inSync && hiddenVersion > d.hiddenVersion) await reloadAfterAction(gen);
  };
  const mutate = async (item: Item, hiding: boolean, actionId?: string) => {
    if (moves.has(item.oid)) return;
    const gen = genRef.current;
    setMoves((previous) => new Map(previous).set(item.oid, hiding));
    try {
      if (hiding) {
        const r = await api.hide(item.oid);
        if (gen !== genRef.current) return;
        await confirm(gen, item.oid, true, r.created, r.hiddenVersion);
        if (gen === genRef.current) setToast({ text: `Hidden: ${item.company}`, until: serverNow() + TOAST_MS,
          undo: () => { setToast(undefined); void mutate(item, false, r.actionId); } });
      } else {
        const r = actionId ? await api.unhide(actionId) : await api.unhideOid(item.oid);
        if (gen !== genRef.current) return;
        if (r.oid && r.hidden !== undefined) await confirm(gen, r.oid, r.hidden, r.removed > 0, r.hiddenVersion);
        else await reloadAfterAction(gen);
      }
    } catch (e) {
      if (gen !== genRef.current || e instanceof Unauthorized) return;
      notify(actionError(e, hiding ? 'Could not hide this opening.' : 'Could not restore this opening.'));
      if (e instanceof HttpError && e.body && typeof e.body === 'object' && 'error' in e.body && e.body.error === 'stale') {
        await reloadAfterAction(gen);
      }
    } finally {
      if (gen === genRef.current) setMoves((previous) => {
        const next = new Map(previous);
        next.delete(item.oid);
        return next;
      });
    }
  };

  if (auth === 'unknown') return <p class="loading">Loading…</p>;
  if (auth === 'out') return <Login onDone={(role) => (role === 'guest' ? props.onGuest() : signedIn())} />;

  const page = path === '/out-of-state' ? 'oos' : path === '/hidden' ? 'hidden' : path === '/settings' ? 'settings' : path === '/business' ? 'business' : 'main';
  return (
    <div class="app">
      <header class="top">
        <h1>Internship Radar</h1>
        <nav>
          {NAV.map(([href, label]) => (
            <a key={href} href={href} aria-current={location.pathname === href ? 'page' : undefined} onClick={(e) => { e.preventDefault(); navigate(href + (href === '/' || href === '/out-of-state' ? filtersToSearch(filters) : '')); }}>
              {label}
            </a>
          ))}
        </nav>
      </header>
      {page !== 'business' && <StatusBar status={status} now={now} onRefresh={refresh} refreshError={refreshError} />}
      {page === 'business' ? (
        <BusinessPage onUnauthorized={signedOut} onGuest={props.onGuest} />
      ) : !visibleData ? (
        listingsHeld !== undefined && listingsHeld > now ? (
          <p class="banner banner-warn" role="status">Read limit reached. Listings load again {when(listingsHeld, now)} Pacific.</p>
        ) : (
          <p class="loading">Loading listings…</p>
        )
      ) : page === 'settings' ? (
        <SettingsPage onSignedOut={signedOut} onSaved={() => loadListings()} />
      ) : page === 'hidden' ? (
        <HiddenPage data={visibleData} now={now} onUnhide={(item) => mutate(item, false)} />
      ) : (
        <ListPage page={page} data={visibleData} now={now} filters={filters} onFilters={changeFilters} onHide={(item) => mutate(item, true)} />
      )}
      {toast && (
        <div class="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button type="button" class="btn btn-quiet" onClick={toast.undo}>
              Undo
            </button>
          )}
        </div>
      )}
      {page !== 'business' && (
        <footer class="foot">
          Listings from SimplifyJobs and vanshb03 public lists. <a href="/sources.txt">Sources and licenses</a>
        </footer>
      )}
    </div>
  );
}
