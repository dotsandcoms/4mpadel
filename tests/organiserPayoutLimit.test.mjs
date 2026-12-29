import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { payoutRequestRules } from '../src/pages/admin-preview/settlementReview.js';

test('completion releases only the balance left after prior payments and reserves, subject to holds', () => {
  const settlement = { dueBeforeInterim: 1900, interimPaid: 600, dueToOrg: 1300, availableForPayout: 1300, issues: [] };
  const complete = { stage: 'Complete', days: 0, hold: null };
  assert.equal(payoutRequestRules({ stage: 'Live', hold: null }, settlement).canRequest, false);
  assert.equal(payoutRequestRules(complete, settlement).maxRequestable, 1300);
  assert.equal(payoutRequestRules(complete, { ...settlement, availableForPayout: 1150 }).maxRequestable, 1150);
  assert.equal(payoutRequestRules(complete, { ...settlement, dueToOrg: 0 }).maxRequestable, 0);
  assert.equal(payoutRequestRules(complete, { ...settlement, issues: ['Check receipt'] }).maxRequestable, 0);
  for (const state of [null, { ...complete, hold: 'results' }, { ...complete, sapa: true, hold: 'signoff' }]) {
    assert.equal(payoutRequestRules(state, settlement).maxRequestable, 0);
  }
});

test('an organiser can request the whole balance on completion without an authenticator', { timeout: 30000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'offline', setup(builder) {
      builder.onResolve({ filter: /supabaseClient/ }, () => ({ path: 'client', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const supabase = window.client;' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import Payouts from './src/pages/admin-preview/PayoutRequestWorkspace.jsx';
      const root = createRoot(document.getElementById('app'));
      const session = { user: { id: 'owner' } };
      const permissions = { orgs: [{ id: 'club', member_role: 'owner' }] };
      let revision = 0;
      window.show = () => root.render(<Payouts key={++revision} client={window.client} session={session}
        scopeId="org:club" permissions={permissions} initialEventId={42} />);
      window.show();
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.setContent('<div id="app"></div>');
  await page.evaluate(() => {
    Date.now = () => Date.parse('2026-12-24T12:00:00+02:00');
    crypto.randomUUID ??= () => '00000000-0000-4000-8000-000000000001';
    const event = { id: 42, organisation_id: 'club', is_manual: true, event_name: 'Open',
      start_date: '2026-12-24', end_date: '2026-12-24', entry_fee: 2000, organiser_fee_bps: 500 };
    const entry = { id: 'r', event_id: 42, email: 'entry@example.test', division: 'Open', status: 'registered', payment_status: 'paid' };
    const payment = { id: 'p', event_id: 42, reference: 'REGEV-42-p', status: 'success', amount: 2000,
      payment_method: 'paystack', payment_type: 'event_entry_fee', metadata: { registration_id: 'r', email: entry.email } };
    window.state = { event_id: 42, stage: 'Live', sapa: false, hold: null };
    window.requests = [];
    window.client = {
      auth: { getUser: async () => ({ data: { user: { id: 'owner' } } }) },
      functions: { invoke: async (name, { body }) => {
        if (name === 'send-email') window.notification = body;
        return { data: {} };
      } },
      from: () => ({
        select() { return this; }, eq() { return this; }, order() { return this; },
        single: () => ({ data: event }), range: () => ({ data: [event] }),
      }),
      rpc(name, args) {
        if (name === 'event_settlement_status') return { data: [structuredClone(window.state)] };
        if (name === 'event_finance_overview_source') return { data: {
          events: [event], registrations: [entry], payments: [payment], divisions: [], refunds: [],
        } };
        if (name === 'organisation_banking') {
          if (args.p_action === 'summary') return { data: { saved: true, bank_name: 'Bank', last_four: '1234', version: 1 } };
          if (args.p_action === 'list') return { data: { requests: structuredClone(window.requests) } };
          if (args.p_action === 'request') {
            window.requests.push({ id: args.p_data.request_id, event_id: args.p_data.event_id, amount: args.p_data.amount,
              event_name: event.event_name, created_at: new Date(Date.now()).toISOString(), last_four: '1234', status: 'pending' });
            return { data: { request_id: args.p_data.request_id } };
          }
        }
        if (name === 'log_event_activity') { window.logged = args.p_details; return { data: {} }; }
        throw Error('Unexpected operation');
      },
    };
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  const amount = '.po-settlement input[type=number]';
  const liveAmount = await page.waitForSelector(amount);
  assert.equal(await page.$eval(amount, input => input.max), '950');
  assert.match(await page.$eval('.po-guidance', node => node.textContent), /50%/);
  await page.evaluate(() => { Object.assign(window.state, { stage: 'Complete', days: 0 }); window.show(); });
  await page.waitForFunction(input => !input.isConnected, {}, liveAmount);
  await page.waitForSelector(amount);
  assert.equal(await page.$eval(amount, input => input.max), '1900');
  assert.doesNotMatch(await page.$eval('.po-guidance', node => node.textContent), /50%/);
  await page.type(amount, '1900.01');
  assert.equal(await page.$eval(amount, input => input.validity.rangeOverflow), true);
  await page.click('.po-settlement form button[type=button]');
  assert.equal(await page.$eval(amount, input => input.value), '1900');
  async function confirm() {
    await page.click('.po-settlement input[type=checkbox]');
    await page.click('.po-settlement button[type=submit]');
    const send = '.po-banking .lw-review .ap-primary';
    await page.waitForSelector(send);
    assert.equal(await page.$eval(send, button => button.textContent), 'Send payout request');
    assert.match(await page.$eval('.lw-review', panel => panel.textContent), /Bank · Account ending 1234/);
    assert.equal(await page.$('[aria-label="Authenticator verification"]'), null);
    assert.deepEqual(await page.evaluate(() => window.requests), []);
    await page.click(send);
  }
  // Reopening between display and confirmation must restore the lower limit.
  await page.evaluate(() => { window.state.stage = 'Live'; });
  await confirm();
  await page.waitForFunction(() => document.body.innerText.includes('available payout changed'));
  assert.deepEqual(await page.evaluate(() => window.requests), []);
  await page.waitForSelector(amount + '[max="950"]');
  await page.evaluate(() => { window.state.stage = 'Complete'; });
  await page.click('.po-history header button');
  await page.waitForSelector(amount + '[max="1900"]');
  await confirm();
  await page.waitForFunction(() => window.logged);
  assert.deepEqual(await page.evaluate(() => window.requests.map(row => row.amount)), [1900]);
  assert.equal(await page.evaluate(() => window.logged.requestPhase), 'final');
  assert.equal(await page.evaluate(() => window.notification.template), 'organiser_payout_request');
  assert.deepEqual(await page.evaluate(() => window.notification.variables), {
    payoutRequestId: await page.evaluate(() => window.requests[0].id),
  });
  await page.waitForFunction(() => document.querySelector('.po-guidance')?.textContent.includes('awaiting approval'));
  assert.equal(await page.$(amount), null);
  assert.deepEqual(errors, []);
});
