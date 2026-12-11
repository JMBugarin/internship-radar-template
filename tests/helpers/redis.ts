import { randomBytes } from 'node:crypto';
import { Redis } from '@upstash/redis';

/** The local isolated store from dev/compose.yaml. Tests skip when it is not running. */
export const LOCAL_URL = process.env.RADAR_TEST_REDIS_URL ?? 'http://127.0.0.1:18079';
export const LOCAL_TOKEN = process.env.RADAR_TEST_REDIS_TOKEN ?? 'local-only-token';

export function localRedis(): Redis {
  return new Redis({ url: LOCAL_URL, token: LOCAL_TOKEN, automaticDeserialization: false });
}

export async function localAvailable(): Promise<boolean> {
  try {
    const res = await fetch(LOCAL_URL, { method: 'POST', headers: { Authorization: `Bearer ${LOCAL_TOKEN}`, 'Content-Type': 'application/json' }, body: '["PING"]', signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

export function testPrefix(): string {
  return `t:${randomBytes(6).toString('hex')}:`;
}
