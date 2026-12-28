/** Synthetic business feed bodies in each source's real format, keyed by feed URL. */
import { BIZ_SOURCES, type BizSourceId } from '../lib/biz/types.js';

const url = (id: BizSourceId) => BIZ_SOURCES.find((s) => s.id === id)!.url;

export const COAWP_BUSINESS = JSON.stringify([
  { id: 'cb-1', company: 'Synthetic Freight Co', company_slug: 'sf', title: 'Supply Chain Intern', type: 'internship', category: 'business_operations', field: 'business', terms: ['Summer 2027'], lengths: [], locations: ['Austin, TX'], work_mode: 'onsite', majors: ['any'], posted: '2026-12-17', apply_url: 'https://boards.greenhouse.io/synthfreight/jobs/1001' },
  { id: 'cb-2', company: 'Synthetic Brands', company_slug: 'sb', title: 'Brand Marketing Intern', type: 'internship', category: 'marketing_communications', field: 'business', terms: [], lengths: [], locations: ['New York, NY', 'Toronto, ON'], work_mode: 'hybrid', majors: ['any'], posted: '2026-12-10', apply_url: 'https://synthbrands.example/jobs/22' },
  { id: 'cb-3', company: 'Synthetic North', company_slug: 'sn', title: 'Sales Intern', type: 'internship', category: 'sales_business_development', field: 'business', terms: [], lengths: [], locations: ['Toronto, ON'], work_mode: 'onsite', majors: ['any'], posted: '2026-12-10', apply_url: 'https://synthnorth.example/jobs/3' },
  { id: 'cb-4', company: 'Synthetic Campus', company_slug: 'sc', title: 'Student Ambassador', type: 'student_job', category: 'marketing_communications', field: 'business', terms: [], lengths: [], locations: ['Austin, TX'], work_mode: 'onsite', majors: ['any'], posted: '2026-12-10', apply_url: 'https://synthcampus.example/jobs/4' },
]);

export const COAWP_FINANCE = JSON.stringify([
  { id: 'cf-1', company: 'Synthetic Bank', company_slug: 'sbk', title: 'Investment Banking Summer Analyst', type: 'internship', category: 'banking_advisory', field: 'finance', terms: ['Summer 2027'], lengths: [], locations: ['Chicago, IL'], work_mode: 'onsite', majors: ['finance'], posted: '2026-12-16', apply_url: 'https://synthbank.example/careers/9' },
  { id: 'cf-2', company: 'Synthetic Bank', company_slug: 'sbk', title: 'Quantitative Research Intern (PhD)', type: 'internship', category: 'quantitative_finance', field: 'finance', terms: ['Summer 2027'], lengths: [], locations: ['Chicago, IL'], work_mode: 'onsite', majors: ['mathematics'], posted: '2026-12-16', apply_url: 'https://synthbank.example/careers/10' },
]);

export const HEADCOUNT = [
  'job_id,company,title,locations,remote,pay,posted,last_checked,apply_url,headcount_url',
  'hc-1,Synthetic Freight Co,Supply Chain Intern,"Austin, TX",,$20/hr,2026-12-15,2026-12-18T00:00Z,https://boards.greenhouse.io/synthfreight/jobs/1001,https://headcount.example/1',
  'hc-2,"Synthetic Audit, LLP","Audit Intern, ""Summer 2027""","Dallas, TX; Houston, TX",,,2026-12-14,2026-12-18T00:00Z,https://synthaudit.example/jobs/5,https://headcount.example/2',
  'hc-3,Synthetic Tech,Software Engineer Intern,"Seattle, WA",,,2026-12-14,2026-12-18T00:00Z,https://synthtech.example/jobs/6,https://headcount.example/3',
].join('\n');

export function jobrightReadme(rows: string[]): string {
  return [
    '# Daily Intern Jobs',
    '',
    '| Company | Job Title | Location | Work Model | Date Posted |',
    '| ----- | --------- |  --------- | ---- | ------- |',
    ...rows,
    '',
  ].join('\n');
}

export const JOBRIGHT_BA = jobrightReadme([
  '| **[Synthetic Retail](https://retail.example)** | **[Business Analyst Intern - Summer 2027](https://jobright.ai/jobs/info/aaa111?utm_campaign=1&utm_source=git)** | Denver, Colorado, United States | Hybrid | Dec 17 |',
  '| ↳ | **[Business Insights Intern](https://jobright.ai/jobs/info/aaa112?utm_campaign=1&utm_source=git)** | United States | Remote | Dec 16 |',
  '| **[Synthetic Insurance](https://ins.example)** | **[IT Intern - Summer 2027](https://jobright.ai/jobs/info/aaa113?utm_campaign=1&utm_source=git)** | Omaha, NE, United States | On Site | Dec 16 |',
  '| **[Synthetic Bank](https://bank.example)** | **[Investment Banking Summer Analyst](https://jobright.ai/jobs/info/aaa114?utm_campaign=1&utm_source=git)** | Chicago, IL, United States | On Site | Dec 15 |',
]);

export const BIZ_FIXTURES: Record<string, string> = {
  [url('coawp-business')]: COAWP_BUSINESS,
  [url('coawp-finance')]: COAWP_FINANCE,
  [url('headcount')]: HEADCOUNT,
  [url('jobright-ba')]: JOBRIGHT_BA,
  [url('jobright-accounting')]: jobrightReadme([]),
  [url('jobright-consulting')]: jobrightReadme([]),
  [url('jobright-marketing')]: jobrightReadme([]),
  [url('jobright-sales')]: jobrightReadme([]),
  [url('jobright-management')]: jobrightReadme([]),
};

const DAY = 86_400_000;

/** The same feeds with their posting dates moved from December 18, 2026 to the UTC day of `now`. */
export function bizFixtures(now: number): Record<string, string> {
  const moved = (day: string) => new Date(now - (now % DAY) + (Number(day) - 18) * DAY);
  return Object.fromEntries(Object.entries(BIZ_FIXTURES).map(([feed, body]) => [feed, body
    .replace(/2026-12-(\d\d)/g, (_, day) => moved(day).toISOString().slice(0, 10))
    .replace(/Dec (\d+)/g, (_, day) => moved(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }))]));
}
