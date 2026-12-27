/** Business role filter and family (SPEC 16.2). Titles decide; a source category only fills gaps. */
import { classifyText } from '../normalize.js';
import type { BizFamily } from './types.js';

export type BizRole = { kind: 'keep'; family: BizFamily } | { kind: 'drop'; reason: string };

interface Drop {
  reason: string;
  re: RegExp;
  /** A title matching `lift` is not dropped by this rule. */
  lift?: RegExp;
}

/** Customer-facing work that names a technical product is still business work. */
const BUSINESS_FUNCTION = /\b(sales|marketing|account (manager|executive|management)|business development|customer success|partnerships?|go-to-market|gtm)\b/;
const INTERN_WORD = /\bintern(s|ship|ships)?\b|\bco-?op\b|\bapprentice|\bsummer (analyst|associate)\b|\bplacement\b/;
const UNDERGRAD = /\bbachelor|\bundergrad|\bb\.?s\.?(?=[\s/,)]|$)|\bb\.?a\.?(?=[\s/,)]|$)|\bbba\b|\bbs\/|\/bs\b/;

const DROPS: readonly Drop[] = [
  { reason: 'technical', re: /\b(it|information technology|technical|desktop) support\b|\b(help|service) ?desk\b/ },
  { reason: 'technical', re: /\bsoftware\b/, lift: BUSINESS_FUNCTION },
  { reason: 'technical', re: /\bdevelopers?\b|\bengineer(ing|s)?\b|\bprogrammer|\bdevops\b|full[ -]?stack|front[ -]?end|back[ -]?end|\bdata scien|machine learning|\bml\b|\bcyber|\bfirmware\b|\bhardware\b|\bmechanical\b|\belectrical\b/ },
  { reason: 'technical', re: /\bit (intern|internship|support|specialist|technician|infrastructure|security|operations|service desk)\b|\binformation technology\b|\bhelp ?desk\b|\bdesktop support\b|\bnetwork (admin|intern)/, lift: /\bbusiness\b|\banalyst\b|\baudit|\bconsult|\brisk\b|\bcompliance\b/ },
  { reason: 'degree', re: /\bph\.? ?d\b|\bphd\b|\bm\.?b\.?a\b|\bdoctoral\b|\bpost-?doc|\bgraduate students?\b|\bgrad students?\b/, lift: UNDERGRAD },
  { reason: 'degree', re: /\bmasters?\b|\bmaster's\b|\bm\.s\.|\bmsc\b|\bms (students?|candidates?|only|program|degree|required)\b|\(ms( only)?\)/, lift: UNDERGRAD },
  { reason: 'law', re: /\blaw (clerk|student|school)\b|\blegal intern|\b[123]l\b|\bjuris\b|\bj\.d\.?|\bjd\b(?! edwards)/ },
  { reason: 'full-time', re: /\bnew grad|\brecent grad/ },
  { reason: 'full-time', re: /\bfull[ -]?time\b|\bentry[ -]level\b/, lift: INTERN_WORD },
];

const FAMILIES: readonly [BizFamily, RegExp][] = [
  ['accounting', /\baccount(ing|ant|s payable|s receivable)\b|\baudit|\btax\b|\bassurance\b|\bcpa\b|\bbookkeep|\bpayroll\b/],
  ['finance', /\bfinanc|\btreasury\b|\binvestment|\bbanking\b|\bbanker\b|\bcapital markets?\b|\bequity\b|\bcredit\b|\bwealth\b|\basset management\b|\bportfolio\b|\bfp&a\b|\bfp and a\b|\bvaluation\b|\bm&a\b|\bprivate equity\b|\bventure\b|\bactuar|\binsurance\b|\bunderwrit|\brisk\b|\bcompliance\b|\bsummer analyst\b|\bsales (and|&) trading\b|\btrading\b|\bfund\b/],
  ['consulting', /\bconsult|\bstrategy\b|\bstrategic\b|\badvisory\b|\btransformation\b|\bengagement manager\b/],
  ['marketing', /\bmarketing\b|\bbrand\b|\bcommunications?\b|\bsocial media\b|\bpublic relations\b|\bpr intern\b|\bcontent\b|\bmedia\b|\badvertising\b|\bevents?\b|\bdigital\b|\bseo\b|\bcreative\b|\bfundrais/],
  ['sales', /\bsales\b|\bbusiness development\b|\baccount (manager|executive|management)\b|\bsdr\b|\bbdr\b|\bcustomer success\b|\bpartnerships?\b|\bretail\b/],
  ['hr', /\bhuman resources\b|\bhr\b|\bpeople (ops|operations|team)\b|\btalent\b|\brecruit|\bdiversity\b|\bbenefits\b/],
  ['analytics', /\bbusiness analy|\bdata analy|\banalytics\b|\bbusiness intelligence\b|\binsights?\b|\breporting analyst\b|\bresearch analyst\b/],
  ['operations', /\boperations?\b|\bsupply chain\b|\blogistics\b|\bprocurement\b|\bpurchasing\b|\bsourcing\b|\binventory\b|\bwarehouse\b|\bproject (coordinator|management|manager)\b|\bprogram (coordinator|management)\b|\badministrat|\bexport\b|\bimport\b|\btransportation\b/],
];

const CATEGORY_FAMILY: Record<string, BizFamily> = {
  business_operations: 'operations',
  marketing_communications: 'marketing',
  sales_business_development: 'sales',
  human_resources: 'hr',
  consulting_strategy: 'consulting',
  accounting: 'accounting',
  risk_compliance: 'finance',
  corporate_finance: 'finance',
  capital_markets: 'finance',
  actuarial_insurance: 'finance',
  investments: 'finance',
  banking_advisory: 'finance',
  quantitative_finance: 'finance',
};

export function classifyBizRole(title: string, category?: string): BizRole {
  const t = classifyText(title);
  for (const d of DROPS) if (d.re.test(t) && !d.lift?.test(t)) return { kind: 'drop', reason: d.reason };
  for (const [family, re] of FAMILIES) if (re.test(t)) return { kind: 'keep', family };
  return { kind: 'keep', family: (category && CATEGORY_FAMILY[category]) || 'general' };
}

type Season = 'Summer' | 'Fall' | 'Winter' | 'Spring';
const SEASON: Record<string, Season> = { summer: 'Summer', fall: 'Fall', autumn: 'Fall', winter: 'Winter', spring: 'Spring' };
const TOKEN = /\b(summer|fall|autumn|winter|spring)\b|\b(20\d{2})\b/gi;

export function pairTerms(text: string): { season: Season; year?: number }[] {
  const allYears = [...text.matchAll(/\b20\d{2}\b/g)].map((m) => Number(m[0]));
  const shared = new Set(allYears).size === 1 ? allYears[0] : undefined;
  return text.split(/[/,;&|]|\b(?:and|or)\b/gi).flatMap((clause) => {
    const tokens = [...clause.matchAll(TOKEN)];
    const yearFirst = !!tokens[0]?.[2];
    return tokens.flatMap((token, i) => {
      if (!token[1]) return [];
      const season = SEASON[token[1].toLowerCase()]!;
      const before = tokens[i - 1]?.[2];
      const after = tokens[i + 1]?.[2];
      const year = Number(yearFirst ? before ?? after : after ?? before) || shared;
      return [year ? { season, year } : { season }];
    });
  });
}

/** A row stays unless every year it names is before 2027. Labels show 2027 and later terms. */
export function bizTerms(raw: readonly string[], title: string): { ok: boolean; labels: string[] } {
  const texts = [...raw, title];
  const years = texts.flatMap((s) => [...s.matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1])));
  const ok = years.length === 0 || years.some((y) => y >= 2027);
  const labels: string[] = [];
  for (const t of texts.flatMap(pairTerms)) {
    if (t.year !== undefined && t.year < 2027) continue;
    const label = t.year ? `${t.season} ${t.year}` : t.season;
    if (!labels.includes(label)) labels.push(label);
  }
  return { ok, labels };
}
