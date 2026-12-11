import { classifyText } from './normalize.js';
import type { Specialty } from './types.js';

/**
 * Role classification tables (SPEC 5.1). Titles are matched case-insensitively
 * against `classifyText(title)`, which pads the title with spaces.
 */

/** A title with one of these is a software role, which lifts the "liftable" exclusions. */
export const STRONG_SWE = /software (engineer|developer|development|engineering)|\bsw (engineer|developer|development|engineering)\b|\bswe\b|\bsde\b|\bdeveloper\b|\bprogrammer\b/;

/** Engineering words: needed by contextual specialty patterns, and they lift "business" exclusions. */
export const ENG_WORDS = /\b(engineer|engineering|developer|development|software|programmer|devops|automation)\b/;

interface Exclusion {
  code: string;
  re: RegExp;
  /** A title matching `lift` is not excluded by this rule; `null` means never lifted. */
  lift: RegExp | null;
}

const or = (...res: RegExp[]) => new RegExp(res.map((r) => r.source).join('|'));

export const EXCLUSIONS: readonly Exclusion[] = [
  { code: 'quant', re: /\bquants?\b|\bquantitative|\btrader\b|\btrading (intern|analyst|assistant)|\bstrats?\b/, lift: null },
  { code: 'degree', re: /\bph\.? ?d\b|\bphd\b|\bmasters?\b|\bmaster's\b|\bmba\b|\bdoctoral\b|\bpostdoc/, lift: null },
  { code: 'management', re: /\bproduct manag|\bprogram manag|\bproject manag|\bproduct owner\b|\bscrum\b|\bproduct (strategy|operations|marketing)\b/, lift: null },
  { code: 'support', re: /\bhelp ?desk\b|\bit support\b|\bdesktop support\b|\btechnician\b|\bservice desk\b/, lift: null },
  { code: 'business', re: /\bmarketing\b|\bsales\b|\bfinanc|\baccounting\b|\baudit|\bhuman resources\b|\bhr\b|\brecruit|\blegal\b|\bsupply chain\b|\bprocurement\b/, lift: ENG_WORDS },
  { code: 'data', re: /\bdata scien|\bdata analy|\banalytics\b|\bbusiness intelligence\b|\bbi\b/, lift: or(STRONG_SWE, /\bdata engineer/) },
  { code: 'analyst', re: /(?<!\bfor )\banalysts?\b(?![ -]+(?:tools?|platforms?|workflows?)\b)/, lift: null },
  { code: 'research', re: /(?<!\bfor )\bscientists?\b(?![ -]+(?:tools?|platforms?|workflows?)\b)/, lift: null },
  { code: 'research', re: /\bresearch|\bscholar\b/, lift: STRONG_SWE },
  { code: 'safety', re: /\bsafety engineer(?:ing)?\b/, lift: STRONG_SWE },
  { code: 'hardware', re: /\bhardware\b|\belectrical\b|\bfpga\b|\basic\b|\brtl\b|\banalog\b|\bpcb\b|\bsilicon\b|\bmechanical\b|\bmanufacturing\b|\brf\b|\brfic\b|\bic design\b|\bdesign verification\b|\bdesign[- ]for[- ]test\b|\boptical\b|\bcircuit|\bphotonic/, lift: STRONG_SWE },
  { code: 'firmware', re: /\bfirmware\b/, lift: /\bsoftware\b/ },
  { code: 'design', re: /\bux\b|\bui\/ux\b|\buser experience\b|\bgraphic design|\bproduct design|\binteraction design|\bvisual design/, lift: or(STRONG_SWE, /\bfront-?end\b|\bfront end\b|\bfull ?-?stack\b/) },
];

interface SpecialtyRule {
  specialty: Specialty;
  /** Matches on its own. */
  inherent: RegExp;
  /** Matches only when the title also has ENG_WORDS. */
  contextual?: RegExp;
}

/** Specialties in priority order; the first match wins. */
export const SPECIALTY_RULES: readonly SpecialtyRule[] = [
  {
    specialty: 'ml',
    inherent: /\bmachine learning\b|\bml\b|\bmlops\b|\ba\.i\.|\bllms?\b|\bdeep learning\b|\bcomputer vision\b|\bnlp\b|\bgen ?ai\b|\bneural\b/,
    contextual: /\bai\b|\bartificial intelligence\b|\binference\b|\bgenerative\b|\bagentic\b/,
  },
  {
    specialty: 'infra',
    inherent: /\bdevops\b|\bdev ops\b|\bsite reliability\b|\bsre\b|\bkubernetes\b|\bproduction engineer|\brelease engineer|\bbuild engineer|\bsystems? development engineer/,
    contextual: /\binfrastructure\b|\binfra\b|\bcloud\b|\bplatforms? engineer|\bplatform engineering\b|\breliability\b|\bnetworking\b|\bnetwork (automation|software|infrastructure|reliability)\b|\bobservability\b/,
  },
  {
    specialty: 'backend',
    inherent: /\bback-?end\b|\bback end\b|\bdistributed systems?\b|\bdata engineer|\bmicroservice/,
    contextual: /\bservers?\b|\bapis?\b|\bdatabases?\b|\bstorage\b|\bdata infrastructure\b|\bdata platform\b|\bdistributed\b/,
  },
  {
    specialty: 'systems',
    inherent: /\bsystems? software\b|\boperating systems?\b|\bembedded software\b|\bembedded systems? software\b|\bcompilers?\b|\bkernel\b|\blow[- ]latency\b|\bcuda\b|\bc\+\+|\brust\b|\bgame engine\b|\bsimulation software\b/,
    contextual: /\bperformance\b|\bgpus?\b|\bgraphics\b|\bembedded\b/,
  },
  {
    specialty: 'mobile',
    inherent: /\bios\b|\bandroid\b|\bflutter\b|\breact native\b|\bmobile (app|apps|application|applications|developer|development|engineer|engineering|software)\b/,
    contextual: /\bmobile\b/,
  },
  {
    specialty: 'fullstack',
    inherent: /\bfull ?-?stack\b|\bfront-?end\b|\bfront end\b|\bweb (developer|development|engineer|engineering|applications?)\b|\bui engineer|\bjavascript\b|\btypescript\b|\breact\b/,
    contextual: /\bweb\b/,
  },
  {
    specialty: 'general',
    inherent: /software|\bsw (engineer|developer|development|engineering)\b|\bswe\b|\bsde\b|\bdeveloper\b|\bprogrammer\b|\bapplications? development\b|\bapp development\b|\bmember of technical staff\b|\bqa\b|\bautomation engineer|\btest automation\b|\bsdet\b/,
  },
];

/** Simplify categories that are never software roles. */
const EXCLUDED_CATEGORIES = new Set(['quant', 'quantitative finance', 'product', 'product management']);
/** Simplify categories that only count with a strong software title. */
const STRONG_ONLY_CATEGORIES = new Set(['hardware']);
/** Simplify's curated software categories; a vague engineering title there counts as general SWE. */
const SOFTWARE_CATEGORIES = new Set(['software', 'software engineering']);
const VAGUE_ENGINEERING = /\bengineer(ing)?\b/;
const ML_ENGINEERING = or(
  STRONG_SWE,
  /\bsoftware\b|\bmlops\b/,
  /\b(?:ai|a\.i\.|ml|machine learning|artificial intelligence|deep learning|computer vision|nlp|llms?|gen ?ai)\W+(?:(?:and|ai|ml|artificial intelligence|infrastructure|platform|production)\W+)*engineer(?:ing)?\b/,
  /\b(?:data|platform|autonomy) engineer(?:ing)?\b/,
  /\bai infrastructure\b.*\b(?:sre|devops)\b|\b(?:sre|devops)\b.*\bai infrastructure\b/,
);

export type RoleResult =
  | { ok: true; specialty: Specialty }
  | { ok: false; reason: string };

export function classifyRole(title: string, category?: string): RoleResult {
  const t = classifyText(title);
  const cat = category?.trim().toLowerCase();
  if (cat && EXCLUDED_CATEGORIES.has(cat)) return { ok: false, reason: `category:${cat}` };
  if (cat && STRONG_ONLY_CATEGORIES.has(cat) && !/\bsoftware\b|\bsw (engineer|developer)/.test(t)) {
    return { ok: false, reason: `category:${cat}` };
  }
  const eng = ENG_WORDS.test(t);
  for (const ex of EXCLUSIONS) {
    if (!ex.re.test(t)) continue;
    if (ex.lift?.test(t)) continue;
    return { ok: false, reason: ex.code };
  }
  for (const rule of SPECIALTY_RULES) {
    if (rule.specialty === 'ml' && !ML_ENGINEERING.test(t)) continue;
    if (rule.inherent.test(t) || (eng && rule.contextual?.test(t))) return { ok: true, specialty: rule.specialty };
  }
  if (cat && SOFTWARE_CATEGORIES.has(cat) && VAGUE_ENGINEERING.test(t)) return { ok: true, specialty: 'general' };
  return { ok: false, reason: 'no-match' };
}

/**
 * A title that names a term in another year is excluded (SPEC 5 rule 3), for example
 * "Summer 2026", "Fall '28" or "2026 Summer". Eligibility wording such as "Class of 2028" is not a term.
 */
const SEASON = '(summer|fall|autumn|spring|winter)';
const OTHER_YEAR = "(?:20)?(?:2[0-6]|2[89]|3\\d)";
const TERM_OTHER_YEAR = new RegExp(`\\b${SEASON}\\s*'?${OTHER_YEAR}\\b|\\b20(?:2[0-6]|2[89]|3\\d)\\s*${SEASON}\\b`, 'i');
export function titleNamesOtherYear(title: string): boolean {
  return TERM_OTHER_YEAR.test(title);
}

/** Simplify term check: a 2027 term, "N/A", or none. */
export function simplifyTermOk(terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  return terms.some((t) => /\b2027\b/.test(t) || /^\s*n\/?a\s*$/i.test(t));
}

export function isSummer2027(terms: readonly string[]): boolean {
  return terms.some((t) => /summer/i.test(t) && (!/\d{4}/.test(t) || /2027/.test(t)));
}

/** Degree check (SPEC 5 rule 6). Returns false when the opening excludes a bachelor's student. */
export function degreeOk(degrees: readonly string[] | undefined): boolean {
  if (!degrees || degrees.length === 0) return true;
  return degrees.some((d) => /bachelor/i.test(d));
}
