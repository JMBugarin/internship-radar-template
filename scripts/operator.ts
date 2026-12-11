/**
 * Operator controls (SPEC 3, 13.2).
 *
 *   npm run operator -- show
 *   npm run operator -- source <simplify|vansh> <off|on>
 *   npm run operator -- pause <hours>
 *   npm run operator -- resume
 *
 * Reads the store credentials from the environment, for example from a file made with
 * `vercel env pull --environment=production .env.production.local` and passed with
 * `node --env-file`. Nothing secret is printed.
 *
 * Turning a source off hides its cards at once and queues a refresh; that run purges the
 * source's snapshot, match data and pending alerts under the scan fence. If the refresh is
 * refused by the cooldown or daily cap, the next scheduled scan applies it. Use it when a
 * publisher withdraws its feed or objects, and turn the source back on only with an
 * acceptable feed or permission.
 *
 * A pause stops new scans and refreshes until it lapses (at most 31 days), for example
 * ahead of a provider quota reset. Already admitted work finishes.
 */
import { envFrom, redisFromEnv } from '../lib/deps.js';
import { enabledSources } from '../lib/policy.js';
import { ScanStore } from '../lib/store-scan.js';
import { pacificDay } from '../lib/time.js';
import { SOURCES, type SourceName } from '../lib/types.js';

const USAGE = `usage: operator show | source <${SOURCES.join('|')}> <off|on> | pause <hours> | resume`;
const args = process.argv.slice(2);
const fail = (): never => {
  console.error(USAGE);
  process.exit(2);
};

const valid =
  (args[0] === 'show' && args.length === 1) ||
  (args[0] === 'resume' && args.length === 1) ||
  (args[0] === 'pause' && args.length === 2) ||
  (args[0] === 'source' && args.length === 3);
if (!valid) fail();
const store = new ScanStore(redisFromEnv());

async function show() {
  const status = await store.readStatus();
  const coord = await store.readCoord(undefined, undefined);
  const pausedUntil = coord.coord.paused === '1' ? Number(coord.coord.pausedUntil ?? 0) : 0;
  console.log(
    JSON.stringify({
      policyVersion: Number(status.policyVersion ?? 0),
      enabled: enabledSources(status),
      pausedUntil: pausedUntil > Date.now() ? new Date(pausedUntil).toISOString() : null,
    }),
  );
}

switch (args[0]) {
  case 'show':
    await show();
    break;
  case 'source': {
    const [, source, action] = args;
    if (!SOURCES.includes(source as SourceName) || (action !== 'on' && action !== 'off')) fail();
    const result = await store.setSourcePolicy(source as SourceName, action === 'on');
    console.log(JSON.stringify(result));
    const cap = envFrom().manualDailyCap;
    let queued = await store.enqueueRefresh(pacificDay(Date.now()), cap);
    if (queued.kind === 'reclock') queued = await store.enqueueRefresh(pacificDay(queued.now), cap);
    console.log(
      queued.kind === 'ok'
        ? 'Refresh queued; it runs from the next status poll or scheduled slot.'
        : `Refresh not queued (${queued.kind}); the next scheduled scan applies the change.`,
    );
    break;
  }
  case 'pause': {
    const hours = Number(args[1]);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 31 * 24) fail();
    await store.setPause(Date.now() + hours * 3_600_000);
    await show();
    break;
  }
  case 'resume':
    await store.setPause(null);
    await show();
    break;
  default:
    fail();
}
