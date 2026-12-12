/** Read-time routing, fit, blocklist and hides over the published cards (SPEC 7, 11.1). */
import type { Item, ListingsResponse } from './api-types.js';
import type { Card } from './identity.js';
import { compareScored, FLAG_TEXT, keeps, onList, scoreOpening, watchedOpening, type LoadedProfile } from './profile.js';
import type { Settings } from './types.js';

export const FRESH_MS = 24 * 3_600_000;

export interface ViewInput {
  cards: readonly Card[];
  settings: Settings;
  /** Identities with one or more active hide actions. */
  hidden: ReadonlySet<string>;
  profile: LoadedProfile | undefined;
  now: number;
}

/** Main: a preferred area, an unclear location, or a watchlist company anywhere in the US. */
export function onMain(card: Card, watchlist: readonly string[]): boolean {
  return card.locs.some((l) => l.us && l.preferred) || card.flags.includes('location-unclear') || watchedOpening(card, watchlist);
}

/**
 * Whether a published card is shown now: before its 72-hour boundary, or past it while a
 * member company that kept it is on the current watchlist (SPEC 6.8, 11.1).
 */
export function cardLive(card: Card, watchlist: readonly string[], now: number): boolean {
  return now < card.expiresAt || keeps(card, watchlist);
}

export function toItem(card: Card, settings: Settings, profile: LoadedProfile | undefined, now: number): Item {
  const watchlist = watchedOpening(card, settings.watchlist);
  // A repost re-lists a role posted before, so it is never New (SPEC 6.9).
  const fresh = card.repostOf === undefined && now - card.firstSeenAt <= FRESH_MS;
  const item: Item = {
    oid: card.oid,
    company: card.company,
    title: card.title,
    locations: card.locs.map((l) => ({ text: l.text, ...(l.state ? { state: l.state } : {}), remote: l.remote, preferred: l.preferred, us: l.us })),
    terms: card.terms,
    specialty: card.specialty,
    platform: card.platform,
    sources: card.sources,
    firstSeenAt: card.firstSeenAt,
    expiresAt: card.expiresAt,
    ...(keeps(card, settings.watchlist) ? { keep: true } : {}),
    fresh,
    watchlist,
    tier: fresh ? 3 : 4,
    flags: card.flags.map((code) => ({ code, text: FLAG_TEXT[code] })),
  };
  if (card.applyUrl) item.applyUrl = card.applyUrl;
  if (card.postedAt !== undefined) item.postedAt = card.postedAt;
  if (card.repostOf !== undefined) item.repostOf = card.repostOf;
  if (profile) {
    const s = scoreOpening(profile, card, settings.watchlist, now);
    item.fit = s.fit;
    item.strong = s.strong;
    item.tier = s.tier;
    item.explanation = s.explanation;
  }
  return item;
}

export interface ViewLists {
  main: Item[];
  outOfState: Item[];
  hidden: Item[];
}

/** Current, unblocked cards split into Main, Out of State and Hidden. */
export function buildView(v: ViewInput): ViewLists {
  const out: ViewLists = { main: [], outOfState: [], hidden: [] };
  for (const card of v.cards) {
    if (!cardLive(card, v.settings.watchlist, v.now)) continue;
    if (onList(card.company, v.settings.blocklist)) continue;
    const item = toItem(card, v.settings, v.profile, v.now);
    if (v.hidden.has(card.oid)) out.hidden.push(item);
    else if (onMain(card, v.settings.watchlist)) out.main.push(item);
    else out.outOfState.push(item);
  }
  out.main.sort(compareScored);
  out.outOfState.sort(compareScored);
  out.hidden.sort(compareScored);
  return out;
}

export type ListingsBody = Omit<ListingsResponse, 'main' | 'outOfState' | 'hidden'> & ViewLists;
