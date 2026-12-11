import { describe, expect, it } from 'vitest';
import vectors from './fixtures/title-vectors.json';
import { classifyRole, degreeOk, simplifyTermOk, titleNamesOtherYear, isSummer2027 } from '../lib/classify.js';

describe('role classification against hand-labelled real titles', () => {
  const rows = vectors.vectors;
  it('has at least 300 vectors', () => expect(rows.length).toBeGreaterThanOrEqual(300));
  for (const row of rows) {
    it(`${row.expect} ${row.title} (${row.source}:${row.id})`, () => {
      const r = classifyRole(row.title, row.category ?? undefined);
      expect(r.ok ? `+${r.specialty}` : `-${r.reason}`).toBe(row.expect);
    });
  }
});

describe('role names and ML engineering evidence', () => {
  it.each([
    ['Software Engineer / Data Scientist Intern', 'research'],
    ['Software Developer and Systems Analysts Intern', 'analyst'],
    ['Safety Engineer (Agentic) Intern', 'safety'],
    ['Machine Learning Intern', 'no-match'],
  ])('excludes %s', (title, reason) => {
    expect(classifyRole(title)).toEqual({ ok: false, reason });
  });

  it.each([
    'Research Software Engineer Intern',
    'Software Engineer Intern, Analyst Tools',
    'Developer Intern, Tools for Scientists',
  ])('allows %s', (title) => {
    expect(classifyRole(title)).toEqual({ ok: true, specialty: 'general' });
  });
});

describe('terms, years and degrees', () => {
  it('accepts 2027 terms, N/A and empty', () => {
    expect(simplifyTermOk(['Summer 2027'])).toBe(true);
    expect(simplifyTermOk(['Fall 2027'])).toBe(true);
    expect(simplifyTermOk(['Winter 2027', 'Spring 2027'])).toBe(true);
    expect(simplifyTermOk(['N/A'])).toBe(true);
    expect(simplifyTermOk([])).toBe(true);
    expect(simplifyTermOk(['Summer 2026'])).toBe(false);
    expect(simplifyTermOk(['Fall 2026'])).toBe(false);
  });
  it('rejects titles naming another year', () => {
    expect(titleNamesOtherYear('Software Engineer Intern - Summer 2026')).toBe(true);
    expect(titleNamesOtherYear('Software Engineer Intern - Summer 2027')).toBe(false);
    expect(titleNamesOtherYear('SWE Intern (Fall 2028)')).toBe(true);
    expect(titleNamesOtherYear('Software Engineer Intern')).toBe(false);
  });
  it('knows summer terms', () => {
    expect(isSummer2027(['Summer 2027'])).toBe(true);
    expect(isSummer2027(['Summer'])).toBe(true);
    expect(isSummer2027(['Fall 2027'])).toBe(false);
  });
  it('needs a bachelor option when degrees are listed', () => {
    expect(degreeOk(undefined)).toBe(true);
    expect(degreeOk([])).toBe(true);
    expect(degreeOk(["Bachelor's", "Master's"])).toBe(true);
    expect(degreeOk(["Master's", 'PhD'])).toBe(false);
    expect(degreeOk(['PhD'])).toBe(false);
  });
});

describe('title years are terms, not eligibility wording', () => {
  it.each([
    ['Software Engineer Intern - Summer 2026', true],
    ["SWE Intern Fall '28", true],
    ['2026 Summer Software Intern', true],
    ['Software Engineer Intern (Class of 2028)', false],
    ['Software Engineer Intern - 2028 Graduates', false],
    ['Software Engineer Intern - Summer 2027', false],
  ])('%s', (title, other) => expect(titleNamesOtherYear(title)).toBe(other));
});
