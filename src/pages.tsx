import { useEffect, useState } from 'preact/hooks';
import type { Item, ListingsResponse, SettingsBody } from '../lib/api-types.js';
import { api, HttpError, Unauthorized } from './api.js';
import { Card } from './components/Card.js';
import { FilterBar } from './components/FilterBar.js';
import type { Filters } from './filters.js';
import { isLive, matches } from './filters.js';
import { navigate } from './router.js';
import { applyTheme, getTheme, type Theme } from './theme.js';

export function Login(props: { onDone: (role: 'owner' | 'guest') => void }) {
  const [pass, setPass] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.login(pass);
      setPass('');
      props.onDone(r.role === 'guest' ? 'guest' : 'owner');
    } catch (err) {
      setError(err instanceof HttpError && err.status === 429 ? 'Too many attempts. Try again later.' : 'That passphrase did not work.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <main class="login">
      <h1>Internship Radar</h1>
      <form onSubmit={submit}>
        <label for="pass">Passphrase</label>
        <input id="pass" type="password" autocomplete="current-password" value={pass} onInput={(e) => setPass((e.target as HTMLInputElement).value)} required />
        <button class="btn btn-primary" type="submit" disabled={busy || !pass}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {error && <p class="banner banner-warn">{error}</p>}
      </form>
    </main>
  );
}

export function ListPage(props: {
  page: 'main' | 'oos';
  data: ListingsResponse;
  now: number;
  filters: Filters;
  onFilters: (f: Filters) => void;
  onHide: (item: Item) => void;
}) {
  const items = props.page === 'main' ? props.data.main : props.data.outOfState;
  const live = items.filter((i) => isLive(i, props.now));
  const shown = live.filter((i) => matches(i, props.filters, props.now));
  const oosCount = props.data.outOfState.filter((i) => isLive(i, props.now)).length;
  return (
    <main>
      <FilterBar items={live} value={props.filters} onChange={props.onFilters} />
      <p class="count">
        {shown.length === live.length ? `${live.length} openings` : `${shown.length} of ${live.length} openings`}
        {props.page === 'main' && (
          <>
            {' · '}
            <a href="/out-of-state" onClick={(e) => { e.preventDefault(); navigate('/out-of-state'); }}>
              Out of State ({oosCount})
            </a>
          </>
        )}
      </p>
      {shown.length === 0 ? (
        <p class="empty">{live.length === 0 ? 'Nothing here yet. New openings appear after the next scan.' : 'No openings match these filters.'}</p>
      ) : (
        shown.map((i) => <Card key={i.oid} item={i} now={props.now} onHide={() => props.onHide(i)} />)
      )}
    </main>
  );
}

export function HiddenPage(props: { data: ListingsResponse; now: number; onUnhide: (item: Item) => void }) {
  const items = props.data.hidden.filter((i) => isLive(i, props.now));
  return (
    <main>
      <p class="count">{items.length} hidden openings</p>
      {items.length === 0 ? <p class="empty">Nothing hidden.</p> : items.map((i) => <Card key={i.oid} item={i} now={props.now} onUnhide={() => props.onUnhide(i)} />)}
    </main>
  );
}

function lines(s: string): string[] {
  return [...new Set(s.split('\n').map((x) => x.trim()).filter(Boolean))];
}

function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}

