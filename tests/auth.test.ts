import { describe, expect, it } from 'vitest';
import { hashPassphrase, newSessionToken, readSessionToken, sessionCookie, sessionId, verifyPassphrase } from '../lib/auth.js';

describe('passphrase and sessions (SPEC 12)', () => {
  it('hashes in the stored format and verifies', async () => {
    const h = await hashPassphrase('correct horse battery staple');
    expect(h).toMatch(/^scrypt\$15\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(await verifyPassphrase('correct horse battery staple', h)).toBe(true);
    expect(await verifyPassphrase('wrong', h)).toBe(false);
  });
  it('never verifies malformed or weakened hashes', async () => {
    const h = await hashPassphrase('x');
    expect(await verifyPassphrase('x', h.replace('scrypt$15', 'scrypt$10'))).toBe(false);
    expect(await verifyPassphrase('x', 'plain')).toBe(false);
    expect(await verifyPassphrase('', h)).toBe(false);
  });
  it('issues opaque tokens and a host-only cookie', () => {
    const t = newSessionToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessionId(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionCookie(t)).toBe(`__Host-radar_session=${t}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=15552000`);
    expect(readSessionToken(`a=b; __Host-radar_session=${t}`)).toBe(t);
    expect(readSessionToken('__Host-radar_session=short')).toBeUndefined();
  });
});
