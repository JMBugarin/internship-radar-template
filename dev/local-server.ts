/**
 * Local acceptance runner (SPEC 12): the built site and the same handlers against the local
 * isolated store, with a local feed service, a controlled clock and a fake push transport.
 * Fixture endpoints exist only here. It refuses to start against a non-loopback store.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { extname, join, resolve } from 'node:path';
import { Redis } from '@upstash/redis';
import { hashPassphrase } from '../lib/auth.js';
import { makeDeps, type Deps } from '../lib/deps.js';
import { errors, json, readJsonWrite, storeError } from '../lib/http.js';
import { login, logout, logoutAll, pushKey, pushSubscribe, pushUnsubscribe, sessionOf, settings } from '../lib/routes/account.js';
import { hide, refresh, scheduleTrigger, status, unhide } from '../lib/routes/radar.js';
import { runScan } from '../lib/scan.js';
import { runBizScan } from '../lib/biz/scan.js';
import { listingsOrBusiness } from '../lib/routes/business.js';
import { bizFixtures } from './biz-fixtures.js';
import type { SourceName } from '../lib/types.js';
import { feedService, PROFILE_B64, type FeedRow } from '../tests/helpers/fixtures.js';
import { seedRows } from './seed.js';

// Run from the repository root (npm run local).
const ROOT = resolve(process.cwd());
const DIST = join(ROOT, 'dist');
const PORT = Number(process.env.RADAR_LOCAL_PORT ?? 8443);
const STORE_URL = process.env.RADAR_TEST_REDIS_URL ?? 'http://127.0.0.1:18079';
const STORE_TOKEN = process.env.RADAR_TEST_REDIS_TOKEN ?? 'local-only-token';
export const LOCAL_PASSPHRASE = 'local synthetic passphrase';
export const LOCAL_GUEST_PASSPHRASE = 'local synthetic guest passphrase';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
if (!LOOPBACK.has(new URL(STORE_URL).hostname)) {
  console.error('The local runner only uses a loopback store.');
  process.exit(1);
}
for (const k of ['UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL', 'RADAR_PROFILE', 'RADAR_PASS_HASH', 'RADAR_GUEST_PASS_HASH', 'VAPID_PRIVATE_KEY']) {
  if (process.env[k]) {
    console.error(`Refusing to start with ${k} set; the local runner uses synthetic data only.`);
    process.exit(1);
  }
}

/** A self-signed certificate for https://localhost, so __Host- cookies work in every engine. */
function certificate(): { key: Buffer; cert: Buffer } {
  const dir = join(ROOT, 'dev', '.cert');
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  if (!existsSync(key) || !existsSync(cert)) {
    mkdirSync(dir, { recursive: true });
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '30', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

// RADAR_LOCAL_START is an ISO time, so a run can start at any hour or date.
const start = process.env.RADAR_LOCAL_START ? Date.parse(process.env.RADAR_LOCAL_START) : Date.now();
if (Number.isNaN(start)) {
  console.error('RADAR_LOCAL_START must be an ISO time, for example 2027-01-20T23:20:00-08:00.');
  process.exit(1);
}
const clock = { offset: start - Date.now() };
/** Time before a Hide or Unhide is read, as on a slow connection. */
const hold = { ms: 0 };
const now = () => Date.now() + clock.offset;
const feed = feedService();
const sent: { endpoint: string; payload: string; at: number }[] = [];
const prefix = `local:${randomBytes(4).toString('hex')}:`;

const deps: Deps = makeDeps(
  new Redis({ url: STORE_URL, token: STORE_TOKEN, automaticDeserialization: false }),
  { passHash: await hashPassphrase(LOCAL_PASSPHRASE), guestPassHash: await hashPassphrase(LOCAL_GUEST_PASSPHRASE), profileB64: PROFILE_B64, manualDailyCap: 8, testMode: true, vapidPublic: 'BLocalFixtureKeyNotForPush' },
  { prefix, clock: now },
);
deps.fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const body = bizFixtures(now())[url];
  return body === undefined ? feed.fetch(input, init) : new Response(body, { status: 200, headers: { etag: `"${body.length}"` } });
}) as typeof fetch;
deps.sendPush = async (sub, payload) => {
  sent.push({ endpoint: sub.endpoint, payload, at: now() });
  return { status: 201 };
};
deps.waitUntil = (p) => void p.catch((e) => console.error('background work failed', e));
const seed = seedRows(now());
feed.set('simplify', seed.simplify);
feed.set('vansh', seed.vansh);

type Handler = (req: Request, deps: Deps) => Promise<Response>;

