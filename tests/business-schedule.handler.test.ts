import { describe, expect, it, vi } from 'vitest';
import { POST } from '../api/scheduled-scan.js';
import { BIZ_FIXTURES } from '../dev/biz-fixtures.js';
import * as depsModule from '../lib/deps.js';
import { runScan } from '../lib/scan.js';
import { pacificDay, scheduleOf, slotKey } from '../lib/time.js';
import { localAvailable } from './helpers/redis.js';
import { at, rig } from './helpers/rig.js';

vi.mock('@vercel/schedules', () => ({ handleSchedule: (handler: unknown) => handler }));

describe.skipIf(!(await localAvailable()))('scheduled business admission', () => {
  const scheduledAt = at(18, 8, 0);
  const scheduleId = scheduleOf(scheduledAt);
  const trigger = { kind: 'scheduled', scheduledAt, scheduleId, executionId: 'local' } as const;
  const metadata = { name: scheduleId, scheduledAt: new Date(scheduledAt), executionId: trigger.executionId };
  const deliver = POST as unknown as (meta: typeof metadata) => Promise<void>;

  it.each(['normal', 'manual recovery', 'different slot'])('checks the actual lease on %s', async (mode) => {
    const { deps, clock, feed } = rig(scheduledAt);
    const getDeps = vi.spyOn(depsModule, 'depsFromEnv').mockReturnValue(deps);
    const begin = vi.spyOn(deps.biz, 'begin');
    deps.fetchImpl = (input, init) => {
      const body = BIZ_FIXTURES[String(input)];
      return body ? Promise.resolve(new Response(body)) : feed.fetch(input, init);
    };
    try {
      if (mode === 'manual recovery') {
        expect(await runScan(deps, trigger)).toMatchObject({ leaseKind: 'scheduled', slotId: slotKey(scheduleId, scheduledAt) });
        clock.t += 20 * 60_000;
        expect((await deps.scan.enqueueRefresh(pacificDay(clock.t), 8)).kind).toBe('ok');
      } else if (mode === 'different slot') {
        const admit = deps.scan.admit.bind(deps.scan);
        deps.scan.admit = async (input) => {
          const result = await admit(input);
          if (result.kind === 'admitted') result.lease.slotId = slotKey(scheduleId, scheduledAt - 7_200_000);
          return result;
        };
      }
      await deliver(metadata);
      if (mode === 'manual recovery') {
        const status = (await deps.scan.readPublished()).status;
        expect(status['run.trigger']).toBe('manual');
      }
      expect(begin).toHaveBeenCalledTimes(mode === 'normal' ? 1 : 0);
      expect((await deps.biz.board())?.gen).toBe(mode === 'normal' ? scheduledAt : undefined);
      if (mode === 'normal') {
        await deliver(metadata);
        expect(begin).toHaveBeenCalledTimes(1);
      }
    } finally {
      getDeps.mockRestore();
    }
  });
});
