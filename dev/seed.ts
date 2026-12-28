/** Synthetic seed rows for the local runner and its browser tests. */
import type { SourceName } from '../lib/types.js';
import { filler, simplifyRow, uuid, vanshRow, type FeedRow } from '../tests/helpers/fixtures.js';

/** A small, varied fixture: preferred and other states, a watchlist company, duplicates and an alias. */
export function seedRows(now: number): Record<SourceName, FeedRow[]> {
  const day = 86_400;
  const posted = Math.floor(now / 1000) - day;
  const northwind = simplifyRow(1, { company_name: 'Northwind', title: 'Backend Go Engineer Intern', locations: ['Seattle, WA'], date_posted: posted });
  return {
    simplify: [
      ...filler(60, 'seed-s'),
      northwind,
      // The same requisition listed twice under different publisher IDs.
      { ...northwind, id: uuid('northwind-duplicate') },
      simplifyRow(3, { company_name: 'Contoso', title: 'Software Engineer Intern', locations: ['Austin, TX'] }),
      simplifyRow(4, { company_name: 'Fabrikam', title: 'Infrastructure Software Engineer Intern', locations: ['Denver, CO'] }),
      simplifyRow(5, { company_name: 'Google', title: 'Software Engineering Intern', locations: ['Boulder, CO'] }),
      simplifyRow(6, { company_name: 'Tailspin', title: 'iOS Engineer Intern', locations: ['New York, NY'], terms: ['Fall 2027'] }),
      simplifyRow(7, { company_name: 'Litware', title: 'Full Stack Engineer Intern', locations: ['Remote in USA'] }),
    ],
    vansh: [
      ...filler(60, 'seed-v'),
      vanshRow(1, { company_name: 'Northwind', title: 'Backend Go Engineer Intern', locations: ['Seattle, WA'] }),
      vanshRow(8, { company_name: 'Wingtip', title: 'Systems Software Intern', locations: ['Chicago, IL'] }),
    ],
  };
}
