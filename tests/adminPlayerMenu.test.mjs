import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { canOpenPlayerPage, canOpenPreviewEventRecord, canOpenReviewPage, previewScopes, reviewPages } from '../src/pages/admin-preview/access.js';

const organisation = { id: 'org', name: 'Sample events', member_role: 'admin', status: 'approved' };
const direct = { role: 'custom', allowed_tabs: ['event-mgmt'], orgs: [organisation],
  module_permissions: { 'event-mgmt': { allowedEvents: [42] } } };
const visible = directory => reviewPages.filter(page => canOpenPlayerPage(directory, page));

test('acting for an event assignee does not inherit the other organisation workspaces', () => {
  assert.deepEqual(visible(direct), ['events']);
  assert.equal(canOpenPlayerPage(direct, 'event'), true);
  assert.equal(canOpenPlayerPage(direct, 'payment'), false);
  assert.equal(canOpenPlayerPage(direct, 'player'), false);
  const [scope] = previewScopes(direct, 'events');
  assert.equal(canOpenPreviewEventRecord(direct, scope, { id: 42, organisation_id: 'org' }), true);
  assert.equal(canOpenPreviewEventRecord(direct, scope, { id: 43, organisation_id: 'org' }), false);
  assert.equal(canOpenPreviewEventRecord(direct, scope, { id: 42, organisation_id: 'other' }), false);
  assert.deepEqual(visible({ ...direct, allowed_tabs: [] }), ['events']);
  assert.deepEqual(visible({ ...direct, allowed_tabs: [], module_permissions: {} }), []);
  assert.deepEqual(visible({ ...direct, module_permissions: { 'event-mgmt': { allowedEvents: ['bad'] } } }), []);
  assert.deepEqual(visible({ ...direct, allowed_tabs: ['calendar', 'organisations'] }), ['events', 'calendar', 'organisations']);
  assert.equal(canOpenReviewPage(direct, 'home'), true, 'direct sign-in is unchanged');
});

test('acting honours the selected role, aliases and existing module boundaries', () => {
  const membership = { role: 'org_owner', orgs: [organisation], allowed_tabs: [] };
  assert.deepEqual(visible(membership), reviewPages.filter(page => page !== 'security' && canOpenReviewPage(membership, page)));
  assert.equal(canOpenPlayerPage({ role: 'super_admin' }, 'security'), false);
  assert.equal(canOpenPlayerPage({ role: 'super_admin' }, 'team-access'), true);
  assert.deepEqual(visible({ role: 'custom', allowed_tabs: ['players', 'email-broadcast'] }), ['players', 'email']);
  assert.equal(canOpenPlayerPage({ role: 'custom', allowed_tabs: ['players'] }, 'player'), true);
  assert.deepEqual(visible({ role: 'custom', allowed_tabs: ['finance'], module_permissions: { finance: { allowedTabs: ['transactions'] } } }), ['payments']);
  assert.deepEqual(visible({ role: 'custom', allowed_tabs: ['finance'], module_permissions: { finance: { allowedTabs: ['summary'] } } }), ['reports']);
  assert.deepEqual(visible({ role: 'custom', allowed_tabs: ['team-access', 'payouts', 'security'] }), []);
  assert.deepEqual(visible({ ...direct, allowed_tabs: {} }), []);
  assert.deepEqual(visible({ ...direct, module_permissions: { 'event-mgmt': { allowedEvents: '42' } } }), []);
  assert.deepEqual(visible(null), []);
});

