/**
 * Grouping, durable opening identity, expiry and retention (SPEC 6.3-6.6).
 * Pure: the caller supplies listed rows, the previous state, the time and an ID source.
 */
import { repostGapOk, sourceOf, type Display, type Row } from './candidates.js';
import { locsCompatible } from './locations.js';
import { matchTitle, normCompany } from './normalize.js';
import { parseTerms, seasonsCompatible, termsCompatible, type Season, type Term } from './terms.js';
import { type FlagCode, type Platform, type SourceName, type Specialty } from './types.js';

export const EXPIRY_MS = 72 * 3_600_000;
export const RETAIN_MS = 7 * 24 * 3_600_000;
const PAIR_MS = 7 * 24 * 3_600_000;

/** Normalized match inputs captured when a direct member expires (SPEC 6.6). */
export type MatchTuple = [company: string, title: string, locs: string[], seasons: Season[], postedAt: number | null];

export type Placement =
  | { kind: 'standalone'; oid: string }
  | { kind: 'alias'; oid: string; target: string }
  | { kind: 'continuation'; oid: string }
  | { kind: 'absorbed' };

export interface MemberRec {
  source: SourceName;
  homeOid: string;
  firstSeenAt: number;
  ageRef: number;
  absentSince?: number;
  expiredAt?: number;
  /** Simplify: the direct group ID the member had when last listed. */
  groupId?: string;
  /**
   * Simplify: the home this member had before an unverified regrouping moved it. Kept,
   * with that identity's state, so the member can return to it (SPEC 6.4 step 4).
   */
  prevHome?: string;
  prevHomeGroup?: string;
  /** Simplify: match inputs kept after expiry. */
  match?: MatchTuple;
  /** Shortlinks: current placement. */
  placement?: Placement;
  /** Shortlinks: the direct identity this row last represented (alias or continuation). */
  lastDirect?: string;
}

interface RepostEvidence {
  first: number;
  company: string;
  title: string;
  locs: string[];
  terms: Term[];
}

export interface IdentityRec {
  kind: 'direct' | 'shortlink';
  firstSeenAt: number;
  ageRef: number;
  expiredAt?: number;
  /** By supporting member, scoped to this opening even when a shortlink splits. */
  reposts?: Record<string, RepostEvidence>;
  /** Alert reservation marker (SPEC 10.2). */
  alertId?: string;
  alertAt?: number;
}

export interface KeyRec {
  oid: string;
  /** Backing member observations: member -> absentSince (0 while listed). */
  obs: Record<string, number>;
}

export interface IdentityState {
  v: 3;
  members: Record<string, MemberRec>;
  ids: Record<string, IdentityRec>;
  keys: Record<string, KeyRec>;
  /** First accepted 200 per source. */
  bootstrapped: Partial<Record<SourceName, number>>;
}

export function emptyIdentity(): IdentityState {
  return { v: 3, members: {}, ids: {}, keys: {}, bootstrapped: {} };
}

export type SourceStatusKind = 'accepted' | 'not-modified' | 'failed' | 'disabled';

export interface SourceInput {
  source: SourceName;
  status: SourceStatusKind;
  /** Accepted or not-modified: the current rows. Failed: the last accepted snapshot rows. */
  rows: Row[];
  /** Accepted: the preceding snapshot rows, to capture match rows of members that leave. */
  previous?: Row[];
}

export interface CardLoc {
  text: string;
  state?: string;
  remote: boolean;
  us: boolean;
  preferred: boolean;
}

/** One published opening: settings-independent (SPEC 6.7, 8.4). */
export interface Card {
  oid: string;
  company: string;
  title: string;
  locs: CardLoc[];
  terms: string[];
  specialty: Specialty;
  platform: Platform;
  applyUrl?: string;
  sources: SourceName[];
  members: string[];
  keys: string[];
  postedAt?: number;
  /** Earliest qualifying closed posting date (SPEC 6.9). */
  repostOf?: number;
  /** Set only when the date comes from a source no longer shown. */
  repostSource?: SourceName;
  firstSeenAt: number;
  expiresAt: number;
  flags: FlagCode[];
  /**
   * Normalized companies of the members that decide watchlist keeping: the direct members,
   * or the shortlink itself. Omitted when the display company supplies the same evidence. While any
   * of them is on the current watchlist the card stays past `expiresAt` (SPEC 6.8).
   */
  watch?: string[];
}

/** Source policy also covers retained dates, without adding a stale source chip. */
export function contributingSources(card: Card): SourceName[] {
  return card.repostSource ? [...card.sources, card.repostSource] : card.sources;
}

