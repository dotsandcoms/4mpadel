import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { applyOrganiserApproval, organiserApproval, pendingHostEvents } from '../src/utils/organiserApproval.js';
import { loadEntityDecision, saveEntityDecision } from '../src/pages/admin-preview/entityDecisions.js';
import { selectDashboardEvents } from '../src/pages/admin-preview/operationsDashboard.js';

test('only unranked tournaments publish automatically, including through the host workspace', () => {
  for (const tier of ['None', '']) {
    const event = { sapa_status: tier, is_visible: true };
    applyOrganiserApproval(event, null, 'publish');
    assert.equal(event.sanction_status, 'approved');
    assert.equal(event.is_visible, true);
  }
  for (const tier of ['Bronze', 'Silver', ' silver ', 'Gold', 'Super Gold', 'Major', 'Future tier']) {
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

  Object.assign(event, { is_visible: false, sapa_status: 'Silver', sanction_status: 'pending', sapa_review_key: 'first' });
  const oldSubmission = await review('organisations', 'host');
  event.sapa_review_key = 'new-key';
  await assert.rejects(approve('organisations', 'host', oldSubmission), /changed/);
  const request = await review('organisations', 'host');
  const result = await saveEntityDecision(client, 'organisations', { id: 'host' }, request, 'edit', 'Check venue', context);
  assert.equal(result.status, 'rejected');
  assert.equal(event.is_visible, false);
  assert.equal(event.rejection_notes, 'Changes requested: Check venue');
  applyOrganiserApproval(event, { ...event }, 'publish');
  assert.equal(event.sanction_status, 'pending');
  assert.equal(event.rejection_notes, null);
});

async function openHostBuilder(t, { league = false, platform = false } = {}) {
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
      import Legacy from './src/components/admin/EventBuilder.jsx';
      import Quick from './src/components/admin/QuickEventBuilder.admin.jsx';
      const props = { organisation: { id: 'host', name: 'Host' }, theme: 'preview', isOpen: true, beforeSave: async () => true };
      const event = { event_name: 'Fixture Open', start_date: '2027-03-22', end_date: '2027-03-22',
        start_time: '09:00', end_time: '14:00', registration_closes_at: '2027-03-21T09:00',
        venue: 'Fixture courts', max_players: 12, default_match_format: 'Americano', payment_method: 'free' };
      const root = createRoot(document.getElementById('app'));
      window.quick = () => root.render(<Quick {...props} editingEvent={event} />);
      window.edit = () => root.render(<Full {...props} editingEvent={{...event, id: 16, allow_payments_after_close: true}} initialSection="Registration" />);
      window.openEvent = (legacy, id, fields) => {
        const Builder = legacy ? Legacy : Full;
        root.render(<Builder key={id} {...props} editingEvent={id ? { ...event, id, ...fields } : null} />);
      };
      window.showBuilder = (showForm, editingEvent) => root.render(<Full {...props} organisation={${platform} ? null : props.organisation} initialTeamLeague={${league}}
        editingEvent={editingEvent} renderEditor={showForm ? undefined : editor => { window.full = editor; return null; }} />);
      window.showBuilder(false);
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
          points: 250, ranking_tiers: { name: 'Silver', is_active: true, display_order: 1 } }]
          : table === 'federations' ? [{ id: 'sapa', short_name: 'SAPA', name: 'South African Padel Association' }]
          : table === 'tournament_divisions' ? [
            { id: 'men', name: 'Mens Open', allow_payments_after_close: false },
            { id: 'ladies', name: 'Ladies Open', allow_payments_after_close: false },
            { id: 'mixed', name: 'Mixed', allow_payments_after_close: null },
          ] : [];
        return {
          select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return this; },
          insert([row]) { window.writes.push({ table, row: structuredClone(row) }); return this; },
          maybeSingle: async () => ({ data: null }),
          single: async () => ({ data: { id: 15 } }),
          then(resolve, reject) { return Promise.resolve({ data }).then(resolve, reject); },
        };
      },
    };
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.waitForFunction(name => window.full?.ready && window.full.form.organiser_name === name, {}, platform ? 'SAPA' : 'Host');
  const step = label => page.evaluate(label => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label).click(), label);
  return { page, errors, step };
}

