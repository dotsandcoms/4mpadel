import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { preview } from 'vite';
import puppeteer from 'puppeteer';
import { adminTabDestination, legacyAdminTab } from '../src/utils/adminRoutes.js';
import { isAdminPath, requiresAuth } from '../src/utils/routeAccess.js';

test('only the explicit legacy URL opens the legacy portal', () => {
  const { headers, rewrites, redirects } = JSON.parse(readFileSync('vercel.json'));
  assert.ok(rewrites.some(r => r.source === '/admin/:path*' && r.destination === '/admin.html'));
  assert.ok(rewrites.some(r => r.source.includes('|legacy-admin|') && r.destination === '/index.html'));
  assert.ok(redirects.some(r => r.source === '/admin-legacy' && r.destination === '/admin' && !r.permanent));
  assert.ok(!redirects.some(r => r.source === '/admin' || r.destination === '/legacy-admin'));
  const legacyHeaders = headers.find(r => r.source === '/legacy-admin').headers;
  assert.ok(legacyHeaders.some(h => h.key === 'Cache-Control' && h.value.includes('no-store')));
  assert.ok(legacyHeaders.some(h => h.key === 'X-Robots-Tag' && h.value.includes('noindex')));
  for (const path of ['/admin', '/admin/events', '/legacy-admin', '/legacy-admin/', '/reports']) {
    assert.ok(isAdminPath(path));
    assert.equal(requiresAuth(path), false);
  }
  assert.equal(isAdminPath('/admin-other'), false);
  assert.equal(legacyAdminTab('licenses', { player: 12 }), '/legacy-admin?tab=licenses&player=12');
});

test('old tab links select new workspaces without rewriting event tabs or accepting arbitrary destinations', () => {
  for (const [query, expected] of [
    ['event-mgmt', '/admin/events'],
    ['tournament-mgmt&event=42', '/admin/event?event=42'],
    ['event-mgmt&section=help&ticket=abc', '/admin/help?ticket=abc'],
    ['event-mgmt&section=messages&event=42', '/admin/messaging?event=42'],
    ['organisations&reviewEvent=42', '/admin/calendar?reviewEvent=42'],
    ['licenses&player=17', '/admin/licenses?license_player=17'],
    ['security', '/admin/security'],
    ['admin-mgmt', '/admin/team-access'],
    ['//example.invalid', '/admin'],
  ]) {
    const target = adminTabDestination(new URL('https://example.test/admin?tab=' + query));
    assert.equal(target.pathname + (target.search ? '?' + target.search : ''), expected);
  }
  for (const path of ['/admin', '/admin/event?tab=draws', '/legacy-admin?tab=clubs']) {
    assert.equal(adminTabDestination(new URL('https://example.test' + path)), null);
  }
});

test('built Admin sign-in, deep links and legacy return path work without an account', { timeout: 60000 }, async t => {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false }, logLevel: 'error' });
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', request => {
    const local = request.url().startsWith(origin + '/') || request.url().startsWith('data:');
    void (local ? request.continue() : request.abort());
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const [path, width, target = path] of [
    ['/admin', 1440],
    ['/admin/tournaments?event=42', 390],
    ['/admin/event?event=42&tab=draws', 820],
    ['/admin-legacy', 1440, '/admin'],
    ['/admin-legacy?tab=clubs&view=mine&club=23', 390, '/admin/clubs?club=23'],
    ['/admin?tab=event-mgmt&event=42#details', 820, '/admin/event?event=42#details'],
    ['/admin/?tab=organisations&view=host&org=north', 390, '/admin/organisations?org=north'],
  ]) {
    await page.setViewport({ width, height: 850 });
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.admin-login input[type=password]', { visible: true, timeout: 8000 });
    assert.equal(page.url(), origin + target);
    assert.equal(await page.$('.hosted-review-notice, a[href="/legacy-admin"]'), null);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  for (const path of ['/legacy-admin', '/legacy-admin?tab=event-mgmt&event=42']) {
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('input[type=password]', { visible: true, timeout: 8000 });
    assert.equal(page.url(), origin + path);
    assert.equal(await page.$('nav, footer, [role="dialog"]'), null);
    assert.equal(await page.$eval('h2', el => el.textContent), 'Legacy Admin Access');
    assert.equal(await page.$eval('a[href="/admin"]', el => el.textContent), 'Open new Admin');
  }
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('a[href="/admin"]')]);
  await page.waitForSelector('.admin-login', { visible: true, timeout: 8000 });
  assert.deepEqual(errors, []);
});
