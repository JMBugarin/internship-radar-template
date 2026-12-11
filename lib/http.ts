/** Shared response and request helpers for API routes (SPEC 12). */

export const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, private',
  Vary: 'Cookie',
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { ...NO_STORE_HEADERS, ...extra } });
}

export const errors = {
  badRequest: (code = 'bad-request') => json({ error: code }, 400),
  unauthorized: () => json({ error: 'unauthorized' }, 401),
  forbidden: () => json({ error: 'forbidden' }, 403),
  notFound: () => json({ error: 'not-found' }, 404),
  method: () => json({ error: 'method-not-allowed' }, 405),
  tooLarge: () => json({ error: 'too-large' }, 413),
};

/** The site origin a write must come from: the request's own origin. */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  let self: string;
  try {
    self = new URL(req.url).origin;
  } catch {
    return false;
  }
  return origin === self;
}

const MAX_BODY = 16 * 1024;

/**
 * Validate a write request: same-origin `Origin` and `Content-Type: application/json`, then parse
 * a small JSON object body. Returns a Response on failure.
 */
export async function readJsonWrite(req: Request): Promise<{ body: Record<string, unknown> } | { error: Response }> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!sameOrigin(req) || type !== 'application/json') return { error: errors.forbidden() };
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_BODY) return { error: errors.tooLarge() };
  const text = await req.text();
  if (text.length > MAX_BODY) return { error: errors.tooLarge() };
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    return { error: errors.badRequest('bad-json') };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { error: errors.badRequest('bad-json') };
  return { body: data as Record<string, unknown> };
}

/** Client IP from Vercel's trusted header. */
export function clientIp(req: Request): string {
  return (req.headers.get('x-real-ip') ?? '').trim() || 'unknown';
}

/** Map layout refusals from either Redis or a checked status read to the API response. */
export function storeError(error: unknown): Response {
  if (error instanceof Error && /\bstore-format\b/.test(error.message)) return json({ error: 'store-format' }, 503);
  throw error;
}
