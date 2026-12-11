import { describe, expect, it } from 'vitest';
import { pushDispatch } from '../lib/routes/push-dispatch.js';

// No store is configured here, so a request that reaches its route answers 503.
const env = {} as NodeJS.ProcessEnv;
const req = (method: string, path: string) => new Request(`https://radar.example${path}`, { method });

describe('push dispatch', () => {
  const { GET, POST } = pushDispatch(env);

  it('routes each known action on its method', async () => {
    expect((await GET(req('GET', '/api/push/key'))).status).toBe(503);
    expect((await POST(req('POST', '/api/push/subscribe'))).status).toBe(503);
    expect((await POST(req('POST', '/api/push/unsubscribe'))).status).toBe(503);
  });

  it('answers 405 for a known action on the wrong method', async () => {
    expect((await POST(req('POST', '/api/push/key'))).status).toBe(405);
    expect((await GET(req('GET', '/api/push/subscribe'))).status).toBe(405);
  });

  it('answers 404 for unknown or inherited names and other paths', async () => {
    for (const path of ['/api/push/other', '/api/push/constructor', '/api/push/__proto__', '/api/push/key/extra', '/api/push/', '/api/pushkey']) {
      expect((await GET(req('GET', path))).status, path).toBe(404);
    }
  });

  it('keeps Preview unavailable', async () => {
    const preview = pushDispatch({ VERCEL_ENV: 'preview' } as NodeJS.ProcessEnv);
    expect((await preview.GET(req('GET', '/api/push/key'))).status).toBe(503);
  });
});
