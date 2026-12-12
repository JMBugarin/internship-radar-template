import type { Loc } from './types.js';

const STATES: Record<string, string> = {
  AL: 'alabama', AK: 'alaska', AZ: 'arizona', AR: 'arkansas', CA: 'california', CO: 'colorado',
  CT: 'connecticut', DE: 'delaware', FL: 'florida', GA: 'georgia', HI: 'hawaii', ID: 'idaho',
  IL: 'illinois', IN: 'indiana', IA: 'iowa', KS: 'kansas', KY: 'kentucky', LA: 'louisiana',
  ME: 'maine', MD: 'maryland', MA: 'massachusetts', MI: 'michigan', MN: 'minnesota',
  MS: 'mississippi', MO: 'missouri', MT: 'montana', NE: 'nebraska', NV: 'nevada',
  NH: 'new hampshire', NJ: 'new jersey', NM: 'new mexico', NY: 'new york', NC: 'north carolina',
  ND: 'north dakota', OH: 'ohio', OK: 'oklahoma', OR: 'oregon', PA: 'pennsylvania',
  RI: 'rhode island', SC: 'south carolina', SD: 'south dakota', TN: 'tennessee', TX: 'texas',
  UT: 'utah', VT: 'vermont', VA: 'virginia', WA: 'washington', WV: 'west virginia',
  WI: 'wisconsin', WY: 'wyoming', DC: 'district of columbia', PR: 'puerto rico',
};
const STATE_BY_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(STATES).map(([code, name]) => [name, code]),
);

/** US cities that the feeds write without a state. */
const CITY_ALIASES: Record<string, [string, string]> = {
  nyc: ['new york', 'NY'],
  'new york city': ['new york', 'NY'],
  sf: ['san francisco', 'CA'],
  'south sf': ['south san francisco', 'CA'],
  'san francisco': ['san francisco', 'CA'],
  'sf bay area': ['san francisco bay area', 'CA'],
  'bay area': ['san francisco bay area', 'CA'],
  'san francisco bay area': ['san francisco bay area', 'CA'],
  'silicon valley': ['san francisco bay area', 'CA'],
  la: ['los angeles', 'CA'],
  'los angeles': ['los angeles', 'CA'],
  seattle: ['seattle', 'WA'],
  chicago: ['chicago', 'IL'],
  austin: ['austin', 'TX'],
  dallas: ['dallas', 'TX'],
  houston: ['houston', 'TX'],
  boston: ['boston', 'MA'],
  'washington dc': ['washington', 'DC'],
  'washington d c': ['washington', 'DC'],
};

const PREFERRED_STATES = new Set(['TX', 'NY', 'CA', 'WA']);

export const CHICAGO_AREA = new Set([
  'chicago', 'evanston', 'oak brook', 'oakbrook', 'oakbrook terrace', 'schaumburg', 'naperville',
  'deerfield', 'northbrook', 'skokie', 'rosemont', 'downers grove', 'lombard', 'itasca',
  'lake forest', 'riverwoods', 'lincolnshire', 'hoffman estates', 'elk grove village',
  'arlington heights', 'des plaines', 'oak park', 'northfield', 'bannockburn', 'glenview',
  'wheeling', 'vernon hills', 'bolingbrook', 'westchester', 'chicago area',
]);

const CANADA_PROVINCES = new Set(['ON', 'BC', 'QC', 'AB', 'MB', 'SK', 'NS', 'NB', 'NL', 'PE', 'YT', 'NT', 'NU']);

const NON_US_COUNTRIES = [
  'canada', 'united kingdom', 'uk', 'england', 'scotland', 'ireland', 'france', 'germany', 'india',
  'china', 'japan', 'singapore', 'australia', 'netherlands', 'belgium', 'switzerland', 'spain',
  'italy', 'poland', 'hungary', 'austria', 'denmark', 'sweden', 'norway', 'finland', 'israel',
  'mexico', 'brazil', 'united arab emirates', 'uae', 'korea', 'south korea', 'taiwan',
  'hong kong', 'philippines', 'portugal', 'czech republic', 'romania', 'luxembourg', 'estonia',
];

const US_COUNTRY = new Set(['united states', 'united states of america', 'usa', 'us', 'u s', 'u s a', 'multiple locations united states']);

function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split a raw location field into individual locations. */
export function splitLocations(raw: readonly string[]): string[] {
  const out: string[] = [];
  for (const r of raw) {
    for (const part of r.split(/<\s*\/?\s*br\s*\/?\s*>|;|\|/i)) {
      const t = part.replace(/\s+/g, ' ').trim();
      if (t) out.push(t);
    }
  }
  return out;
}

function mk(text: string, fields: Partial<Loc> & { key: string }): Loc {
  const state = fields.state;
  const remote = fields.remote ?? false;
  const us = fields.us ?? Boolean(state);
  const city = fields.key.split('|')[0] ?? '';
  const preferred =
    remote && us
      ? true
      : state !== undefined &&
        (PREFERRED_STATES.has(state) || (state === 'IL' && CHICAGO_AREA.has(city)));
  return { text, remote, us, preferred, ...fields } as Loc;
}