const hostAgreementRejection = {
  code: 'P0001',
  message: 'Use the email address of an owner or admin of the host organisation to send the agreement.',
};

async function openMajorTournament(t, { calendarError, divisionError, savedDraft = false } = {}) {
  const fixture = await openHostBuilder(t, { platform: true });
  await fixture.page.evaluate(({ calendarError, divisionError, savedDraft }) => {
    window.client.rpc = async (name, args) => {
      window.writes.push({ table: name, row: args });
      return { data: true };
    };
    const from = window.client.from;
    window.client.from = table => {
      const query = from(table);
      if (savedDraft && table === 'tournament_divisions') {
        const data = [{ id: 'open', name: 'Open', gender: 'Mixed', entry_fee: 650, format: 'Knockout' }];
        query.then = (resolve, reject) => Promise.resolve({ data }).then(resolve, reject);
      }
      query.update = row => {
        window.writes.push({ table, row: structuredClone(row) });
        if (table === 'calendar' && calendarError) {
          const error = calendarError;
          query.then = (resolve, reject) => Promise.resolve({ data: null, error }).then(resolve, reject);
          calendarError = null;
        }
        return query;
      };
      const insert = query.insert;
      query.insert = rows => {
        insert.call(query, rows);
        if (table === 'calendar' && calendarError) {
          const error = calendarError;
          query.single = async () => ({ data: null, error });
          calendarError = null;
        }
        if (table === 'tournament_divisions' && divisionError) {
          query.then = (resolve, reject) => Promise.resolve({ data: null, error: divisionError }).then(resolve, reject);
        }
        return query;
      };
      return query;
    };
    const event = { event_name: 'Fixture Major', sapa_status: 'Major',
      organisation_id: 'host', organiser_name: 'Host', organiser_email: 'info@example.test',
      start_date: '2027-04-15', end_date: '2027-04-18', registration_opens_at: '2027-03-15T09:00',
      registration_closes_at: '2027-04-12T17:00', venue: 'Fixture courts', venues: ['Fixture courts'],
      city: 'Cape Town', contact_details: 'Host', rules_regs: '<p>Tournament rules</p>' };
    if (savedDraft) {
      window.showBuilder(false, { ...event, id: 15, slug: 'fixture-major', registration_access: 'public',
        sanction_status: 'draft', sapa_rules_status: 'draft', sapa_review_key: 'review', is_visible: false });
    } else {
      window.full.setForm(form => ({ ...form, ...event }));
      window.full.updateDivision(window.full.divisions[0]._key,
        { name: 'Open', gender: 'Mixed', entry_fee: '650', format: 'Knockout' });
    }
  }, { calendarError, divisionError, savedDraft });
  await fixture.page.waitForFunction(() => window.full.ready && window.full.form.event_name === 'Fixture Major' && !window.full.reviewIssues.errors.length);
  return fixture;
}

test('a rejected SAPA host contact can be corrected and resubmitted in the same event editor', { timeout: 35000 }, async t => {
  const { page, errors, step } = await openMajorTournament(t, { calendarError: hostAgreementRejection });
  await page.evaluate(() => window.showBuilder(true));
  await step('Review & Publish');
  await step('List and send agreement');
  await page.waitForFunction(message => [...document.querySelectorAll('[role="status"]')]
    .some(element => element.textContent.includes(message)), {}, hostAgreementRejection.message);
  assert.deepEqual(await page.evaluate(() => window.writes.map(write => write.table)), ['calendar']);

  await step('Basics');
  assert.equal(await page.$eval('input[name="event_name"]', element => element.value), 'Fixture Major');
  await page.locator('input[name="organiser_email"]').fill('owner@example.test');
  await step('Review & Publish');
  await step('List and send agreement');
  await page.waitForFunction(() => document.querySelector('[role="dialog"] h2')?.textContent.trim() === 'Edit Event');
  const writes = await page.evaluate(() => window.writes);
  assert.deepEqual(writes.map(write => write.table), ['calendar', 'calendar', 'tournament_divisions']);
  const [rejected, saved, division] = writes;
  assert.equal(rejected.row.organiser_email, 'info@example.test');
  assert.equal(saved.row.organiser_email, 'owner@example.test');
  assert.equal(saved.row.event_name, 'Fixture Major');
  assert.equal(saved.row.sapa_rules_status, 'pending');
  assert.equal(saved.row.is_visible, true);
  assert.deepEqual([division.row.event_id, division.row.name, division.row.entry_fee], [15, 'Open', 650]);
  assert.deepEqual(errors, []);
});