export interface AdvanceResult {
  state: IdentityState;
  cards: Card[];
  /**
   * Openings past their boundary that a watchlist company still lists, published alongside
   * `cards` but never discoveries (SPEC 6.8). Each has `watch` and its past `expiresAt`.
   */
  held: Card[];
  /** Verified merges: hides and alert state move from `from` to `to`. */
  merges: { from: string; to: string }[];
  /** Identities removed from state; their hide actions and alert records can go. */
  pruned: string[];
  /** Newly discovered openings eligible for alert consideration (SPEC 10.2). */
  discoveries: string[];
  /** Listed members whose display payload must stay in the snapshot (SPEC 6.6). */
  hot: Set<string>;
  /** Sources with a listed row that needs display fields that were compacted away. */
  rehydrate: Set<SourceName>;
}

interface DirectGroup {
  id: string; // groupId
  key?: string;
  direct: Row[];
  aliases: Row[];
}

interface ShortGroup {
  row: Row;
}

type Claim = { group: Group; oid: string; rank: number; overlap: number; first: number; minMember: string };
type Group = { kind: 'direct'; g: DirectGroup; oid?: string; isNew?: boolean } | { kind: 'short'; g: ShortGroup; oid?: string; isNew?: boolean; continuation?: boolean };

const min = (a: number, b: number | null | undefined) => (b === null || b === undefined ? a : Math.min(a, b));

function matches(v: Row, t: MatchTuple): boolean {
  const [company, title, locs, seasons, postedAt] = t;
  const vt = matchTitle(v.title);
  if (!v.company || !vt || v.company !== company || vt !== matchTitle(title)) return false;
  if (!locsCompatible(v.locs, locs)) return false;
  if (!seasonsCompatible(v.seasons, seasons)) return false;
  if (v.postedAt !== null && postedAt !== null && Math.abs(v.postedAt - postedAt) > PAIR_MS) return false;
  return true;
}

function tupleOf(r: Row): MatchTuple {
  return [r.company, r.title, r.locs, r.seasons, r.postedAt];
}

function clone<T>(x: T): T {
  return structuredClone(x);
}

/**
 * Advance identity state by one scan. `watched` says whether a normalized company is on the
 * watchlist at scan time. Openings it covers carry `watch`, and once past their boundary
 * they stay published as held cards while a source lists them (SPEC 6.8).
 */
