import { expect, test, type Page } from '@playwright/test';
import type { ListingsResponse, StatusResponse } from '../lib/api-types.js';
import { pacificDay } from '../lib/time.js';
import { dateOnly } from '../src/format.js';
import { simplifyRow } from '../tests/helpers/fixtures.js';
import { BASE, PASSPHRASE } from './global-setup.js';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }, info) => {
  if (info.project.name !== 'desktop') return;
  const headers = { origin: BASE };
  const login = await request.post('/api/login', { headers, data: { passphrase: PASSPHRASE } });
  expect(login.ok()).toBe(true);
  const current = await request.post('/api/test/clock', { headers, data: {} });
  const { now } = await current.json();
  // Both projects share a fixture store. Give the second suite its own daily allowances.
  const next = await request.post('/api/test/clock', { headers, data: { advanceMs: pacificDay(now).end - now + 1000, resetLogins: true } });
  expect(next.ok()).toBe(true);
});

async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('article.card').first()).toBeVisible();
}

async function post(page: Page, path: string, data: unknown) {
  const res = await page.request.post(path, { data, headers: { origin: BASE } });
  expect(res.ok(), path).toBe(true);
  return res.json();
}

/** Move the local server clock forward (fixture runner only). */
const advance = (page: Page, ms: number): Promise<{ now: number }> => post(page, '/api/test/clock', { advanceMs: ms });

const card = (page: Page, company: string) => page.locator('article.card', { has: page.locator('.company', { hasText: company }) });

function gate() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { held, release };
}

async function peerStatus(page: Page, status: StatusResponse) {
  await page.evaluate((s) => {
    const channel = new BroadcastChannel('radar-status');
    channel.postMessage({ type: 'status', status: s });
    channel.close();
  }, status);
}

test('shows Main openings once each, routed by location and watchlist', async ({ page }) => {
  await signIn(page);
  await expect(card(page, 'Northwind')).toHaveCount(1);
  await expect(card(page, 'Northwind')).toContainText('Simplify + vanshb03');
  await expect(card(page, 'Google')).toContainText('Watchlist');
  for (const c of ['Contoso', 'Litware', 'Wingtip', 'Tailspin']) await expect(card(page, c)).toHaveCount(1);
  await expect(card(page, 'Fabrikam')).toHaveCount(0);
  await expect(card(page, 'Tailspin')).toContainText('Off-season term');
  const apply = card(page, 'Northwind').getByRole('link', { name: 'Apply' });
  await expect(apply).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(apply).toHaveAttribute('referrerpolicy', 'no-referrer');
  await expect(apply).toHaveAttribute('href', /^https:\/\/boards\.greenhouse\.io\//);
});

test('filters by keyword in the URL and links to Out of State with its count', async ({ page }) => {
  await signIn(page);
  await page.getByPlaceholder(/keyword/i).fill('google');
  await expect(page.locator('article.card')).toHaveCount(1);
  await expect(page).toHaveURL(/q=google/);
  await page.goto('/out-of-state');
  await expect(card(page, 'Fabrikam')).toHaveCount(1);
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Out of State/ }).first()).toBeVisible();
});

test('hides with Undo, and unhides from Hidden', async ({ page, browserName }, info) => {
  await signIn(page);
  const target = info.project.name === 'phone' ? 'Contoso' : 'Wingtip';
  await card(page, target).getByRole('button', { name: /^Hide/ }).click();
  await expect(card(page, target)).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(card(page, target)).toHaveCount(1);
  // The card moves before the server answers, so wait for the answer before each page load.
  const hidden = page.waitForResponse('**/api/hide');
  await card(page, target).getByRole('button', { name: /^Hide/ }).click();
  await expect(card(page, target)).toHaveCount(0);
  await hidden;
  await page.goto('/hidden');
  await expect(card(page, target)).toHaveCount(1);
  const restored = page.waitForResponse('**/api/unhide');
  await card(page, target).getByRole('button', { name: 'Unhide' }).click();
  await expect(card(page, target)).toHaveCount(0);
  await restored;
  await page.goto('/');
  await expect(card(page, target)).toHaveCount(1);
  void browserName;
});

