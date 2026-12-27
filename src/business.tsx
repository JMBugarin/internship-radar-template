import { useEffect, useState } from 'preact/hooks';
import { BIZ_FAMILY_LABEL, BIZ_SOURCES, type BizFamily, type BizItem, type BusinessResponse } from '../lib/biz/types.js';
import { api, clearGuestCookie, guestCookie, HttpError, Unauthorized } from './api.js';
import { BIZ_EMPTY, type BizFilters, bizIsNew, bizMatches, bizStates } from './bizfilters.js';
import { dateOnly, when } from './format.js';

const PAGE = 100;
const MAX_LOCS = 3;
const FAMILIES = Object.keys(BIZ_FAMILY_LABEL) as BizFamily[];
const LABEL = Object.fromEntries(BIZ_SOURCES.map((s) => [s.id, s.label])) as Record<string, string>;

function BizCard(props: { item: BizItem; now: number }) {
  const { item, now } = props;
  const locs = item.locations.slice(0, MAX_LOCS);
  const more = item.locations.length - locs.length;
  return (
    <article class="card">
      <header class="card-head">
        <span class="company">{item.company}</span>
        {bizIsNew(item, now) && <span class="chip chip-new">New</span>}
      </header>
      <h3 class="title">{item.title}</h3>
      <p class="locs">
        {locs.length ? locs.join(' · ') : 'Location not listed'}
        {more > 0 && ` · +${more} more`}
      </p>
      <p class="meta">
        <span>{BIZ_FAMILY_LABEL[item.family]}</span>
        {item.terms.length > 0 && <span>{item.terms.join(', ')}</span>}
        {item.postedAt !== undefined && <span>Posted {dateOnly(item.postedAt)}</span>}
      </p>
      <footer class="card-foot">
        {item.applyUrl ? (
          <a class="btn btn-primary" href={item.applyUrl} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
            Apply
          </a>
        ) : (
          <span class="nolink">No valid link</span>
        )}
        <span class="sources">{[...new Set(item.sources.map((s) => LABEL[s]))].join(' + ')}</span>
      </footer>
    </article>
  );
}

export function BusinessPage(props: { initial?: BusinessResponse; onGuest?: (board: BusinessResponse) => void; onUnauthorized?: () => void }) {
  const [data, setData] = useState<BusinessResponse | undefined>(props.initial);
  const [error, setError] = useState<string>();
  const [f, setF] = useState<BizFilters>(BIZ_EMPTY);
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    if (props.initial) return;
    let live = true;
    api.business().then(
      (d) => {
        if (!live) return;
        if (d.role === 'guest' && props.onGuest) {
          document.cookie = '__Host-radar_role=guest; Secure; SameSite=Lax; Path=/';
          return props.onGuest(d);
        }
        setData(d);
      },
      (e: unknown) => {
        if (!live) return;
        if (e instanceof Unauthorized) return props.onUnauthorized?.();
        const body = e instanceof HttpError ? (e.body as { error?: string; resetAt?: number; now?: number } | undefined) : undefined;
        setError(body?.error === 'read-limit' && body.resetAt ? `Read limit reached. Try again ${when(body.resetAt, body.now)} Pacific.` : 'Could not load business listings.');
      },
    );
    return () => {
      live = false;
    };
  }, []);

  if (error) return <p class="banner banner-warn" role="status">{error}</p>;
  if (!data) return <p class="loading">Loading business listings…</p>;
  const set = (patch: Partial<BizFilters>) => {
    setF({ ...f, ...patch });
    setShown(PAGE);
  };
  const items = data.items.filter((i) => bizMatches(i, f, data.now));
  const failed = data.sources.filter((s) => s.state === 'failed');
  return (
    <main>
      <section class="status">
        {data.builtAt ? `Updated ${when(data.builtAt, data.now)} · checked every 2 hours, 8 AM to 8 PM Pacific` : 'The first business scan has not run yet.'}
        {failed.length > 0 && <p class="banner banner-warn">Unavailable for now: {[...new Set(failed.map((s) => s.label))].join(', ')}. Their last results stay listed.</p>}
      </section>
      <section class="filters" aria-label="Filters">
        <input type="search" class="search" placeholder="Keyword: company, title, place" value={f.q} onInput={(e) => set({ q: (e.target as HTMLInputElement).value })} aria-label="Keyword" />
        <div class="role-chips" role="group" aria-label="Role type">
          {FAMILIES.map((fam) => (
            <button key={fam} type="button" class={`chip-btn${f.family === fam ? ' on' : ''}`} aria-pressed={f.family === fam} onClick={() => set({ family: f.family === fam ? '' : fam })}>
              {BIZ_FAMILY_LABEL[fam]}
            </button>
          ))}
        </div>
        <div class="filter-row">
          <label>
            <span class="sr-only">State</span>
            <select value={f.state} onChange={(e) => set({ state: (e.target as HTMLSelectElement).value })}>
              <option value="">Any state</option>
              {bizStates(data.items).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label class="check">
            <input type="checkbox" checked={f.remote} onChange={(e) => set({ remote: (e.target as HTMLInputElement).checked })} />
            Remote
          </label>
          <label class="check">
            <input type="checkbox" checked={f.recent} onChange={(e) => set({ recent: (e.target as HTMLInputElement).checked })} />
            Past 7 days
          </label>
        </div>
      </section>
      <p class="count">
        {items.length === data.items.length ? `${items.length} openings` : `${items.length} of ${data.items.length} openings`}
        {data.total > data.items.length && ` · newest ${data.items.length} of ${data.total} shown`}
      </p>
      {items.length === 0 ? (
        <p class="empty">{data.items.length === 0 ? 'Nothing here yet. Openings appear after the next scan.' : 'No openings match these filters.'}</p>
      ) : (
        items.slice(0, shown).map((i) => <BizCard key={i.id} item={i} now={data.now} />)
      )}
      {items.length > shown && (
        <button type="button" class="btn more" onClick={() => setShown(shown + PAGE)}>
          Show more ({items.length - shown} left)
        </button>
      )}
      <p class="foot">
        Business listings from COAWP (CC BY 4.0), Headcount Labs (ODbL 1.0) and Jobright public lists. <a href="/sources.txt">Sources and licenses</a>
      </p>
    </main>
  );
}

/** What a guest sees: the business board and a sign-out button, nothing else. */
const signOutChannel: BroadcastChannel | undefined = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('radar-status');

export function GuestApp(props: { initial?: BusinessResponse }) {
  const reload = () => {
    clearGuestCookie();
    location.assign('/');
  };
  useEffect(() => {
    const onMessage = (e: MessageEvent<{ type?: string }>) => {
      if (e.data?.type === 'signed-out') reload();
    };
    const check = () => {
      if (!document.hidden && !guestCookie()) reload();
    };
    signOutChannel?.addEventListener('message', onMessage);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      signOutChannel?.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, []);
  const signOut = async () => {
    try {
      await api.logout();
    } finally {
      signOutChannel?.postMessage({ type: 'signed-out' });
      reload();
    }
  };
  return (
    <div class="app">
      <header class="top">
        <h1>Business Internships</h1>
        <nav>
          <button type="button" class="btn btn-quiet" onClick={signOut}>
            Sign out
          </button>
        </nav>
      </header>
      <BusinessPage initial={props.initial} onUnauthorized={reload} />
    </div>
  );
}
