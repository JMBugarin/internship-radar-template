/** Sign-in, sign-out, settings and push subscription routes (SPEC 10, 11.4, 12). */
import { createHash } from 'node:crypto';
import { clearRoleCookie, clearSessionCookie, MAX_SESSIONS, roleCookie, newSessionToken, readSessionToken, SESSION_TTL_S, sessionCookie, sessionId, verifyPassphrase } from '../auth.js';
import type { Deps } from '../deps.js';
import { clientIp, errors, json, readJsonWrite } from '../http.js';
import { parseSubscription, validEndpoint } from '../push.js';
import { parseSettingsBody, type SessionKind } from '../store-account.js';

/** The session ID for a request with a live session, or undefined. */
export async function sessionOf(req: Request, deps: Deps): Promise<string | undefined> {
  const token = readSessionToken(req.headers.get('cookie'));
  if (!token) return undefined;
  const id = sessionId(token);
  return (await deps.account.hasSession(id)) ? id : undefined;
}

/** The kind of live session a request carries. Owner wins if a cookie somehow names both. */
export async function viewerOf(req: Request, deps: Deps): Promise<{ id: string; kind: SessionKind } | undefined> {
  const token = readSessionToken(req.headers.get('cookie'));
  if (!token) return undefined;
  const id = sessionId(token);
  if (await deps.account.hasSession(id)) return { id, kind: 'owner' };
  if (deps.env.guestPassHash && (await deps.account.hasSession(id, 'guest'))) return { id, kind: 'guest' };
  return undefined;
}

function withCookies(res: Response, ...cookies: string[]): Response {
  for (const c of cookies) res.headers.append('Set-Cookie', c);
  return res;
}

async function passKind(pass: string, env: Deps['env']): Promise<SessionKind | undefined> {
  if (env.passHash && (await verifyPassphrase(pass, env.passHash))) return 'owner';
  if (env.guestPassHash && (await verifyPassphrase(pass, env.guestPassHash))) return 'guest';
  return undefined;
}

export async function login(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return errors.method();
  const w = await readJsonWrite(req);
  if ('error' in w) return w.error;
  const pass = w.body.passphrase;
  if (typeof pass !== 'string' || pass.length === 0 || pass.length > 1024) return errors.badRequest();
  const ip = clientIp(req);
  // Count before hashing so a flood never reaches scrypt (SPEC 12).
  const attempt = await deps.account.countLogin(ip);
  if (!attempt) return json({ error: 'throttled' }, 429);
  const kind = await passKind(pass, deps.env);
  if (!kind) return json({ error: 'invalid' }, 401);
  // A guest must not clear the counter: that would allow unlimited guesses at the owner's passphrase.
  await (kind === 'owner' ? deps.account.clearLoginIp(ip) : deps.account.uncountLogin(ip, attempt));
  const token = newSessionToken();
  await deps.account.createSession(sessionId(token), deps.now(), SESSION_TTL_S, MAX_SESSIONS, kind);
  return withCookies(json({ ok: true, role: kind }), sessionCookie(token), roleCookie(kind));
}

export async function logout(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return errors.method();
  const w = await readJsonWrite(req);
  if ('error' in w) return w.error;
  const viewer = await viewerOf(req, deps);
  if (!viewer) return errors.unauthorized();
  await deps.account.deleteSession(viewer.id, viewer.kind);
  return withCookies(json({ ok: true }), clearSessionCookie(), clearRoleCookie());
}

export async function logoutAll(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return errors.method();
  const w = await readJsonWrite(req);
  if ('error' in w) return w.error;
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  await deps.account.deleteAllSessions(['owner', 'guest']);
  return withCookies(json({ ok: true }), clearSessionCookie(), clearRoleCookie());
}

export async function settings(req: Request, deps: Deps): Promise<Response> {
  if (req.method === 'GET') {
    if (!(await sessionOf(req, deps))) return errors.unauthorized();
    return json(await deps.view.getSettings());
  }
  if (req.method !== 'PUT') return errors.method();
  const w = await readJsonWrite(req);
  if ('error' in w) return w.error;
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  const body = parseSettingsBody(w.body);
  if (!body) return errors.badRequest('invalid-settings');
  const r = await deps.view.casSettings(body);
  if (r.error === 'capacity') return errors.tooLarge();
  return r.ok ? json(r.settings) : json(r.settings, 409);
}

export function endpointHash(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex');
}

export async function pushKey(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'GET') return errors.method();
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  if (!deps.env.vapidPublic) return json({ error: 'push-not-configured' }, 503);
  return json({ publicKey: deps.env.vapidPublic });
}

export async function pushSubscribe(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return errors.method();
  const w = await readJsonWrite(req);
  if ('error' in w) return w.error;
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  const sub = parseSubscription(w.body.subscription);
  if (!sub) return errors.badRequest('invalid-subscription');
  const r = await deps.push.subscribe(endpointHash(sub.endpoint), sub, deps.now());
  if (!r.ok) return json({ error: 'subscription-limit' }, 409);
  return json({ ok: true, registrationId: r.registrationId });
}

export async function pushUnsubscribe(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return errors.method();
  const w = await readJsonWrite(req);
  if ('error' in w) return w.error;
  if (!(await sessionOf(req, deps))) return errors.unauthorized();
  if (!validEndpoint(w.body.endpoint)) return errors.badRequest('invalid-endpoint');
  await deps.push.unsubscribe(endpointHash(w.body.endpoint));
  return json({ ok: true });
}
