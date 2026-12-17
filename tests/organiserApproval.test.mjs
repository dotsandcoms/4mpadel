import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { applyOrganiserApproval, organiserApproval, pendingHostEvents } from '../src/utils/organiserApproval.js';
import { loadEntityDecision, saveEntityDecision } from '../src/pages/admin-preview/entityDecisions.js';
import { selectDashboardEvents } from '../src/pages/admin-preview/operationsDashboard.js';

test('only unranked, Bronze and Silver publish automatically, including through the host workspace', () => {
  for (const tier of ['None', '', 'Bronze', 'Silver', ' silver ']) {
    const event = { sapa_status: tier, is_visible: true };
    applyOrganiserApproval(event, null, 'publish');
    assert.equal(event.sanction_status, 'approved');
    assert.equal(event.is_visible, true);
  }
  for (const tier of ['Gold', 'Super Gold', 'Major', 'Future tier']) {
    const event = { sapa_status: tier, is_visible: true, federation_sanction_status: 'approved' };
    applyOrganiserApproval(event, null, 'draft');
    assert.equal(event.sanction_status, 'draft');
    assert.equal(event.is_visible, false);
    const submission = { ...event, is_visible: true };
    applyOrganiserApproval(submission, event, 'publish');
    assert.equal(submission.sanction_status, 'pending');
    assert.equal(submission.is_visible, false);
    assert.equal(submission.federation_sanction_status, 'approved');
  }
});

test('upgrades require a new decision, unchanged approved tiers retain it and declines need resubmission', () => {
  const reviewed = { sapa_status: 'Gold', sanction_status: 'approved' };
  assert.equal(organiserApproval('Gold', reviewed), 'approved');
  assert.equal(organiserApproval('Major', reviewed), 'pending');
  assert.equal(organiserApproval('Gold', { ...reviewed, sapa_status: 'Bronze' }), 'pending');
  const declined = { ...reviewed, sanction_status: 'rejected' };
  assert.equal(organiserApproval('Gold', declined, 'draft'), 'rejected');
  assert.equal(organiserApproval('Gold', declined), 'pending');
  const untouchedQuick = { is_visible: true };
  applyOrganiserApproval(untouchedQuick, { ...reviewed, sanction_status: 'pending' }, 'publish');
  assert.equal(untouchedQuick.is_visible, false);
  assert.equal(untouchedQuick.sanction_status, 'pending');
  assert.equal(Object.hasOwn(untouchedQuick, 'sapa_status'), false);
});

test('host review banners exclude other organisations, cancellations and previous decisions', () => {
  const pending = { id: 1, event_name: 'December Open', start_date: '2027-01-15', is_manual: true, organisation_id: 'org',
    sanction_status: 'pending', is_visible: false };
  const events = [pending, { ...pending, organisation_id: 'other' }, { ...pending, event_status: 'cancelled' },
    { ...pending, cancelled_at: '2026-12-20' }, { ...pending, sanction_status: 'draft' },
    { ...pending, sanction_status: 'approved' }, { ...pending, sanction_status: 'rejected' }];
  assert.deepEqual(pendingHostEvents(events, 'org'), [pending]);
  assert.deepEqual(pendingHostEvents(events, ['org']), [pending]);
  assert.deepEqual(pendingHostEvents(events, null), []);
  assert.deepEqual(selectDashboardEvents([pending], '2026-12-15').drafts, []);
});

test('a federation can sanction Gold but only a separate 4M decision publishes the reviewed tier', async () => {
  const event = { id: 71, organisation_id: 'host', federation_id: 'fed', sapa_status: 'Gold', sanction_status: 'pending',
    is_visible: false, federation_sanction_status: 'pending' };
  const context = { userId: 'reviewer', scopeId: 'all' };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'reviewer', email: 'staff@example.test' } } }) },
    rpc: async () => ({ data: true }),
    from(table) {
      let patch;
      return {
        select() { return this; }, update(values) { patch = values; return this; },
        eq(field, value) { if (table === 'calendar') assert.equal(event[field], value); return this; },
        is(field) { assert.equal(event[field] ?? null, null); return this; },
        async maybeSingle() {
          if (table !== 'calendar') return { data: {} };
          if (patch) Object.assign(event, patch);
          return { data: { ...event } };
        },
      };
    },
  };
  const review = (kind, id) => loadEntityDecision(client, kind, { id }, 'sanction', event, context);
  const approve = (kind, id, current) => saveEntityDecision(client, kind, { id }, current, 'approve', '', context);
  assert.match((await review('organisations', 'host')).approvalBlock, /federation/i);
  await approve('federations', 'fed', await review('federations', 'fed'));
  assert.equal(event.federation_sanction_status, 'approved');
  assert.equal(event.sanction_status, 'pending');
  assert.equal(event.is_visible, false);
  const stale = await review('organisations', 'host');
  event.sapa_status = 'Major';
  await assert.rejects(approve('organisations', 'host', stale), /changed/);
  await approve('organisations', 'host', await review('organisations', 'host'));
  assert.equal(event.sanction_status, 'approved');
  assert.equal(event.is_visible, true);
});

