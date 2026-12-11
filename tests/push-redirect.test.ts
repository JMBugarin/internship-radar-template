import { createECDH, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { generateVAPIDKeys } from 'web-push';
import { expect, it, vi } from 'vitest';
import { webPushSender } from '../lib/alerts.js';

it('issues exactly one HTTPS request when the push service returns a redirect', async () => {
  const targets: string[] = [];
  const request = vi.spyOn(https, 'request').mockImplementation((...args: unknown[]) => {
    const [options, callback] = args;
    if (!options || typeof options !== 'object' || !('hostname' in options) || !('path' in options) || typeof callback !== 'function') throw new Error('missing request options');
    targets.push(`${options.hostname}${options.path}`);
    const response = Object.assign(new EventEmitter(), {
      statusCode: 301, headers: { location: 'https://different.example/follow-up' },
    });
    const client = new EventEmitter();
    // Drive the real HTTPS callback and body lifecycle without opening a socket.
    const end = () => {
      Reflect.apply(callback, undefined, [response]);
      response.emit('end');
    };
    return Object.assign(client, { write: () => true, end }) as unknown as ReturnType<typeof https.request>;
  });

  try {
    const vapid = generateVAPIDKeys();
    const device = createECDH('prime256v1');
    const p256dh = device.generateKeys().toString('base64url');
    const auth = randomBytes(16).toString('base64url');
    const send = webPushSender({
      vapidPublic: vapid.publicKey, vapidPrivate: vapid.privateKey, vapidSubject: 'https://radar.example', testMode: true, manualDailyCap: 8,
    });
    if (!send) throw new Error('push sender missing');
    expect(await send({ endpoint: 'https://web.push.apple.com/redirect', keys: { p256dh, auth } }, '{}')).toEqual({ status: 301 });
    expect(targets).toEqual(['web.push.apple.com/redirect']);
  } finally {
    request.mockRestore();
  }
});
