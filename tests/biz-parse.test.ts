import { describe, expect, it } from 'vitest';
import { buildItems, JOBRIGHT_KEEP_MS, liveItems } from '../lib/biz/board.js';
import { BIZ_SOURCES, type BizRow } from '../lib/biz/types.js';
import { bizTerms, classifyBizRole } from '../lib/biz/classify.js';
import { cleanUrl, FormatError, isoDay, monthDay, parseCoawp, parseCsv, parseHeadcount, parseJobright } from '../lib/biz/parse.js';
import { pacificDate, pacificToUtc } from '../lib/time.js';
import { bizFixtures, COAWP_BUSINESS, COAWP_FINANCE, HEADCOUNT, JOBRIGHT_BA, jobrightReadme } from '../dev/biz-fixtures.js';

const NOW = pacificToUtc(2026, 12, 18, 9, 0);

describe('business role filter', () => {
  it.each([
    ['Supply Chain Intern', 'operations'],
    ['Audit Intern', 'accounting'],
    ['Investment Banking Summer Analyst', 'finance'],
    ['Strategy Consulting Intern', 'consulting'],
    ['Brand Marketing Intern', 'marketing'],
    ['Sales Development Representative (Internship Approved)', 'sales'],
    ['Sales & Business Development Intern', 'sales'],
    ['Business Development Intern', 'sales'],
    ['Human Resources Intern', 'hr'],
    ['Business Analyst Intern', 'analytics'],
    ['Summer Intern', 'general'],
  ])('keeps %s as %s', (title, family) => {
    expect(classifyBizRole(title)).toEqual({ kind: 'keep', family });
  });

  it('falls back to the source category when the title names no family', () => {
    expect(classifyBizRole('Air Export, Intern', 'business_operations')).toEqual({ kind: 'keep', family: 'operations' });
    expect(classifyBizRole('Summer Intern', 'unknown_category')).toEqual({ kind: 'keep', family: 'general' });
  });

  it.each([
    ['Software Engineer Intern', 'technical'],
    ['Full Stack Development Intern', 'technical'],
    ['IT Intern - Summer 2027', 'technical'],
    ['AI & Data Scientist Intern', 'technical'],
    ['MBA Finance Intern', 'degree'],
    ['Quantitative Research Intern (PhD)', 'degree'],
    ["Master's Accounting Intern", 'degree'],
    ['Summer Law Clerk', 'law'],
    ['New Grad Financial Analyst', 'full-time'],
  ])('drops %s (%s)', (title, reason) => {
    expect(classifyBizRole(title)).toEqual({ kind: 'drop', reason });
  });

  it.each([
    ['Software Sales Intern', 'sales'],
    ['Sales Intern (Jackson, MS)', 'sales'],
    ["Finance Intern (MBA or Bachelor's)", 'finance'],
    ['IT Audit Intern', 'accounting'],
    ['Information Technology Audit Intern', 'accounting'],
    ['Engagement Manager Intern', 'consulting'],
    ['Fundraising Intern', 'marketing'],
    ['Financial Analyst Intern (Full-Time Summer)', 'finance'],
  ])('keeps %s as %s', (title, family) => {
    expect(classifyBizRole(title)).toEqual({ kind: 'keep', family });
  });

  it.each([
    ['Information Technology Support Intern', 'technical'],
    ['IT Support Analyst Intern', 'technical'],
    ['Information Technology Support Analyst Intern', 'technical'],
    ['Accounting Intern (M.S. only)', 'degree'],
    ['JD Required - Compliance Intern', 'law'],
    ['Financial Analyst (Full-Time)', 'full-time'],
    ['Recent Graduate Analyst Intern', 'full-time'],
  ])('drops %s (%s)', (title, reason) => {
    expect(classifyBizRole(title)).toEqual({ kind: 'drop', reason });
  });

  it("keeps a title open to both bachelor's and master's students", () => {
    expect(classifyBizRole("(2028 Bachelor's/Master's graduates) Consulting Intern").kind).toBe('keep');
  });

  it.each([
    ['2026 Summer / 2027 Fall', ['Fall 2027']],
    ['2027 Summer and 2028 Fall', ['Summer 2027', 'Fall 2028']],
    ['Spring 2027 and Fall 2028', ['Spring 2027', 'Fall 2028']],
    ['Summer and Fall 2027', ['Summer 2027', 'Fall 2027']],
    ['2019 Summer', []],
  ] as const)('pairs terms in %s', (title, labels) => {
    expect(bizTerms([], title)).toEqual({ ok: !!labels.length, labels });
  });

  it('drops only rows whose named years are all past', () => {
    expect(bizTerms([], 'Finance Intern - Summer 2026').ok).toBe(false);
    expect(bizTerms(['Summer 2027'], 'Finance Intern').labels).toEqual(['Summer 2027']);
    expect(bizTerms([], 'Class of 2028 Summer Analyst').ok).toBe(true);
    expect(bizTerms([], 'Finance Intern').ok).toBe(true);
    expect(bizTerms([], 'Summer 2026 / Fall 2027 Finance Intern')).toMatchObject({ ok: true, labels: ['Fall 2027'] });
    expect(bizTerms([], 'Summer and Fall 2026 Analyst').ok).toBe(false);
  });
});

