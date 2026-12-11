import { describe, expect, it } from 'vitest';
import { backoffUntil, fetchFeed, MIN_BACKOFF_MS, USER_AGENT } from '../lib/feed.js';
import { alertMessage, parseSubscription, validEndpoint } from '../lib/push.js';

const now = Date.UTC(2026, 11, 9, 20);

function fakeFetch(status: number, body = '', headers: Record<string, string> = {}, seen?: (init: RequestInit) => void): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    seen?.(init);
    return new Response(status === 304 ? null : body, { status, headers });
  }) as unknown as typeof fetch;
}

describe('feed fetch (SPEC 3)', () => {
  it('sends the user agent and a conditional header only with an etag', async () => {
    let h: Record<string, string> = {};
    await fetchFeed('https://x', { now, etag: 'W/"a"', fetchImpl: fakeFetch(304, '', {}, (i) => (h = i.headers as Record<string, string>)) });
    expect(h['User-Agent']).toBe(USER_AGENT);
    expect(h['If-None-Match']).toBe('W/"a"');
    await fetchFeed('https://x', { now, fetchImpl: fakeFetch(200, '[]', {}, (i) => (h = i.headers as Record<string, string>)) });
    expect(h['If-None-Match']).toBeUndefined();
  });
  it('maps statuses', async () => {
    expect(await fetchFeed('https://x', { now, etag: 'e', fetchImpl: fakeFetch(304) })).toEqual({ kind: 'not-modified' });
    expect(await fetchFeed('https://x', { now, fetchImpl: fakeFetch(304) })).toEqual({ kind: 'failed', code: 'http-304' });
    expect(await fetchFeed('https://x', { now, fetchImpl: fakeFetch(200, '[1]', { etag: 'W/"b"' }) })).toEqual({ kind: 'ok', body: '[1]', etag: 'W/"b"', bytes: 3 });
    expect(await fetchFeed('https://x', { now, fetchImpl: fakeFetch(500) })).toEqual({ kind: 'failed', code: 'http-500' });
    expect(await fetchFeed('https://x', { now, fetchImpl: fakeFetch(302, '', { location: 'https://y' }) })).toEqual({ kind: 'failed', code: 'http-302' });
  });
  it('backs off at least 15 minutes on 403 and 429', async () => {
    expect(await fetchFeed('https://x', { now, fetchImpl: fakeFetch(429, '', { 'retry-after': '60' }) })).toEqual({ kind: 'failed', code: 'http-429', backoffUntil: now + MIN_BACKOFF_MS });
    expect(backoffUntil('3600', now)).toBe(now + 3_600_000);
    expect(backoffUntil(null, now)).toBe(now + MIN_BACKOFF_MS);
  });
  it('rejects a body over the cap', async () => {
    expect(await fetchFeed('https://x', { now, maxBytes: 10, fetchImpl: fakeFetch(200, 'x'.repeat(11)) })).toEqual({ kind: 'failed', code: 'too-large' });
  });
});

describe('push subscriptions (SPEC 10)', () => {
  const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
  it.each([
    ['https://web.push.apple.com/QGx', true],
    ['https://fcm.googleapis.com/fcm/send/abc', true],
    ['https://updates.push.services.mozilla.com/wpush/v2/x', true],
    ['https://wns2-par02p.notify.windows.com/w/?token=x', true],
    ['http://web.push.apple.com/x', false],
    ['https://web.push.apple.com:8443/x', false],
    ['https://user:pw@web.push.apple.com/x', false],
    ['https://push.apple.com.evil.example/x', false],
    ['https://evil.example/web.push.apple.com', false],
    ['https://web.push.apple.com:443/x', true],
    ['https://web.push.apple.com/x#frag', false],
    ['https://web.push.apple.com/x#', false],
    ['https://push.apple.com/x', false],
    ['https://webpush.apple.com/x', false],
    ['https://fcm.googleapis.com.evil.example/x', false],
  ])('%s → %s', (url, ok) => {
    expect(validEndpoint(url)).toBe(ok);
  });
  it('checks keys', () => {
    expect(parseSubscription({ endpoint: 'https://web.push.apple.com/x', keys })).toBeDefined();
    expect(parseSubscription({ endpoint: 'https://web.push.apple.com/x', keys: { ...keys, auth: 'x' } })).toBeUndefined();
  });
  it('formats one opening per notification', () => {
    expect(alertMessage({ oid: 'o1', company: 'Acme', title: 'SWE Intern', location: 'Austin, TX' })).toEqual({
      title: 'New strong match',
      body: 'Acme: SWE Intern (Austin, TX)',
      tag: 'opening-o1',
    });
  });
});
