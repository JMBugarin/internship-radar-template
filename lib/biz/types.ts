/** Business internship board: sources, role families and the published shape (SPEC 16). */

export type BizSourceId =
  | 'coawp-business' | 'coawp-finance' | 'headcount'
  | 'jobright-ba' | 'jobright-accounting' | 'jobright-consulting' | 'jobright-marketing' | 'jobright-sales' | 'jobright-management';

export type BizFormat = 'coawp' | 'headcount' | 'jobright';

export interface BizSource {
  id: BizSourceId;
  label: string;
  url: string;
  format: BizFormat;
  /** Lower ranks win when duplicates merge: employer links before aggregator links. */
  rank: number;
}

const jobright = (id: BizSourceId, repo: string, rank: number): BizSource => ({
  id,
  label: 'Jobright',
  url: `https://raw.githubusercontent.com/jobright-ai/2026-${repo}-Internship/master/README.md`,
  format: 'jobright',
  rank,
});

export const BIZ_SOURCES: readonly BizSource[] = [
  { id: 'coawp-business', label: 'COAWP Business', url: 'https://raw.githubusercontent.com/coawp-com/US-Business-Internships-2027/main/listings.json', format: 'coawp', rank: 0 },
  { id: 'coawp-finance', label: 'COAWP Finance', url: 'https://raw.githubusercontent.com/coawp-com/US-Finance-Internships-2027/main/listings.json', format: 'coawp', rank: 1 },
  { id: 'headcount', label: 'Headcount Labs', url: 'https://raw.githubusercontent.com/HeadcountLabs/business-finance-internships/main/data/jobs.csv', format: 'headcount', rank: 2 },
  jobright('jobright-ba', 'Business-Analyst', 3),
  jobright('jobright-accounting', 'Account', 4),
  jobright('jobright-consulting', 'Consultant', 5),
  jobright('jobright-marketing', 'Marketing', 6),
  jobright('jobright-sales', 'Sales', 7),
  jobright('jobright-management', 'Management', 8),
];

export type BizFamily = 'finance' | 'accounting' | 'consulting' | 'marketing' | 'sales' | 'operations' | 'hr' | 'analytics' | 'general';

export const BIZ_FAMILY_LABEL: Record<BizFamily, string> = {
  finance: 'Finance & banking',
  accounting: 'Accounting & audit',
  consulting: 'Consulting & strategy',
  marketing: 'Marketing & communications',
  sales: 'Sales & business development',
  operations: 'Operations & supply chain',
  hr: 'HR & people',
  analytics: 'Business analytics',
  general: 'Business',
};

/** One kept row from one source, after filtering. */
export interface BizRow {
  /** Stable within its source: the source's own ID or its link. */
  key: string;
  company: string;
  title: string;
  family: BizFamily;
  locations: string[];
  /** US state codes of the locations. */
  states: string[];
  remote: boolean;
  /** Resolved location keys for duplicate matching. */
  locKeys: string[];
  terms: string[];
  postedAt?: number;
  applyUrl?: string;
  /** Its Jobright list no longer has this row. The store keeps it until it expires (SPEC 16.4). */
  gone?: true;
}

/** Numbers of Jobright rows by the time they expire. */
export type Expiries = Record<string, number>;

/** One opening on the board, merged across sources. */
export interface BizItem {
  id: string;
  company: string;
  title: string;
  family: BizFamily;
  locations: string[];
  states: string[];
  remote: boolean;
  terms: string[];
  postedAt?: number;
  applyUrl?: string;
  sources: BizSourceId[];
  /** Set only when every source is Jobright (SPEC 16.4). */
  expiresAt?: number;
  /** Stored only for groups that can change as contributions expire. */
  members?: Partial<Record<BizSourceId, BizRow[]>>;
}

export type BizSourceState = 'ok' | 'failed' | 'never';

export interface BizSourceView {
  id: BizSourceId;
  label: string;
  state: BizSourceState;
  /** Rows on the last accepted list that are in the store. */
  count: number;
  /** Rows on the last accepted list left out to fit the store bound (SPEC 16.4). */
  capped?: number;
  okAt?: number;
  error?: string;
}

export interface BizBoard {
  /** The scheduled slot that produced this board. */
  gen: number;
  builtAt: number;
  sources: BizSourceView[];
  items: BizItem[];
  /** Openings after merging, before the display and size bounds. */
  total: number;
  /** Listed rows that a size limit kept off the board at `builtAt`. Older boards do not have it. */
  over?: number;
  /** The part of `over` that expires. */
  overExpires?: Expiries;
}

export interface BusinessResponse extends Omit<BizBoard, 'over' | 'overExpires'> {
  role: 'owner' | 'guest';
  now: number;
  /** Listed rows that a size limit keeps off the board now. Absent if the board does not tell. */
  left?: number;
}
