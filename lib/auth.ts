/** Passphrase hashing and session tokens (SPEC 12). Node runtime only. */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const N_LOG2 = 15;
const R = 8;
const P = 1;
const KEY_LEN = 32;
const SALT_LEN = 16;
const MAXMEM = 64 * 1024 * 1024;

export const SESSION_COOKIE = '__Host-radar_session';
export const SESSION_TTL_S = 15_552_000; // 180 days
export const MAX_SESSIONS = 20;

function derive(passphrase: string, salt: Buffer, nLog2: number, r: number, p: number, keyLen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(passphrase.normalize('NFKC'), salt, keyLen, { N: 2 ** nLog2, r, p, maxmem: MAXMEM }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** Hash a passphrase into `scrypt$15$8$1$<salt>$<key>` (base64url). */
export async function hashPassphrase(passphrase: string): Promise<string> {
  const salt = randomBytes(SALT_LEN);
  const key = await derive(passphrase, salt, N_LOG2, R, P, KEY_LEN);
  return `scrypt$${N_LOG2}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** Verify a passphrase against a stored hash. Malformed hashes never verify. */
export async function verifyPassphrase(passphrase: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [nLog2, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  if (nLog2 !== N_LOG2 || r !== R || p !== P) return false;
  const salt = Buffer.from(parts[4]!, 'base64url');
  const expected = Buffer.from(parts[5]!, 'base64url');
  if (salt.length !== SALT_LEN || expected.length !== KEY_LEN) return false;
  if (passphrase.length === 0 || passphrase.length > 1024) return false;
  const key = await derive(passphrase, salt, nLog2, r, p, KEY_LEN);
  return timingSafeEqual(key, expected);
}

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sessionId(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_S}`;
}

/** Readable by the page so it can choose the guest view without a request. Not a credential. */
export const ROLE_COOKIE = '__Host-radar_role';

export function roleCookie(kind: 'owner' | 'guest'): string {
  return kind === 'guest' ? `${ROLE_COOKIE}=guest; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_S}` : clearRoleCookie();
}

export function clearRoleCookie(): string {
  return `${ROLE_COOKIE}=; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

/** The session token from a Cookie header, if present and well formed. */
export function readSessionToken(cookieHeader: string | null): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== SESSION_COOKIE) continue;
    const v = part.slice(i + 1).trim();
    return /^[A-Za-z0-9_-]{43}$/.test(v) ? v : undefined;
  }
  return undefined;
}
