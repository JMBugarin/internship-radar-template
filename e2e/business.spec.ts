import { type APIRequestContext, expect, test } from '@playwright/test';
import { BASE, PASSPHRASE } from './global-setup.js';

const GUEST = 'local synthetic guest passphrase';

test.describe.configure({ mode: 'serial' });

let owner: APIRequestContext;
const headers = { origin: BASE };

test.beforeAll(async ({ playwright }) => {
  owner = await playwright.request.newContext({ baseURL: BASE, ignoreHTTPSErrors: true });
  expect((await owner.post('/api/login', { headers, data: { passphrase: PASSPHRASE } })).ok()).toBe(true);
  expect((await owner.post('/api/test/business-scan', { headers, data: {} })).ok()).toBe(true);
});

// The suites share one fixture store and its sign-in throttle; each test signs in through the UI.
test.beforeEach(async () => {
  expect((await owner.post('/api/test/clock', { headers, data: { resetLogins: true } })).ok()).toBe(true);
});

test.afterAll(async () => {
  expect((await owner.post('/api/test/clock', { headers, data: { resetLogins: true } })).ok()).toBe(true);
  await owner.dispose();
});

test('a guest sees only the business board and can sign out', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Passphrase').fill(GUEST);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Business Internships' })).toBeVisible();
  await expect(page.locator('article.card').first()).toBeVisible();
  await expect(page.locator('.count')).toHaveText('6 openings');
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh' })).toHaveCount(0);
  expect((await page.request.get('/api/listings')).status()).toBe(401);

  await page.getByRole('button', { name: 'Accounting & audit' }).click();
  await expect(page.locator('article.card')).toHaveCount(1);
  await expect(page.locator('article.card .company')).toHaveText('Synthetic Audit, LLP');

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Business Internships' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Passphrase')).toBeVisible();
  expect((await page.request.get('/api/listings?board=business')).status()).toBe(401);
});

test('the business board tells how many rows the size limits left out', async ({ page }) => {
  expect((await page.request.post('/api/login', { headers, data: { passphrase: GUEST } })).ok()).toBe(true);
  const now = Date.now();
  const item = (id: string, family: string) => ({ id, company: `Synthetic ${id}`, title: 'Intern', family, locations: ['Austin, TX'], states: ['TX'], remote: false, terms: [], sources: ['headcount'], postedAt: now });
  let left: { left?: number } = {};
  await page.route('**/api/listings?board=business', (route) => route.fulfill({ json: {
    role: 'guest', gen: 1, builtAt: now, now, items: [item('A', 'sales'), item('B', 'finance')], total: 5, ...left,
    sources: [{ id: 'headcount', label: 'Headcount Labs', state: 'ok', count: 5, capped: 1908 }],
  } }));
  await page.goto('/');
  const count = page.locator('.count');
  // A board from an older version has no exact number.
  await expect(count).toHaveText('2 openings');
  left = { left: 1911 };
  await page.reload();
  await expect(count).toHaveText('2 openings · 1911 more rows on the source lists do not fit on this board');
  await page.getByRole('button', { name: 'Sales & business development' }).click();
  await expect(count).toHaveText('1 of 2 openings · 1911 more rows on the source lists do not fit on this board');
});

test('the owner gets a Business tab beside the radar', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('article.card').first()).toBeVisible();
  await page.getByRole('link', { name: 'Business' }).click();
  await expect(page).toHaveURL(/\/business$/);
  await expect(page.locator('article.card .company', { hasText: 'Synthetic Freight Co' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Main' })).toBeVisible();
});

test('the business board fits a phone without horizontal scrolling', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Passphrase').fill(GUEST);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('article.card').first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('a guest sign-out in one tab signs out the other', async ({ context }) => {
  const a = await context.newPage();
  await a.goto('/');
  await a.getByLabel('Passphrase').fill(GUEST);
  await a.getByRole('button', { name: 'Sign in' }).click();
  await expect(a.getByRole('heading', { name: 'Business Internships' })).toBeVisible();
  const b = await context.newPage();
  await b.goto('/');
  await expect(b.getByRole('heading', { name: 'Business Internships' })).toBeVisible();
  await a.getByRole('button', { name: 'Sign out' }).click();
  await expect(b.getByLabel('Passphrase')).toBeVisible();
});