test('a saved SAPA draft can be published after correcting a rejected host contact', { timeout: 35000 }, async t => {
  const { page, errors } = await openMajorTournament(t, { savedDraft: true, calendarError: hostAgreementRejection });
  const failed = await page.evaluate(() => window.full.handleSave('publish'));
  assert.deepEqual(failed, { success: false, error: hostAgreementRejection.message, mutationAttempted: false });
  assert.deepEqual(await page.evaluate(() => window.writes.map(write => write.table)), ['calendar']);

  await page.evaluate(() => window.full.setField('organiser_email', 'owner@example.test'));
  await page.waitForFunction(() => window.full.form.organiser_email === 'owner@example.test');
  const result = await page.evaluate(() => window.full.handleSave('publish'));
  assert.equal(result.success, true);
  assert.equal(result.eventId, 15);
  const writes = await page.evaluate(() => window.writes);
  assert.deepEqual(writes.map(write => write.table), ['calendar', 'calendar', 'tournament_divisions']);
  assert.equal(writes[1].row.organiser_email, 'owner@example.test');
  assert.equal(writes[1].row.sapa_rules_status, 'pending');
  assert.equal(writes[1].row.is_visible, true);
  assert.deepEqual(errors, []);
});

for (const [name, failure, writes] of [
  ['an unconfirmed calendar insert', { calendarError: { code: '', message: 'Failed to fetch' } }, ['calendar']],
  ['a division failure after inserting the calendar event', { divisionError: hostAgreementRejection }, ['calendar', 'tournament_divisions']],
  ['an unconfirmed calendar update', { savedDraft: true, calendarError: { code: '', message: 'Failed to fetch' } }, ['calendar']],
  ['a rejected host contact after saving an access code', { savedDraft: true, calendarError: hostAgreementRejection }, ['set_event_access_code', 'calendar']],
]) {
  test(`the event editor blocks a retry after ${name}`, { timeout: 35000 }, async t => {
    const { page, errors } = await openMajorTournament(t, failure);
    if (writes.includes('set_event_access_code')) {
      await page.evaluate(() => window.full.setForm(form => ({ ...form, require_access_code: true, access_code: 'FIXTURE8' })));
      await page.waitForFunction(() => window.full.form.require_access_code);
    }
    const failed = await page.evaluate(() => window.full.handleSave('publish'));
    assert.equal(failed.success, false);
    assert.equal(failed.mutationAttempted, true);
    const retry = await page.evaluate(() => window.full.handleSave('publish'));
    assert.equal(retry.success, false);
    assert.match(retry.error, /close and refresh/i);
    assert.deepEqual(await page.evaluate(() => window.writes.map(write => write.table)), writes);
    assert.deepEqual(errors, []);
  });
}

test('both event builders keep license defaults under Federation when creating and editing', { timeout: 35000 }, async t => {
  const { page, errors, step } = await openHostBuilder(t);
  const required = 'input[name="license_required_default"]';
  const temporary = 'input[name="allow_temporary_license"]';
  for (const legacy of [false, true]) {
    for (const id of [null, 16]) {
      await page.evaluate((legacy, id) => window.openEvent(legacy, id), legacy, id);
      await page.waitForFunction(name => document.querySelector('input[name="event_name"]')?.value === name, {}, id ? 'Fixture Open' : '');
      await step('Registration');
      await page.waitForFunction(() => document.body.innerText.includes('Player Gifts'));
      assert.doesNotMatch(await page.$eval('body', el => el.innerText), /License Defaults/);
      await step('Federation');
      await step('License Defaults');
      await page.click(required);
      await page.click(temporary);
      await step('Apply license requirement to all divisions');
      await step('Review & Publish');
      if (id) {
        assert.deepEqual(await page.$$eval('table tbody tr', rows => rows.map(row => row.cells[5].innerText)),
          ['Required', 'Required', 'Required']);
      }
      await step('Federation');
      assert.equal(await page.$eval(required, el => el.checked), true);
      assert.equal(await page.$eval(temporary, el => el.checked), false);
    }
  }
  assert.deepEqual(errors, []);
});