/** Fixture controls: authenticated, same-origin JSON only, and only in this runner. */
const fixture: Record<string, Handler> = {
  '/api/test/clock': async (req, d) => {
    const w = await readJsonWrite(req);
    if ('error' in w) return w.error;
    if (!(await sessionOf(req, d))) return errors.unauthorized();
    if (typeof w.body.advanceMs === 'number') clock.offset += w.body.advanceMs;
    if (typeof w.body.holdMs === 'number') hold.ms = w.body.holdMs;
    // Login throttles expire in real time, so a new suite on the fixture clock clears them.
    if (w.body.resetLogins === true) {
      const keys = [`${prefix}attempts:all`];
      let cursor = '0';
      do {
        const [next, found] = await d.redis.scan(cursor, { match: `${prefix}attempts:ip:*`, count: 100 });
        cursor = String(next);
        keys.push(...found);
      } while (cursor !== '0');
      await d.redis.del(...keys);
    }
    return json({ now: now() });
  },
  '/api/test/feed': async (req, d) => {
    const w = await readJsonWrite(req);
    if ('error' in w) return w.error;
    if (!(await sessionOf(req, d))) return errors.unauthorized();
    const source = w.body.source as SourceName;
    if (source !== 'simplify' && source !== 'vansh') return errors.badRequest();
    if (typeof w.body.fail === 'number') feed.fail(source, w.body.fail);
    else if (Array.isArray(w.body.rows)) feed.set(source, w.body.rows as FeedRow[]);
    else if (Array.isArray(w.body.append)) feed.set(source, [...seed[source], ...(w.body.append as FeedRow[])]);
    else if (w.body.reset === true) feed.set(source, seed[source]);
    return json({ ok: true });
  },
  '/api/test/scheduled': async (req, d) => {
    const w = await readJsonWrite(req);
    if ('error' in w) return w.error;
    if (!(await sessionOf(req, d))) return errors.unauthorized();
    const t = scheduleTrigger({ name: String(w.body.name), scheduledAt: new Date(Number(w.body.scheduledAt)), executionId: String(w.body.executionId) });
    if (!t) return errors.badRequest('invalid-schedule');
    return json(await runScan(d, t, { sleep: async () => {} }));
  },
  '/api/test/business-scan': async (req, d) => {
    const w = await readJsonWrite(req);
    if ('error' in w) return w.error;
    if (!(await sessionOf(req, d))) return errors.unauthorized();
    return json({ result: await runBizScan(d, Number(w.body.gen) || Date.now(), Date.now() + 60_000, { anySlot: true }) });
  },
  '/api/test/sent': async (req, d) => {
    if (!(await sessionOf(req, d))) return errors.unauthorized();
    return json({ sent });
  },
};

const routes: Record<string, Handler> = {
  '/api/login': login,
  '/api/logout': logout,
  '/api/logout-all': logoutAll,
  '/api/settings': settings,
  '/api/push/key': pushKey,
  '/api/push/subscribe': pushSubscribe,
  '/api/push/unsubscribe': pushUnsubscribe,
  '/api/listings': listingsOrBusiness,
  '/api/status': status,
  '/api/refresh': refresh,
  '/api/hide': hide,
  '/api/unhide': unhide,
  ...fixture,
};

interface HeaderRule {
  source: string;
  headers: { key: string; value: string }[];
}
const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8')) as { headers: HeaderRule[]; rewrites: { source: string; destination: string }[] };
function staticHeaders(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rule of vercel.headers) {
    if (new RegExp(`^${rule.source}$`).test(path)) for (const h of rule.headers) out[h.key] = h.value;
  }
  return out;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  headers.set('x-real-ip', '127.0.0.1');
  const body = chunks.length && req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.concat(chunks) : undefined;
  return new Request(`https://localhost:${PORT}${req.url ?? '/'}`, { method: req.method ?? 'GET', headers, ...(body ? { body } : {}) });
}

async function send(res: ServerResponse, r: Response, extra: Record<string, string> = {}): Promise<void> {
  const headers: Record<string, string | string[]> = { ...extra };
  r.headers.forEach((v, k) => {
    if (k !== 'set-cookie') headers[k] = v;
  });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(r.status, headers);
  res.end(Buffer.from(await r.arrayBuffer()));
}

const server = createServer(certificate(), async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `https://localhost:${PORT}`);
    const path = url.pathname;
    if (path.startsWith('/api/')) {
      if (hold.ms && path.endsWith('hide')) await new Promise((r) => setTimeout(r, hold.ms));
      const h = routes[path];
      await send(res, h ? await h(await toRequest(req), deps).catch(storeError) : errors.notFound(), staticHeaders(path));
      return;
    }
    const rewritten = vercel.rewrites.some((rw) => new RegExp(`^${rw.source}$`).test(path)) ? '/index.html' : path === '/' ? '/index.html' : path;
    const file = join(DIST, rewritten);
    if (!file.startsWith(DIST) || !existsSync(file)) {
      res.writeHead(404, staticHeaders(path)).end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', ...staticHeaders(path) });
    res.end(readFileSync(file));
  } catch (e) {
    console.error(e);
    res.writeHead(500).end();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`local radar on https://localhost:${PORT} (store prefix ${prefix})`);
});
