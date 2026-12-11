import { describe, expect, it } from 'vitest';
import { platformOf, validApplyUrl } from '../lib/platform.js';

describe('platform and Apply URL (SPEC 6.7)', () => {
  it.each([
    ['https://acme.wd5.myworkdayjobs.com/x', 'Workday'],
    ['https://job-boards.greenhouse.io/acme/jobs/1', 'Greenhouse'],
    ['https://careers.acme.com/?gh_jid=1', 'Greenhouse'],
    ['https://jobs.lever.co/acme/x', 'Lever'],
    ['https://acme.taleo.net/x', 'Oracle'],
    ['https://career4.successfactors.com/x', 'SuccessFactors'],
    ['https://recruiting.ultipro.com/x', 'UKG'],
    ['https://acme.bamboohr.com/careers/1', 'BambooHR'],
    ['https://workforcenow.adp.com/x', 'ADP'],
    ['https://jobs.dayforcehcm.com/x', 'Dayforce'],
    ['https://ats.rippling.com/acme/jobs/x', 'Rippling'],
    ['https://careers.acme.com/job/1', 'Company site'],
    ['https://go.vansh.nyc/abc', 'Unknown'],
    ['javascript:alert(1)', 'Unknown'],
  ])('%s → %s', (url, p) => {
    expect(platformOf(url)).toBe(p);
  });
  it('only accepts absolute http(s) URLs with a host and no credentials', () => {
    expect(validApplyUrl('https://a.example/x')).toBe('https://a.example/x');
    expect(validApplyUrl('/relative')).toBeUndefined();
    expect(validApplyUrl('ftp://a.example/x')).toBeUndefined();
    expect(validApplyUrl('https://user:pw@a.example/')).toBeUndefined();
    expect(validApplyUrl('data:text/html,hi')).toBeUndefined();
  });
});