describe('CSV parser', () => {
  it('reads quoted commas, doubled quotes, newlines in quotes and CRLF', () => {
    expect(parseCsv('a,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\n1,,3')).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', 'line1\nline2'],
      ['1', '', '3'],
    ]);
  });
});

describe('source parsers', () => {
  const coawp = (o: Record<string, unknown>) => ({ id: 'x', company: 'Synthetic Co', company_slug: 'sc', title: 'Marketing Intern', type: 'internship', category: 'marketing_communications', field: 'business', terms: [], lengths: [], locations: ['Austin, TX'], work_mode: 'onsite', majors: ['any'], posted: '2026-12-17', apply_url: 'https://synth.example/jobs/1', ...o });

  it('COAWP marks only source-stated remote rows as remote', () => {
    const rows = parseCoawp(JSON.stringify([coawp({ id: 'a', work_mode: 'remote', locations: ['Remote - US'] }), coawp({ id: 'b', work_mode: 'hybrid', title: 'Remote Sales Intern' })]));
    expect(rows.map((r) => r.remote)).toEqual([true, false]);
  });

  it.each(['Remote', 'true', 'yes', '1'])('recognizes Headcount %s with or without a location', (value) => {
    for (const place of ['"Austin, TX"', '']) {
      expect(parseHeadcount(HEADCOUNT.replace('"Austin, TX",,', place + ',' + value + ','))[0]!.remote).toBe(true);
    }
  });

  it('checks geography after the remote prefix', () => {
    for (const place of ['Remote, Toronto, ON, Canada', 'Remote in London, UK']) {
      const rows = parseJobright(JOBRIGHT_BA.replace('United States | Remote', place + ' | Remote'), NOW);
      expect(rows.some((r) => r.key === 'aaa112')).toBe(false);
    }
    expect(parseCoawp(JSON.stringify([coawp({ work_mode: 'remote' })]))[0]).toMatchObject({ remote: true, states: ['TX'] });
  });

  it('allows pipes and brackets inside linked labels', () => {
    const md = JOBRIGHT_BA.replace('Synthetic Retail', 'Retail | Co').replace('Business Insights', '[Team] Business Insights');
    expect(parseJobright(md, NOW)[1]).toMatchObject({ company: 'Retail | Co', title: '[Team] Business Insights Intern' });
  });

  it('keeps long apply links whole and rejects links over 2,048 characters', () => {
    const long = 'https://synth.example/apply?' + 'q='.padEnd(600, 'a');
    expect(cleanUrl(long)).toBe(long);
    expect(cleanUrl('https://synth.example/' + 'a'.repeat(2100))).toBeUndefined();
    expect(cleanUrl('javascript:alert(1)')).toBeUndefined();
  });

  it('rejects impossible dates', () => {
    expect(isoDay('2027-02-31')).toBeUndefined();
    expect(isoDay('2026-12-17')).toBeDefined();
  });

  it('treats more than 2% malformed rows as a format change', () => {
    const good = Array.from({ length: 60 }, (_, i) => coawp({ id: `g${i}`, apply_url: `https://synth.example/jobs/${i}` }));
    expect(parseCoawp(JSON.stringify([...good, { id: 'bad' }]))).toHaveLength(60);
    expect(() => parseCoawp(JSON.stringify([...good, { id: 'bad1' }, { id: 'bad2' }]))).toThrow(FormatError);
  });

  it('Headcount rejects a changed header, a short row and an unterminated quote', () => {
    expect(() => parseHeadcount(HEADCOUNT.replace('job_id,', 'id,'))).toThrow(FormatError);
    expect(() => parseHeadcount(HEADCOUNT + '\nhc-9,Only,Three')).toThrow();
    expect(() => parseCsv('a,b\n"open,1')).toThrow();
  });

  it('Jobright rejects a changed header and adds US remote only for US places', () => {
    expect(() => parseJobright(JOBRIGHT_BA.replace('| Date Posted |', '| Posted |'), NOW)).toThrow(FormatError);
    const md = jobrightReadme([
      '| **[A](https://a.example)** | **[Sales Intern](https://jobright.ai/jobs/info/r1)** | United States | Remote | Dec 17 |',
      '| **[B](https://b.example)** | **[Sales Intern](https://jobright.ai/jobs/info/r2)** | London, United Kingdom | Remote | Dec 17 |',
    ]);
    const rows = parseJobright(md, NOW);
    expect(rows.map((r) => r.company)).toEqual(['A']);
    expect(rows[0]!.remote).toBe(true);
  });

  it('COAWP keeps internships and co-ops in the US only', () => {
    const rows = parseCoawp(COAWP_BUSINESS);
    expect(rows.map((r) => r.company)).toEqual(['Synthetic Freight Co', 'Synthetic Brands']);
    expect(rows[1]!.locations).toEqual(['New York, NY']);
    expect(rows[0]!.states).toEqual(['TX']);
    expect(pacificDate(rows[0]!.postedAt!)).toBe('2026-12-17');
  });

  it('COAWP rejects a changed format', () => {
    expect(() => parseCoawp('{"rows":[]}')).toThrow('format');
  });

  it('Headcount reads its CSV, splits locations and drops technical roles', () => {
    const rows = parseHeadcount(HEADCOUNT);
    expect(rows.map((r) => r.title)).toEqual(['Supply Chain Intern', 'Audit Intern, "Summer 2027"']);
    expect(rows[1]!.company).toBe('Synthetic Audit, LLP');
    expect(rows[1]!.states).toEqual(['TX']);
    expect(rows[1]!.locations).toEqual(['Dallas, TX', 'Houston, TX']);
    expect(() => parseHeadcount('a,b\n1,2')).toThrow('format');
  });

  it('Jobright repeats the company on ↳ rows, strips tracking and drops IT roles', () => {
    const rows = parseJobright(JOBRIGHT_BA, NOW);
    expect(rows.map((r) => [r.company, r.title])).toEqual([
      ['Synthetic Retail', 'Business Analyst Intern - Summer 2027'],
      ['Synthetic Retail', 'Business Insights Intern'],
      ['Synthetic Bank', 'Investment Banking Summer Analyst'],
    ]);
    expect(rows[0]!.applyUrl).toBe('https://jobright.ai/jobs/info/aaa111');
    expect(rows[0]!.key).toBe('aaa111');
    expect(rows[0]!.states).toEqual(['CO']);
    expect(rows[1]!.remote).toBe(true);
    expect(() => parseJobright('# no table', NOW)).toThrow('format');
  });

  it('Jobright keeps a title that holds a pipe', () => {
    const md = jobrightReadme(['| **[Synthetic Co](https://x.example)** | **[Marketing Intern | Brand](https://jobright.ai/jobs/info/p1)** | Austin, TX, United States | On Site | Dec 17 |']);
    expect(parseJobright(md, NOW)[0]!.title).toBe('Marketing Intern | Brand');
  });

  it('dates "Mon D" to the nearest real day within the last 60 days or the next two', () => {
    expect(pacificDate(monthDay('Dec 17', NOW)!)).toBe('2026-12-17');
    expect(pacificDate(monthDay('Jan 1', pacificToUtc(2026, 12, 31, 9, 0))!)).toBe('2027-01-01');
    expect(pacificDate(monthDay('Jan 2', pacificToUtc(2027, 1, 1, 9, 0))!)).toBe('2027-01-02');
    expect(monthDay('Jan 3', pacificToUtc(2026, 12, 1, 9, 0))).toBeUndefined();
    expect(monthDay('Feb 31', pacificToUtc(2027, 3, 1, 9, 0))).toBeUndefined();
    expect(monthDay('Jul 4', NOW)).toBeUndefined();
    expect(pacificDate(monthDay('Dec 30', pacificToUtc(2027, 1, 2, 9, 0))!)).toBe('2026-12-30');
    expect(monthDay('Someday', NOW)).toBeUndefined();
  });
});

