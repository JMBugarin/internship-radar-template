export type SourceName = 'simplify' | 'vansh';
export const SOURCES: readonly SourceName[] = ['simplify', 'vansh'];
export const SOURCE_LABEL: Record<SourceName, string> = { simplify: 'Simplify', vansh: 'vanshb03' };

export type Specialty = 'ml' | 'backend' | 'infra' | 'systems' | 'mobile' | 'fullstack' | 'general';
export const SPECIALTY_LABEL: Record<Specialty, string> = {
  ml: 'ML engineering',
  backend: 'Backend & distributed',
  infra: 'Infrastructure & cloud',
  systems: 'Systems & performance',
  mobile: 'Mobile',
  fullstack: 'Full-stack & web',
  general: 'Software engineering',
};

/** One classified location of a listing. */
export interface Loc {
  /** Display text, trimmed. */
  text: string;
  /** Two-letter US state (or DC) when known. */
  state?: string;
  /** True for a US remote location. */
  remote: boolean;
  /** True when the location is in the US (state, remote, or country only). */
  us: boolean;
  /** True for the owner's preferred areas. */
  preferred: boolean;
  /** Normalized key used for cross-source location matching. */
  key: string;
  /** Bare "Remote" with no country. */
  remoteCountryUnknown?: boolean;
}

export type Platform =
  | 'Workday' | 'Greenhouse' | 'Lever' | 'Ashby' | 'iCIMS' | 'Oracle' | 'SmartRecruiters'
  | 'SuccessFactors' | 'Jobvite' | 'UKG' | 'Eightfold' | 'Workable' | 'BambooHR' | 'ADP'
  | 'Dayforce' | 'Paylocity' | 'Rippling' | 'Recruitee' | 'Teamtailor' | 'Avature' | 'Phenom'
  | 'Company site' | 'Unknown';

export type FlagCode =
  | 'grad-window' | 'degree-unknown' | 'graduate-wording' | 'citizenship' | 'no-sponsorship'
  | 'remote-country' | 'location-unclear' | 'off-season';

export interface Settings {
  watchlist: string[];
  blocklist: string[];
}

/** Owner-approved additions (2026-12-10), merged once into a saved watchlist (SPEC 2, 11.4). */
export const WATCHLIST_ADDITIONS = [
  'Netflix', 'Uber', 'Airbnb', 'LinkedIn', 'Pinterest', 'Snap', 'Lyft', 'DoorDash', 'Spotify', 'Reddit',
  'Salesforce', 'Adobe', 'Oracle', 'IBM', 'Intel', 'AMD', 'Qualcomm', 'Cisco', 'Intuit', 'Atlassian',
  'TikTok', 'ByteDance', 'Tesla', 'SpaceX', 'Waymo',
  'Jane Street', 'Citadel', 'Hudson River Trading', 'Two Sigma', 'Coinbase', 'Robinhood', 'Ramp', 'Plaid',
];
/** Saved settings older than this revision receive WATCHLIST_ADDITIONS when read. */
export const SETTINGS_DEFAULTS = 2;
/** Entries allowed in the watchlist or the blocklist. */
export const SETTINGS_LIST_LIMIT = 100;

export const DEFAULT_WATCHLIST = [
  'Google', 'Microsoft', 'Datadog', 'Databricks', 'Amazon', 'Apple', 'Meta', 'NVIDIA',
  'Cloudflare', 'Snowflake', 'Stripe', 'Palantir',
  ...WATCHLIST_ADDITIONS,
];

export const HOUR = 3_600_000;
