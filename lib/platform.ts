import type { Platform } from './types.js';

/** Host rules for the application platform (SPEC 6.7). */
const RULES: readonly [RegExp, Platform][] = [
  [/(^|\.)(myworkdayjobs|myworkdaysite)\.com$|(^|\.)workday\.com$/, 'Workday'],
  [/(^|\.)greenhouse\.io$/, 'Greenhouse'],
  [/(^|\.)lever\.co$/, 'Lever'],
  [/(^|\.)ashbyhq\.com$/, 'Ashby'],
  [/(^|\.)icims\.com$/, 'iCIMS'],
  [/(^|\.)oraclecloud\.com$|(^|\.)taleo\.net$/, 'Oracle'],
  [/(^|\.)smartrecruiters\.com$/, 'SmartRecruiters'],
  [/successfactors|(^|\.)sapsf\.(com|eu)$/, 'SuccessFactors'],
  [/(^|\.)jobvite\.com$/, 'Jobvite'],
  [/(^|\.)ultipro\.com$|(^|\.)ukg\.(com|net)$/, 'UKG'],
  [/(^|\.)eightfold\.ai$/, 'Eightfold'],
  [/(^|\.)workable\.com$/, 'Workable'],
  [/(^|\.)bamboohr\.com$/, 'BambooHR'],
  [/(^|\.)workforcenow\.adp\.com$|(^|\.)adp\.com$/, 'ADP'],
  [/(^|\.)dayforcehcm\.com$/, 'Dayforce'],
  [/(^|\.)paylocity\.com$/, 'Paylocity'],
  [/(^|\.)rippling\.com$/, 'Rippling'],
  [/(^|\.)recruitee\.com$/, 'Recruitee'],
  [/(^|\.)teamtailor\.com$/, 'Teamtailor'],
  [/(^|\.)avature\.net$/, 'Avature'],
  [/(^|\.)phenompeople\.com$/, 'Phenom'],
];

export const SHORTLINK_HOST = 'go.vansh.nyc';

export const PLATFORMS: readonly Platform[] = [
  ...new Set(RULES.map(([, p]) => p)),
  'Company site',
  'Unknown',
];

/** The validated Apply URL, or undefined when it is not an absolute http(s) URL with a host. */
export function validApplyUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw.trim());
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname || u.username || u.password) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

export function platformOf(url: string | undefined): Platform {
  const valid = validApplyUrl(url);
  if (!valid) return 'Unknown';
  const u = new URL(valid);
  const host = u.hostname.toLowerCase();
  if (host === SHORTLINK_HOST) return 'Unknown';
  if (u.searchParams.has('gh_jid')) return 'Greenhouse';
  for (const [re, p] of RULES) if (re.test(host)) return p;
  return 'Company site';
}