test('keeps a hide and an unhide when the page goes away before the server reads them', async ({ page }) => {
  await signIn(page);
  const target = 'Northwind';
  const hidden = async () => {
    const lists: ListingsResponse = await (await page.request.get('/api/listings')).json();
    return lists.hidden.some((i) => i.company === target);
  };
  await post(page, '/api/test/clock', { holdMs: 300 });
  try {
    await card(page, target).getByRole('button', { name: /^Hide/ }).click();
    await page.goto('/hidden');
    await expect.poll(hidden).toBe(true);
    await page.reload();
    await card(page, target).getByRole('button', { name: 'Unhide' }).click();
    await page.goto('/');
    await expect.poll(hidden).toBe(false);
  } finally {
    await post(page, '/api/test/clock', { holdMs: 0 });
  }
});

test('resumes from status versions and acknowledges a local hide without reading listings', async ({ page }) => {
  await signIn(page);
  await page.waitForLoadState('networkidle');
  const target = 'Northwind';
  const base = await (await page.request.get('/api/status')).json();
  let version = base.hiddenVersion;
  let polls = 0;
  let reads = 0;
  await page.route('**/api/status*', (route) => {
    polls++;
    return route.fulfill({ json: { ...base, hiddenVersion: version } });
  });
  // The store never saw the mocked hide, so listings report the mocked version too.
  await page.route('**/api/listings', async (route) => {
    reads++;
    const real = await (await route.fetch()).json();
    return route.fulfill({ json: { ...real, hiddenVersion: version } });
  });
  await page.route('**/api/hide', (route) => route.fulfill({ json: { actionId: 'local-action', hiddenVersion: ++version, created: true } }));
  await card(page, target).getByRole('button', { name: /^Hide/ }).click();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  await page.clock.install();
  const resume = async () => {
    await page.clock.fastForward(6_000);
    const before = polls;
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
    });
    await expect.poll(() => polls).toBe(before + 1);
    await page.waitForLoadState('networkidle');
  };
  for (let i = 0; i < 5; i++) await resume();
  expect(reads).toBe(0);
  // A different device restores the card. Its version wakes a listings read on return.
  version++;
  await resume();
  await expect(card(page, target)).toHaveCount(1);
  expect(reads).toBe(1);
});

for (const action of ['Hide', 'Undo'] as const) {
  test(`ignores delayed ${action} after a newer peer placement`, async ({ page }) => {
    await signIn(page);
    await page.waitForLoadState('networkidle');
    const snapshot: ListingsResponse = await (await page.request.get('/api/listings')).json();
    const target = snapshot.main.find((i) => i.company === 'Northwind')!;
    const other = snapshot.main.find((i) => i.company === 'Google')!;
    const hide = card(page, target.company).getByRole('button', { name: /^Hide/ });
    const undo = page.getByRole('button', { name: 'Undo' });
    if (action === 'Undo') {
      await hide.click();
      await expect(undo).toBeVisible();
    }
    const held = gate();
    const written = gate();
    await page.route(action === 'Hide' ? '**/api/hide' : '**/api/unhide', async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      written.release();
      await held.held;
      await route.fulfill({ response });
    });
    await (action === 'Hide' ? hide : undo).click();
    await written.held;
    try {
      await post(page, action === 'Hide' ? '/api/unhide' : '/api/hide', { oid: target.oid });
      await post(page, '/api/hide', { oid: other.oid });
      await peerStatus(page, await (await page.request.get('/api/status')).json());
      await expect(card(page, other.company)).toHaveCount(0);
      held.release();
      await page.waitForLoadState('networkidle');
      await expect(card(page, target.company)).toHaveCount(action === 'Hide' ? 1 : 0);
    } finally {
      held.release();
      await post(page, '/api/unhide', { oid: other.oid });
      await post(page, '/api/unhide', { oid: target.oid });
    }
  });
}

test('Undo restores the surviving opening after a merge and a refused read', async ({ page }) => {
  await signIn(page);
  await page.waitForLoadState('networkidle');
  const base: ListingsResponse = await (await page.request.get('/api/listings')).json();
  const survivor = base.main.find((i) => i.company === 'Google')!;
  const merged = { ...base, hiddenVersion: base.hiddenVersion + 2,
    main: base.main.filter((i) => !['Google', 'Northwind'].includes(i.company)), hidden: [survivor] };
  await page.route('**/api/hide', (route) => route.fulfill({ json: { actionId: 'moving-action', created: true, hiddenVersion: base.hiddenVersion + 1 } }));
  await card(page, 'Northwind').getByRole('button', { name: /^Hide/ }).click();
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  await page.route('**/api/listings', (route) => route.fulfill({ json: merged }), { times: 1 });
  await peerStatus(page, { ...await (await page.request.get('/api/status')).json(), hiddenVersion: merged.hiddenVersion });
  await expect(card(page, survivor.company)).toHaveCount(0);
  await page.route('**/api/unhide', (route) => route.fulfill({ json: { removed: 1, hiddenVersion: merged.hiddenVersion + 2, oid: survivor.oid, hidden: false } }));
  await page.route('**/api/listings', (route) => route.fulfill({ status: 429, json: { error: 'read-limit' } }));
  await undo.click();
  await expect(page.locator('.toast')).toContainText('Read limit reached');
  await expect(card(page, survivor.company)).toBeVisible();
});

