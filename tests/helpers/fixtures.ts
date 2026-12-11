/** Synthetic profile, feed rows and a local feed service for handler tests. */
import { createHash } from 'node:crypto';
import { FEED_URL } from '../../lib/feed.js';
import type { SourceName } from '../../lib/types.js';

export const SYNTHETIC_PROFILE = {
  gradDate: '2030-05',
  strongThreshold: 60,
  specialties: {
    ml: { weight: 50, evidence: 'Built a synthetic inference demo' },
    backend: { weight: 55, evidence: 'Wrote a synthetic queue service.' },
    infra: { weight: 40, evidence: 'Ran synthetic containers' },
    systems: { weight: 40, evidence: 'Tuned a synthetic allocator' },
    fullstack: { weight: 30, evidence: 'Made a synthetic web page' },
    general: { weight: 35, evidence: 'Shipped synthetic software' },
  },
  skills: [{ label: 'Go', pattern: '\\bgo(lang)?\\b', bonus: 8, evidence: 'Wrote a synthetic Go tool' }],
};
export const PROFILE_B64 = Buffer.from(JSON.stringify(SYNTHETIC_PROFILE)).toString('base64');

let seq = 0;
export function uuid(label: string): string {
  const h = createHash('sha256').update(`${label}:${seq}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface FeedRow {
  id: string;
  company_name: string;
  title: string;
  url: string;
  locations: string[];
  active: boolean;
  is_visible: boolean;
  date_posted?: number;
  date_updated?: number;
  terms?: string[];
  season?: string;
  category?: string;
  degrees?: string[];
}

/** A Simplify row; `job` picks a distinct Greenhouse requisition. */
export function simplifyRow(job: number, over: Partial<FeedRow> = {}): FeedRow {
  return {
    id: uuid(`s${job}`),
    company_name: `Company ${job}`,
    title: 'Backend Software Engineer Intern',
    url: `https://boards.greenhouse.io/company${job}/jobs/${1_000_000 + job}`,
    locations: ['Seattle, WA'],
    active: true,
    is_visible: true,
    terms: ['Summer 2027'],
    category: 'Software Engineering',
    ...over,
  };
}

export function vanshRow(job: number, over: Partial<FeedRow> = {}): FeedRow {
  return {
    id: uuid(`v${job}`),
    company_name: `Company ${job}`,
    title: 'Backend Software Engineer Intern',
    url: `https://go.vansh.nyc/j${job}`,
    locations: ['Seattle, WA'],
    active: true,
    is_visible: true,
    season: 'Summer',
    ...over,
  };
}

/** Inactive filler so bootstrap clears the 50-row minimum without adding candidates. */
export function filler(n: number, prefix: string): FeedRow[] {
  return Array.from({ length: n }, (_, i) => ({
    ...simplifyRow(100_000 + i, { id: uuid(`${prefix}-fill-${i}`) }),
    active: true,
    is_visible: true,
    locations: ['London, UK'],
  }));
}

export interface FeedService {
  fetch: typeof fetch;
  set(source: SourceName, rows: FeedRow[]): void;
  fail(source: SourceName, status: number, headers?: Record<string, string>): void;
  /** Serve an exact body with status 200, for schema-invalid responses. */
  raw(source: SourceName, body: string): void;
  requests: { source: SourceName; etag?: string }[];
}

/** A local feed service with ETags and 304s; it serves only the two configured URLs. */
export function feedService(): FeedService {
  const bodies: Partial<Record<SourceName, string>> = {};
  const failures: Partial<Record<SourceName, { status: number; headers: Record<string, string> }>> = {};
  const requests: FeedService['requests'] = [];
  const etagOf = (b: string) => `W/"${createHash('sha256').update(b).digest('hex').slice(0, 16)}"`;
  const svc: FeedService = {
    requests,
    set(source, rows) {
      bodies[source] = JSON.stringify(rows);
      delete failures[source];
    },
    fail(source, status, headers = {}) {
      failures[source] = { status, headers };
    },
    raw(source, body) {
      bodies[source] = body;
      delete failures[source];
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const source = (Object.entries(FEED_URL).find(([, u]) => u === url)?.[0] ?? '') as SourceName;
      if (!source) throw new Error(`unexpected request to ${url}`);
      const h = new Headers(init?.headers);
      const etag = h.get('if-none-match') ?? undefined;
      requests.push({ source, ...(etag ? { etag } : {}) });
      const f = failures[source];
      if (f) return new Response('', { status: f.status, headers: f.headers });
      const body = bodies[source] ?? '[]';
      const tag = etagOf(body);
      if (etag && etag === tag) return new Response(null, { status: 304 });
      return new Response(body, { status: 200, headers: { etag: tag, 'content-type': 'application/json' } });
    }) as typeof fetch,
  };
  return svc;
}
