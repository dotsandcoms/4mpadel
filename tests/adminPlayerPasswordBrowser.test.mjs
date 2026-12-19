import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('Players → Manage resets an existing login once, validates input and clears the password', async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, outdir: 'dist', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.svg': 'dataurl', '.jpg': 'empty', '.webp': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'isolated-players', setup(builder) {
      builder.onLoad({ filter: /\/supabaseClient\.[jt]s$/ }, () => ({ contents: 'export const supabase = window.client;' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import PlayersWorkspace from './src/pages/admin-preview/PlayersWorkspace.jsx';
      import './src/pages/AdminPreview.css';
      import './src/pages/admin-preview/AdminMobile.css';
      const root = createRoot(document.getElementById('app'));
      window.render = role => root.render(<MemoryRouter initialEntries={['/admin/players?view=directory&player=42']}>
        <PlayersWorkspace session={{ user: window.actor }} permissions={{ role, allowed_tabs: ['players'] }} scopeId="all" />
      </MemoryRouter>);
      window.render('super_admin');
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({ width: 1200, height: 800 });
  await page.setContent('<!doctype html><style>body,h3,p{margin:0}</style><div id="app" class="ap-root"></div>');
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.evaluate(() => {
    window.actor = { id: 'admin', email: 'admin@example.test' };
    const player = { id: 42, name: 'Sample Player', email: 'sample@example.test', account_type: 'player', points: 180 };
    window.calls = [];
    window.latestAwardCalls = [];
    window.client = {
      auth: { getUser: async () => ({ data: { user: window.actor } }) },
      rpc: async (name, args) => {
        if (name !== 'admin_latest_player_sapa_awards') return { data: ['account_is_active', 'is_super_admin'].includes(name) };
        window.latestAwardCalls.push(args.p_player_ids);
        return { data: [{ playerId: '42', eventId: '81', eventName: 'Quick Event Bronze', points: 45 }] };
      },
      from(table) {
        let data = table === 'players' ? [player, { id: 43, name: 'New Player', email: 'new@example.test' }] : [];
        return {
          select() { return this; }, order() { return this; }, abortSignal() { return this; }, in() { return this; },
          eq(field, value) { data = data.filter(row => row[field] === value); return this; },
          range(first, last) { data = data.slice(first, last + 1); return this; },
          single() { return { data: data[0] }; },
          then(resolve) { resolve({ data }); },
        };
      },
      functions: { async invoke(name, { body }) {
        const { newPassword, ...target } = body;
        window.calls.push({ name, target, correct: newPassword === 'Sample4#' });
        return new Promise(resolve => { window.finish = data => resolve({ data }); });
      } },
    };
  });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  await page.waitForSelector('.pp-latest-award');
  assert.equal(await page.$eval('.pp-points:has(.pp-latest-award)', el => el.dataset.columnLabel), 'Published points');
  assert.match(await page.$eval('.pp-points:has(.pp-latest-award)', el => el.innerText), /180\s+Latest SAPA award\s+Quick Event Bronze · \+45 pts/);
  assert.equal(await page.$$('.pp-latest-award').then(rows => rows.length), 1);
  assert.deepEqual(await page.$$eval('.pp-player-drawer dl > div', facts => Object.fromEntries(facts
    .filter(div => ['Published points', 'Latest SAPA award'].includes(div.firstChild.textContent))
    .map(div => [div.firstChild.textContent, div.lastChild.textContent]))),
  { 'Published points': '180', 'Latest SAPA award': 'Quick Event Bronze · +45 pts' });
  assert.deepEqual(await page.evaluate(() => window.latestAwardCalls), [['42', '43']]);
  const reset = '[data-tour-action="Reset password"]';
  const field = '.pp-password-form input[name="new-password"]';
  const submit = '.pp-password-form button[type="submit"]';
  const review = '.pp-password-form input[type="checkbox"]';
  await page.locator('.pp-player-drawer [data-tour-tab="Manage"]').click();
  await page.locator(reset).click();
  await page.waitForSelector(field);
  assert.match(await page.$eval('.pp-password-form', el => el.innerText), /Sample Player[\s\S]*sample@example.test/);
  assert.equal(await page.$eval(field, el => el.type), 'password');
  await page.type(field, 'Sample4');
  await page.click('[aria-label="Show password"]');
  assert.equal(await page.$eval(field, el => el.type), 'text');
  await page.click(review);
  await page.click(submit);
  await page.waitForSelector(field + '[aria-invalid="true"]:focus');
  assert.match(await page.$eval('.pp-password-form .pp-danger', el => el.innerText), /symbol/);
  assert.equal(await page.evaluate(() => window.calls.length), 0);
  await page.keyboard.press('Escape');
  await page.waitForSelector(reset + ':focus');
  await page.setViewport({ width: 320, height: 600 });
  await page.keyboard.press('Enter');
  await page.waitForSelector(field);
  assert.deepEqual(await page.$eval(field, el => [el.type, el.value]), ['password', '']);
  assert.equal(await page.$eval('.pp-password-form', el => el.scrollWidth <= el.clientWidth), true);
  assert.ok(await page.$eval(field, el => parseInt(getComputedStyle(el).paddingRight) >= 44));
  await page.type(field, 'Sample4#');
  await page.click(submit);
  assert.equal(await page.evaluate(() => window.calls.length), 0);
  await page.click(review);
  await page.focus(field);
  await page.keyboard.press('Enter');
  await page.waitForSelector(submit + ':disabled');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  assert.equal(await page.$(field), null);
  assert.deepEqual(await page.evaluate(() => window.calls), [{
    name: 'admin-set-password', target: { playerId: 42, email: 'sample@example.test', createIfMissing: false }, correct: true,
  }]);
  await page.evaluate(() => window.finish({ code: 'PASSWORD_REJECTED', error: 'Rejected' }));
  await page.waitForSelector(field + ':focus');
  assert.deepEqual(await page.$eval(field, el => [el.type, el.value]), ['password', '']);
  await page.type(field, 'Alternate#9');
  await page.click(review);
  await page.click(submit);
  await page.waitForFunction(() => window.calls.length === 2);
  await page.evaluate(() => window.finish({ userId: 'login', playerId: 42, created: false }));
  await page.waitForFunction(() => document.querySelector('.pp-password-form [role="status"]')?.textContent.includes('Password updated'));
  assert.equal(await page.$(submit), null);
  await page.click('.pp-password-form .ap-secondary');
  await page.evaluate(() => window.render('custom'));
  await page.waitForSelector(reset, { hidden: true });
  assert.ok(await page.$('[data-tour-action="Edit profile"]'));
  assert.deepEqual(errors, []);
});
