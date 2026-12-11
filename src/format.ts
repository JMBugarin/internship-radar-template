const TZ = 'America/Los_Angeles';

const time = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

/** "2:31 PM" today, "Dec 8, 2:31 PM" otherwise (Pacific). */
export function when(t: number, now = Date.now()): string {
  const d = new Date(t);
  return dayKey.format(d) === dayKey.format(new Date(now)) ? time.format(d) : `${day.format(d)}, ${time.format(d)}`;
}

export function dateOnly(t: number): string {
  return day.format(new Date(t));
}

export function clock(t: number): string {
  return time.format(new Date(t));
}

/** "in 4:59" style countdown. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function ago(t: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - t) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}