test('both event builders recognise poster uploads and preview the cover or poster image', { timeout: 35000 }, async t => {
  const { page, errors, step } = await openHostBuilder(t);
  const poster = '/sa-grand-tour-2027.jpg';
  const cover = '/cover.jpg';
  const cases = [
    [{ poster_image_url: poster }, poster],
    [{ poster_image_url: poster, custom_image_url: cover }, cover],
    [{ custom_image_url: cover }, cover],
    [{ poster_document_url: '/poster.pdf' }, null],
    [{}, null],
  ];
  for (const legacy of [false, true]) {
    for (const [id, [media, image]] of cases.entries()) {
      await page.evaluate((...args) => window.openEvent(...args), legacy, id + 1, { sapa_status: 'Silver', ...media });
      await page.waitForFunction(() => document.querySelector('input[name="event_name"]')?.value === 'Fixture Open');
      await step('Review & Publish');
      await page.waitForFunction(() => document.body.innerText.includes('Event Summary'));
      const warnings = await page.$$eval('li', items => items.map(item => item.textContent).join(' '));
      if (Object.keys(media).length) assert.doesNotMatch(warnings, /poster|cover photo|default hero/i);
      else assert.match(warnings, /no cover photo or poster/i);
      await step('Preview Event Card');
      await page.waitForFunction(() => document.body.innerText.includes('Close Preview'));
      const sources = await page.$$eval('img[alt="Event image"]', images => images.map(img => img.getAttribute('src')));
      assert.equal(sources.length, 2);
      for (const source of sources) {
        if (image) assert.equal(source, image);
        else assert.match(source, /silver_bg\.jpg/);
      }
    }
  }
  assert.deepEqual(errors, []);
});

test('a league can request SAPA approval with no ranking tier or winner points', { timeout: 35000 }, async t => {
  const { page, errors, step } = await openHostBuilder(t, { league: true });
  assert.equal(await page.evaluate(() => window.full.form.points_breakdown), '');
  await page.evaluate(() => {
    window.full.setForm(prev => ({ ...prev, event_name: 'Winter league', description: '<p>League rules</p>',
      start_date: '2027-06-01', end_date: '2027-07-31', registration_opens_at: '2027-05-01T09:00',
      registration_closes_at: '2027-05-31T09:00', city: 'Cape Town', venues: ['Fixture courts'],
      contact_details: 'Host', organiser_email: 'host@example.test' }));
    window.full.updateDivision(window.full.divisions[0]._key, { name: 'Open', gender: 'Mixed', entry_fee: '150' });
    window.full.addDivision();
    window.full.handleSanctionRequestedChange(true);
  });
  await page.waitForFunction(() => window.full.reviewIssues.errors.includes('Select a federation for sanctioning'));
  await page.evaluate(() => {
    window.full.updateDivision(window.full.divisions[1]._key, { name: 'Ladies', gender: 'Ladies', entry_fee: '150', license_required: true });
    window.full.handleFederationChange('sapa');
  });
  await page.waitForFunction(() => window.full.selectedFederationIsSapa);
  assert.deepEqual(await page.evaluate(() => window.full.reviewIssues.errors), []);
  await page.evaluate(() => window.full.handleSapaStatusChange('Major'));
  await page.waitForFunction(() => window.full.form.points === '2600' && window.full.form.points_breakdown);
  assert.equal(await page.evaluate(() => window.full.divisions[0].license_required), true);
  await page.evaluate(() => window.showBuilder(true));
  await step('Federation');
  await step('Federation Sanctioning');
  const tier = 'button[aria-label="SAPA tier"]';
  await page.click(tier);
  const options = '[role="listbox"][aria-label="SAPA tier"] [role="option"]:not([aria-disabled])';
  assert.deepEqual(await page.$$eval(options, rows => rows.map(row => row.firstChild.textContent)),
    ['None', 'Bronze', 'Silver', 'Gold', 'Super Gold', 'Major']);
  await page.locator(options).click();
  assert.equal(await page.$eval(tier, el => el.textContent), 'None');
  await step('Review & Publish');
  await page.click('button[title="Submit for federation approval"]');
  await page.waitForFunction(() => window.writes.length === 3);
  const [calendar, division, manual] = await page.evaluate(() => window.writes);
  assert.equal(calendar.row.is_league, true);
  assert.equal(calendar.row.sapa_status, 'None');
  assert.equal(calendar.row.federation_id, 'sapa');
  assert.equal(calendar.row.federation_sanction_status, 'pending');
  assert.equal(calendar.row.points, null);
  assert.equal(calendar.row.organiser_badge_text, '');
  assert.equal(calendar.row.points_breakdown, '');
  assert.equal(calendar.row.description, '<p>League rules</p>');
  assert.equal(division.row.ranking_tier_id, null);
  assert.equal(division.row.license_required, false);
  assert.equal(manual.row.license_required, true);
  assert.deepEqual(errors, []);
});

