/** Profile parsing, fit, ordering and explanations (SPEC 7). Server-only. */
import { classifyText, companyMatches } from './normalize.js';
import type { FlagCode, Specialty } from './types.js';
import { HOUR, SPECIALTY_LABEL } from './types.js';

export interface SpecialtyEvidence {
  weight: number;
  evidence: string;
}

export interface Skill {
  label: string;
  pattern: string;
  bonus: number;
  evidence: string;
}

export interface Profile {
  gradDate: string;
  strongThreshold: number;
  specialties: Record<Specialty, SpecialtyEvidence>;
  skills: Skill[];
}

interface CompiledSkill extends Skill {
  re: RegExp;
}

export interface LoadedProfile {
  profile: Profile;
  skills: CompiledSkill[];
}

const SPECIALTIES: readonly Specialty[] = ['ml', 'backend', 'infra', 'systems', 'mobile', 'fullstack', 'general'];
const MAX_BYTES = 16 * 1024;
const MAX_SKILLS = 40;
const DEFAULT_THRESHOLD = 60;
const DEFAULT_SPECIALTY: SpecialtyEvidence = { weight: 40, evidence: 'This matches your software projects' };

export class ProfileError extends Error {}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isInt = (x: unknown, lo: number, hi: number): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;
const isText = (x: unknown, max: number): x is string => typeof x === 'string' && x.trim().length > 0 && x.length <= max;

/** Parse RADAR_PROFILE (base64 JSON). Throws ProfileError when it is missing or invalid. */
export function loadProfile(b64: string | undefined): LoadedProfile {
  if (!b64) throw new ProfileError('profile missing');
  let raw: string;
  try {
    raw = Buffer.from(b64, 'base64').toString('utf8');
  } catch {
    throw new ProfileError('profile is not base64');
  }
  if (Buffer.byteLength(raw) > MAX_BYTES) throw new ProfileError('profile too large');
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ProfileError('profile is not JSON');
  }
  return validateProfile(data);
}

export function validateProfile(data: unknown): LoadedProfile {
  if (!isObj(data)) throw new ProfileError('profile is not an object');
  if (typeof data.gradDate !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(data.gradDate)) {
    throw new ProfileError('gradDate must be YYYY-MM');
  }
  const threshold = data.strongThreshold ?? DEFAULT_THRESHOLD;
  if (!isInt(threshold, 0, 100)) throw new ProfileError('strongThreshold must be an integer 0-100');

  const rawSpecs = data.specialties ?? {};
  if (!isObj(rawSpecs)) throw new ProfileError('specialties must be an object');
  const specialties = {} as Record<Specialty, SpecialtyEvidence>;
  for (const s of SPECIALTIES) {
    const v = rawSpecs[s];
    if (v === undefined) {
      specialties[s] = { ...DEFAULT_SPECIALTY };
      continue;
    }
    if (!isObj(v) || !isInt(v.weight, 0, 60) || !isText(v.evidence, 300)) {
      throw new ProfileError(`specialty ${s} is invalid`);
    }
    specialties[s] = { weight: v.weight, evidence: v.evidence.trim() };
  }

  const rawSkills = data.skills ?? [];
  if (!Array.isArray(rawSkills) || rawSkills.length > MAX_SKILLS) throw new ProfileError('skills must be a list of at most 40');
  const skills: CompiledSkill[] = rawSkills.map((v: unknown, i: number) => {
    if (!isObj(v) || !isText(v.label, 40) || !isText(v.pattern, 200) || !isInt(v.bonus, 0, 10) || !isText(v.evidence, 300)) {
      throw new ProfileError(`skill ${i} is invalid`);
    }
    let re: RegExp;
    try {
      re = new RegExp(v.pattern, 'i');
    } catch {
      throw new ProfileError(`skill ${i} pattern is invalid`);
    }
    return { label: v.label.trim(), pattern: v.pattern, bonus: v.bonus, evidence: v.evidence.trim(), re };
  });

  return {
    profile: { gradDate: data.gradDate, strongThreshold: threshold, specialties, skills },
    skills,
  };
}

export interface FitInput {
  company: string;
  /** Member companies that keep a watched opening listed (SPEC 6.8). */
  watch?: readonly string[];
  title: string;
  specialty: Specialty;
  firstSeenAt: number;
  /** A repost is never fresh (SPEC 6.9). */
  repostOf?: number;
}

export interface FitResult {
  fit: number;
  strong: boolean;
  fresh: boolean;
  watchlist: boolean;
  tier: 1 | 2 | 3 | 4;
  explanation: string;
}

export function onList(company: string, list: readonly string[]): boolean {
  return list.some((e) => companyMatches(company, e));
}

/** A member company that keeps the opening past its boundary is on the watchlist (SPEC 6.8). */
export function keeps(o: { company: string; watch?: readonly string[] }, watchlist: readonly string[]): boolean {
  return o.watch ? o.watch.some((c) => onList(c, watchlist)) : onList(o.company, watchlist);
}

/**
 * The opening counts as a watchlist opening: its shown company, or a member company that
 * decides its lifetime, is on the watchlist. Routing, chips, fit, holding and alerts
 * all use this one rule (SPEC 6.8, 7.2, 11.1).
 */
export function watchedOpening(o: { company: string; watch?: readonly string[] }, watchlist: readonly string[]): boolean {
  return keeps(o, watchlist) || (!!o.watch && onList(o.company, watchlist));
}

function sentence(s: string): string {
  const t = s.trim().replace(/[.!?]+$/, '');
  return `${t}.`;
}

function listLabels(labels: string[]): string {
  return labels.length === 2 ? `${labels[0]} and ${labels[1]}` : labels.join(', ');
}

/** Fit, tier and explanation for one opening (SPEC 7.2). */
export function scoreOpening(p: LoadedProfile, o: FitInput, watchlist: readonly string[], now: number): FitResult {
  const spec = p.profile.specialties[o.specialty];
  const text = classifyText(o.title);
  const matched = p.skills.filter((s) => s.re.test(text));
  const bonus = Math.min(25, matched.reduce((a, s) => a + s.bonus, 0));
  const watch = watchedOpening(o, watchlist);
  const fit = Math.min(100, spec.weight + bonus + (watch ? 10 : 0));
  const strong = fit >= p.profile.strongThreshold;
  const fresh = o.repostOf === undefined && now - o.firstSeenAt <= 24 * HOUR;
  const tier = strong && fresh ? 1 : strong ? 2 : fresh ? 3 : 4;

  const parts = [`${SPECIALTY_LABEL[o.specialty]} role: ${sentence(spec.evidence)}`];
  const top = [...matched].sort((a, b) => b.bonus - a.bonus).slice(0, 2);
  if (top.length) {
    parts.push(`Title mentions ${listLabels(top.map((s) => s.label))}: ${sentence(top[0]!.evidence)}`);
  }
  return { fit, strong, fresh, watchlist: watch, tier, explanation: parts.join(' ') };
}

export { compareScored } from './order.js';

export const FLAG_TEXT: Record<FlagCode, string> = {
  'grad-window': 'Graduation window not listed. Check that graduates in your expected month qualify.',
  'degree-unknown': 'Degree requirement not listed.',
  'graduate-wording': 'Title mentions graduates: check it is open to undergraduates.',
  citizenship: 'Requires U.S. citizenship.',
  'no-sponsorship': 'No visa sponsorship.',
  'remote-country': 'Remote country not stated.',
  'location-unclear': 'Location not listed.',
  'off-season': 'Off-season term, such as Fall 2027.',
};
