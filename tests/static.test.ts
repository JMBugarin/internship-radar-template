import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('static shell (SPEC 11.5, 12)', () => {
  const html = readFileSync('index.html', 'utf8');
  const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
    headers: { source: string; headers: { key: string; value: string }[] }[];
    schedules: Record<string, { schedule: string; timezone: string; function: string }>;
    functions: Record<string, { experimentalTriggers?: { type: string }[] }>;
  };
  const csp = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy')!.value;

  it('allows the inline theme script by its hash and nothing else inline', () => {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    const hash = createHash('sha256').update(scripts[0]![1]!).digest('base64');
    expect(csp).toContain(`'sha256-${hash}'`);
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('defaults to light and remembers only the theme', () => {
    expect(html).toContain('data-theme="light"');
    expect(html).toContain("localStorage.getItem('radar-theme')");
  });

  it('schedules both slots in Pacific time against the private function', () => {
    expect(vercel.schedules['scan-halfhourly']).toEqual({ schedule: '0,30 8-21 * * *', timezone: 'America/Los_Angeles', function: 'api/scheduled-scan' });
    expect(vercel.schedules['scan-last']).toEqual({ schedule: '45 21 * * *', timezone: 'America/Los_Angeles', function: 'api/scheduled-scan' });
    expect(vercel.functions['api/scheduled-scan.ts']!.experimentalTriggers).toEqual([{ type: 'schedule/v1beta' }]);
  });

  it('has a service worker with no fetch handler', () => {
    const sw = readFileSync('public/sw.js', 'utf8');
    expect(sw).not.toMatch(/addEventListener\(\s*['"]fetch/);
    expect(sw).toMatch(/addEventListener\(\s*['"]push/);
  });
});
