import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { clubReviewSplit, decisionCount, reviewQueue, pendingProfiles } from '../src/pages/admin-preview/adminReviewData.js';
import { weeklyEventDraftRequest } from '../src/utils/weeklyEventDrafts.js';

test('review tabs split queued items without counting read state or an incomplete notification feed', () => {
  const items = [
    { page: 'clubs', id: 'claim:1', kind: 'claim', pending: true, read: true },
    { page: 'clubs', id: 'claim:2', kind: 'claim', pending: true },
    { page: 'clubs', id: 'club:3', kind: 'club', pending: true },
    { page: 'clubs', id: 'club:4', kind: 'club', pending: false },
    { page: 'calendar', id: 'event:2', kind: 'event', pending: true },
  ];
  assert.deepEqual(clubReviewSplit(reviewQueue({ clubs: 3 }, items, 'clubs')), { clubs: 1, claims: 2 });
  assert.equal(clubReviewSplit(reviewQueue({ clubs: 51 }, items, 'clubs')), null);
  assert.equal(reviewQueue(null, items, 'clubs'), null);
  assert.equal(reviewQueue({}, [], 'calendar').total, 0);
});

test('review tabs assign decisions to the same profiles as the inbox, excluding cancellations', async () => {
  const rows = [
    { id: 1, organisation_id: 'org', federation_id: 'fed', pending_changes_status: 'pending', federation_sanction_status: 'pending' },
    { id: 2, federation_id: 'fed', pending_changes_status: 'pending' },
    { id: 3, organisation_id: 'ignored', pending_changes_status: 'pending', event_status: 'cancelled' },
    { id: 4, federation_id: 'ignored', pending_changes_status: 'pending', cancelled_at: '2026-09-10' },
  ];
  const client = { from(table) {
    let result = table === 'organisations' ? [{ id: 'org', status: 'pending' }] : rows;
    return {
      select() { return this; }, order() { return this; },
      not(field) { result = result.filter(row => row[field] != null); return this; },
      is(field) { result = result.filter(row => row[field] == null); return this; },
      eq(field, value) { result = result.filter(row => row[field] === value); return this; },
      or() { result = result.filter(row => row.event_status !== 'cancelled'); return this; },
      range(offset) { result = result.slice(offset, offset + 1); return this; },
      abortSignal() { return { data: result }; },
    };
  } };
  const { signal } = new AbortController();
  const organisations = await pendingProfiles(client, 'organisations', signal);
  const federations = await pendingProfiles(client, 'federations', signal);
  assert.deepEqual([...organisations.keys()], ['org']);
  assert.equal(decisionCount(organisations.get('org')), 2);
  assert.deepEqual(organisations.get('org').amendments, [rows[0]]);
  assert.deepEqual([...federations.keys()], ['fed']);
  assert.equal(decisionCount(federations.get('fed')), 2);
  assert.deepEqual(federations.get('fed'), { applications: [], sanctions: [rows[0]], amendments: [rows[1]] });
});

test('weekly drafts report an unavailable backend separately from an empty draft list', async () => {
  await assert.rejects(weeklyEventDraftRequest({ rpc: () => ({ error: { code: 'PGRST202' } }) }, 'list'), /database needs an update/);
  assert.deepEqual(await weeklyEventDraftRequest({ rpc: () => ({ data: [] }) }, 'list'), []);
});