test('preserves server ranking after local placements on all three lists', async ({ page }) => {
  await signIn(page);
  await page.waitForLoadState('networkidle');
  const base: ListingsResponse = await (await page.request.get('/api/listings')).json();
  const out = base.outOfState[0]!;
  const low = { ...out, company: 'Second outside', oid: '00000000-0000-4000-8000-000000000002', firstSeenAt: out.firstSeenAt - 1 };
  await page.route('**/api/listings', (route) => route.fulfill({ json: { ...base, outOfState: [out, low] } }));
  await page.reload();
  const names = page.locator('article.card .company');
  const initial = base.main.map((i) => i.company);
  await expect(names).toHaveText(initial);
  let version = base.hiddenVersion;
  let oid = '';
  await page.route('**/api/hide', (route) => {
    oid = route.request().postDataJSON().oid;
    return route.fulfill({ json: { created: true, actionId: 'action', hiddenVersion: ++version } });
  });
  await page.route('**/api/unhide', (route) => route.fulfill({ json: { removed: 1, hiddenVersion: ++version, oid, hidden: false } }));
  const hide = async (name: string) => {
    await card(page, name).getByRole('button', { name: /^Hide/ }).click();
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    await page.waitForLoadState('networkidle');
  };
  await hide(initial.at(-1)!);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(names).toHaveText(initial);
  await hide(initial[0]!);
  await hide(initial.at(-1)!);
  await page.getByRole('link', { name: 'Hidden', exact: true }).click();
  await expect(names).toHaveText([initial[0]!, initial.at(-1)!]);
  await page.getByRole('link', { name: 'Out of State', exact: true }).click();
  await hide(low.company);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(names).toHaveText([out.company, low.company]);
});

test('marks a repost with its first posting date and keeps it out of New', async ({ page }) => {
  await signIn(page);
  await page.waitForLoadState('networkidle');
  const base: ListingsResponse = await (await page.request.get('/api/listings')).json();
  const fresh = base.main.find((i) => i.fresh)!;
  expect(fresh).toBeDefined();
  const first = Date.UTC(2026, 10, 2, 20);
  const relisted = { ...fresh, oid: '00000000-0000-4000-8000-000000000031', company: 'Relisted Co', fresh: false, postedAt: fresh.firstSeenAt, repostOf: first };
  await page.route('**/api/listings', (route) => route.fulfill({ json: { ...base, main: [...base.main, relisted] } }));
  await page.reload();
  const c = card(page, 'Relisted Co');
  await expect(c.locator('.chip-repost')).toHaveText('Reposted');
  await expect(c.locator('.chip-new')).toHaveCount(0);
  await expect(c.locator('.meta')).toContainText(`Reposted ${dateOnly(relisted.postedAt)}`);
  await expect(c.locator('.meta')).toContainText(`First posted ${dateOnly(first)}`);
  const twin = page.locator(`article.card[data-oid="${fresh.oid}"]`);
  await expect(twin.locator('.chip-new')).toHaveCount(1);
  await expect(twin.locator('.chip-repost')).toHaveCount(0);
  await page.getByLabel('New', { exact: true }).check();
  await expect(c).toHaveCount(0);
  await expect(twin).toBeVisible();
});