function isRemoteWord(f: string): boolean {
  return /\bremote\b/.test(f);
}

export function classifyLocation(text: string): Loc {
  const f = fold(text);

  // Remote forms.
  if (isRemoteWord(f)) {
    const rest = f
      .replace(/\bremote\b/, ' ')
      .replace(/\b(in|from|based|only|anywhere|within)\b/g, ' ')
      .replace(/[()\-,:/]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (rest === '') {
      return mk(text, { key: 'remote|us', remote: true, us: true, remoteCountryUnknown: true });
    }
    if (US_COUNTRY.has(rest) || rest === 'united states' || rest === 'us only') {
      return mk(text, { key: 'remote|us', remote: true, us: true });
    }
    // "Remote in <State>" or "Remote, CA"
    const st = stateFrom(rest);
    if (st) return mk(text, { key: 'remote|us', remote: true, us: true, state: st });
    const foreign = NON_US_COUNTRIES.includes(rest) || CANADA_PROVINCES.has(rest.toUpperCase());
    return mk(text, { key: foreign ? `remote|${rest}` : `?|${f}`, remote: true, us: false });
  }

  if (US_COUNTRY.has(f.replace(/,/g, '').trim())) {
    return mk(text, { key: '|us', us: true });
  }

  const parts = f.split(/\s*,\s*|\s+-\s+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? '';

  // Explicit non-US country or Canadian province anywhere after the first part.
  for (const p of parts.slice(1)) {
    if (NON_US_COUNTRIES.includes(p) || CANADA_PROVINCES.has(p.toUpperCase())) {
      return mk(text, { key: `${parts[0]}|${p}`, us: false });
    }
  }
  if (parts.length === 1 && (NON_US_COUNTRIES.includes(last) || CANADA_PROVINCES.has(last.toUpperCase()))) {
    return mk(text, { key: `|${last}`, us: false });
  }

  // "City, ST" / "City, County, ST" / "City, ST, USA" / "City, State name"
  let tail = parts.slice(1);
  if (tail.length && US_COUNTRY.has(tail[tail.length - 1]!)) tail = tail.slice(0, -1);
  if (tail.length) {
    const st = stateFrom(tail[tail.length - 1]!);
    if (st) {
      const city = parts[0]!;
      const alias = CITY_ALIASES[city];
      const cityName = alias && alias[1] === st ? alias[0] : city;
      return mk(text, { key: `${cityName}|${st}`, state: st, us: true });
    }
  }

  // Bare city alias ("NYC", "SF", "Seattle") or "Washington, D.C."
  const whole = parts.join(' ');
  const alias = CITY_ALIASES[whole] ?? CITY_ALIASES[parts[0] ?? ''];
  if (alias && (parts.length === 1 || alias[1] === 'DC')) {
    return mk(text, { key: `${alias[0]}|${alias[1]}`, state: alias[1], us: true });
  }

  // Bare state name ("California", "Washington").
  if (parts.length === 1) {
    const st = stateFrom(parts[0]!);
    if (st) return mk(text, { key: `|${st}`, state: st, us: true });
  }

  return mk(text, { key: `?|${f}`, us: false });
}

function stateFrom(s: string): string | undefined {
  const t = s.trim();
  const up = t.toUpperCase().replace(/\s+/g, '');
  if (up.length === 2 && STATES[up]) return up;
  if (up === 'DC' || t === 'd c' || t === 'washington d c') return 'DC';
  return STATE_BY_NAME[t];
}

/**
 * Resolve bare "Remote" against the whole record before routing or matching (SPEC 5.2).
 */
export function classifyLocations(raw: readonly string[]): Loc[] {
  const seen = new Set<string>();
  const parts = splitLocations(raw).map(classifyLocation);
  const hasUs = parts.some((l) => l.us && !l.remoteCountryUnknown);
  const foreign = new Set(parts
    .filter((l) => !l.us && !l.key.startsWith('?'))
    .map((l) => l.key.slice(l.key.lastIndexOf('|') + 1)));
  const foreignRegion = foreign.size === 1 ? [...foreign][0] : 'foreign';
  const out: Loc[] = [];
  for (let l of parts) {
    if (l.remoteCountryUnknown && foreign.size > 0) {
      l = mk(l.text, { key: `remote|${hasUs ? 'ambiguous' : foreignRegion}`, remote: true, us: false });
    }
    const k = `${l.key}|${l.text}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return out;
}

/** Only unknown-state US locations (country only), so the opening may be anywhere in the US. */
export function locationUnclear(locs: readonly Loc[]): boolean {
  const us = locs.filter((l) => l.us);
  return us.length > 0 && us.every((l) => l.key === '|us');
}

/**
 * Two sorted lists of resolved US location keys describe compatible places: they share a key,
 * or either one is US country-only (SPEC 6.3).
 */
export function locsCompatible(a: readonly string[], b: readonly string[]): boolean {
  if ((a.length === 1 && a[0] === '|us') || (b.length === 1 && b[0] === '|us')) return true;
  return a.some((k) => b.includes(k));
}
