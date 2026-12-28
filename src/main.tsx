import { render } from 'preact';
import { useState } from 'preact/hooks';
import type { BusinessResponse } from '../lib/biz/types.js';
import { guestCookie } from './api.js';
import { App } from './app.js';
import { GuestApp } from './business.js';
import './styles.css';

/** Guests get the business board only. Owners and signed-out visitors get the full app, which signs in. */
function Root() {
  const [guest, setGuest] = useState<boolean | BusinessResponse>(guestCookie);
  return guest ? <GuestApp initial={guest === true ? undefined : guest} /> : <App onGuest={(board) => setGuest(board ?? true)} />;
}

render(<Root />, document.getElementById('app')!);