test('Admin groups collapse independently and respect player permissions and scrolling across workspace changes', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, outdir: 'dist', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.svg': 'dataurl', '.jpg': 'empty', '.webp': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'player-menu-fixture', setup(builder) {
      builder.onLoad({ filter: /\/supabaseClient\.[jt]s$/ }, () => ({ contents: 'export const supabase = window.client, isSupabaseConfigured = () => true;' }));
      builder.onLoad({ filter: /\/useAdminFeedNotifications.admin.js$/ }, () => ({ contents: 'export const useAdminFeedNotifications = () => ({counts:{},items:[]});' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter, Link } from 'react-router-dom';
      import AdminPreview from './src/pages/AdminPreview.jsx';
      createRoot(document.getElementById('app')).render(
        <MemoryRouter initialEntries={['/admin/players?view=dashboard']}>
          <Link id="direct" to="/admin/payouts">Direct link</Link>
          <AdminPreview session={{ user:window.operator }} permissions={{role:'super_admin'}} />
        </MemoryRouter>
      );
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Keep even the empty event list tall enough to exercise real page scrolling.
  await page.setContent(`<!doctype html><style>
    body { overflow-x: hidden }
    .ap-main { min-height: 150vh }
    #direct { margin-left: 300px }
  </style><div id="app"></div>`);
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.evaluate(({ direct, organisation }) => {
    window.operator = { id: 'operator', email: 'operator@example.test' };
    window.player = { id: 7, name: 'Test Organiser', email: 'player@example.test' };
    window.grant = { ...direct, email: window.player.email };
    window.client = {
      auth: { getUser: async () => ({ data: { user: window.operator } }) },
      async rpc(name) {
        if (!['account_is_active', 'is_super_admin'].includes(name)) throw Error('Unexpected RPC ' + name);
        return { data: true };
      },
      from(table) {
        const rows = {
          players: [window.player, { id: 8, name: 'Test Operator', email: window.operator.email }],
          clubs: [], payments: [], event_registrations: [],
          admin_sidebar_permissions: [window.grant],
          organisation_members: [{ role: 'admin', user_email: window.player.email, organisations: organisation }],
          organisations: [], club_members: [], federation_members: [], calendar: [],
        };
        let data = rows[table];
        if (!data) throw Error('Unexpected read ' + table);
        return {
          select() { return this; }, order() { return this; }, abortSignal() { return this; },
          eq(field, value) { data = data.filter(r => r[field] === value); return this; },
          neq(field, value) { data = data.filter(r => r[field] !== value); return this; },
          ilike(field, value) { return this.eq(field, value); },
          in(field, values) { data = data.filter(r => values.includes(r[field])); return this; },
          range(start, end) { data = data.slice(start, end + 1); return this; },
          single() { data = data[0]; return this; }, maybeSingle() { return this.single(); },
          then(resolve, reject) { return Promise.resolve({ data }).then(resolve, reject); },
        };
      },
    };
  }, { direct, organisation });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  const pages = () => page.$$eval('[data-tour-page]', nodes => nodes.map(n => n.dataset.tourPage));
  const assertPageScrolls = async () => {
    assert.equal(await page.$('dialog[open]'), null);
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).overflowY), 'hidden');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(700, 600);
    await page.mouse.wheel({ deltaY: 800 });
    await page.waitForFunction(() => window.scrollY > 0);
    await page.evaluate(() => window.scrollTo(0, 0));
  };
  const profile = '[aria-label="View Test Organiser"]';
  await page.waitForSelector(profile);
  await page.waitForSelector('.ap-tour[open]');
  assert.equal(await page.$eval('.ap-tour h2', el => el.textContent), 'Players');
  await page.click('.ap-tour-skip');
  const headings = '.ap-workspace-heading';
  assert.deepEqual(await page.$$eval(headings, nodes => nodes.map(node => node.ariaLabel)),
    ['Network', 'Operate', 'Money', 'Publish', 'System']);
  assert.deepEqual((await pages()).slice(0, 8),
    ['players', 'federations', 'organisations', 'clubs', 'coaches', 'home', 'calendar', 'events']);
  await page.setViewport({ width: 320, height: 640 });
  await page.waitForSelector('.pp-directory .ap-mobile-sort select', { visible: true });
  assert.equal(await page.$eval('.pp-directory .pp-table-wrap', el => el.scrollWidth <= el.clientWidth), true);
  await page.click('.ap-mobile-menu');
  await page.waitForSelector('#ap-navigation [aria-label="Close menu"]:focus');
  assert.equal(await page.$eval('.ap-app', el => el.inert), true);
  const network = '.ap-workspace-heading[aria-label="Network"]';
  await page.focus(network);
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-tour-page="players"]', { hidden: true });
  assert.equal(await page.$eval(network, button => button.ariaExpanded), 'false');
  await page.keyboard.press('Tab');
  await page.waitForSelector('.ap-workspace-heading[aria-label="Operate"]:focus');
  await page.keyboard.press('Space');
  await page.waitForSelector('[data-tour-page="calendar"]', { hidden: true });
  await page.click(network);
  await page.waitForSelector('[data-tour-page="players"][aria-current="page"]', { visible: true });
  await page.waitForSelector('[data-tour-page="calendar"]', { hidden: true });
  await page.click('.ap-workspace-heading[aria-label="Operate"]');
  await page.waitForSelector('[data-tour-page="calendar"]', { visible: true });
  await page.keyboard.press('Escape');
  await page.waitForSelector('.ap-mobile-menu:focus');
  assert.equal(await page.$eval('.ap-app', el => el.inert), false);
  await page.setViewport({ width: 1280, height: 900 });
  const collapse = '.ap-brand + [aria-label="Collapse navigation"]';
  await page.click(collapse);
  await page.waitForSelector('.ap-topbar [aria-label="Expand navigation"]:focus');
  await page.waitForSelector('#ap-navigation', { hidden: true });
  await page.keyboard.press('Enter');
  await page.waitForSelector(collapse + ':focus');
  await assertPageScrolls();
  assert.ok((await pages()).includes('team-access'));
  await page.click(profile);
  await page.locator('.pp-player-drawer .pp-tabs button::-p-text(Manage)').click();
  await page.locator('.pp-manage-grid button::-p-text(Impersonate)').click();
  await page.waitForSelector('.pp-open-admin:enabled');
  assert.equal(await page.$$eval('dialog[open]', nodes => nodes.length), 2);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflowY), 'hidden');
  await page.click('.pp-open-admin');
  await page.waitForSelector('.pp-workspace-banner');
  assert.deepEqual(await pages(), ['events']);
  assert.equal(await page.$eval('.ap-sidebar-account b', el => el.textContent), 'Test Organiser');
  assert.equal(await page.$('[data-tour="bell"]'), null);
  await page.waitForSelector('.em-bronze-filter');
  await assertPageScrolls();
  assert.ok(!await page.evaluate(() => document.body.innerText.includes('Calendar & setup')));
  await page.click('.ap-search-button');
  await page.waitForSelector('.ap-command-results button');
  assert.deepEqual(await page.$$eval('.ap-command-results b', nodes => nodes.map(n => n.textContent)), ['Event manager']);
  await page.keyboard.press('Escape');
  await page.click('#direct');
  await page.waitForSelector('.ap-recovery');
  assert.deepEqual(await pages(), ['events']);
  await page.click('.ap-recovery a');
  await page.waitForSelector('.em-bronze-filter');
  await page.evaluate(() => { window.grant.allowed_tabs = []; window.grant.module_permissions = {}; });
  await page.click('[aria-label="Reload live data"]');
  await page.waitForSelector('.ap-denied');
  assert.deepEqual(await pages(), []);
  await page.click('.ap-denied button');
  await page.waitForSelector('.pp-player-drawer[open]', { visible: true });
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { hidden: true });
  await assertPageScrolls();
  assert.ok((await pages()).includes('team-access'));
  await page.waitForFunction(() => document.querySelector('.ap-sidebar-account b')?.textContent === 'Test Operator');
  assert.deepEqual(errors, []);
});