test("the owner's Business tab reads no software listings or status", async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('article.card').first()).toBeVisible();
  const seen: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname === '/api/status' || (u.pathname === '/api/listings' && u.searchParams.get('board') !== 'business')) seen.push(u.pathname);
  });
  await page.goto('/business');
  await expect(page.locator('article.card').first()).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(500);
  expect(seen).toEqual([]);
});

test('a failed sign-out-everywhere reports the error and stays signed in', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('article.card').first()).toBeVisible();
  await page.route('**/api/logout-all', (r) => r.fulfill({ status: 500, body: '{}' }));
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Sign out everywhere' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not sign out everywhere');
  await expect(page.getByLabel('Passphrase')).toHaveCount(0);
});

test('a missing marker recovers guest navigation from one board read', async ({ page, context }) => {
  expect((await page.request.post('/api/login', { headers, data: { passphrase: GUEST } })).ok()).toBe(true);
  await context.clearCookies({ name: '__Host-radar_role' });
  const seen: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname === '/api/listings' || url.pathname === '/api/status') seen.push(url.pathname + url.search);
  });
  await page.goto('/business');
  await expect(page.locator('article.card').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Passphrase')).toBeVisible();
  expect(seen).toEqual(['/api/listings?board=business', '/api/listings']);
});

for (const action of ['Hide', 'Undo', 'Settings']) {
  test('defers delayed ' + action + ' reconciliation until Main', async ({ page }) => {
    expect((await page.request.post('/api/login', { headers, data: { passphrase: PASSPHRASE } })).ok()).toBe(true);
    const base = await (await page.request.get('/api/listings')).json();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const path = action === 'Hide' ? '/api/hide' : action === 'Undo' ? '/api/unhide' : '/api/settings';
    await page.route('**/api/listings?board=business', (route) => route.fulfill({
      json: { role: 'owner', items: [], sources: [], total: 0, builtAt: 0, now: Date.now() },
    }));
    await page.route('**' + path, async (route) => {
      if (route.request().method() === 'GET') return route.continue();
      await gate;
      const json = action === 'Settings' ? route.request().postDataJSON()
        : { created: true, actionId: 'late', removed: 1, oid: base.main[0].oid, hidden: false, hiddenVersion: base.hiddenVersion + 3 };
      await route.fulfill({ json });
    });
    await page.goto('/');
    await expect(page.locator('article.card').first()).toBeVisible();
    const pending = page.waitForRequest((r) => r.url().endsWith(path) && r.method() !== 'GET');
    if (action === 'Settings') {
      await page.getByRole('link', { name: 'Settings' }).click();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
    } else {
      if (action === 'Undo') await page.route('**/api/hide', (r) => r.fulfill({
        json: { created: true, actionId: 'late', hiddenVersion: base.hiddenVersion + 1 },
      }));
      await page.getByRole('button', { name: /^Hide/ }).first().click();
      if (action === 'Undo') await page.getByRole('button', { name: 'Undo' }).click();
    }
    await pending;
    await page.getByRole('link', { name: 'Business' }).click();
    await expect(page.getByText('The first business scan has not run yet.')).toBeVisible();
    const seen: string[] = [];
    page.on('request', (req) => {
      if (/\/api\/(listings|status)(\?|$)/.test(req.url())) seen.push(req.url());
    });
    const completed = page.waitForResponse('**' + path);
    release();
    await (await completed).finished();
    await page.waitForTimeout(300);
    expect(seen).toEqual([]);
    const read = page.waitForRequest('**/api/listings');
    await page.getByRole('link', { name: 'Main' }).click();
    await read;
    await expect(page.locator('article.card').first()).toBeVisible();
  });
}