test('waits for the reset after a refused status read', async ({ page }) => {
  await signIn(page);
  await page.waitForLoadState('networkidle');
  const base = await (await page.request.get('/api/status')).json();
  await page.clock.install();
  let polls = 0;
  let refused = true;
  const resetAt = base.now + 30 * 60_000;
  await page.route('**/api/status*', (route) => {
    polls++;
    return refused ? route.fulfill({ status: 429, json: { error: 'read-limit', resetAt } }) : route.fulfill({ json: base });
  });
  const wake = () => page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  await page.clock.fastForward(6_000);
  await wake();
  await expect.poll(() => polls).toBe(1);
  // Returns to the tab and idle intervals inside the hold send nothing.
  for (let i = 0; i < 5; i++) {
    await page.clock.fastForward(5 * 60_000);
    await wake();
  }
  await page.waitForLoadState('networkidle');
  expect(polls).toBe(1);
  refused = false;
  await page.clock.fastForward(6 * 60_000);
  await wake();
  await expect.poll(() => polls).toBe(2);
});

test('rolls back refused Hide, Undo and Unhide and reports the specific failure', async ({ page }) => {
  await signIn(page);
  await page.waitForLoadState('networkidle');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const base = await (await page.request.get('/api/status')).json();
  const target = 'Northwind';
  const hideButton = () => card(page, target).getByRole('button', { name: /^Hide/ });
  const reset = { error: 'read-limit', resetAt: pacificDay(base.now).end };
  const toast = page.locator('.toast');
  let readError = false;
  let reads = 0;
  await page.route('**/api/listings', (route) => {
    reads++;
    return readError ? route.fulfill({ status: 429, json: reset }) : route.continue();
  });
  for (const [status, body, text] of [[429, reset, /Read limit.*12:00 AM Pacific/],
    [409, { error: 'hide-limit' }, /Hidden is full/], [409, { error: 'stale' }, /opening changed/]] as const) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/hide', async (route) => { await held; await route.fulfill({ status, json: body }); }, { times: 1 });
    await hideButton().click();
    await expect(card(page, target)).toHaveCount(0);
    release();
    await expect(card(page, target)).toHaveCount(1);
    await expect(toast).toContainText(text);
  }
  expect(reads).toBe(1);
  await hideButton().click();
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
  await page.getByRole('link', { name: 'Hidden', exact: true }).click();
  await expect(card(page, target)).toHaveCount(1);
  readError = true;
  for (const undo of [true, false]) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/unhide', async (route) => { await held; await route.fulfill({ status: 429, json: reset }); }, { times: 1 });
    await (undo ? toast.getByRole('button', { name: 'Undo' }) : card(page, target).getByRole('button', { name: 'Unhide' })).click();
    await expect(card(page, target)).toHaveCount(0);
    release();
    await expect(card(page, target)).toHaveCount(1);
    await expect(toast).toContainText(/Read limit.*12:00 AM Pacific/);
  }
  expect(reads).toBe(1);
  // Another device hides a different opening, so the restore cannot advance the local
  // version alone. Its reload is refused, and the confirmed restore still stays on Main.
  const other = (await (await page.request.get('/api/listings')).json()).main.find((i: { company: string }) => i.company !== target);
  await post(page, '/api/hide', { oid: other.oid });
  await card(page, target).getByRole('button', { name: 'Unhide' }).click();
  await expect.poll(() => reads).toBe(2);
  await expect(toast).toContainText(/Read limit.*12:00 AM Pacific/);
  await expect(card(page, target)).toHaveCount(0);
  await page.getByRole('link', { name: 'Main', exact: true }).click();
  await expect(card(page, target)).toHaveCount(1);
  await page.waitForLoadState('networkidle');
  expect(errors).toEqual([]);
  readError = false;
  await post(page, '/api/unhide', { oid: other.oid });
});

test('fetches intervening changes when Hide reports an existing action', async ({ page }) => {
  await signIn(page);
  await page.waitForLoadState('networkidle');
  const { hiddenVersion } = await (await page.request.get('/api/status')).json();
  let reads = 0;
  await page.route('**/api/listings', (route) => {
    reads++;
    return route.continue();
  });
  // A peer's hide of the same card, then of another, makes this reply one version ahead.
  await page.route('**/api/hide', (route) => route.fulfill({ json: { actionId: 'peer-action', hiddenVersion: hiddenVersion + 1, created: false } }), { times: 1 });
  await card(page, 'Northwind').getByRole('button', { name: /^Hide/ }).click();
  await expect.poll(() => reads).toBe(1);
});