export function advance(
  prev: IdentityState,
  inputs: SourceInput[],
  now: number,
  newId: () => string,
  watched: (company: string) => boolean = () => false,
): AdvanceResult {
  const st = clone(prev);
  // Placements before this scan, for the alert inheritance rule (SPEC 10.2).
  const priorPlacement = new Map<string, Placement['kind']>();
  for (const [m, rec] of Object.entries(st.members)) if (rec.placement) priorPlacement.set(m, rec.placement.kind);
  const status = new Map(inputs.map((i) => [i.source, i.status]));
  const usable = (s: SourceName) => status.get(s) === 'accepted' || status.get(s) === 'not-modified';
  const establishedFresh = new Set<SourceName>();
  for (const i of inputs) {
    if (i.status === 'accepted') {
      if (st.bootstrapped[i.source] === undefined) st.bootstrapped[i.source] = now;
      else establishedFresh.add(i.source);
    }
  }

  // Disabled sources contribute nothing and their history is purged (SPEC 3).
  for (const i of inputs) {
    if (i.status !== 'disabled') continue;
    for (const [m, rec] of Object.entries(st.members)) if (rec.source === i.source) delete st.members[m];
    // Re-enabling the source later is a fresh, silent bootstrap.
    delete st.bootstrapped[i.source];
  }

  // 1. Observations (SPEC 6.5, 6.6).
  const listed = new Map<string, Row>();
  for (const i of inputs) if (i.status !== 'disabled') for (const r of i.rows) listed.set(r.member, r);
  const createdNow = new Set<string>();
  for (const [m, r] of listed) {
    let rec = st.members[m];
    if (!rec) {
      rec = { source: r.source, homeOid: '', firstSeenAt: now, ageRef: min(now, r.ageInput) };
      st.members[m] = rec;
      createdNow.add(m);
    } else if (usable(r.source)) {
      rec.ageRef = min(rec.ageRef, r.ageInput);
      delete rec.absentSince;
    }
  }
  const previous = new Map<string, Row>();
  for (const i of inputs) if (i.status === 'accepted') for (const r of i.previous ?? []) previous.set(r.member, r);
  for (const [m, rec] of Object.entries(st.members)) {
    if (!listed.has(m) && usable(rec.source) && rec.absentSince === undefined) {
      rec.absentSince = now;
      // Keep the last match row of a departing direct member, for use if its opening expires.
      const last = previous.get(m);
      if (rec.source === 'simplify' && last && !rec.match) rec.match = tupleOf(last);
    }
  }

  // Revision 2 kept dates only in displays. Import them on their prior opening before
  // the first full refresh can remove a row or its twin.
  for (const r of previous.values()) {
    if (r.display?.repostOf === undefined || r.display.repostMatch) continue;
    const rec = st.members[r.member];
    if (!rec || rec.placement?.kind === 'absorbed') continue;
    const id = st.ids[rec.placement?.oid ?? rec.homeOid];
    if (id) rememberRepost(id, r);
  }
  const prunable = (rec: MemberRec) => rec.absentSince !== undefined && usable(rec.source) && now >= rec.absentSince + RETAIN_MS;
  // A purge or a corrected supporting row invalidates its evidence even off screen.
  for (const id of Object.values(st.ids)) {
    if (!id.reposts) continue;
    for (const [m, evidence] of Object.entries(id.reposts)) {
      const rec = st.members[m];
      const row = listed.get(m);
      const contradicted = row?.display && (row.postedAt === null || !repostGapOk(row.postedAt, evidence.first) || !fitsRepost(row, evidence));
      if (!rec || prunable(rec) || contradicted) delete id.reposts[m];
    }
    if (!Object.keys(id.reposts).length) delete id.reposts;
  }

  // 2. Direct groups (SPEC 6.3 step 1). An expired member that changed to a distinct group
  // keeps its tombstone and is held out of the new group (SPEC 6.5). Expiry is resolved at
  // this scan's time, so a boundary passed since the last scan counts too.
  const directs = new Map<string, DirectGroup>();
  const heldOut = new Set<string>();
  for (const r of listed.values()) {
    if (r.source !== 'simplify' || !r.groupId) continue;
    const rec = st.members[r.member]!;
    const expired = rec.expiredAt !== undefined || (!createdNow.has(r.member) && isExpired(st.ids[rec.homeOid], now));
    if (expired && rec.groupId !== undefined && rec.groupId !== r.groupId) {
      heldOut.add(r.member);
      rec.match ??= tupleOf(previous.get(r.member) ?? r);
      continue;
    }
    let g = directs.get(r.groupId);
    if (!g) {
      g = { id: r.groupId, direct: [], aliases: [], ...(r.groupId.startsWith('req:') ? { key: r.groupId.slice(4) } : {}) };
      directs.set(r.groupId, g);
    }
    g.direct.push(r);
  }

  // Prior home of each listed direct group, for resolving retained matches.
  const priorHomeToGroup = new Map<string, string>();
  for (const g of directs.values()) {
    for (const r of g.direct) {
      const h = createdNow.has(r.member) ? '' : st.members[r.member]!.homeOid;
      if (h && !priorHomeToGroup.has(h)) priorHomeToGroup.set(h, g.id);
    }
    if (g.key && st.keys[g.key] && !priorHomeToGroup.has(st.keys[g.key]!.oid)) priorHomeToGroup.set(st.keys[g.key]!.oid, g.id);
  }

  // Match targets: listed direct rows plus retained expired match rows (SPEC 6.3 step 2).
  type Target = { target: string; tuple: MatchTuple };
  const byName = new Map<string, Target[]>();
  const addTarget = (t: Target) => {
    const k = `${t.tuple[0]}\u0000${matchTitle(t.tuple[1])}`;
    const list = byName.get(k);
    if (list) list.push(t);
    else byName.set(k, [t]);
  };
  const groupOfMember = new Map<string, string>();
  for (const g of directs.values()) {
    for (const r of g.direct) {
      addTarget({ target: g.id, tuple: tupleOf(r) });
      groupOfMember.set(r.member, g.id);
    }
  }
  for (const [m, rec] of Object.entries(st.members)) {
    if (rec.source !== 'simplify' || !rec.match) continue;
    const current = groupOfMember.get(m);
    if (current) {
      // A listed member's match row captured at expiry still pairs with its current group.
      addTarget({ target: current, tuple: rec.match });
      continue;
    }
    if (!isExpired(st.ids[rec.homeOid], now)) continue;
    const key = rec.groupId?.startsWith('req:') ? rec.groupId : undefined;
    const target = key && directs.has(key) ? key : (priorHomeToGroup.get(rec.homeOid) ?? `retained:${rec.homeOid}`);
    addTarget({ target, tuple: rec.match });
  }

  // Shortlink placement (SPEC 6.3 step 3).
  const shorts: ShortGroup[] = [];
  const suppressedShort = new Set<string>();
  const absorbedNow = new Set<string>();
  const aliasTarget = new Map<string, string>();
  for (const r of listed.values()) {
    if (r.source !== 'vansh') continue;
    const hits = new Set<string>();
    for (const t of byName.get(`${r.company}\u0000${matchTitle(r.title)}`) ?? []) if (matches(r, t.tuple)) hits.add(t.target);
    const rec = st.members[r.member]!;
    if (hits.size > 1) {
      rec.placement = { kind: 'absorbed' };
      delete rec.lastDirect;
      absorbedNow.add(r.member);
    } else if (hits.size === 1) {
      const target = [...hits][0]!;
      aliasTarget.set(r.member, target);
      const g = directs.get(target);
      if (g) g.aliases.push(r);
      else suppressedShort.add(r.member); // alias of a retained (expired) direct group
    } else {
      shorts.push({ row: r });
    }
  }

  // 3. Claims and unique assignment (SPEC 6.4 steps 1-3).
  const groups: Group[] = [...[...directs.values()].map((g) => ({ kind: 'direct' as const, g })), ...shorts.map((g) => ({ kind: 'short' as const, g }))];
  const claims: Claim[] = [];
  const directClaimed = new Set<string>();
  const live = (oid: string | undefined): oid is string => !!oid && !!st.ids[oid];
  /** Claims from a member's prior home after an unverified regroup; they never authorize a merge. */
  const prevClaims = new Set<Claim>();
  for (const grp of groups) {
    if (grp.kind !== 'direct') continue;
    const g = grp.g;
    const minMember = g.direct.map((r) => r.member).sort()[0]!;
    const counts = new Map<string, number>();
    const prevHomes = new Map<string, number>();
    for (const r of g.direct) {
      if (createdNow.has(r.member)) continue;
      const rec = st.members[r.member]!;
      const h = rec.homeOid;
      // Every regrouped member records the group it left (store format 2), so only that
      // group can reclaim the prior home.
      if (live(rec.prevHome) && rec.prevHomeGroup === g.id) {
        prevHomes.set(rec.prevHome, 0.5);
        continue;
      }
      if (live(h)) counts.set(h, (counts.get(h) ?? 0) + 1);
    }
    if (g.key && live(st.keys[g.key]?.oid)) {
      const oid = st.keys[g.key]!.oid;
      claims.push({ group: grp, oid, rank: 0, overlap: counts.get(oid) ?? 0, first: st.ids[oid]!.firstSeenAt, minMember });
      directClaimed.add(oid);
    }
    for (const [oid, n] of counts) {
      claims.push({ group: grp, oid, rank: 1, overlap: n, first: st.ids[oid]!.firstSeenAt, minMember });
      directClaimed.add(oid);
    }
    for (const [oid, rank] of prevHomes) {
      const c: Claim = { group: grp, oid, rank, overlap: counts.get(oid) ?? 0, first: st.ids[oid]!.firstSeenAt, minMember };
      claims.push(c);
      prevClaims.add(c);
      directClaimed.add(oid);
    }
  }
  for (const grp of groups) {
    if (grp.kind !== 'short') continue;
    const r = grp.g.row;
    if (createdNow.has(r.member)) continue;
    const rec = st.members[r.member]!;
    const cont = rec.lastDirect;
    if (live(cont) && !directClaimed.has(cont)) {
      claims.push({ group: grp, oid: cont, rank: 2, overlap: 0, first: st.ids[cont]!.firstSeenAt, minMember: r.member });
    }
    if (live(rec.homeOid)) claims.push({ group: grp, oid: rec.homeOid, rank: 3, overlap: 0, first: st.ids[rec.homeOid]!.firstSeenAt, minMember: r.member });
  }
  claims.sort((a, b) => a.rank - b.rank || a.first - b.first || b.overlap - a.overlap || cmp(a.minMember, b.minMember) || cmp(a.oid, b.oid));
  const taken = new Set<string>();
  for (const c of claims) {
    if (c.group.oid || taken.has(c.oid)) continue;
    c.group.oid = c.oid;
    if (c.group.kind === 'short' && c.rank === 2) c.group.continuation = true;
    taken.add(c.oid);
  }

  // New identities for the rest.
  for (const grp of groups) {
    if (grp.oid) continue;
    const oid = newId();
    grp.oid = oid;
    grp.isNew = true;
    taken.add(oid);
    if (grp.kind === 'direct') {
      let first = now;
      let age = now;
      for (const r of grp.g.direct) {
        const rec = st.members[r.member]!;
        first = Math.min(first, rec.firstSeenAt);
        age = Math.min(age, rec.ageRef);
      }
      for (const c of claims) {
        if (c.group !== grp) continue;
        first = Math.min(first, st.ids[c.oid]!.firstSeenAt);
        age = Math.min(age, st.ids[c.oid]!.ageRef);
      }
      st.ids[oid] = { kind: 'direct', firstSeenAt: first, ageRef: age };
    } else {
      const rec = st.members[grp.g.row.member]!;
      st.ids[oid] = { kind: 'shortlink', firstSeenAt: rec.firstSeenAt, ageRef: rec.ageRef };
    }
  }
  // Every shortlink has a home identity, even while it is an alias or absorbed.
  for (const r of listed.values()) {
    if (r.source !== 'vansh') continue;
    const rec = st.members[r.member]!;
    if (!rec.homeOid || !st.ids[rec.homeOid]) {
      const standalone = groups.find((x) => x.kind === 'short' && x.g.row.member === r.member && !x.continuation);
      const oid = standalone?.oid && st.ids[standalone.oid]?.kind === 'shortlink' ? standalone.oid : newId();
      rec.homeOid = oid;
      if (!st.ids[oid]) st.ids[oid] = { kind: 'shortlink', firstSeenAt: rec.firstSeenAt, ageRef: rec.ageRef };
    } else {
      const home = st.ids[rec.homeOid]!;
      home.ageRef = Math.min(home.ageRef, rec.ageRef);
    }
  }

  // 4. Verified merges (SPEC 6.4 step 4).
  const merges: { from: string; to: string }[] = [];
  const claimsByOid = new Map<string, Set<Group>>();
  for (const c of claims) {
    if (c.rank > 1 || prevClaims.has(c)) continue;
    let s = claimsByOid.get(c.oid);
    if (!s) claimsByOid.set(c.oid, (s = new Set()));
    s.add(c.group);
  }
  for (const grp of groups) {
    if (grp.kind !== 'direct' || !grp.g.key || !grp.oid) continue;
    for (const c of claims) {
      if (c.group !== grp || c.rank > 1 || prevClaims.has(c) || c.oid === grp.oid || taken.has(c.oid)) continue;
      if ((claimsByOid.get(c.oid)?.size ?? 0) > 1) continue;
      mergeInto(st, c.oid, grp.oid);
      merges.push({ from: c.oid, to: grp.oid });
      taken.add(c.oid);
    }
  }

  // 5. Settle identities, placements, keys and expiry.
  const cards: Card[] = [];
  const discoveries: string[] = [];
  const hot = new Set<string>();
  const rehydrate = new Set<SourceName>();
  const current = new Set<string>();
  /** Expired openings still listed at a watchlist company, by oid (SPEC 6.8). */
  const heldRows = new Map<string, { id: IdentityRec; rows: Row[]; boundary: number }>();
  const hold = (oid: string, id: IdentityRec, rows: Row[], boundary: number) => {
    const e = heldRows.get(oid);
    if (!e) heldRows.set(oid, { id, rows, boundary });
    else heldRows.set(oid, { id, rows: [...e.rows, ...rows], boundary: Math.min(e.boundary, boundary) });
  };
  /** Key observations listed in this scan, as `key\0member`. */
  const keyedNow = new Set<string>();
  /** A member's own clock, and its home's for a shortlink, are below the boundary. */
  const ownFresh = (m: string) => {
    const rec = st.members[m]!;
    return now < rec.ageRef + EXPIRY_MS && (rec.source === 'simplify' || !isExpired(st.ids[rec.homeOid], now));
  };

  for (const grp of groups) {
    if (grp.kind !== 'direct') continue;
    const g = grp.g;
    const oid = grp.oid!;
    const id = st.ids[oid]!;
    id.kind = 'direct';
    for (const r of g.direct) {
      const rec = st.members[r.member]!;
      if (rec.prevHome === oid || (rec.prevHome && !st.ids[rec.prevHome])) {
        // Returned to its old home: the borrowed home is not remembered.
        delete rec.prevHome;
        delete rec.prevHomeGroup;
      } else if (rec.homeOid && rec.homeOid !== oid && st.ids[rec.homeOid] && !rec.prevHome) {
        // An unverified regroup keeps the old home (a verified merge has already repointed it).
        rec.prevHome = rec.homeOid;
        if (rec.groupId) rec.prevHomeGroup = rec.groupId;
      }
      rec.homeOid = oid;
      rec.groupId = g.id;
      id.ageRef = Math.min(id.ageRef, rec.ageRef);
      id.firstSeenAt = Math.min(id.firstSeenAt, rec.firstSeenAt);
    }
    if (g.key) {
      const kr = st.keys[g.key] ?? { oid, obs: {} };
      kr.oid = oid;
      for (const r of g.direct) kr.obs[r.member] = 0;
      st.keys[g.key] = kr;
      for (const r of g.direct) keyedNow.add(`${g.key}\u0000${r.member}`);
    }
    for (const r of g.aliases) st.members[r.member]!.placement = { kind: 'alias', oid, target: g.id };
    if (now >= id.ageRef + EXPIRY_MS) {
      // Suppressed: direct members keep their match rows; aliases stay out but keep their own clock.
      for (const r of g.direct) {
        const rec = st.members[r.member]!;
        rec.expiredAt ??= now;
        rec.match ??= tupleOf(r);
      }
      for (const r of g.aliases) {
        delete st.members[r.member]!.lastDirect;
        if (ownFresh(r.member)) hot.add(r.member);
      }
      if (g.direct.some((r) => watched(r.company))) hold(oid, id, [...g.direct, ...g.aliases], id.ageRef + EXPIRY_MS);
      continue;
    }
    for (const r of g.direct) {
      const rec = st.members[r.member]!;
      delete rec.expiredAt;
      delete rec.match;
    }
    // A shortlink whose own clock ran out adds neither display nor expiry evidence.
    const aliases = g.aliases.filter((r) => ownFresh(r.member));
    for (const r of aliases) st.members[r.member]!.lastDirect = oid;
    const rows = [...g.direct, ...aliases];
    for (const r of rows) {
      hot.add(r.member);
      if (!r.display) rehydrate.add(r.source);
    }
    if (g.direct.some((r) => watched(r.company))) {
      for (const r of g.aliases) {
        hot.add(r.member);
        if (!r.display) rehydrate.add(r.source);
      }
      if (g.direct.some((r) => !r.display)) continue;
    }
    const card = buildCard(oid, id, rows);
    if (!card) continue;
    cards.push(card);
    current.add(oid);
    if (grp.isNew && card.repostOf === undefined && isDiscovery(rows, createdNow, establishedFresh, claims, grp, st, priorPlacement)) discoveries.push(oid);
  }

  for (const grp of groups) {
    if (grp.kind !== 'short') continue;
    const r = grp.g.row;
    const rec = st.members[r.member]!;
    const oid = grp.oid!;
    if (grp.continuation) {
      rec.placement = { kind: 'continuation', oid };
      rec.lastDirect = oid;
    } else {
      rec.placement = { kind: 'standalone', oid };
      delete rec.lastDirect;
    }
    const id = st.ids[oid]!;
    if (now >= id.ageRef + EXPIRY_MS || !ownFresh(r.member)) {
      rec.expiredAt ??= now;
      if (watched(r.company)) {
        // The earliest of the clocks that expired it, so the boundary is already past.
        const home = rec.source === 'simplify' ? undefined : st.ids[rec.homeOid];
        const boundary = Math.min(id.ageRef, rec.ageRef, home?.ageRef ?? Infinity) + EXPIRY_MS;
        hold(oid, id, [r], boundary);
      }
      continue;
    }
    hot.add(r.member);
    if (!r.display) rehydrate.add(r.source);
    // A continuation is current only while the shortlink itself is eligible (SPEC 6.5).
    const home = st.ids[rec.homeOid];
    const limit = grp.continuation ? Math.min(id.ageRef, rec.ageRef, home?.ageRef ?? rec.ageRef) + EXPIRY_MS : undefined;
    const card = buildCard(oid, id, [r], limit);
    if (!card) continue;
    cards.push(card);
    current.add(oid);
    if (grp.isNew && card.repostOf === undefined && createdNow.has(r.member) && establishedFresh.has(r.source)) discoveries.push(oid);
  }

  // A metadata alias of an expired, unlisted direct opening stays out while the match persists.
  // If the match breaks it is reassessed on its own home and date, not as a continuation.
  for (const m of suppressedShort) {
    const rec = st.members[m]!;
    const target = aliasTarget.get(m)!;
    rec.placement = { kind: 'alias', oid: target.slice('retained:'.length), target };
    delete rec.lastDirect;
    if (ownFresh(m)) hot.add(m);
  }
  for (const m of absorbedNow) if (ownFresh(m)) hot.add(m);
  for (const m of heldOut) st.members[m]!.expiredAt ??= now;

  // Keep requesting compacted displays. Only a missing alias may be left out of a
  // held card: every direct member must participate in selecting its Apply target.
  const heldCards: Card[] = [];
  for (const [oid, { id, rows, boundary }] of heldRows) {
    for (const r of rows) {
      hot.add(r.member);
      if (!r.display) rehydrate.add(r.source);
    }
    if (rows.some((r) => r.source === 'simplify' && !r.display)) continue;
    const card = buildCard(oid, id, rows.filter((r) => r.display), boundary);
    if (card) heldCards.push(card);
  }

  for (const [oid, id] of Object.entries(st.ids)) {
    if (!current.has(oid) && now >= id.ageRef + EXPIRY_MS) id.expiredAt ??= id.ageRef + EXPIRY_MS;
  }
  for (const [m, rec] of Object.entries(st.members)) {
    if (rec.source === 'simplify' && !listed.has(m) && isExpired(st.ids[rec.homeOid], now)) rec.expiredAt ??= now;
  }

  // 6. Retention (SPEC 6.6).
  for (const [m, rec] of Object.entries(st.members)) {
    if (prunable(rec)) delete st.members[m];
  }
  // Each key observation has its own presence: listed under that key now, or absent since
  // the first usable scan that did not list it there (SPEC 6.6).
  for (const [k, kr] of Object.entries(st.keys)) {
    for (const m of Object.keys(kr.obs)) {
      const rec = st.members[m];
      if (!rec) {
        delete kr.obs[m];
        continue;
      }
      if (keyedNow.has(`${k}\u0000${m}`)) kr.obs[m] = 0;
      else if (usable(rec.source)) {
        if (!kr.obs[m]) kr.obs[m] = now;
        else if (now >= kr.obs[m]! + RETAIN_MS) delete kr.obs[m];
      }
    }
    if (Object.keys(kr.obs).length === 0) delete st.keys[k];
  }
  const referenced = new Set<string>(current);
  for (const rec of Object.values(st.members)) {
    referenced.add(rec.homeOid);
    if (rec.prevHome) referenced.add(rec.prevHome);
    if (rec.lastDirect) referenced.add(rec.lastDirect);
    if (rec.placement && rec.placement.kind !== 'absorbed') referenced.add(rec.placement.oid);
  }
  for (const kr of Object.values(st.keys)) referenced.add(kr.oid);
  const pruned: string[] = [];
  for (const oid of Object.keys(st.ids)) {
    if (referenced.has(oid)) continue;
    delete st.ids[oid];
    pruned.push(oid);
  }

  cards.sort((a, b) => cmp(a.oid, b.oid));
  heldCards.sort((a, b) => cmp(a.oid, b.oid));
  return { state: st, cards, held: heldCards, merges, pruned, discoveries, hot, rehydrate };
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isExpired(id: IdentityRec | undefined, now: number): boolean {
  return !!id && now >= id.ageRef + EXPIRY_MS;
}

/** Fold `from` into `to` on verified requisition evidence (SPEC 6.4 step 4). */
function mergeInto(st: IdentityState, from: string, to: string): void {
  const a = st.ids[from]!;
  const b = st.ids[to]!;
  b.firstSeenAt = Math.min(a.firstSeenAt, b.firstSeenAt);
  b.ageRef = Math.min(a.ageRef, b.ageRef);
  for (const [m, evidence] of Object.entries(a.reposts ?? {})) {
    if (evidence.first < (b.reposts?.[m]?.first ?? Infinity)) (b.reposts ??= {})[m] = evidence;
  }
  if (a.expiredAt !== undefined) b.expiredAt = Math.min(a.expiredAt, b.expiredAt ?? a.expiredAt);
  if (a.alertAt !== undefined && (b.alertAt === undefined || a.alertAt < b.alertAt)) {
    b.alertAt = a.alertAt;
    if (a.alertId) b.alertId = a.alertId;
  }
  delete st.ids[from];
  for (const rec of Object.values(st.members)) {
    if (rec.homeOid === from) rec.homeOid = to;
    if (rec.prevHome === from) rec.prevHome = to;
    if (rec.prevHome === rec.homeOid) {
      delete rec.prevHome;
      delete rec.prevHomeGroup;
    }
    if (rec.lastDirect === from) rec.lastDirect = to;
    if (rec.placement && rec.placement.kind !== 'absorbed' && rec.placement.oid === from) rec.placement.oid = to;
  }
  for (const kr of Object.values(st.keys)) if (kr.oid === from) kr.oid = to;
}

function isDiscovery(
  rows: Row[],
  createdNow: Set<string>,
  establishedFresh: Set<SourceName>,
  claims: Claim[],
  grp: Group,
  st: IdentityState,
  priorPlacement: Map<string, Placement['kind']>,
): boolean {
  if (claims.some((c) => c.group === grp)) return false;
  const direct = rows.filter((r) => r.source === 'simplify');
  if (direct.some((r) => !createdNow.has(r.member))) return false;
  if (!rows.some((r) => createdNow.has(r.member) && establishedFresh.has(r.source))) return false;
  // A unique match to a previously standalone shortlink that reserved an alert suppresses a
  // second alert. One last attached to another direct listing passes on no alert state.
  for (const r of rows) {
    if (r.source !== 'vansh' || createdNow.has(r.member)) continue;
    const before = priorPlacement.get(r.member);
    if (before === 'alias' || before === 'continuation') continue;
    const home = st.ids[st.members[r.member]!.homeOid];
    if (home?.alertId) return false;
  }
  return true;
}

const FLAG_ORDER: FlagCode[] = ['grad-window', 'degree-unknown', 'graduate-wording', 'citizenship', 'no-sponsorship', 'remote-country', 'location-unclear', 'off-season'];

function priority(r: Row): number {
  if (r.source === 'simplify' && r.display?.applyUrl) return 0;
  if (r.source === 'vansh' && r.display?.applyUrl) return 1;
  return 2;
}

function fitsRepost(row: Row, evidence: RepostEvidence): boolean {
  return !!row.display && row.company === evidence.company && matchTitle(row.title) === evidence.title &&
    locsCompatible(row.locs, evidence.locs) && termsCompatible(parseTerms(row.display.terms), evidence.terms);
}

function rememberRepost(id: IdentityRec, row: Row): void {
  const d = row.display;
  if (d?.repostOf === undefined) return;
  const prior = id.reposts?.[row.member];
  if (prior && prior.first < d.repostOf) return;
  // Older snapshots have only the live row's normalized locations and terms.
  const match = d.repostMatch ?? { locs: row.locs, terms: parseTerms(d.terms) };
  (id.reposts ??= {})[row.member] = { first: d.repostOf, company: row.company, title: matchTitle(row.title), ...match };
}

/** Build the published card, or undefined when no member has display fields. */
function buildCard(oid: string, id: IdentityRec, rows: Row[], expiresAt = id.ageRef + EXPIRY_MS): Card | undefined {
  const shown = rows.filter((r): r is Row & { display: Display } => !!r.display);
  if (shown.length === 0) return undefined;
  const lead = [...shown].sort((a, b) => priority(a) - priority(b) || cmp(a.member, b.member))[0]!;
  const d = lead.display;
  const locs = new Map<string, CardLoc>();
  const terms = new Set<string>();
  const flags = new Set<FlagCode>(['grad-window']);
  let degreesKnown = false;
  for (const r of shown) {
    for (const l of r.display.locs) {
      const k = `${l.state ?? ''}|${l.text}`;
      if (!locs.has(k)) locs.set(k, l);
    }
    for (const t of r.display.terms) terms.add(t);
    if (r.source === 'simplify' && r.display.degrees) degreesKnown = true;
    if (r.display.sponsorship === 'citizenship') flags.add('citizenship');
    if (r.display.sponsorship === 'no-sponsorship') flags.add('no-sponsorship');
    if (r.display.remoteCountry) flags.add('remote-country');
  }
  if (!degreesKnown) flags.add('degree-unknown');
  if (/graduate/i.test(d.title)) flags.add('graduate-wording');
  const cardLocs = [...locs.values()].sort((a, b) => cmp(a.text, b.text));
  const usLocs = cardLocs.filter((l) => l.us);
  if (usLocs.length > 0 && usLocs.every((l) => !l.state && !l.remote)) flags.add('location-unclear');
  const seasons = [...terms].map((t) => t.split(' ')[0]!.toLowerCase());
  if (seasons.length > 0 && !seasons.includes('summer')) flags.add('off-season');

  const simplifyPosted = shown.filter((r) => r.source === 'simplify' && r.postedAt !== null).map((r) => r.postedAt!);
  const postedAt = simplifyPosted.length ? Math.min(...simplifyPosted) : shown.every((r) => r.source === 'vansh') ? (lead.postedAt ?? undefined) : undefined;
  const keys = [...new Set(rows.filter((r) => r.groupId?.startsWith('req:')).map((r) => r.groupId!.slice(4)))].sort();

  const card: Card = {
    oid,
    company: d.company,
    title: d.title,
    locs: cardLocs,
    terms: [...terms].sort(),
    specialty: d.specialty,
    platform: d.platform,
    sources: [...new Set(rows.map((r) => r.source))].sort() as SourceName[],
    members: rows.map((r) => r.member).sort(),
    keys,
    firstSeenAt: id.firstSeenAt,
    expiresAt,
    flags: FLAG_ORDER.filter((f) => flags.has(f)),
  };
  const direct = rows.filter((r) => r.source === 'simplify');
  const companies = [...new Set((direct.length ? direct : rows).map((r) => r.company))].sort();
  if (companies.length !== 1 || companies[0] !== normCompany(d.company)) card.watch = companies;
  if (d.applyUrl) card.applyUrl = d.applyUrl;
  if (postedAt !== undefined) card.postedAt = postedAt;
  for (const row of shown) rememberRepost(id, row);
  for (const [member, evidence] of Object.entries(id.reposts ?? {})) {
    // If the supporting member left the card, the opening must still fit its evidence.
    if (!shown.some((r) => r.member === member || fitsRepost(r, evidence))) continue;
    if (postedAt !== undefined && evidence.first >= postedAt) continue;
    if (card.repostOf !== undefined && card.repostOf <= evidence.first) continue;
    card.repostOf = evidence.first;
    const source = sourceOf(member);
    if (!card.sources.includes(source)) card.repostSource = source;
    else delete card.repostSource;
  }
  return card;
}