describe('local runner feeds', () => {
  it.each([
    [2026, 12, 28, 23, 20], [2027, 1, 1, 0, 5], [2027, 3, 14, 16, 30], [2028, 2, 29, 11, 0],
  ])('give the same recent openings on %i-%i-%i', (year, month, day, hour, minute) => {
    const now = pacificToUtc(year, month, day, hour, minute);
    const feeds = bizFixtures(now);
    const rows = Object.fromEntries(BIZ_SOURCES.map(({ id, url, format }) => {
      const body = feeds[url]!;
      return [id, format === 'coawp' ? parseCoawp(body) : format === 'headcount' ? parseHeadcount(body) : parseJobright(body, now)];
    }));
    const items = liveItems(buildItems(rows).items, now);
    expect(items).toHaveLength(6);
    for (const { postedAt } of items) {
      expect(now - postedAt!).toBeGreaterThan(0);
      expect(now - postedAt!).toBeLessThan(10 * 86_400_000);
    }
  });
});

describe('board merge', () => {
  const rows = {
    'coawp-business': parseCoawp(COAWP_BUSINESS),
    'coawp-finance': parseCoawp(COAWP_FINANCE),
    headcount: parseHeadcount(HEADCOUNT),
    'jobright-ba': parseJobright(JOBRIGHT_BA, NOW),
  };

  it('merges one opening listed by several sources and keeps the employer link and earliest date', () => {
    const { items } = buildItems(rows);
    const freight = items.filter((i) => i.company === 'Synthetic Freight Co');
    expect(freight).toHaveLength(1);
    expect(freight[0]!.sources).toEqual(['coawp-business', 'headcount']);
    expect(pacificDate(freight[0]!.postedAt!)).toBe('2026-12-15');
    const bank = items.filter((i) => i.company === 'Synthetic Bank');
    expect(bank).toHaveLength(1);
    expect(bank[0]!.sources).toEqual(['coawp-finance', 'jobright-ba']);
    expect(bank[0]!.applyUrl).toBe('https://synthbank.example/careers/9');
  });

  it('sorts newest first and honors the limit', () => {
    const { items } = buildItems(rows);
    const dates = items.map((i) => i.postedAt ?? 0);
    expect([...dates].sort((a, b) => b - a)).toEqual(dates);
    const capped = buildItems(rows, 2);
    expect(capped.items).toHaveLength(2);
    expect(capped.total).toBe(items.length);
  });

  const row = (o: Partial<BizRow>): BizRow => ({ key: Math.random().toString(36), company: 'Synthetic Co', title: 'Marketing Intern', family: 'marketing', locations: [], states: [], remote: false, locKeys: [], terms: [], ...o });

  it('joins by requisition key alone, even without a location', () => {
    const { items } = buildItems({
      'coawp-business': [row({ applyUrl: 'https://boards.greenhouse.io/synthco/jobs/777', title: 'Marketing Intern' })],
      headcount: [row({ applyUrl: 'https://boards.greenhouse.io/synthco/jobs/777', title: 'Marketing Internship - Summer' })],
    });
    expect(items).toHaveLength(1);
    expect(items[0]!.sources).toEqual(['coawp-business', 'headcount']);
  });

  it('never joins two rows whose locations are unknown', () => {
    const { items } = buildItems({ 'coawp-business': [row({ applyUrl: 'https://a.example/1' })], headcount: [row({ applyUrl: 'https://b.example/2' })] });
    expect(items).toHaveLength(2);
  });

  it('joins transitively through a bridging row', () => {
    const { items } = buildItems({
      'coawp-business': [row({ applyUrl: 'https://boards.greenhouse.io/synthco/jobs/1', locKeys: ['austin|tx'] })],
      headcount: [row({ applyUrl: 'https://boards.greenhouse.io/synthco/jobs/1', locKeys: ['dallas|tx'] })],
      'jobright-marketing': [row({ applyUrl: 'https://jobright.ai/jobs/info/z9', locKeys: ['dallas|tx'] })],
    });
    expect(items).toHaveLength(1);
    expect(items[0]!.sources).toEqual(['coawp-business', 'headcount', 'jobright-marketing']);
    expect(items[0]!.expiresAt).toBeUndefined();
  });

  it('joins two existing groups in either bridge order and splits them when the bridge expires', () => {
    for (const locKeys of [['austin', 'denver'], ['denver', 'austin']]) {
      const { items } = buildItems({
        'coawp-business': [row({ locKeys: ['austin'] }), row({ locKeys: ['denver'] })],
        'jobright-sales': [row({ locKeys, postedAt: NOW })],
      });
      expect(items).toHaveLength(1);
      expect(liveItems(items, NOW + JOBRIGHT_KEEP_MS)).toHaveLength(2);
    }
  });

  it('takes remote from the highest ranked live row', () => {
    const locKeys = ['austin'];
    const { items } = buildItems({ 'coawp-business': [row({ locKeys })], headcount: [row({ locKeys, remote: true })] });
    expect(items).toHaveLength(1);
    expect(items[0]!.remote).toBe(false);
  });

  it('expires each contribution and recomputes mixed and Jobright-only fields on reads', () => {
    const locKeys = ['austin'];
    const old = row({ locKeys, remote: true, postedAt: NOW, terms: ['Fall'], applyUrl: 'https://old.example' });
    const postedAt = NOW + 7 * 86_400_000;
    const recent = row({ locKeys, postedAt, terms: ['Spring'], applyUrl: 'https://new.example' });
    for (const id of ['jobright-sales', 'headcount']) {
      const { items } = buildItems({ 'jobright-ba': [old], [id]: [recent] });
      expect(items).toHaveLength(1);
      expect(items[0]!.postedAt).toBe(NOW);
      const [item] = liveItems(items, NOW + JOBRIGHT_KEEP_MS);
      expect(item).toMatchObject({ postedAt, terms: ['Spring'], sources: [id], remote: false, applyUrl: 'https://new.example' });
      expect(item).not.toHaveProperty('members');
      expect(liveItems(items, postedAt + JOBRIGHT_KEEP_MS)).toHaveLength(id === 'headcount' ? 1 : 0);
    }
  });

  it('expires a Jobright-only opening at read time', () => {
    const { items } = buildItems({ 'jobright-sales': [row({ applyUrl: 'https://jobright.ai/jobs/info/q1', postedAt: NOW })] });
    expect(items[0]!.expiresAt).toBe(NOW + JOBRIGHT_KEEP_MS);
    expect(liveItems(items, NOW + JOBRIGHT_KEEP_MS - 1)).toHaveLength(1);
    expect(liveItems(items, NOW + JOBRIGHT_KEEP_MS)).toHaveLength(0);
  });
});
