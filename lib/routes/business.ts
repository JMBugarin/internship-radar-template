/** The business board read, open to owner and guest sessions (SPEC 16.5). */
import { liveItems } from '../biz/board.js';
import type { BusinessResponse } from '../biz/types.js';
import type { Deps } from '../deps.js';
import { errors, json } from '../http.js';
import { viewerOf } from './account.js';
import { listings } from './radar.js';

export const BUSINESS_BURST = 20;
export const BUSINESS_PER_DAY = 25;

export async function business(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'GET') return errors.method();
  const viewer = await viewerOf(req, deps);
  if (!viewer) return errors.unauthorized();
  const now = deps.now();
  const resetAt = await deps.account.reserveRead('business', now, BUSINESS_BURST, BUSINESS_PER_DAY);
  if (resetAt) return json({ error: 'read-limit', resetAt, now }, 429);
  const board = await deps.biz.board();
  const items = liveItems(board?.items ?? [], now);
  const total = board?.total ?? 0;
  const stored = board?.items.length ?? 0;
  const body: BusinessResponse = {
    role: viewer.kind,
    now,
    gen: board?.gen ?? 0,
    builtAt: board?.builtAt ?? 0,
    sources: board?.sources ?? [],
    items,
    total: Math.max(0, total - (stored - items.length)),
    // A board stored before `left` existed: count each opening it cut as one row.
    left: board?.left ?? (board?.sources ?? []).reduce((n, s) => n + (s.capped ?? 0), total - stored),
  };
  return json(body);
}

/** The business board shares the listings function: Hobby allows 12 per deployment. */
export function listingsOrBusiness(req: Request, deps: Deps): Promise<Response> {
  return new URL(req.url).searchParams.get('board') === 'business' ? business(req, deps) : listings(req, deps);
}
