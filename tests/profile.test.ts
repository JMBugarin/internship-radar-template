import { describe, expect, it } from 'vitest';
import { compareScored, loadProfile, ProfileError, scoreOpening, validateProfile } from '../lib/profile.js';
import { HOUR } from '../lib/types.js';

// Synthetic profile; the real one lives only in the Production environment.
const synthetic = {
  gradDate: '2030-05',
  strongThreshold: 60,
  specialties: {
    ml: { weight: 50, evidence: 'Built a synthetic inference demo' },
    backend: { weight: 45, evidence: 'Wrote a synthetic queue service.' },
    infra: { weight: 40, evidence: 'Ran synthetic containers' },
    systems: { weight: 40, evidence: 'Tuned a synthetic allocator' },
    fullstack: { weight: 30, evidence: 'Made a synthetic web page' },
    general: { weight: 35, evidence: 'Shipped synthetic software' },
  },
  skills: [
    { label: 'Go', pattern: '\\bgo(lang)?\\b', bonus: 8, evidence: 'Wrote a synthetic Go tool' },
    { label: 'Rust', pattern: '\\brust\\b', bonus: 6, evidence: 'Wrote a synthetic Rust crate' },
    { label: 'Kubernetes', pattern: 'kubernetes|k8s', bonus: 5, evidence: 'Deployed synthetic pods' },
  ],
};

describe('profile validation (SPEC 7.1)', () => {
  it('fills a missing specialty with the default', () => {
    const p = validateProfile(synthetic);
    expect(p.profile.specialties.mobile).toEqual({ weight: 40, evidence: 'This matches your software projects' });
  });
  it('loads base64 JSON', () => {
    const b64 = Buffer.from(JSON.stringify(synthetic)).toString('base64');
    expect(loadProfile(b64).profile.strongThreshold).toBe(60);
  });
  it.each([
    [undefined],
    ['!!!'],
    [Buffer.from('{"gradDate":"June"}').toString('base64')],
    [Buffer.from(JSON.stringify({ ...synthetic, strongThreshold: 101 })).toString('base64')],
    [Buffer.from(JSON.stringify({ ...synthetic, skills: [{ label: 'x', pattern: '(', bonus: 1, evidence: 'e' }] })).toString('base64')],
    [Buffer.from(JSON.stringify({ ...synthetic, specialties: { ml: { weight: 61, evidence: 'e' } } })).toString('base64')],
    [Buffer.from('x'.repeat(17_000)).toString('base64')],
  ])('rejects invalid profile %#', (b64) => {
    expect(() => loadProfile(b64)).toThrow(ProfileError);
  });
});

describe('fit, tiers and explanations (SPEC 7.2)', () => {
  const p = validateProfile(synthetic);
  const now = Date.UTC(2026, 11, 9, 20);
  it('adds weight, capped skill bonus and watchlist', () => {
    const r = scoreOpening(p, { company: 'Google LLC', title: 'Backend Engineer Intern (Go, Rust, Kubernetes)', specialty: 'backend', firstSeenAt: now - HOUR }, ['Google'], now);
    expect(r.fit).toBe(45 + 19 + 10);
    expect(r.strong && r.fresh && r.watchlist).toBe(true);
    expect(r.tier).toBe(1);
    expect(r.explanation).toBe(
      'Backend & distributed role: Wrote a synthetic queue service. Title mentions Go and Rust: Wrote a synthetic Go tool.',
    );
  });
  it('places strong-not-fresh, fresh-not-strong and the rest', () => {
    const old = now - 30 * HOUR;
    expect(scoreOpening(p, { company: 'A', title: 'ML Engineer Intern (Go, Rust)', specialty: 'ml', firstSeenAt: old }, [], now).tier).toBe(2);
    expect(scoreOpening(p, { company: 'A', title: 'Web Intern', specialty: 'fullstack', firstSeenAt: now }, [], now).tier).toBe(3);
    const r = scoreOpening(p, { company: 'A', title: 'Web Intern', specialty: 'fullstack', firstSeenAt: old }, [], now);
    expect(r.tier).toBe(4);
    expect(r.explanation).toBe('Full-stack & web role: Made a synthetic web page.');
  });
  it('orders by tier, newer first, higher fit, then oid', () => {
    const xs = [
      { oid: 'b', tier: 2, firstSeenAt: 5, fit: 70 },
      { oid: 'a', tier: 1, firstSeenAt: 1, fit: 60 },
      { oid: 'c', tier: 1, firstSeenAt: 2, fit: 60 },
      { oid: 'd', tier: 1, firstSeenAt: 2, fit: 80 },
      { oid: 'e', tier: 1, firstSeenAt: 2, fit: 80 },
    ];
    expect([...xs].sort(compareScored).map((x) => x.oid)).toEqual(['d', 'e', 'c', 'a', 'b']);
  });
});
