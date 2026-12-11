import { request } from '@playwright/test';

export const BASE = 'https://localhost:8443';
export const PASSPHRASE = 'local synthetic passphrase';

/** Sign in through the API and run one manual scan so the lists have data. */
export default async function globalSetup(): Promise<void> {
  const api = await request.newContext({ baseURL: BASE, ignoreHTTPSErrors: true, extraHTTPHeaders: { origin: BASE } });
  const login = await api.post('/api/login', { data: { passphrase: PASSPHRASE } });
  if (!login.ok()) throw new Error(`login failed: ${login.status()}`);
  const status = await (await api.get('/api/status')).json();
  if (status.version > 0) return;
  const r = await api.post('/api/refresh', { data: {} });
  const body = await r.json();
  if (r.status() !== 202 && body.error !== 'refresh-pending') throw new Error(`refresh failed: ${r.status()} ${JSON.stringify(body)}`);
  for (let i = 0; i < 60; i++) {
    const s = await (await api.get('/api/status')).json();
    if (s.version > 0) return;
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error('the first scan did not publish');
}
