/** The web-push transport treats a redirect or a thrown error as a failed send (SPEC 10.3, V7). */
import { describe, expect, it, vi } from 'vitest';

const calls: unknown[] = [];
vi.mock('web-push', () => ({
  sendNotification: vi.fn(async (sub: { endpoint: string }) => {
    calls.push(sub.endpoint);
    if (sub.endpoint.endsWith('/moved')) throw Object.assign(new Error('Received unexpected response code'), { statusCode: 301 });
    if (sub.endpoint.endsWith('/down')) throw new Error('socket hang up');
    return { statusCode: 201, body: '', headers: {} };
  }),
}));

const { webPushSender } = await import('../lib/alerts.js');

describe('push transport', () => {
  const send = webPushSender({ vapidPublic: 'pub', vapidPrivate: 'priv', vapidSubject: 'https://radar.example' } as never)!;
  const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };

  it('reports a redirect as its status, so dispatch counts it failed and does not follow it', async () => {
    expect(await send({ endpoint: 'https://web.push.apple.com/moved', keys }, '{}')).toEqual({ status: 301 });
    expect(calls).toEqual(['https://web.push.apple.com/moved']);
  });

  it('reports a transport error as status 0 and a success as 2xx', async () => {
    expect(await send({ endpoint: 'https://web.push.apple.com/down', keys }, '{}')).toEqual({ status: 0 });
    expect(await send({ endpoint: 'https://web.push.apple.com/ok', keys }, '{}')).toEqual({ status: 201 });
  });
});
