import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { orderRows } from '../src/pages/admin-preview/tableSort.js';

test('Admin sorting is stable, natural, numeric and keeps missing values last in either direction', () => {
  const rows = Object.freeze([
    { name: 'Court 10', amount: -12.5 }, { name: 'court 2', amount: 10 },
    { name: 'Court 2', amount: 2 }, { name: '', amount: null }, { name: null, amount: NaN },
  ]);
  assert.equal(orderRows(rows), rows);
  assert.deepEqual(orderRows(rows, 'name', 1), [rows[1], rows[2], rows[0], rows[3], rows[4]]);
  assert.deepEqual(orderRows(rows, 'amount', -1), [rows[1], rows[2], rows[0], rows[3], rows[4]]);
  assert.deepEqual(orderRows(rows, row => [row.name, row.amount], 1), [rows[2], rows[1], rows[0], rows[3], rows[4]]);
  assert.equal(rows[0].name, 'Court 10');
});

test('event sections stay reachable and Admin tables sort before pagination with keyboard controls', { timeout: 90000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', outdir: 'out',
    loader: { '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty', '.woff2': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'admin-fixture', setup(builder) {
      builder.onLoad({ filter: /\/supabaseClient\.[jt]s$/ }, () => ({
        contents: 'export const supabase = {}, isSupabaseConfigured = () => false;',
      }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import { useTableSort } from './src/pages/admin-preview/useTableSort.jsx';
      import { LiveEventCommandCentre } from './src/pages/AdminPreview.jsx';
      import Registrations from './src/pages/admin-preview/RegistrationsWorkspace.jsx';
      import Preparation from './src/pages/admin-preview/tournament/Preparation.jsx';
      import Standings from './src/pages/admin-preview/SapaEditionStandings.jsx';
      const event = { id: 42, is_manual: true, event_name: 'Test Open' };
      const session = { user: { id: 'event-admin' } };
      const eventClient = {
        auth: { getUser: async () => ({ data: session }) },
        from: () => ({
          select() { return this; }, eq() { return this; }, in() { return this; }, order() { return this; },
          abortSignal() { return this; }, single: async () => ({ data: event }), range: async () => ({ data: [] }),
        }),
        rpc: name => ({ data: name === 'can_manage_event', abortSignal: async () => ({ data: name === 'can_manage_event' }) }),
      };
      const rows = Array.from({ length: 52 }, (_, i) => ({
        id: i + 1, event_id: 42, full_name: i === 51 ? 'Ada' : 'Player ' + (i + 1),
        email: 'player' + i + '@example.test', partner_name: 'Partner ' + (52 - i),
        division: i === 51 ? 'Championship' : 'Open', status: 'registered',
        _licenseCategory: i === 51 ? 'full' : 'none', payment_status: i === 51 ? 'paid' : 'pending',
        created_at: i === 51 ? '2025-12-30T08:00:00Z' : '2026-01-01T10:00:00Z',
      }));
      function PartialData() {
        const table = useTableSort([['Name', 'full_name'], ['Entry', 'id', { pageOnly: true }]]);
        const page = table.orderBeforePaging(rows).slice(0, 2);
        return <table><thead><tr>{table.headers}</tr></thead><tbody>
          {table.orderPage(page).map(row => <tr key={row.id}><td>{row.full_name}</td><td>{row.id}</td></tr>)}
        </tbody></table>;
      }
      const root = createRoot(document.getElementById('app'));
      window.show = view => root.render(<MemoryRouter>
        {view === 'partial' && <PartialData />}
        {view === 'event' && <LiveEventCommandCentre event={event} registrations={rows} payments={[]}
          activity={[]} divisions={[]} initialTab="registrations" go={() => {}} />}
        {view === 'event-admin' && <LiveEventCommandCentre event={event} registrations={[]} payments={[]}
          activity={[]} divisions={[]} session={session} client={eventClient} go={() => {}} />}
        {view === 'full' && <Registrations events={[event]} eventId={42} fixtureRows={rows} go={() => {}} />}
        {view === 'seeds' && <Preparation workspace="divisions" selectedDivision="d1" client={{}} data={{
          event, divisions: [{ id: 'd1', name: 'Open' }], settings: {}, players: [], draws: [], matches: [], entries: [], capabilities: [],
          registrations: rows.slice(0, 3).map(row => ({ ...row, division_id: 'd1' })),
          confirmations: [{ division_id: 'd1', players_confirmed_at: '2026-01-02',
            review: { excluded: [], exceptions: {}, seeds: [3, 1, 2] } }],
        }} />}
        {view === 'ranks' && <Standings rows={rows.map((row, i) => ({
          name: row.full_name, rank: i + 1, playerId: row.id, points: 52 - i, change: i - 25,
        }))}/>}
      </MemoryRouter>);
      window.show('event');
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.setViewport({ width: 1400, height: 850 });
  await page.setContent('<!doctype html><div class="ap-root" style="display:block"><div id="app" class="ap-app" style="container-type:inline-size"></div></div>');
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  const firstIs = (selector, name) => page.waitForFunction((s, n) => document.querySelector(s)?.textContent === n, {}, selector, name);
  const firstPlayer = 'button.ap-registration-demo-row b';
  await firstIs(firstPlayer, 'Player 1');
  const eventSections = '[aria-label="Event record sections"]';
  const playerSections = '[aria-label="Event player sections"]';
  const addEntry = 'button[data-tour="add-entry"]';
  const tabLabels = selector => page.$$eval(`${selector} [role="tab"]`, tabs => tabs.map(tab => tab.firstChild.textContent.trim()));
  const selectedTab = selector => page.$eval(`${selector} [role="tab"][aria-selected="true"]`, tab => tab.firstChild.textContent.trim());
  assert.deepEqual(await tabLabels(eventSections), ['Overview', 'Players', 'Draws', 'Finances']);
  assert.deepEqual(await tabLabels(playerSections), ['Teams', 'Solo entries', 'Registrations', 'Needs attention']);
  assert.equal(await selectedTab(eventSections), 'Players');
  assert.equal(await selectedTab(playerSections), 'Registrations');
  assert.deepEqual(await page.$$eval(`${playerSections} .ap-tab-count`, counts => counts.map(count => count.textContent)), ['52', '0', '51']);
  assert.equal(await page.$(addEntry), null);
  const headings = '.ap-registration-demo-row.ap-event-demo-head button';
  assert.deepEqual(await page.$$eval(headings, cells => cells.map(cell => cell.textContent)),
    ['Player', 'Partner', 'Division', 'Licence', 'Payment', 'Submitted']);
  for (const label of ['Player', 'Partner', 'Division', 'Licence', 'Payment', 'Submitted']) {
    const button = headings + '[aria-label^="' + label + ',"]';
    await page.focus(button);
    await page.keyboard.press('Enter');
    await firstIs(firstPlayer, 'Ada');
    await page.keyboard.press('Space');
    await page.waitForSelector(button + '[aria-label*="sorted descending"]');
    await page.keyboard.press('Enter');
    await firstIs(firstPlayer, 'Player 1');
  }

  for (const width of [320, 390, 768]) {
    await page.setViewport({ width, height: 800 });
    await page.waitForSelector('.ap-event-demo-table .ap-mobile-sort select', { visible: true });
    assert.equal(await page.$eval('.ap-event-demo-table', el => el.scrollWidth <= el.clientWidth), true);
    for (const selector of [eventSections, playerSections]) {
      assert.equal(await page.$eval(selector, el => el.scrollWidth <= el.clientWidth), true);
    }
  }
  await page.select('.ap-mobile-sort select', '0:1');
  await firstIs(firstPlayer, 'Ada');
  await page.select('.ap-mobile-sort select', '');
  await firstIs(firstPlayer, 'Player 1');

  await page.evaluate(() => window.show('full'));
  await page.setViewport({ width: 380, height: 800 });
  await page.waitForSelector('.ap-registration-head input');
  await page.click('.ap-registration-head input');
  await page.click('.ap-pagination button:last-child');
  await page.waitForSelector('.ap-pagination button:first-child:enabled');
  await page.focus('.ap-registration-head button[aria-label^="Submitted,"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.ap-pagination button:first-child:disabled');
  await firstIs('.ap-person-cell b', 'Ada');
  assert.equal(await page.$eval('.ap-registration-row:not(.ap-registration-head) input', el => el.checked), true);
  await page.type('input[placeholder="Player, partner, email or ID"]', 'Player 20');
  await firstIs('.ap-person-cell b', 'Player 20');
  assert.equal(await page.$$eval('.ap-person-cell', cells => cells.length), 1);

  await page.evaluate(() => window.show('ranks'));
  await page.waitForSelector('.ap-sapa-pagination button:last-child');
  await page.click('.ap-sapa-pagination button:last-child');
  await firstIs('tbody td', '26');
  await page.select('.ap-sapa-table .ap-mobile-sort select', '2:1');
  await firstIs('tbody td', '52');
  await page.setViewport({ width: 1400, height: 850 });
  await page.waitForSelector('thead th[aria-sort="ascending"]', { visible: true });
  await firstIs('tbody td', '52');
  assert.equal(await page.$eval('[aria-sort]', th => th.getAttribute('aria-sort')), 'ascending');
  await page.click('thead th:nth-child(3) button');
  await firstIs('tbody td', '1');
  assert.equal(await page.$eval('[aria-sort]', th => th.getAttribute('aria-sort')), 'descending');
  await page.click('thead th:nth-child(4) button');
  assert.equal(await page.$$eval('th[aria-sort]', ths => ths.length), 1);
  // Seed edits must still address the team's real position after a display sort.
  await page.setViewport({ width: 380, height: 800 });
  await page.evaluate(() => window.show('seeds'));
  const seeds = 'tbody select[aria-label^="Seed for "]';
  await page.waitForSelector(seeds);
  await page.waitForSelector('.tm-table-wrap .ap-mobile-sort select', { visible: true });
  assert.equal(await page.$eval('.tm-table-wrap', el => el.scrollWidth <= el.clientWidth), true);
  await page.select('.tm-table-wrap .ap-mobile-sort select', '1:1');
  await firstIs('tbody td:nth-child(2)', 'Player 1 / Partner 52');
  await page.setViewport({ width: 1400, height: 850 });
  await page.waitForSelector('thead th[aria-sort="ascending"]', { visible: true });
  await page.click('thead button[aria-label^="Team,"]');
  await firstIs('tbody td:nth-child(2)', 'Player 3 / Partner 50');
  await page.click('thead button[aria-label^="Team,"]');
  await page.click('thead button[aria-label^="Team,"]');
  await firstIs('tbody td:nth-child(2)', 'Player 1 / Partner 52');
  const seedNumbers = () => page.$$eval(seeds, controls => controls.map(control => Number(control.value) + 1));
  assert.deepEqual(await seedNumbers(), [2, 3, 1]);
  await page.click('button[aria-label="Move Player 1 / Partner 52 up"]');
  await page.waitForFunction(s => document.querySelector(s).value === '0', {}, seeds);
  assert.deepEqual(await seedNumbers(), [1, 3, 2]);

  // Switching to a field fetched for this page must preserve the page's IDs.
  await page.evaluate(() => window.show('partial'));
  const names = () => page.$$eval('tbody td:first-child', cells => cells.map(cell => cell.textContent));
  const entry = 'button[aria-label^="Entry,"]';
  await page.waitForSelector(entry);
  await page.click('button[aria-label^="Name,"]');
  await firstIs('tbody td', 'Ada');
  await page.click(entry);
  await firstIs('tbody td', 'Player 1');
  assert.deepEqual(await names(), ['Player 1', 'Ada']);
  assert.equal(await page.$eval(entry + ' small', node => node.textContent), 'This page');
  await page.click(entry);
  await firstIs('tbody td', 'Ada');
  await page.click(entry);
  await page.waitForSelector('th[aria-sort="ascending"] button[aria-label^="Name,"]');
  assert.deepEqual(await names(), ['Ada', 'Player 1']);

  await page.evaluate(() => window.show('event-admin'));
  await page.setViewport({ width: 320, height: 800 });
  await page.waitForSelector(`${eventSections} [data-tour-tab="Overview"][aria-selected="true"]`);
  assert.equal(await page.$(playerSections), null);
  assert.equal(await page.$(addEntry), null);
  const overviewSections = '[aria-label="Event overview sections"]';
  await page.click(`${overviewSections} [data-tour-tab="Activity log"]`);
  await firstIs('.ap-tab-heading h2', 'Activity log');
  assert.equal(await selectedTab(eventSections), 'Overview');
  await page.click(`${eventSections} [data-tour-tab="Finances"]`);
  await firstIs('.ap-live-loading h2', 'Income statement access is required');
  assert.equal(await selectedTab(eventSections), 'Finances');

  await page.click(`${eventSections} [data-tour-tab="Players"]`);
  await page.waitForSelector(`${playerSections} [data-tour-tab="Teams"][aria-selected="true"]`);
  await page.waitForSelector(addEntry, { visible: true });
  assert.equal(await page.$$eval(addEntry, buttons => buttons.length), 1);
  assert.equal(await page.$eval(addEntry, button => {
    const bounds = button.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth;
  }), true);
  await page.click(`${playerSections} [data-tour-tab="Solo entries"]`);
  await firstIs('.ap-attention-list h2', 'Solo entries');
  await page.click(`${playerSections} [data-tour-tab="Needs attention"]`);
  await firstIs('.ap-attention-list h2', 'Registrations needing attention');
  await page.click(addEntry);
  await firstIs('[role="dialog"] #event-modal-title', 'Add player or team');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"] #event-modal-title', { hidden: true });
  assert.deepEqual(errors, []);
});

test('audit ordering runs before pagination and respects the visible actor field', async () => {
  const { loadAuditPage } = await import('../src/pages/admin-preview/reviewAuditData.js');
  const calls = [];
  const query = {
    select() { return this; }, eq() { return this; },
    order(field, options) { calls.push([field, options?.ascending]); return this; },
    range(from, to) { calls.push([from, to]); return { data: [], count: 80 }; },
  };
  const client = { from: () => query };
  const options = { events: [{ id: 1 }], eventId: '1', search: '', offset: 40, sort: { field: 'actor', ascending: true } };
  await loadAuditPage(client, options);
  assert.deepEqual(calls, [['actor_role', true], ['id', undefined], [40, 79]]);
  calls.length = 0;
  await loadAuditPage(client, { ...options, allowAll: true });
  assert.deepEqual(calls, [['actor_email', true], ['id', undefined], [40, 79]]);
});