test('host builders route Gold for review and the quick event banner replaces the share link', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'organiser-fixtures', setup(builder) {
      builder.onLoad({ filter: /\/supabaseClient\.[jt]s$/ }, () => ({ contents:
        'export const supabase = window.client, isSupabaseConfigured = () => true;' }));
      builder.onLoad({ filter: /\/useAdminPermissions\.[jt]sx?$/ }, () => ({ contents:
        'export const useAdminPermissions = () => ({ permissions: {role:"super_admin"} });' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import Full from './src/components/admin/EventBuilder.admin.jsx';
      import Quick from './src/components/admin/QuickEventBuilder.admin.jsx';
      const props = { organisation: { id: 'host', name: 'Host' }, theme: 'preview', isOpen: true, beforeSave: async () => true };
      const event = { event_name: 'Fixture Open', start_date: '2027-03-22', end_date: '2027-03-22',
        start_time: '09:00', end_time: '14:00', registration_closes_at: '2027-03-21T09:00',
        venue: 'Fixture courts', max_players: 12, default_match_format: 'Americano', payment_method: 'free' };
      const root = createRoot(document.getElementById('app'));
      window.quick = () => root.render(<Quick {...props} editingEvent={event} />);
      window.edit = () => root.render(<Full {...props} editingEvent={{...event, id: 16, allow_payments_after_close: true}} initialSection="Registration" />);
      root.render(<Full {...props} renderEditor={editor => { window.full = editor; return null; }} />);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent('<div id="app"></div>');
  await page.evaluate(() => {
    window.writes = [];
    window.client = {
      auth: { getUser: async () => ({ data: { user: { email: 'staff@example.test' } } }) },
      from(table) {
        const data = table === 'ranking_points_table' ? [{ tier_id: 1, category: 1, round_code: 'winner',
          points: 250, ranking_tiers: { name: 'Gold', is_active: true, display_order: 1 } }]
          : table === 'tournament_divisions' ? [
            { id: 'men', name: 'Mens Open', allow_payments_after_close: false },
            { id: 'ladies', name: 'Ladies Open', allow_payments_after_close: false },
            { id: 'mixed', name: 'Mixed', allow_payments_after_close: null },
          ] : [];
        return {
          select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return this; },
          insert([row]) { window.writes.push({ table, row }); return this; },
          single: async () => ({ data: { id: 15 } }),
          then(resolve, reject) { return Promise.resolve({ data }).then(resolve, reject); },
        };
      },
    };
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.waitForFunction(() => window.full?.ready && window.full.form.organiser_name === 'Host');
  for (const [tier, status] of [['Silver', 'approved'], ['Gold', 'pending'], ['Major', 'pending']]) {
    await page.evaluate(value => window.full.handleSapaStatusChange(value), tier);
    await page.waitForFunction(value => window.full.form.sapa_status === value, {}, tier);
    const [payload, draft] = await page.evaluate(() => [window.full.buildPayload('publish'), window.full.buildPayload('draft')]);
    assert.equal(payload.allow_payments_after_close, false);
    assert.equal(draft.allow_payments_after_close, false);
    assert.equal(payload.sanction_status, status);
    assert.equal(payload.is_visible, status === 'approved');
    assert.equal(draft.is_visible, false);
    assert.equal(draft.sanction_status, status === 'approved' ? 'approved' : 'draft');
  }
  assert.equal(await page.evaluate(() => window.full.divisionRecord(window.full.divisions[0], 0).allow_payments_after_close), null);
  await page.evaluate(() => window.edit());
  const lateSwitch = '[aria-labelledby="late-payment-label"]';
  await page.waitForSelector(lateSwitch + '[aria-checked="true"]');
  const step = label => page.evaluate(label => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label).click(), label);
  await step('Divisions');
  await page.waitForSelector('button[title="Edit"]');
  await page.click('button[title="Edit"]');
  const option = 'select[aria-label="Payments after registration closes for Mens Open"]';
  await page.waitForSelector(option);
  assert.equal(await page.$eval(option, el => el.value), 'false');
  await page.select(option, 'true');
  await step('Registration');
  await page.click(lateSwitch);
  await step('Divisions');
  await page.waitForSelector(option);
  assert.equal(await page.$eval(option, el => el.value), 'true');
  assert.match(await page.$eval(option, el => el.options[0].text), /default .No./);
  await page.select(option, '');
  await step('Review & Publish');
  const lateSettings = () => page.$$eval('table tbody tr', rows => rows.map(row => [row.cells[0].innerText, row.cells[4].innerText]));
  assert.deepEqual(await lateSettings(), [['Mens Open', 'No'], ['Ladies Open', 'No'], ['Mixed', 'No']]);
  await step('Registration');
  await page.click(lateSwitch);
  await step('Review & Publish');
  assert.deepEqual(await lateSettings(), [['Mens Open', 'Yes'], ['Ladies Open', 'No'], ['Mixed', 'Yes']]);
  await page.evaluate(() => window.quick());
  await page.waitForSelector('#quick-event-title');
  await page.click('nav button:nth-child(2)');
  await page.waitForFunction(() => document.querySelector('#quick-event-sapa')?.options.length > 1);
  await page.select('#quick-event-sapa', 'Gold');
  await page.waitForSelector('#quick-event-category');
  await page.select('#quick-event-category', '1');
  await page.click('nav button:last-child');
  await page.waitForFunction(() => document.body.innerText.includes('Submit for 4M review'));
  await page.click('footer button:last-child');
  await page.waitForSelector('#quick-event-success-title');
  const banner = await page.$eval('.organiser-review-banner[role="status"]', el => el.innerText);
  assert.match(banner, /Under review by 4M/);
  assert.match(banner, /Fixture Open/);
  assert.doesNotMatch(await page.$eval('body', el => el.innerText), /copy the link|event link/i);
  const [calendar, division] = await page.evaluate(() => window.writes);
  assert.equal(calendar.row.allow_payments_after_close, false);
  assert.equal(calendar.row.sanction_status, 'pending');
  assert.equal(calendar.row.is_visible, false);
  assert.equal(calendar.row.sapa_status, 'Gold');
  assert.equal(division.row.ranking_tier_id, 1);
  assert.deepEqual(errors, []);
});
