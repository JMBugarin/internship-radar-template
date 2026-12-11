import { readFileSync } from 'node:fs';
import { BUDGET_WINDOW_MS, SCHEDULED_START_RESERVE } from '../lib/scan-scripts.js';
import { describe, expect, it } from 'vitest';
import { inScanWindow, nextScanWindow, pacificDate, pacificDay, slotClose, pacificToUtc, slotsOfDay, SLOT_TIMES } from '../lib/time.js';

const MIN = 60_000;

describe('Pacific time and slots (SPEC 8.1)', () => {
  it('has 29 slots, the last at 21:45', () => {
    expect(SLOT_TIMES.length).toBe(29);
    expect(SLOT_TIMES[0]).toEqual([8, 0]);
    expect(SLOT_TIMES[27]).toEqual([21, 30]);
    expect(SLOT_TIMES[28]).toEqual([21, 45]);
  });
  it('converts wall time across DST', () => {
    expect(pacificToUtc(2026, 12, 9, 8, 0)).toBe(Date.UTC(2026, 11, 9, 16, 0)); // PST
    expect(pacificToUtc(2026, 7, 1, 8, 0)).toBe(Date.UTC(2026, 6, 1, 15, 0)); // PDT
    expect(pacificToUtc(2026, 3, 8, 8, 0)).toBe(Date.UTC(2026, 2, 8, 15, 0)); // DST start day
    expect(pacificToUtc(2026, 11, 1, 8, 0)).toBe(Date.UTC(2026, 10, 1, 16, 0)); // DST end day
  });
  it('keeps every slot plus jitter inside 08:00-22:00', () => {
    for (const day of [Date.UTC(2026, 11, 9, 20), Date.UTC(2026, 6, 1, 20), Date.UTC(2026, 2, 8, 20), Date.UTC(2026, 10, 1, 20)]) {
      for (const s of slotsOfDay(day)) {
        expect(inScanWindow(s)).toBe(true);
        expect(inScanWindow(s + 15 * MIN - 1)).toBe(true);
      }
    }
  });
  it('gives the next window', () => {
    const at1505 = pacificToUtc(2026, 12, 9, 15, 5);
    expect(nextScanWindow(at1505).start).toBe(pacificToUtc(2026, 12, 9, 15, 0));
    expect(nextScanWindow(at1505, pacificToUtc(2026, 12, 9, 15, 3)).start).toBe(pacificToUtc(2026, 12, 9, 15, 30));
    const late = pacificToUtc(2026, 12, 9, 22, 30);
    expect(nextScanWindow(late).start).toBe(pacificToUtc(2026, 12, 10, 8, 0));
    expect(pacificDate(late)).toBe('2026-12-09');
  });
});

it('bounds billing dates and rolling slot hours across the spring change', () => {
  const usage = readFileSync('SPEC.md', 'utf8').split('### 13.2 Usage')[1]!;
  const days = (from: number, until: number) => {
    const dates: number[] = [];
    for (let t = pacificDay(from).start; t < until; t = pacificDay(t).end) dates.push(t);
    return dates;
  };
  const from = pacificToUtc(2026, 2, 20, 23, 30);
  const until = from + BUDGET_WINDOW_MS;
  const dates = days(from, until);
  expect(dates).toHaveLength(33);
  const active = dates.filter((d) => slotsOfDay(d).some((s) => s < until && from < slotClose(s)));
  expect(active).toHaveLength(31);
  expect(active.length * SLOT_TIMES.length).toBeLessThanOrEqual(SCHEDULED_START_RESERVE);
  const billed = Array.from({ length: 12 }, (_, m) => days(Date.UTC(2026, m, 1), Date.UTC(2026, m + 1, 1)).length);
  expect(usage).toContain('UTC calendar billing month');
  expect(usage).toContain(`at most ${Math.max(...billed)} Pacific dates`);
  expect(usage).toContain(`32 × ${SLOT_TIMES.length} = ${SCHEDULED_START_RESERVE}`);
});
