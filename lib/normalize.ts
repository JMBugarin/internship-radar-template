const COMPANY_SUFFIXES = new Set([
  'inc', 'llc', 'ltd', 'corp', 'corporation', 'co', 'company', 'technologies', 'group', 'holdings',
]);

const TITLE_DROP = new Set([
  'intern', 'interns', 'internship', 'internships', 'summer', 'fall', 'spring', 'winter', '2027',
  'co', 'op', 'coop',
]);

function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

/** Lower-case words, punctuation as spaces. */
export function words(s: string): string[] {
  return fold(s)
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

export function normCompany(name: string): string {
  const w = words(name.replace(/\([^)]*\)/g, ' '));
  while (w.length > 1 && COMPANY_SUFFIXES.has(w[w.length - 1]!)) w.pop();
  return w.join(' ');
}

export function normTitle(title: string): string {
  return words(title)
    .filter((t) => !TITLE_DROP.has(t))
    .join(' ');
}

/** Title words that sources add or leave out for the same posting. */
const MATCH_DROP = new Set(['project']);

/**
 * Comparison form of a `normTitle` value: its words without `project`, sorted. Sources reorder
 * and punctuate the same title differently, so cross-source pairing and repost detection
 * compare this form. It is idempotent and is derived when comparing, never stored (SPEC 6.1).
 */
export function matchTitle(normalized: string): string {
  return normalized
    .split(' ')
    .filter((t) => t && !MATCH_DROP.has(t))
    .sort()
    .join(' ');
}

/** Text used by the role and skill classifiers: lower-case, single-spaced, punctuation kept. */
export function classifyText(title: string): string {
  return ` ${fold(title).replace(/\s+/g, ' ').trim()} `;
}

export function normUrl(raw: string): string {
  try {
    return new URL(raw.trim()).href;
  } catch {
    return raw.trim();
  }
}

/** Word-prefix company match used for the watchlist and blocklist. */
export function companyMatches(company: string, entry: string): boolean {
  const c = normCompany(company);
  const e = normCompany(entry);
  if (!e) return false;
  return c === e || c.startsWith(`${e} `);
}