test('holds a refused listings read on an empty tab and loads after its reset', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  await page.waitForLoadState('networkidle');
  await page.clock.install();
  let reads = 0;
  let refused = true;
  const retry = gate();
  await page.route('**/api/listings', async (route) => {
    reads++;
    if (!refused) { await retry.held; return route.continue(); }
    const { now } = await (await route.fetch()).json();
    return route.fulfill({ status: 429, json: { error: 'read-limit', resetAt: now + 16 * 60_000, now } });
  });
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: /Read limit reached\. Listings load again/ })).toBeVisible();
  // Status polls and returns to the tab inside the hold send no further listings read.
  // The server clock moves with the page clock, so status replies keep the same time.
  for (let i = 0; i < 3; i++) {
    await advance(page, 4 * 60_000);
    await page.clock.fastForward(4 * 60_000);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  }
  await page.waitForLoadState('networkidle');
  expect(reads).toBe(1);
  refused = false;
  await advance(page, 6 * 60_000);
  await page.clock.fastForward(6 * 60_000);
  await expect.poll(() => reads).toBeGreaterThanOrEqual(2);
  const peer = await (await page.request.get('/api/status')).json();
  await peerStatus(page, { ...peer, request: { id: 'peer', state: 'done', newCount: 321, requestedAt: peer.now } });
  await expect(page.locator('.status')).toContainText('321 new');
  retry.release();
  await expect(page.locator('article.card').first()).toBeVisible();
  expect(reads).toBe(2);
  expect(errors).toEqual([]);
});

test('enters the app when the first read after sign-in is refused', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install();
  await page.goto('/');
  await expect(page.getByLabel('Passphrase')).toBeVisible();
  const first = gate();
  let reads = 0;
  let refused = true;
  await page.route('**/api/listings', async (route) => {
    reads++;
    if (!refused) return route.continue();
    await first.held;
    const { now } = await (await route.fetch()).json();
    return route.fulfill({ status: 429, json: { error: 'read-limit', resetAt: now + 60_000, now } });
  });
  await page.getByLabel('Passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.status')).toContainText('Listings updated');
  first.release();
  await expect(page.getByLabel('Passphrase')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /Read limit reached/ })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(reads).toBe(1);
  refused = false;
  await advance(page, 61_000);
  await page.clock.fastForward(61_000);
  await expect(page.locator('article.card').first()).toBeVisible();
  expect(reads).toBe(2);
  expect(errors).toEqual([]);
});

