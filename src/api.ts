import type { BusinessResponse } from '../lib/biz/types.js';
import type { HideResponse, ListingsResponse, RefreshResponse, SettingsBody, StatusResponse, UnhideResponse } from '../lib/api-types.js';

export class Unauthorized extends Error {}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
  ) {
    super(`HTTP ${status}`);
  }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

async function call<T>(method: string, path: string, body?: unknown, keepalive = false): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', cache: 'no-store', headers: {}, keepalive };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, init);
  if (res.status === 401) {
    onUnauthorized();
    throw new Unauthorized();
  }
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new HttpError(res.status, data);
  return data as T;
}

/** The guest marker the server sets beside a guest session. Only picks the view; the server decides access. */
export function guestCookie(): boolean {
  return document.cookie.split(/;\s*/).includes('__Host-radar_role=guest');
}

export function clearGuestCookie(): void {
  document.cookie = '__Host-radar_role=; Secure; SameSite=Lax; Path=/; Max-Age=0';
}

export const api = {
  login: (passphrase: string) => call<{ ok: true; role: 'owner' | 'guest' }>('POST', '/api/login', { passphrase }),
  business: () => call<BusinessResponse>('GET', '/api/listings?board=business'),
  logout: () => call<{ ok: true }>('POST', '/api/logout', {}),
  logoutAll: () => call<{ ok: true }>('POST', '/api/logout-all', {}),
  listings: () => call<ListingsResponse>('GET', '/api/listings'),
  status: (requestId?: string) => call<StatusResponse>('GET', requestId ? `/api/status?request=${encodeURIComponent(requestId)}` : '/api/status'),
  refresh: () => call<RefreshResponse>('POST', '/api/refresh', {}),
  // The card moves before the answer comes, so these requests must outlive the page.
  hide: (oid: string) => call<HideResponse>('POST', '/api/hide', { oid }, true),
  unhide: (actionId: string) => call<UnhideResponse>('POST', '/api/unhide', { actionId }, true),
  unhideOid: (oid: string) => call<UnhideResponse>('POST', '/api/unhide', { oid }, true),
  settings: () => call<SettingsBody>('GET', '/api/settings'),
  saveSettings: (s: SettingsBody) => call<SettingsBody>('PUT', '/api/settings', s),
  pushKey: () => call<{ publicKey: string }>('GET', '/api/push/key'),
  pushSubscribe: (subscription: PushSubscriptionJSON) => call<{ ok: true; registrationId: string }>('POST', '/api/push/subscribe', { subscription }),
  pushUnsubscribe: (endpoint: string) => call<{ ok: true }>('POST', '/api/push/unsubscribe', { endpoint }),
};
