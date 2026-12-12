/** Term normalization (SPEC 5 rule 2). */

export type Season = 'summer' | 'fall' | 'winter' | 'spring';
export interface Term {
  season: Season;
  year?: number;
}

const SEASONS: Record<string, Season> = {
  summer: 'summer',
  fall: 'fall',
  autumn: 'fall',
  winter: 'winter',
  spring: 'spring',
};

/** Parse one raw term string. Returns [] for unknown values ("N/A", "null", ""). */
export function parseTerm(raw: string, defaultYear?: number): Term[] {
  const out: Term[] = [];
  const yearMatch = raw.match(/\b(20\d{2})\b/);
  const year = yearMatch ? Number(yearMatch[1]) : defaultYear;
  for (const m of raw.toLowerCase().matchAll(/summer|fall|autumn|winter|spring/g)) {
    const season = SEASONS[m[0]]!;
    out.push(year !== undefined ? { season, year } : { season });
  }
  return out;
}

export function parseTerms(raw: readonly string[], defaultYear?: number): Term[] {
  const seen = new Set<string>();
  const out: Term[] = [];
  for (const r of raw) {
    for (const t of parseTerm(r, defaultYear)) {
      const k = `${t.season}:${t.year ?? ''}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(t);
    }
  }
  return out;
}

/** A record passes when its terms are unknown or include a 2027 term. */
export function termsOk(terms: readonly Term[]): boolean {
  return terms.length === 0 || terms.some((t) => t.year === 2027 || t.year === undefined);
}

export function seasonsOf(terms: readonly Term[]): Season[] {
  return [...new Set(terms.map((t) => t.season))].sort();
}

/** Season compatibility for cross-source pairing: shared season, or either unknown. */
export function seasonsCompatible(a: readonly Season[], b: readonly Season[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  return a.some((s) => b.includes(s));
}

/**
 * Term compatibility for repost detection: a shared season in the same year (a term with no
 * year matches any year), or either side unknown. A later cycle's posting is a new opening.
 */
export function termsCompatible(a: readonly Term[], b: readonly Term[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  return a.some((x) => b.some((y) => x.season === y.season && (x.year === undefined || y.year === undefined || x.year === y.year)));
}

export function termLabel(t: Term): string {
  const s = t.season[0]!.toUpperCase() + t.season.slice(1);
  return t.year ? `${s} ${t.year}` : s;
}

/** Off-season: every known term is non-summer. */
export function isOffSeason(terms: readonly Term[]): boolean {
  return terms.length > 0 && terms.every((t) => t.season !== 'summer');
}