test('defaults to light and remembers dark on this device', async ({ page }) => {
  await signIn(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.goto('/settings');
  await page.getByLabel(/dark/i).check();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.goto('/settings');
  await page.getByLabel(/dark/i).uncheck();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(['radar-theme']);
});

test('fits the viewport without horizontal scrolling', async ({ page }) => {
  await signIn(page);
  for (const path of ['/', '/out-of-state', '/hidden', '/settings']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test('shows the status bar and the shared refresh cooldown', async ({ page }) => {
  await signIn(page);
  await expect(page.locator('.status')).toContainText('Listings updated');
  await expect(page.locator('.status')).toContainText('Next scan between');
});

test('signing out returns to sign-in and drops listing data', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByLabel('Passphrase')).toBeVisible();
  await expect(page.locator('article.card')).toHaveCount(0);
  const res = await page.request.get('/api/listings');
  expect(res.status()).toBe(401);
});

test('syncs a hide to an independent session and shares the refresh cooldown', async ({ browser }, info) => {
  test.setTimeout(90_000);
  const target = info.project.name === 'phone' ? 'Litware' : 'Tailspin';
  const a = await browser.newContext({ ...info.project.use, baseURL: BASE, ignoreHTTPSErrors: true });
  const b = await browser.newContext({ ...info.project.use, baseURL: BASE, ignoreHTTPSErrors: true });
  try {
    const pa = await a.newPage();
    const pb = await b.newPage();
    await signIn(pa);
    await signIn(pb);
    await expect(card(pb, target)).toHaveCount(1);
    await card(pa, target).getByRole('button', { name: /^Hide/ }).click();
    await expect(card(pa, target)).toHaveCount(0);
    // The other session's next status poll sees the new hide version and refetches. A tab
    // reuses a status it saw within the last five seconds, so wait that out first.
    await pb.waitForTimeout(5_500);
    await pb.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(card(pb, target)).toHaveCount(0);
    await pb.goto('/hidden');
    await card(pb, target).getByRole('button', { name: 'Unhide' }).click();
    await expect(card(pb, target)).toHaveCount(0);
    await pa.waitForTimeout(5_500);
    await pa.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(card(pa, target)).toHaveCount(1);

    // A refresh from one session completes, and the other sees the shared cooldown.
    // Past the cooldown on the server clock; the reload picks up the new server time.
    await advance(pa, 6 * 60_000);
    await pa.reload();
    await pa.getByRole('button', { name: 'Refresh', exact: true }).click();
    // Busy polling runs every 20 seconds while a refresh is active.
    await expect(pa.locator('.status')).toContainText(/Refresh done/, { timeout: 30_000 });
    await pb.goto('/');
    await expect(pb.locator('.status')).toContainText(/Refresh in \d/);
  } finally {
    await a.close();
    await b.close();
  }
});

for (const by of ['sign-out', '401'] as const) {
  test(`ignores delayed private replies after ${by}`, async ({ page }) => {
    await signIn(page);
    await page.goto('/settings');
    await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();
    await expect(page.locator('.status')).toContainText('Listings updated');
    await page.clock.install();
    await page.clock.fastForward(6_000);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let listingsHeld = false;
    let statusHeld = false;
    let closed = false;
    let readsAfterClose = 0;
    const unavailable = { status: 503, json: { error: 'unavailable' } };
    await page.route('**/api/**', (route) => {
      if (!closed) return route.fallback();
      readsAfterClose++;
      return route.fulfill(unavailable);
    });
    await page.route('**/api/listings', async (route) => {
      if (closed || listingsHeld) {
        if (closed) readsAfterClose++;
        return route.fulfill({ status: 503, json: { error: 'unavailable' } });
      }
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      listingsHeld = true;
      await gate;
      await route.fulfill({ response });
    });
    await page.route('**/api/status*', async (route) => {
      if (closed || statusHeld) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const body = await response.json();
      statusHeld = true;
      await gate;
      // A stale poll would invalidate the loaded version and start another private read.
      await route.fulfill({ json: { ...body, version: body.version + 10 } });
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => listingsHeld && statusHeld).toBe(true);
    if (by === '401') {
      await page.route('**/api/settings', (route) => {
        if (closed) return route.fallback();
        return route.fulfill({ status: 401, json: { error: 'unauthorized' } });
      });
      await page.getByRole('button', { name: 'Save' }).click();
    } else {
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    }
    await expect(page.getByLabel('Passphrase')).toBeVisible();
    closed = true;
    const delivered = Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/listings') && response.ok()),
      page.waitForResponse((response) => response.url().includes('/api/status') && response.ok()),
    ]);
    release();
    await delivered;
    await page.waitForLoadState('networkidle');
    await expect(page.getByLabel('Passphrase')).toBeVisible();
    await expect(page.locator('article.card')).toHaveCount(0);
    expect(readsAfterClose).toBe(0);
  });
}

test('serializes Refresh and ordinary status polls across tabs and ignores the old selection', async ({ page, context }) => {
  await signIn(page);
  const peer = await context.newPage();
  await peer.goto('/');
  await expect(peer.locator('article.card').first()).toBeVisible();
  await page.bringToFront();
  expect(await page.evaluate(() => Boolean(navigator.locks))).toBe(true);

  const baseline = await (await page.request.get('/api/status')).json();
  const currentId = '7e7d3ec4-1f17-4eab-b0f3-0b857a9963d2';
  const done = (id: string, newCount: number) => ({ id, state: 'done', requestedAt: baseline.now, newCount });
  await context.route('**/api/refresh', (route) => route.fulfill({ status: 202, json: { requestId: currentId } }));
  let releaseOld!: () => void;
  let releaseCurrent!: () => void;
  const old = new Promise<void>((resolve) => { releaseOld = resolve; });
  const current = new Promise<void>((resolve) => { releaseCurrent = resolve; });
  let ordinary = 0;
  let tracked = 0;
  await context.route('**/api/status*', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('request');
    if (id === currentId) {
      tracked++;
      await current;
      const request = tracked === 1 ? { ...done(id, 0), state: 'running' } : done(id, 43);
      return route.fulfill({ json: { ...baseline, version: baseline.version + 1, request, cooldownEndsAt: undefined } });
    }
    ordinary++;
    await old;
    return route.fulfill({ json: { ...baseline, request: done('older', 998), cooldownEndsAt: undefined } });
  });
  await page.clock.install();
  await peer.clock.install();
  await page.clock.fastForward(6_000);
  await peer.clock.fastForward(6_000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => ordinary).toBe(1);
  await peer.evaluate(() => window.dispatchEvent(new Event('focus')));
  // Remove any fixture cooldown from the button before exercising the refresh POST.
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  const cooldown = Number(baseline.cooldownEndsAt ?? 0) - baseline.now;
  if (cooldown > 0) await page.clock.fastForward(cooldown + 1_000);
  const accepted = page.waitForResponse((response) => response.url().endsWith('/api/refresh') && response.status() === 202);
  await refresh.click();
  await accepted;
  await page.clock.runFor(750);
  expect({ ordinary, tracked }).toEqual({ ordinary: 1, tracked: 0 });

  releaseOld();
  await expect.poll(async () => {
    await page.clock.runFor(500);
    return tracked;
  }).toBe(1);
  await expect(page.locator('.status')).not.toContainText('998 new');
  await page.route('**/api/listings', (route) => route.fulfill({ status: 429, json: { error: 'read-limit' } }));
  const refused = page.waitForResponse((response) => response.url().endsWith('/api/listings') && response.status() === 429);
  releaseCurrent();
  await refused;
  await expect(page.locator('.status')).toContainText('Scanning');
  await page.clock.runFor(20_100);
  await expect(page.locator('.status')).toContainText('Refresh done: 43 new');
  expect(tracked).toBe(2);
  const before = ordinary;
  await page.clock.fastForward(6_000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => ordinary + tracked).toBe(before + 3);
  expect(tracked).toBe(2);
});

