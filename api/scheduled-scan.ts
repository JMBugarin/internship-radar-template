import { handleSchedule } from '@vercel/schedules';
import { runBizScan } from '../lib/biz/scan.js';
import { slotKey } from '../lib/time.js';
import { depsFromEnv } from '../lib/deps.js';
import { outsideProduction } from '../lib/routes/handler.js';
import { scheduleTrigger } from '../lib/routes/radar.js';
import { runScan } from '../lib/scan.js';

/** The function's limit (vercel.json) less a margin for the platform's own return. */
const FUNCTION_MS = 300_000 - 4_000;

/** Private schedule target (vercel.json). The scan runs within this invocation. */
export const POST = handleSchedule(async (metadata) => {
  const startedAt = Date.now();
  if (outsideProduction()) return;
  const trigger = scheduleTrigger(metadata);
  if (!trigger) return;
  const deps = depsFromEnv();
  const report = await runScan(deps, trigger);
  if (trigger.kind !== 'scheduled' || report.leaseKind !== 'scheduled'
    || report.slotId !== slotKey(trigger.scheduleId, trigger.scheduledAt)) return;
  await runBizScan(deps, trigger.scheduledAt, startedAt + FUNCTION_MS).catch((e: unknown) => console.error('business scan failed', e));
});