test('dashboard shows all seven months by default and registration badges reflect the filtered rows', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'dashboard-fixture', setup(builder) {
      builder.onResolve({ filter: /supabaseClient/ }, args => ({ path: args.path, namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const supabase = {};' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import Dashboard from './src/pages/admin-preview/OperationsDashboard.jsx';
      import useDashboardRead from './src/pages/admin-preview/useDashboardRead.js';
      import {readDashboardNetwork} from './src/pages/admin-preview/operationsDashboard.js';
      import Registrations from './src/pages/admin-preview/RegistrationsWorkspace.jsx';
      const root = createRoot(document.getElementById('app'));
      const session = { user: { id: 'admin', email: 'admin@example.test' } };
      const players = ['Anna Jacobs','Josh Muller','Kayla Patel','Marcus Meyer','Emma Jones'];
      const fixtureRows = players.map((name, i) => ({
        id: 'registration-' + i, full_name: name, partner_name: i === 2 ? 'Tim Kelly' : players[4 - i], event_id: 1,
        division: i === 2 ? 'Championship' : 'Intermediate', created_at: '2026-12-14',
        payment_status: ['paid','pending','failed','paid','failed'][i],
        _licenseCategory: ['full','temp','none','full','temp'][i],
        status: ['registered','needs_review','registered','registered','withdrawn'][i],
      }));
      const series = [1116,1287,1378,1638,2040,2277,2358];
      const client = {
        auth: { getUser: async () => ({ data: session }) }, rpc: async () => ({ data: true }),
        from(table) {
          let count = { players:2358, organisations:29, clubs:309, coach_applications:23 }[table];
          return {
            select() { return this; }, not() { return this; },
            eq(_, status) { count = status === 'approved' ? 12 : 3; return this; },
            in(_, statuses) { count = statuses.includes('in_review') ? 4 : 0; return this; },
            order() { return this; }, limit() { return this; }, lt() { count = series.shift(); return this; },
            abortSignal() { return { count, data: players.map((name, id) => ({ name, id, created_at:'2026-12-14', paid_registration:id===1, license_type:'full' })) }; },
          };
        },
      };
      const load = signal => readDashboardNetwork(client,'admin','all',signal);
      function Platform() {
        const network = useDashboardRead(load);
        return <Dashboard network={network} data={{events:[]}} canOpen={() => false} go={() => {}} scope={{id:'all'}} userName="Sam" userId="admin" platform client={client} />;
      }
      const events = [{ id: 1, event_name: 'The Invitational', is_manual: true }, { id: 2, event_name: 'Gateway Court Kings SAPA Bronze', is_manual: false }];
      window.show = id => root.render(<MemoryRouter>{id
        ? <Registrations scopeId="all" eventId={id} events={events} fixtureRows={fixtureRows} go={(_, { event }) => window.show(event.id)} session={session} />
        : <Platform />
      }</MemoryRouter>);
      window.show();
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setContent('<!DOCTYPE html><div class="ap-root"><div id="app" class="ap-app"></div></div>');
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.waitForSelector('.ap-trend-bars li:nth-child(7)');
  assert.equal(await page.$eval('[data-page="coaches"] strong', n => n.textContent), '12');
  assert.match(await page.$eval('[data-page="clubs"] small', n => n.textContent), /4 pending approval/);
  assert.match(await page.$eval('[data-page="organisations"] small', n => n.textContent), /3 pending approval/);
  await page.click('#dashboard-recent-title button');
  assert.equal(await page.$eval('#dashboard-recent-title button', n => n.ariaExpanded), 'false');
  assert.equal(await page.$eval('#dashboard-trend-title button', n => n.ariaExpanded), 'true');
  assert.match(await page.$eval('.ap-trend-caption', n => n.textContent), /\+81 this month/);
  await page.click('[aria-label="Table"]');
  await page.waitForSelector('.ap-dashboard-trend tbody tr:nth-child(7)');
  await page.evaluate(() => window.show(1));
  await page.waitForSelector('.rg-tabs');
  const counts = () => page.$$eval('.rg-tabs .ap-tab-count', nodes => nodes.map(n => n.textContent));
  assert.deepEqual(await counts(), ['5','1','2','2']);
  await page.click('.rg-tabs button:nth-child(3)');
  await page.waitForFunction(() => document.querySelectorAll('.ap-person-cell').length === 2);
  await page.type('.ap-filter-search input', 'Josh');
  await page.waitForFunction(() => document.querySelectorAll('.ap-person-cell').length === 1);
  assert.deepEqual(await counts(), ['2','1','1','1']);
  await page.click('.rg-reset');
  await page.waitForFunction(() => document.querySelectorAll('.ap-person-cell').length === 5);
  await page.evaluate(() => window.show(2));
  await page.waitForSelector('.rg-imported');
  assert.equal(await page.$('.rg-tabs, .ap-filter-search, .ap-heading-actions'), null);
  assert.equal(await page.$eval('.rg-imported a', n => n.getAttribute('href')), '/admin/event?event=2');
  assert.deepEqual(errors, []);
});
