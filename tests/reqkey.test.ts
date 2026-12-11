import { describe, expect, it } from 'vitest';
import { requisitionKey } from '../lib/reqkey.js';

// Synthetic URLs that follow each provider's published URL shape.
describe('requisition keys (SPEC 6.2)', () => {
  it.each([
    ['https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Austin-TX/Software-Engineer-Intern_R-123456', 'workday:acme.wd5.myworkdayjobs.com:R-123456'],
    ['https://acme.wd1.myworkdaysite.com/recruiting/acme/External/job/NYC/SWE-Intern_JR2604230?source=x', 'workday:acme.wd1.myworkdaysite.com:JR2604230'],
    ['https://job-boards.greenhouse.io/acme/jobs/4512345008', 'greenhouse:4512345008'],
    ['https://boards.greenhouse.io/embed/job_app?token=4512345008', 'greenhouse:4512345008'],
    ['https://careers.acme.com/jobs?gh_jid=4512345008&gh_src=abc', 'greenhouse:4512345008'],
    ['https://jobs.lever.co/acme/0f8fad5b-d9cb-469f-a165-70867728950e/apply', 'lever:0f8fad5b-d9cb-469f-a165-70867728950e'],
    ['https://jobs.ashbyhq.com/acme/7c9e6679-7425-40de-944b-e07fc1f90ae7', 'ashby:7c9e6679-7425-40de-944b-e07fc1f90ae7'],
    ['https://careers-acme.icims.com/jobs/12345/software-intern/job', 'icims:careers-acme.icims.com:12345'],
    ['https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/98765', 'oracle:eeho.fa.us2.oraclecloud.com:98765'],
    ['https://jobs.smartrecruiters.com/Acme/744000012345678-software-engineer-intern', 'smartrecruiters:744000012345678'],
    ['https://www.amazon.jobs/en/jobs/10622149/software-dev-engineer-intern', 'amazon:10622149'],
    ['https://www.metacareers.com/jobs/1234567890123456/', 'meta:1234567890123456'],
    ['https://www.google.com/about/careers/applications/jobs/results/123456789012345678-software-engineering-intern', 'google:123456789012345678'],
    ['https://careers.microsoft.com/us/en/job/1790123/Software-Engineer-Intern', 'microsoft:1790123'],
    ['https://jobs.apple.com/en-us/details/200512345-3337/software-engineering-intern', 'apple:200512345'],
    ['https://lifeattiktok.com/search/7412345678901234567', 'bytedance:7412345678901234567'],
  ])('%s → %s', (url, key) => {
    expect(requisitionKey(url)).toBe(key);
  });

  it('keeps distinct requisitions distinct', () => {
    expect(requisitionKey('https://www.amazon.jobs/en/jobs/10622149/sde-intern')).not.toBe(
      requisitionKey('https://www.amazon.jobs/en/jobs/10622148/sde-intern'),
    );
  });

  it.each(['https://go.vansh.nyc/abc123', 'https://careers.example.com/#/job/123', 'not a url'])('%s has no key', (url) => {
    expect(requisitionKey(url)).toBeUndefined();
  });
});

describe('terms (SPEC 5 rule 2)', async () => {
  const { parseTerms, termsOk, isOffSeason } = await import('../lib/terms.js');
  it('normalizes Simplify and vanshb03 terms', () => {
    expect(parseTerms(['Summer 2027', 'Fall 2027'])).toEqual([{ season: 'summer', year: 2027 }, { season: 'fall', year: 2027 }]);
    expect(parseTerms(['Spring/Summer'], 2027)).toEqual([{ season: 'spring', year: 2027 }, { season: 'summer', year: 2027 }]);
    expect(parseTerms(['N/A', 'null'], 2027)).toEqual([]);
  });
  it('accepts unknown or 2027 terms only', () => {
    expect(termsOk([])).toBe(true);
    expect(termsOk(parseTerms(['Summer 2026']))).toBe(false);
    expect(termsOk(parseTerms(['Summer 2026', 'Summer 2027']))).toBe(true);
  });
  it('flags off-season only for known non-summer terms', () => {
    expect(isOffSeason(parseTerms(['Fall 2027']))).toBe(true);
    expect(isOffSeason(parseTerms(['Summer 2027', 'Fall 2027']))).toBe(false);
    expect(isOffSeason([])).toBe(false);
  });
});