test('host builders route Bronze and Silver for review and the quick event banner replaces the share link', { timeout: 35000 }, async t => {
  const { page, errors, step } = await openHostBuilder(t);
  for (const [tier, status] of [['Silver', 'pending'], ['Bronze', 'pending']]) {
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
  assert.equal(await page.$$eval('#quick-event-sapa option', options => options.some(o => ['Gold','Super Gold','Major'].includes(o.value))), false);
  assert.equal(await page.$eval('#quick-event-division', el => el.value), '');
  await page.click('footer button:last-child');
  await page.waitForSelector('#quick-event-division + [aria-invalid="true"]:focus');
  await page.click('#quick-event-division + .ap-select-trigger');
  await page.type('.ap-select-popover.is-open input', "Men's Advanced");
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#quick-event-division').value === "Men's Advanced");
  await page.select('#quick-event-sapa', 'Silver');
  await page.waitForSelector('#quick-event-category');
  await page.select('#quick-event-category', '1');
  await page.click('nav button:last-child');
  await page.waitForFunction(() => document.body.innerText.includes('Submit for SAPA review'));
  await page.click('footer button:last-child');
  await page.waitForSelector('#quick-event-success-title');
  const banner = await page.$eval('.organiser-review-banner[role="status"]', el => el.innerText);
  assert.match(banner, /Under review by SAPA/);
  assert.match(banner, /Fixture Open/);
  assert.doesNotMatch(await page.$eval('body', el => el.innerText), /copy the link|event link/i);
  const [calendar, division] = await page.evaluate(() => window.writes);
  assert.equal(calendar.row.allow_payments_after_close, false);
  assert.equal(calendar.row.sanction_status, 'pending');
  assert.equal(calendar.row.is_visible, false);
  assert.equal(calendar.row.sapa_status, 'Silver');
  assert.equal(division.row.ranking_tier_id, 1);
  assert.deepEqual([division.row.name, division.row.gender, division.row.age_category], ["Men's Advanced", 'Men', 'Open']);
  assert.deepEqual(errors, []);
});

test('Men’s 40+ shows its own standings while retaining the selected SAPA points scale', { timeout: 35000 }, async t => {
  const { page, step, errors } = await openHostBuilder(t, { platform: true });
  await page.evaluate(() => {
    window.full.setForm(form => ({ ...form, sapa_status: 'Gold', start_date: '2027-01-17' }));
    const key = window.full.divisions[0]._key;
    window.full.updateDivision(key, { name: 'Masters', gender: 'Men', age_category: '40+',
      ranking_tier_id: 'gold', ranking_category: '1' });
    window.full.setExpandedDivisionKey(key);
  });
  await page.waitForFunction(() => window.full.divisions[0].age_category === '40+');
  await page.evaluate(() => window.showBuilder(true));
  await step('Divisions');
  const scale = 'button[aria-label="Points scale"]';
  await page.waitForSelector(scale);
  assert.match(await page.$eval('body', el => el.innerText), /Men’s 40\+ only/);
  assert.equal(await page.$eval(scale, el => el.textContent), 'Open');
  await page.click(scale);
  await stepOption('Advanced');
  await page.evaluate(() => window.showBuilder(false));
  await page.waitForFunction(() => window.full.divisions[0].ranking_category === '2');
  const saved = await page.evaluate(() => window.full.divisionRecord(window.full.divisions[0], 0));
  assert.deepEqual([saved.gender, saved.age_category, saved.ranking_category], ['Men', '40+', 2]);
  await page.evaluate(() => window.showBuilder(true));
  for (const [field, value] of [['Gender', 'Mixed'], ['Gender', 'Men'], ['Age category', 'Open']]) {
    await page.click('button[aria-label="' + field + '"]');
    await stepOption(value);
    const isForty = value === 'Men';
    await page.waitForSelector(isForty ? scale : 'button[aria-label="Ranking category"]');
    assert.equal(await page.evaluate(() => document.body.innerText.includes('Men’s 40+ only')), isForty);
  }
  assert.deepEqual(errors, []);

  async function stepOption(text) {
    await page.evaluate(text => [...document.querySelectorAll('.is-open [role="option"]')]
      .find(option => option.textContent === text).click(), text);
  }
});

test('a host selects a separate SAPA category for each division before sending the private draft', { timeout: 35000 }, async t => {
  const { page, errors, step } = await openHostBuilder(t);
  await page.waitForFunction(() => window.full.federations.length);
  await page.evaluate(() => {
    window.full.setForm(prev => ({ ...prev, event_name: 'Coastal Open', start_date: '2027-06-01', end_date: '2027-06-02',
      registration_opens_at: '2027-05-01T09:00', registration_closes_at: '2027-05-31T09:00', city: 'Cape Town',
      venues: ['Fixture courts'], contact_details: 'Host', organiser_email: 'host@example.test' }));
    window.full.updateDivision(window.full.divisions[0]._key, { name: 'Open', gender: 'Mixed', entry_fee: '150' });
    window.full.addDivision();
    window.full.handleSapaStatusChange('Bronze');
  });
  await page.waitForFunction(() => window.full.divisions.length === 2 && window.full.form.sapa_status === 'Bronze');
  await page.evaluate(() => window.full.updateDivision(window.full.divisions[1]._key,
    { name: 'Ladies', gender: 'Ladies', entry_fee: '150' }));
  await page.waitForFunction(() => window.full.reviewIssues.errors.some(message => message.includes('category for Open')));
  await page.evaluate(() => window.showBuilder(true));
  await step('Divisions');
  const control = 'select[aria-label="SAPA category for Open"]';
  await page.waitForSelector('button[title="Edit"]');
  if (!await page.$(control)) await page.click('button[title="Edit"]');
  await page.waitForSelector(control);
  assert.deepEqual(await page.$$eval(control + ' option', nodes => nodes.map(n => n.textContent)),
    ['Choose a category', 'Category 1 · Open', 'Category 2 · Advanced', 'Category 3 · Intermediate']);
  await page.select(control, '1');
  await page.evaluate(() => window.showBuilder(false));
  await page.waitForFunction(() => window.full.divisions[0].requested_ranking_category === '1');
  assert.match((await page.evaluate(() => window.full.reviewIssues.errors)).join(' '), /category for Ladies/);
  await page.evaluate(() => window.full.updateDivision(window.full.divisions[1]._key, { requested_ranking_category: '3' }));
  await page.waitForFunction(() => window.full.divisions[1].requested_ranking_category === '3');
  assert.deepEqual(await page.evaluate(() => window.full.reviewIssues.errors), []);
  await page.evaluate(() => {
    const from = window.client.from;
    window.client.from = table => {
      const query = from(table);
      query.update = row => {
        window.writes.push({ table, row });
        query.maybeSingle = async () => ({ data: { ...row, sapa_sanction_key: 'review' } });
        return query;
      };
      return query;
    };
    window.showBuilder(true);
  });
  await step('Review & Publish');
  await page.click('button[title="Submit for SAPA review"]');
  await page.waitForFunction(() => window.writes.length === 4);
  const [draft, first, second, final] = await page.evaluate(() => window.writes);
  assert.equal(draft.row.federation_id, 'sapa');
  assert.equal(draft.row.sanction_status, 'draft');
  assert.equal(draft.row.is_visible, false);
  assert.deepEqual([first.row.requested_ranking_category, second.row.requested_ranking_category], [1, 3]);
  assert.equal('ranking_tier_id' in first.row || 'ranking_category' in second.row, false);
  assert.equal(final.row.federation_sanction_status, 'pending');
  assert.equal(final.row.is_visible, false);
  assert.deepEqual(errors, []);
});
