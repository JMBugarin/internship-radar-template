/** The published card projection, its digest and material-change detection (SPEC 8.4). */
import { pack, sha256, unpack } from './codec.js';
import type { Card } from './identity.js';

export interface Published {
  v: 1;
  digest: string;
  cards: Card[];
}

/** JSON with object keys sorted, so key order never changes the digest. */
export function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(x);
}

/** Canonical cards: sorted by oid, with set-like arrays sorted. */
export function canonicalCards(cards: readonly Card[]): Card[] {
  return [...cards]
    .map((c) => ({ ...c, sources: [...c.sources].sort(), members: [...c.members].sort(), keys: [...c.keys].sort() }))
    .sort((a, b) => (a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0));
}

export function digestCards(cards: readonly Card[]): string {
  return sha256(canonical(canonicalCards(cards)));
}

export function buildPublished(cards: readonly Card[]): Published {
  const sorted = canonicalCards(cards);
  return { v: 1, digest: sha256(canonical(sorted)), cards: sorted };
}

export function encodePublished(p: Published): string {
  return pack(p);
}

export function decodePublished(raw: string | null | undefined): Published {
  if (!raw) return { v: 1, digest: digestCards([]), cards: [] };
  const p = unpack<Published>(raw);
  if (p.v !== 1 || !Array.isArray(p.cards)) throw new Error('published schema');
  return p;
}
