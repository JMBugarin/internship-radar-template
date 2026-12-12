import { describe, expect, it } from 'vitest';
import { normUrl } from '../lib/normalize.js';

describe('fallback URL identity (SPEC 6.1)', () => {
  it.each([
    ['/#/job/123', '/#/job/124'],
    ['/jobs?source=123', '/jobs?source=124'],
    ['/jobs?utm_id=123', '/jobs?utm_id=124'],
    ['/jobs?id=123&id=124', '/jobs?id=124&id=123'],
    ['/jobs?ref=1&lang=en', '/jobs?lang=en&ref=1'],
    ['/jobs', '/jobs/'],
  ])('keeps %s and %s distinct', (left, right) => {
    const host = 'https://careers.example';
    expect(normUrl(host + left)).not.toBe(normUrl(host + right));
  });

  it('normalizes equivalent URL syntax without altering destination fields', () => {
    expect(normUrl(' HTTPS://Careers.Example:443/jobs?source=123#/apply ')).toBe(
      'https://careers.example/jobs?source=123#/apply',
    );
    expect(normUrl('https://careers.example')).toBe(normUrl('https://careers.example/'));
  });
});

describe('match title (SPEC 6.1)', () => {
  it('drops "project" and sorts the words of a normalized title', async () => {
    const { matchTitle, normTitle } = await import('../lib/normalize.js');
    const simplify = normTitle('Machine Learning Engineer Project Intern - Global Monetization Product and Technology');
    const vansh = normTitle('Machine Learning Engineer Intern, Global Monetization Product and Technology');
    expect(simplify).not.toBe(vansh);
    expect(matchTitle(simplify)).toBe(matchTitle(vansh));
    expect(matchTitle(normTitle('Software Engineer Intern, Undergrad'))).toBe(matchTitle(normTitle('Software Undergrad Engineer Intern')));
    expect(matchTitle(matchTitle(simplify))).toBe(matchTitle(simplify));
    expect(matchTitle(normTitle('Project Intern'))).toBe('');
    expect(matchTitle(normTitle('Software Engineer Intern, Backend'))).not.toBe(matchTitle(normTitle('Software Engineer Intern')));
  });
});