test('keeps every automatic request on the site origin', async ({ page }) => {
  const off: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(BASE) && !r.url().startsWith('data:')) off.push(r.url());
  });
  await signIn(page);
  for (const path of ['/', '/out-of-state', '/hidden', '/settings', '/']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }
  await page.waitForTimeout(5_500);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForLoadState('networkidle');
  expect(off).toEqual([]);
});

test('expires a loaded opening at 72 hours without any further status or listings reply', async ({ page }, info) => {
  await signIn(page);
  const company = `Timer ${info.project.name}`;
  const { now } = await advance(page, 6 * 60_000);
  const posted = Math.floor((now - 72 * 3_600_000 + 2 * 60_000) / 1000);
  await post(page, '/api/test/feed', { source: 'simplify', append: [
    simplifyRow(info.project.name === 'phone' ? 911 : 912, { company_name: company, date_posted: posted }),
  ] });
  const refresh = await page.request.post('/api/refresh', { data: {}, headers: { origin: BASE } });
  expect(refresh.status()).toBe(202);
  const { requestId } = await refresh.json();
  await expect.poll(async () => {
    const status = await page.request.get(`/api/status?request=${requestId}`);
    return (await status.json()).request?.state;
  }).toBe('done');
  let initial = false;
  await page.route('**/api/status*', (route) => route.fulfill({ status: 503, json: { error: 'unavailable' } }));
  await page.route('**/api/listings', async (route) => {
    if (initial) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    initial = true;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const body = await response.json();
    const opening = body.main.find((item: { company: string }) => item.company === company);
    expect(opening).toBeDefined();
    await route.fulfill({ json: { ...body, now: opening.expiresAt - 3_000 } });
  });
  await page.clock.install();
  await page.reload();
  await expect(card(page, company)).toHaveCount(1);
  const before = await page.locator('article.card').count();
  await page.clock.runFor(4_000);
  await expect(card(page, company)).toHaveCount(0);
  await expect(page.locator('article.card')).toHaveCount(before - 1);
  await advance(page, 3 * 60_000);
  const server = await page.request.get('/api/listings');
  expect(server.status()).toBe(200);
  expect(await server.text()).not.toContain(company);
  await post(page, '/api/test/feed', { source: 'simplify', reset: true });
});

