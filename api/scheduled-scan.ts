import { handleSchedule } from '@vercel/schedules';
import { depsFromEnv } from '../lib/deps.js';
import { outsideProduction } from '../lib/routes/handler.js';
import { scheduleTrigger } from '../lib/routes/radar.js';
import { runScan } from '../lib/scan.js';

/** Private schedule target (vercel.json). The scan runs within this invocation. */
export const POST = handleSchedule(async (metadata) => {
  if (outsideProduction()) return;
  const trigger = scheduleTrigger(metadata);
  if (!trigger) return;
  await runScan(depsFromEnv(), trigger);
});
