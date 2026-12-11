/**
 * Production secret helpers (SPEC 12, 15). Each command writes a value only to a pipe or a
 * private file, never to a terminal, so it can go straight into `vercel env add`.
 *
 *   npm run -s provision -- pass-hash <file>   | vercel env add RADAR_PASS_HASH -e production --sensitive
 *   npm run -s provision -- profile <file>     | vercel env add RADAR_PROFILE -e production --sensitive
 *   npm run -s provision -- vapid <dir>        writes vapid-public and vapid-private (mode 0600)
 *
 * `pass-hash` reads the passphrase from a file the owner filled in a private prompt and
 * prints only its scrypt hash. `profile` validates the derived profile and prints it as
 * base64. Errors name the problem, never the content.
 */
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateVAPIDKeys } from 'web-push';
import { hashPassphrase, verifyPassphrase } from '../lib/auth.js';
import { loadProfile, ProfileError } from '../lib/profile.js';

const USAGE = 'usage: provision pass-hash <file> | profile <file> | vapid <dir>';
const die = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};
const [cmd, arg = die(USAGE), ...rest] = process.argv.slice(2);
if (rest.length) die(USAGE);

const toPipe = (value: string): void => {
  if (process.stdout.isTTY) die('refusing to print a secret to a terminal; pipe it to vercel env add');
  process.stdout.write(value);
};

switch (cmd) {
  case 'pass-hash': {
    const pass = readFileSync(arg, 'utf8').replace(/[\r\n]+$/, '');
    if (pass.length < 12) die('passphrase must be at least 12 characters');
    if (pass.length > 1024) die('passphrase must be at most 1024 characters');
    const hash = await hashPassphrase(pass);
    if (!(await verifyPassphrase(pass, hash))) die('hash self-check failed');
    toPipe(hash);
    break;
  }
  case 'profile': {
    const b64 = readFileSync(arg).toString('base64');
    try {
      loadProfile(b64);
    } catch (e) {
      die(e instanceof ProfileError ? `profile invalid: ${e.message}` : 'profile invalid');
    }
    toPipe(b64);
    break;
  }
  case 'vapid': {
    const keys = generateVAPIDKeys();
    for (const [name, value] of [
      ['vapid-public', keys.publicKey],
      ['vapid-private', keys.privateKey],
    ] as const) {
      const path = join(arg, name);
      writeFileSync(path, value, { mode: 0o600, flag: 'wx' });
      chmodSync(path, 0o600);
    }
    console.error(`wrote vapid-public and vapid-private in ${arg}`);
    break;
  }
  default:
    die(USAGE);
}
