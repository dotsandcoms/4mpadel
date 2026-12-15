import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { preview } from 'vite';
import puppeteer from 'puppeteer';

test('the live website separates the two Admin entries and preserves bookmarked legacy tabs', () => {
  const { rewrites, redirects } = JSON.parse(readFileSync('vercel.json'));
  assert.ok(rewrites.some(r => r.source === '/admin/:path*' && r.destination === '/admin.html'));
  assert.ok(rewrites.some(r => r.source.includes('|admin-legacy|') && r.destination === '/index.html'));
  assert.ok(redirects.some(r => r.source === '/admin' && r.has?.some(h => h.type === 'query' && h.key === 'tab')
    && r.destination === '/admin-legacy' && !r.permanent));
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
  for (const [path, width] of [['/admin', 1440], ['/admin/tournaments?event=42', 390], ['/admin/event?event=42&tab=draws', 820]]) {
    await page.setViewport({ width, height: 850 });
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.admin-login input[type=password]', { visible: true, timeout: 8000 });
    assert.equal(page.url(), origin + path);
    assert.equal(await page.$eval('.hosted-review-notice a', el => el.pathname), '/admin-legacy');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  for (const path of ['/admin-legacy', '/admin?tab=event-mgmt&event=42']) {
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('input[type=password]', { visible: true, timeout: 8000 });
    assert.equal(page.url(), origin + path.replace('/admin?', '/admin-legacy?'));
    assert.equal(await page.$eval('a[href="/admin"]', el => el.textContent), 'Open new Admin');
  }
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('a[href="/admin"]')]);
  await page.waitForSelector('.admin-login', { visible: true, timeout: 8000 });
  assert.deepEqual(errors, []);
});