test('keeps an old watchlist opening as Still open, and Recent only hides it', async ({ page }, info) => {
  await signIn(page);
  const company = `Heldco ${info.project.name}`;
  const { now } = await advance(page, 6 * 60_000);
  const before = await (await page.request.get('/api/settings')).json();
  const put = await page.request.put('/api/settings', { headers: { origin: BASE }, data: { ...before, watchlist: [...before.watchlist, company] } });
  expect(put.ok()).toBe(true);
  await post(page, '/api/test/feed', { source: 'simplify', append: [
    simplifyRow(info.project.name === 'phone' ? 921 : 922, { company_name: company, locations: ['Boulder, CO'], date_posted: Math.floor((now - 40 * 86_400_000) / 1000) }),
  ] });
  const refresh = await page.request.post('/api/refresh', { data: {}, headers: { origin: BASE } });
  expect(refresh.status()).toBe(202);
  const { requestId } = await refresh.json();
  await expect.poll(async () => (await (await page.request.get(`/api/status?request=${requestId}`)).json()).request?.state).toBe('done');
  await page.reload();
  await expect(card(page, company)).toHaveCount(1);
  await expect(card(page, company)).toContainText('Still open');
  await expect(card(page, company)).toContainText('Watchlist');
  await page.getByLabel('Recent only').check();
  await expect(card(page, company)).toHaveCount(0);
  expect(page.url()).toContain('recent=1');
  await page.getByLabel('Recent only').uncheck();
  await expect(card(page, company)).toHaveCount(1);

  const after = await (await page.request.get('/api/settings')).json();
  const restore = await page.request.put('/api/settings', { headers: { origin: BASE }, data: { ...after, watchlist: after.watchlist.filter((n: string) => n !== company) } });
  expect(restore.ok()).toBe(true);
  await page.reload();
  await expect(card(page, company)).toHaveCount(0);
  await post(page, '/api/test/feed', { source: 'simplify', reset: true });
});

test('turns a loaded watchlist opening into Still open at its boundary without any further reply', async ({ page }, info) => {
  await signIn(page);
  const company = `Edgeco ${info.project.name}`;
  const { now } = await advance(page, 6 * 60_000);
  const before = await (await page.request.get('/api/settings')).json();
  const put = await page.request.put('/api/settings', { headers: { origin: BASE }, data: { ...before, watchlist: [...before.watchlist, company] } });
  expect(put.ok()).toBe(true);
  const posted = Math.floor((now - 72 * 3_600_000 + 2 * 60_000) / 1000);
  await post(page, '/api/test/feed', { source: 'simplify', append: [
    simplifyRow(info.project.name === 'phone' ? 931 : 932, { company_name: company, locations: ['Boulder, CO'], date_posted: posted }),
  ] });
  const refresh = await page.request.post('/api/refresh', { data: {}, headers: { origin: BASE } });
  expect(refresh.status()).toBe(202);
  const { requestId } = await refresh.json();
  await expect.poll(async () => (await (await page.request.get(`/api/status?request=${requestId}`)).json()).request?.state).toBe('done');
  let initial = false;
  await page.route('**/api/status*', (route) => route.fulfill({ status: 503, json: { error: 'unavailable' } }));
  await page.route('**/api/listings', async (route) => {
    if (initial) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    initial = true;
    const response = await route.fetch();
    const body = await response.json();
    const opening = body.main.find((item: { company: string }) => item.company === company);
    expect(opening).toMatchObject({ keep: true });
    await route.fulfill({ json: { ...body, now: opening.expiresAt - 3_000 } });
  });
  await page.clock.install();
  await page.reload();
  await expect(card(page, company)).toHaveCount(1);
  await expect(card(page, company)).not.toContainText('Still open');
  await page.clock.runFor(4_000);
  await expect(card(page, company)).toContainText('Still open');
  // The help text describes the radar's window, not a posting date the source may lack.
  await expect(card(page, company).locator('.chip-held')).toHaveAttribute('title', /^Past the radar's 72-hour window\./);
  await expect(page.locator('label.check', { hasText: 'Recent only' })).toHaveAttribute('title', /72-hour window/);
  await page.getByLabel('Recent only').check();
  await expect(card(page, company)).toHaveCount(0);
  await page.getByLabel('Recent only').uncheck();
  await expect(card(page, company)).toHaveCount(1);
  await page.unroute('**/api/status*');
  await page.unroute('**/api/listings');

  // The server agrees past the boundary, before any scan.
  await advance(page, 3 * 60_000);
  const server = (await (await page.request.get('/api/listings')).json()) as { main: { company: string; keep?: boolean; expiresAt: number; now?: number }[] };
  expect(server.main.find((i) => i.company === company)).toMatchObject({ keep: true });

  const after = await (await page.request.get('/api/settings')).json();
  const restore = await page.request.put('/api/settings', { headers: { origin: BASE }, data: { ...after, watchlist: after.watchlist.filter((n: string) => n !== company) } });
  expect(restore.ok()).toBe(true);
  await post(page, '/api/test/feed', { source: 'simplify', reset: true });
});