function isIos(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent);
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function Alerts() {
  const [on, setOn] = useState<boolean>();
  const [msg, setMsg] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!pushSupported()) return setOn(false);
    navigator.serviceWorker.getRegistration('/').then(async (reg) => {
      const sub = await reg?.pushManager.getSubscription();
      setOn(!!sub);
    });
  }, []);

  if (!pushSupported()) {
    return (
      <p class="hint">
        {isIos() && !isStandalone()
          ? 'On iPhone, alerts need iOS 16.4 or later: tap Share, then Add to Home Screen, and open the radar from that icon.'
          : 'This browser does not support web push alerts.'}
      </p>
    );
  }

  const enable = async () => {
    setBusy(true);
    setMsg(undefined);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setMsg(isIos() ? 'Notifications are blocked. Turn them on in Settings › Notifications › Internship Radar.' : 'Notifications are blocked. Allow them for this site in the browser settings.');
        return;
      }
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const { publicKey } = await api.pushKey();
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(publicKey) });
      await api.pushSubscribe(sub.toJSON());
      setOn(true);
    } catch {
      setMsg('Could not turn alerts on.');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setMsg(undefined);
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await api.pushUnsubscribe(sub.endpoint);
        await sub.unsubscribe();
      }
      setOn(false);
    } catch {
      setMsg('Could not turn alerts off.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <label class="check">
        <input type="checkbox" checked={!!on} disabled={busy || on === undefined} onChange={(e) => ((e.target as HTMLInputElement).checked ? enable() : disable())} />
        Alerts on this device
      </label>
      <p class="hint">A strong new Main-page match sends one notification. The lock screen shows the company, title and location.</p>
      {isIos() && !isStandalone() && <p class="hint">On iPhone, add the radar to the Home Screen first and open it from there.</p>}
      {msg && <p class="banner banner-warn">{msg}</p>}
    </div>
  );
}

export function SettingsPage(props: { onSignedOut: () => void; onSaved: () => void }) {
  const [settings, setSettings] = useState<SettingsBody>();
  const [watch, setWatch] = useState('');
  const [block, setBlock] = useState('');
  const [msg, setMsg] = useState<string>();
  const [theme, setThemeState] = useState<Theme>(getTheme());

  const load = (s: SettingsBody) => {
    setSettings(s);
    setWatch(s.watchlist.join('\n'));
    setBlock(s.blocklist.join('\n'));
  };
  useEffect(() => {
    api.settings().then(load, () => setMsg('Could not load settings.'));
  }, []);

  const save = async (e: Event) => {
    e.preventDefault();
    if (!settings) return;
    setMsg(undefined);
    try {
      load(await api.saveSettings({ version: settings.version, watchlist: lines(watch), blocklist: lines(block) }));
      setMsg('Saved.');
      props.onSaved();
    } catch (err) {
      if (err instanceof HttpError && err.status === 409) {
        load(err.body as SettingsBody);
        setMsg('Settings changed since this page loaded. Reloaded the latest; make your edit again.');
      } else if (err instanceof HttpError && err.status === 400) {
        setMsg('At most 100 names of up to 80 characters each.');
      } else {
        setMsg('Could not save settings.');
      }
    }
  };

  const [accountMsg, setAccountMsg] = useState<string>();
  const signOut = async (all: boolean) => {
    if (!all) {
      try {
        await api.logout();
      } finally {
        props.onSignedOut();
      }
      return;
    }
    setAccountMsg(undefined);
    try {
      await api.logoutAll();
    } catch (e) {
      if (!(e instanceof Unauthorized)) setAccountMsg('Could not sign out everywhere. Other sessions may still be signed in. Try again.');
      return;
    }
    props.onSignedOut();
  };

  const toggleTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
    setThemeState(next);
  };

  return (
    <main class="settings">
      <form onSubmit={save}>
        <h2>Companies</h2>
        <label for="watch">Watchlist: shown on Main from any US location</label>
        <textarea id="watch" rows={8} value={watch} onInput={(e) => setWatch((e.target as HTMLTextAreaElement).value)} />
        <label for="block">Blocklist: always hidden</label>
        <textarea id="block" rows={4} value={block} onInput={(e) => setBlock((e.target as HTMLTextAreaElement).value)} />
        <button class="btn btn-primary" type="submit" disabled={!settings}>
          Save
        </button>
        {msg && <p class="banner">{msg}</p>}
      </form>
      <h2>Alerts</h2>
      <Alerts />
      <h2>Appearance</h2>
      <label class="check">
        <input type="checkbox" checked={theme === 'dark'} onChange={toggleTheme} />
        Dark mode
      </label>
      <h2>Account</h2>
      <div class="row">
        <button type="button" class="btn" onClick={() => signOut(false)}>
          Sign out
        </button>
        <button type="button" class="btn" onClick={() => signOut(true)}>
          Sign out everywhere
        </button>
      </div>
      {accountMsg && <p class="banner banner-warn" role="alert">{accountMsg}</p>}
    </main>
  );
}
