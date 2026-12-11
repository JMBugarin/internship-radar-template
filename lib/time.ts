/** Pacific-time helpers and the scheduled-scan slots (SPEC 8.1). */

export const TZ = 'America/Los_Angeles';
const MIN = 60_000;
/** Hobby schedule jitter: a run starts 0-15 minutes after its slot. */
export const JITTER_MS = 15 * MIN;

const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function pacificParts(t: number): ZonedParts {
  const out: Record<string, number> = {};
  for (const p of partsFmt.formatToParts(new Date(t))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out as unknown as ZonedParts;
}

/** Offset of Pacific time from UTC at instant t, in ms (negative). */
function offsetAt(t: number): number {
  const p = pacificParts(t);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** The instant of a Pacific wall-clock time. Nonexistent times resolve forward. */
export function pacificToUtc(year: number, month: number, day: number, hour: number, minute: number): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t);
  return t;
}

/** Pacific calendar date "YYYY-MM-DD" for t. */
export function pacificDate(t: number): string {
  const p = pacificParts(t);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Slot times of one Pacific day, as [hour, minute]. */
export const SLOT_TIMES: readonly [number, number][] = [
  ...Array.from({ length: 14 }, (_, i) => [
    [8 + i, 0],
    [8 + i, 30],
  ] as [number, number][]).flat(),
  [21, 45],
];

/** Slots of the Pacific day containing t, as instants. */
export function slotsOfDay(t: number): number[] {
  const p = pacificParts(t);
  return SLOT_TIMES.map(([h, m]) => pacificToUtc(p.year, p.month, p.day, h, m));
}

/** The first slot at or after t (looking up to two days ahead). */
export function nextSlotAtOrAfter(t: number): number {
  for (let d = 0; d < 3; d++) {
    const s = slotsOfDay(t + d * 24 * 3_600_000).find((x) => x >= t);
    if (s !== undefined) return s;
  }
  throw new Error('no slot found');
}

/**
 * The next scan window shown in the status bar: the earliest slot that has not been covered
 * by a run started at or after it, as [slot, slot + jitter].
 */
export function nextScanWindow(now: number, lastRunStartedAt?: number): { start: number; end: number } {
  let s = nextSlotAtOrAfter(now - JITTER_MS);
  if (s < now && lastRunStartedAt !== undefined && lastRunStartedAt >= s) s = nextSlotAtOrAfter(s + 1);
  return { start: s, end: s + JITTER_MS };
}

/** True when t is inside 08:00-22:00 Pacific. */
export function inScanWindow(t: number): boolean {
  const p = pacificParts(t);
  return p.hour >= 8 && p.hour < 22;
}

const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
export function pacificTime(t: number): string {
  return timeFmt.format(new Date(t));
}

export const SLOT_WINDOW_MS = 15 * MIN;
export const SPACING_MS = 15 * MIN;
export const LEDGER_MS = 48 * 3_600_000;
export const SCHEDULE_IDS = { halfHourly: 'scan-halfhourly', last: 'scan-last' } as const;

/** 22:00 Pacific on the day of t. */
export function dayClose(t: number): number {
  const p = pacificParts(t);
  return pacificToUtc(p.year, p.month, p.day, 22, 0);
}

/** A slot's admission window closes at slot + 15 minutes or 22:00 Pacific, whichever is first. */
export function slotClose(scheduledAt: number): number {
  return Math.min(scheduledAt + SLOT_WINDOW_MS, dayClose(scheduledAt));
}

/** Slot key: schedule ID and provider scheduledAt. */
export function slotKey(scheduleId: string, scheduledAt: number): string {
  return `${scheduleId}@${new Date(scheduledAt).toISOString()}`;
}

/** The schedule that owns a nominal slot time. */
export function scheduleOf(scheduledAt: number): string {
  const p = pacificParts(scheduledAt);
  return p.hour === 21 && p.minute === 45 ? SCHEDULE_IDS.last : SCHEDULE_IDS.halfHourly;
}

export interface NominalSlot {
  id: string;
  scheduledAt: number;
  closeAt: number;
}

/** Nominal slots of the last 48 hours whose window has closed by `now`. */
export function closedSlots(now: number): NominalSlot[] {
  const out: NominalSlot[] = [];
  for (let d = -3; d <= 0; d++) {
    for (const s of slotsOfDay(now + d * 24 * 3_600_000)) {
      const closeAt = slotClose(s);
      if (closeAt <= now && s >= now - LEDGER_MS && !out.some((o) => o.scheduledAt === s)) {
        out.push({ id: slotKey(scheduleOf(s), s), scheduledAt: s, closeAt });
      }
    }
  }
  return out.sort((a, b) => a.scheduledAt - b.scheduledAt);
}

/** Bounds of the Pacific calendar day containing t, and the next midnight. */
export function pacificDay(t: number): { start: number; end: number } {
  const p = pacificParts(t);
  const start = pacificToUtc(p.year, p.month, p.day, 0, 0);
  const next = pacificParts(start + 26 * 3_600_000);
  return { start, end: pacificToUtc(next.year, next.month, next.day, 0, 0) };
}
