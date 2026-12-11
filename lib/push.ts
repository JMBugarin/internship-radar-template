/** Web Push subscription checks and message text (SPEC 10). */

const PUSH_HOSTS: readonly RegExp[] = [
  /^[a-z0-9-]+(\.[a-z0-9-]+)*\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^[a-z0-9-]+(\.[a-z0-9-]+)*\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com$/,
];

export interface PushSub {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** HTTPS on the default port, no credentials, on a known push service host. */
export function validEndpoint(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 1024) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  // URL parsing drops an explicit :443 for https; any other port remains and is rejected.
  if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password) return false;
  if (raw.includes('#')) return false;
  const host = u.hostname.toLowerCase();
  return PUSH_HOSTS.some((re) => re.test(host));
}

/** Validate a browser PushSubscription JSON. */
export function parseSubscription(x: unknown): PushSub | undefined {
  if (typeof x !== 'object' || x === null) return undefined;
  const s = x as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (!validEndpoint(s.endpoint)) return undefined;
  const p256dh = s.keys?.p256dh;
  const auth = s.keys?.auth;
  if (typeof p256dh !== 'string' || !/^[A-Za-z0-9_-]{86,88}={0,2}$/.test(p256dh)) return undefined;
  if (typeof auth !== 'string' || !/^[A-Za-z0-9_-]{22,24}={0,2}$/.test(auth)) return undefined;
  return { endpoint: s.endpoint, keys: { p256dh, auth } };
}

export interface AlertOpening {
  oid: string;
  company: string;
  title: string;
  location: string;
}

/** One notification per opening: "Company: Title (Location)". No profile text. */
export function alertMessage(o: AlertOpening): { title: string; body: string; tag: string } {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return {
    title: 'New strong match',
    body: clip(`${o.company}: ${o.title}${o.location ? ` (${o.location})` : ''}`, 180),
    tag: `opening-${o.oid}`,
  };
}
