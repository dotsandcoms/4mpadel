import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const hosts = ['11111111-2222-4333-8444-555555555555', 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'];
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { useState } from 'react';
  import './src/pages/AdminPreview.css';
  import './src/pages/admin-preview/CalendarWorkspace.css';
  import CalendarEventApprovals from './src/pages/admin-preview/CalendarEventApprovals.jsx';

  const [firstHost, secondHost] = window.hosts;
  const event = (id, name, host, federation = null) => ({
    id, event_id_text: String(id), event_name: name, organisation_id: host,
    organisations: { id: host, name: host === firstHost ? 'Johannesburg Padel' : 'Durban Padel' },
    federation_sanction_status: federation, event_status: 'active', cancelled_at: null,
    sanction_status: 'pending', is_visible: false, start_date: '2026-12-09', entry_fee: 450,
  });
  const oldest = event(741, 'Fixture open final', firstHost);
  const exactLargeId = { ...event(9007199254740992, 'Fixture Nationals Open', firstHost), event_id_text: '9007199254740993' };
  const blocked = event(742, 'Fixture federation review', secondHost, 'pending');
  const cancelled = { ...event(743, 'Cancelled pending row', secondHost), event_status: 'cancelled' };
  const rows = [blocked, ...Array.from({ length: 29 }, (_, i) => event(801 + i, 'Fixture event ' + i, secondHost)),
    oldest, exactLargeId, cancelled, { ...event(750, 'Already reviewed', secondHost), sanction_status: 'approved' }];
  const organisations = [
    { id: firstHost, contact_email: 'review-host-a@example.invalid' },
    { id: secondHost, contact_email: 'review-host-b@example.invalid' },
  ];

  const query = table => {
    const filters = [];
    let start, end, single = false, patch = null;
    const operation = {
      select: () => operation,
      eq(column, value) { filters.push(['eq', column, value]); return operation; },
      is(column, value) { return this.eq(column, value); },
      not(column) { filters.push(['not', column, null]); return operation; },
      or() { filters.push(['not', 'event_status', 'cancelled']); return operation; },
      order: () => operation,
      range(from, to) { start = from; end = to; return operation; },
      abortSignal: () => operation,
      maybeSingle() { single = true; return operation; },
      update(value) { patch = value; return operation; },
      then(resolve, reject) {
        window.calls.push({ table, filters, patch });
        const dataset = table === 'calendar' ? rows : organisations;
        let matches = dataset.filter(row => filters.every(([mode, key, expected]) => {
          const savedValue = table === 'calendar' && key === 'id' ? row.event_id_text : row[key];
          const same = String(savedValue ?? '') === String(expected ?? '');
          return mode === 'eq' ? same : !same;
        }));
        for (const row of matches) if (patch) Object.assign(row, patch);
        const count = matches.length;
        if (start !== undefined) matches = matches.slice(start, end + 1);
        const data = matches.map(row => ({ ...row }));
        return Promise.resolve({ data: single ? data[0] || null : data, count }).then(resolve, reject);
      },
    };
    return operation;
  };

  const session = { user: { id: 'platform-fixture', email: 'reviewer@example.invalid' } };
  const client = {
    auth: { getUser: async () => ({ data: { user: session.user } }) },
    rpc: async () => ({ data: true }),
    from: query,
    functions: {
      invoke: async (name, { body }) => { window.emailCalls.push({ name, body }); return { data: {} }; },
    },
  };
  window.cancelEvent = id => { rows.find(row => row.id === id).event_status = 'cancelled'; };

  function Fixture() {
    const [reviewEventId, setReviewEventId] = useState(window.requestedEventId);
    return <CalendarEventApprovals client={client} session={session} scopeId={window.scopeId}
      reviewEventId={reviewEventId} onChooseEvent={id => { window.chosen.push(id); setReviewEventId(id); }}
      onBack={() => { window.leftQueue = true; }} onDecision={result => { window.decisions.push(result); }} />;
  }
  createRoot(document.getElementById('root')).render(<Fixture />);
`;

const queue = '[aria-label="Events waiting for approval"]';
const review = '[aria-label="Decision review"]';
const waitForText = (page, selector, expected) => page.waitForFunction((selector, expected) =>
  document.querySelector(selector)?.textContent.includes(expected), { polling: 50 }, selector, expected);

async function activate(page, name) {
  const button = await page.waitForFunction(name => [...document.querySelectorAll('button')].find(control =>
    !control.disabled && (control.textContent.trim() === name || control.getAttribute('aria-label') === name)
  ), { polling: 50 }, name);
  await button.asElement().focus();
  await page.keyboard.press('Enter');
}

test('Calendar approvals reuse the exact reviewed decision and retain the remaining queue', async t => {
  const { outputFiles } = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, outdir: 'approval-fixture', jsx: 'automatic', define: { 'import.meta.env': '{}' },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());

  async function withQueue({ requestedEventId = null, scopeId = 'all' }, check) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => { void request.abort(); });
    try {
      await page.setViewport({ width: 1100, height: 740 });
      await page.setContent('<body style="margin:0"><div class="ap-root" style="--ap-nav-width:0px"><div class="ap-app"><main class="ap-main" id="root"></main></div></div>');
      await page.evaluate(({ requestedEventId, scopeId, hosts }) => {
        Object.assign(window, { requestedEventId, scopeId, hosts, calls: [], emailCalls: [], chosen: [], decisions: [] });
      }, { requestedEventId, scopeId, hosts });
      await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
      await check(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }

  await t.test('opens an exact event outside page one, publishes it and returns to the list', () => withQueue(
    { requestedEventId: '9007199254740993' }, async page => {
      await waitForText(page, '[aria-label="Event approval review"]', 'Fixture Nationals Open');
      await page.waitForSelector(review);
      assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Fixture Nationals Open');
      assert.equal(await page.$(queue), null);
      assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call.patch)), []);
      await activate(page, 'Approve');
      if (process.env.FOURM_APPROVAL_SCREENSHOT) {
        await page.screenshot({ path: process.env.FOURM_APPROVAL_SCREENSHOT });
      }
      await activate(page, 'Confirm approval');
      await waitForText(page, queue, '31 events waiting for approval');
      assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Event approvals');
      const state = await page.evaluate(() => ({ writes: window.calls.filter(call => call.patch), emails: window.emailCalls,
        chosen: window.chosen, decisions: window.decisions }));
      assert.equal(state.writes.length, 1);
      assert.deepEqual(state.writes[0].patch, { sanction_status: 'approved', is_visible: true });
      for (const expected of [['eq','id','9007199254740993'], ['eq','organisation_id',hosts[0]], ['eq','sanction_status','pending'],
        ['eq','federation_sanction_status',null], ['eq','event_status','active'], ['eq','cancelled_at',null]]) {
        assert.ok(state.writes[0].filters.some(item => JSON.stringify(item) === JSON.stringify(expected)));
      }
      assert.deepEqual(state.chosen, [null]);
      assert.equal(state.decisions[0].targetId, '9007199254740993');
      assert.equal(state.emails[0].body.to, 'review-host-a@example.invalid');
    },
  ));

  await t.test('retains the federation approval block and requires a reason to decline', () => withQueue({}, async page => {
    await waitForText(page, queue, '32 events waiting for approval');
    await activate(page, 'Review approval for Fixture federation review');
    await waitForText(page, review, 'The federation must approve');
    assert.equal(await page.$$eval('button', buttons => buttons.find(button => button.textContent === 'Approve').disabled), true);
    await activate(page, 'Reject');
    assert.equal(await page.$$eval('button', buttons => buttons.find(button => button.textContent === 'Confirm rejection').disabled), true);
    await page.type(review + ' textarea', 'Please update the registration dates.');
    await activate(page, 'Confirm rejection');
    await waitForText(page, queue, '31 events waiting for approval');
    const [write] = await page.evaluate(() => window.calls.filter(call => call.patch));
    assert.deepEqual(write.patch, {
      sanction_status: 'rejected', rejection_notes: 'Please update the registration dates.', is_visible: false,
    });
    assert.deepEqual(await page.evaluate(() => window.chosen), ['742', null]);
  }));

  await t.test('blocks stale and tenant-only reviews before any decision is sent', async () => {
    await withQueue({ requestedEventId: '750' }, async page => {
      await waitForText(page, '[role="alert"]', 'no longer waiting');
      await page.waitForSelector(queue);
      assert.equal(await page.$(review), null);
    });
    await withQueue({ requestedEventId: '742', scopeId: 'org:' + hosts[1] }, async page => {
      await waitForText(page, '[role="alert"]', 'all-workspaces administrator');
      assert.deepEqual(await page.evaluate(() => window.calls), []);
    });
    await withQueue({ requestedEventId: '741' }, async page => {
      await page.waitForSelector(review);
      await activate(page, 'Approve');
      await page.evaluate(() => window.cancelEvent(741));
      await activate(page, 'Confirm approval');
      await waitForText(page, '[role="alert"]', 'was cancelled');
      assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call.patch)), []);
    });
  });
});
