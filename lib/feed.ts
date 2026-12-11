/** Fetching one source feed under the source rules (SPEC 3). */

export const FEED_URL = {
  simplify: 'https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json',
  vansh: 'https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/.github/scripts/listings.json',
} as const;

export const USER_AGENT = 'InternshipRadar/1.0 (single-user job search; one request per scan)';
export const MAX_FEED_BYTES = 40 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 60_000;
export const MIN_BACKOFF_MS = 15 * 60_000;

export type FeedResult =
  | { kind: 'ok'; body: string; etag?: string; bytes: number }
  | { kind: 'not-modified' }
  | { kind: 'failed'; code: string; backoffUntil?: number };

export interface FeedOptions {
  etag?: string;
  now: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
}

/** Retry-After as an absolute time, at least 15 minutes out (SPEC 3). */
export function backoffUntil(retryAfter: string | null, now: number): number {
  let ms = 0;
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs)) ms = secs * 1000;
    else {
      const at = Date.parse(retryAfter);
      if (Number.isFinite(at)) ms = at - now;
    }
  }
  return now + Math.max(MIN_BACKOFF_MS, ms);
}

async function readCapped(res: Response, max: number): Promise<string | undefined> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function fetchFeed(url: string, opts: FeedOptions): Promise<FeedResult> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? FETCH_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
  if (opts.etag) headers['If-None-Match'] = opts.etag;
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(url, { headers, redirect: 'manual', signal, cache: 'no-store' });
  } catch (e) {
    return { kind: 'failed', code: (e as Error).name === 'TimeoutError' ? 'timeout' : 'network' };
  }
  if (res.status === 304) return opts.etag ? { kind: 'not-modified' } : { kind: 'failed', code: 'http-304' };
  if (res.status === 403 || res.status === 429) {
    return { kind: 'failed', code: `http-${res.status}`, backoffUntil: backoffUntil(res.headers.get('retry-after'), opts.now) };
  }
  if (res.status !== 200) return { kind: 'failed', code: `http-${res.status}` };
  let body: string | undefined;
  try {
    body = await readCapped(res, opts.maxBytes ?? MAX_FEED_BYTES);
  } catch (e) {
    return { kind: 'failed', code: (e as Error).name === 'TimeoutError' ? 'timeout' : 'network' };
  }
  if (body === undefined) return { kind: 'failed', code: 'too-large' };
  const etag = res.headers.get('etag') ?? undefined;
  return etag ? { kind: 'ok', body, etag, bytes: body.length } : { kind: 'ok', body, bytes: body.length };
}
