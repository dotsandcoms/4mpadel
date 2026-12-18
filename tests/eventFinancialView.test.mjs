import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { financialRow, financialTotals, loadSettlementStates, settlementAction } from '../src/pages/admin-preview/settlementReview.js';
import { managedEventStage } from '../src/pages/admin-preview/eventManagementCompletion.js';

test('playing dates and payment actions are independent, including at South African midnight', () => {
  const event = { start_date: '2026-12-15', end_date: '2026-12-16' };
  assert.equal(managedEventStage(event, new Date('2026-12-14T18:00Z')), 'Upcoming');
  assert.equal(managedEventStage(event, new Date('2026-12-16T21:59Z')), 'Live');
  assert.equal(managedEventStage(event, new Date('2026-12-16T22:00Z')), 'Complete');
  const state = { stage: 'Complete', hold: null };
  const settlement = { dueToOrg: 90, issues: [] };
  for (const hold of ['results', 'rankings', 'signoff', 'finish']) {
    assert.notEqual(settlementAction({ ...state, hold }, settlement).target, 'pay');
  }
  for (const problem of [{ issues: ['review'] }, { refundReserve: 15 }, { pendingAmount: 20 }, { dueToOrg: -10 }]) {
    assert.equal(settlementAction(state, { ...settlement, ...problem }).target, 'statement');
  }
  assert.equal(settlementAction(state, { ...settlement, dueToOrg: 0, interimPaid: 90 }).label, 'Settled');
  assert.equal(settlementAction(state, settlement).target, 'pay');
  assert.notEqual(settlementAction(null, settlement).target, 'pay');
});

test('only a fully repaid cancellation goes to Archive', () => {
  for (const value of [null, 'processing', 'needs_attention', 'complete']) {
    const event = { event_status: 'cancelled', cancellation_refund_status: value };
    const expected = value === 'complete' ? 'Archive' : 'Cancelled';
    assert.equal(managedEventStage(event), expected);
    assert.equal(financialRow(event, null, { stage: 'Cancelled' }).stage, expected);
  }
});

test('SAPA status requires finish, current sign-off and a fully reconciled transfer', () => {
  const state = { stage: 'Complete', sapa: true, finished_at: '2026-12-16', signed_at: '2026-12-17', hold: null };
  const paid = { issues: [], pendingAmount: 0, refundReserve: 0, interimPaid: 300, dueToOrg: 0 };
  const status = (review, amounts) => financialRow({}, { settlement: { ...paid, ...amounts } }, { ...state, ...review }).stage;
  assert.equal(status({ finished_at: null, hold: 'finish' }), 'Complete');
  assert.equal(status({ sapa: false }), 'Complete');
  assert.equal(status({ hold: 'rankings' }), 'Complete – In Review');
  assert.equal(status({ hold: 'signoff' }), 'Complete – In Review');
  assert.equal(status({}), 'Complete – Paid');
  assert.equal(status({}, { interimPaid: 0, organiserRetained: 300 }), 'Complete');
  assert.equal(financialRow({}, null, state).stage, 'Complete');
  for (const partial of [{ dueToOrg: 1 }, { dueToOrg: -1 }, { pendingAmount: 1 }, { refundReserve: 1 }, { issues: ['review'] }]) {
    assert.equal(status({}, partial), 'Complete – Pending Payout');
  }
});

test('positive balances are totalled separately from overpayments and exclude direct collections', () => {
  const settlement = { activeEntries: 3, paid4M: 2, paidClub: 1, grossEntryFees: 300, totalAmountBilled: 300,
    organiserRetained: 100, commission: 10, dueToOrg: 89.95, interimPaid: 100.05, issues: [] };
  const row = s => financialRow({}, { settlement: s }, { stage: 'Complete' });
  assert.equal(row(settlement).owing, 190);
  assert.equal(financialTotals([row(settlement), row({ ...settlement, dueToOrg: -10 })]).balance, 89.95);
  assert.equal(financialTotals([row(settlement), {}]), null);
});

test('status checks are bounded and reject incomplete or unsigned SAPA clearance', async () => {
  const calls = [];
  const client = { rpc: (name, { p_event_ids: ids }) => {
    assert.equal(name, 'event_settlement_status');
    calls.push(ids.length);
    return { data: ids.map(event_id => ({ event_id, stage: 'Complete', days: 2, sapa: false, hold: null })) };
  } };
  assert.equal((await loadSettlementStates(client, Array.from({ length: 51 }, (_, i) => i + 1))).size, 51);
  assert.deepEqual(calls, [25, 25, 1]);
  for (const data of [[], [{ event_id: 1, stage: 'Complete', days: 2, sapa: true, hold: null }]]) {
    await assert.rejects(loadSettlementStates({ rpc: () => ({ data }) }, [1]), /Incomplete settlement/);
  }
});

test('only the platform view can review, sign off and open the correct payment workspace', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, outdir: 'dist', platform: 'browser', jsx: 'automatic', loader: { '.svg': 'dataurl' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'offline', setup(builder) {
      builder.onResolve({ filter: /supabaseClient/ }, () => ({ path: 'client', namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const supabase = window.client;' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import './src/pages/AdminPreview.css';
      import Dashboard from './src/pages/admin-preview/EventManagerDashboard.jsx';
      const root = createRoot(document.getElementById('app'));
      const session = { user: { id: 'actor' } };
      const go = (target, payload) => {
        if (target === 'events') window.show(true, payload?.view === 'financial');
        else window.opened = [target, payload.event.id, payload.tab];
      };
      window.show = (admin, financial, scopeId='all') => root.render(<Dashboard client={window.client}
        events={window.events} registrations={[]} session={session} go={go} canReadSnapshots canOpenCalendar
        scopeId={scopeId} canViewFinance={admin} financialView={financial} />);
      window.show(false, true);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.setViewport({ width: 1550, height: 880 });
  await page.setContent('<!doctype html><style>body{margin:0}button{font:inherit}</style><div class="ap-root" style="display:block"><main id="app" class="ap-main"></main></div>');
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.evaluate(() => {
    window.writes = [];
    window.events = [
      ['The Invitational','Nabob Sports','2026-12-19','Gold','Upcoming','event',4000,0],
      ['Summer Open','10by20 Events','2026-12-17','Silver','Live','event',3250,0],
      ['Nabob Grand Slam','Nabob Sports','2026-12-15','Major','Complete','results',3250,0],
      ['Durban Open – Grand Tour','SAPA','2026-12-12','Gold','Complete','signoff',30000,20000],
      ['Eastern Cape Open','Eastern Cape Padel','2026-12-10','Bronze','Complete',null,24000,22800],
      ['Cape Town Classic','Cape Sports','2026-12-09','None','Complete',null,2000,0],
    ].map(([event_name, organiser_name, start_date, sapa_status, stage, hold, amount, paid], index) => ({
      id: index+1, event_name, organiser_name, start_date, sapa_status, stage, hold, amount, paid, is_manual:true,
      organisation_id: 'org', finance_managed:true, venue:index === 3 ? 'South Beach' : 'Courts',
    }));
    const get = id => window.events.find(e => e.id === id);
    window.client = {
      auth: { getUser: async () => ({ data: { user: { id:'actor', email:'admin@example.test' } } }) },
      from: () => ({ select() { return this; }, in() { return this; }, order() { return this; }, range: () => ({ data: [] }) }),
      rpc: async (name, args) => {
        if (name === 'is_super_admin' || name === 'account_is_active') return { data: true };
        if (name === 'event_settlement_status') return { data: args.p_event_ids.map(id => {
          const e = get(id);
          return { event_id: id, stage: e.stage, days: id === 3 ? 2 : id+1, sapa: e.sapa_status !== 'None',
            draws:1, ...(id === 4 ? { profile_awards: 12, finished_at: '2026-12-15' } : {}), outstanding: e.hold === 'results' ? 2 : 0, matches:28, hold:e.hold, review_key:'review-'+id,
            signed_at: !e.hold && id !== 6 ? '2026-12-16T12:15:00Z' : null };
        }) };
        if (name === 'sign_off_event_settlement') {
          window.writes.push(args);
          get(args.p_event_id).hold = null;
          return { data: { event_id: args.p_event_id, signed_at: '2026-12-16T12:15:00Z' } };
        }
        throw Error(name);
      },
      functions:{ invoke: async (name, { body }) => ({ data: { summaries: body.event_ids.map(id => {
        const { amount, paid } = get(id);
        const entries = Math.round(amount / 250);
        return { id, stats:{ entries, billed:amount, collected:amount, outstanding:0, paidCount:entries, compedCount:0,
          uniquePlayersCount:entries, licenses:{ full:entries, temp:0, none:0 } },
          settlement:{ basis:'current_registrations_v1', activeEntries:entries, grossEntryFees:amount, totalAmountBilled:amount,
            pendingAmount:0, paid4M:entries, paidClub:0, compedEntries:0, commissionBps:500, commission:amount*0.05,
            interimPaid:paid, organiserRetained:0, entryFeesRefunded:0, refundReserve:0, dueToOrg:amount*0.95-paid, issues:[] } };
      }) } }) },
    };
  });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  await page.waitForSelector('.em-table');
  assert.equal(await page.$('.em-finance,.ap-record-tabs'), null);
  await page.evaluate(() => window.show(true, true, 'org:org'));
  assert.equal(await page.$('.em-finance'), null);
  await page.evaluate(() => window.show(true, false));
  await page.waitForSelector('.em-table .em-settlement button');
  const deadline = '.em-table button[aria-label^="Registration closes in"]';
  assert.equal(await page.$eval(deadline, button => button.textContent), 'Reg closes in');
  assert.equal(await page.$eval('.em-table [data-field=money] [title="Outstanding"]', el => el.textContent), 'o/s');
  assert.equal(await page.$eval('.em-table [data-field=money] .ap-visually-hidden', el => el.textContent), 'outstanding');
  await page.setViewport({ width: 1200, height: 820 });
  assert.equal(await page.$$eval('.em-table thead button', buttons => buttons.every(button => {
    const text = button.firstChild;
    const range = document.createRange();
    return [...text.data.matchAll(/[a-z]+/ig)].every(match => {
      const start = match.index;
      range.setStart(text, start);
      range.setEnd(text, start + match[0].length);
      return range.getClientRects().length === 1;
    });
  })), true, 'headings wrap between words');
  await page.setViewport({ width: 1550, height: 880 });
  await page.click('.em-tiers summary');
  await page.click('.em-tiers input[value="Silver"]');
  await page.click('.em-tiers input[value="None"]');
  await page.waitForFunction(() => document.querySelectorAll('.em-table tbody tr').length === 2);
  await page.click('.em-tiers input[value="Bronze"]');
  await page.waitForFunction(() => document.querySelectorAll('.em-table tbody tr').length === 3);
  assert.equal(await page.$eval('.em-bronze-filter input', el => el.checked), true);
  await page.click('.em-tiers label input');
  await page.keyboard.press('Escape');
  await page.click('.em-columns summary');
  await page.click('[aria-label="Move Event tier up"]');
  assert.equal(await page.$eval('.em-table tbody tr td:nth-child(2)', el => el.dataset.field), 'tier');
  await page.click('.em-columns .em-column-choice input');
  assert.equal(await page.$('.em-table td[data-field=event]'), null);
  await page.click('.em-columns .ap-text-button');
  assert.equal(await page.$eval('.em-table tbody tr td:first-child', el => el.dataset.field), 'event');
  await page.keyboard.press('Escape');
  await page.click('.ap-record-tabs button:last-child');
  const sign = '[aria-label^="Finalise SAPA event for Durban"]';
  await page.waitForSelector(sign);
  assert.match(await page.$eval('.em-finance', n => n.innerText), /2 scores missing/);
  assert.match(await page.$eval('.em-finance', n => n.innerText), /5 days ago/);
  assert.equal(await page.$$eval('.em-finance tbody tr', rows => rows.length), 6);
  assert.equal(await page.$eval('.em-finance-cards > div:last-child strong', n => n.textContent.replace(/\s/g, '')), 'R20375');
  const search = '.em-finance [type=search]';
  await page.type(search, 'South Beach');
  assert.equal(await page.$$eval('.em-finance tbody tr', rows => rows.length), 1);
  assert.equal(await page.$eval('tfoot td:last-child', n => n.textContent.replace(/\s/g, '')), 'R8500');
  await page.focus(search);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelectorAll('.em-finance tbody tr').length === 6);
  await page.click('.em-columns summary');
  await page.click('[aria-label="Move Paid up"]');
  assert.equal(await page.$eval('.em-finance tbody tr [data-amount]', n => n.dataset.amount), 'paid');
  await page.click('.em-columns .ap-text-button');
  await page.click('.em-columns label input');
  assert.equal(await page.$('[data-amount=entries]'), null);
  await page.keyboard.press('Escape');
  await page.click('.em-finance th:last-child button');
  assert.equal(await page.$eval('.em-finance tbody tr:first-child td:first-child button', n => n.textContent), 'Eastern Cape Open');
  assert.match(await page.$eval(sign, el => el.closest('tr').innerText), /Complete – In Review/);
  await page.click(sign);
  assert.match(await page.$eval('dialog', node => node.textContent), /12 player awards/);
  const submit = 'dialog footer .ap-primary';
  assert.equal(await page.$eval(submit, n => n.disabled), true);
  await page.click('dialog label:first-of-type input');
  assert.equal(await page.$eval(submit, n => n.disabled), true);
  await page.click('dialog label:last-of-type input');
  assert.equal(await page.$eval('dialog', node => node.scrollWidth <= node.clientWidth), true);
  await page.click(submit);
  await page.waitForSelector('dialog [role=status]');
  assert.deepEqual(await page.evaluate(() => window.writes), [{ p_event_id:4, p_review_key:'review-4' }]);
  await page.click('dialog footer button');
  const pay = '[aria-label^="Pay organiser for Durban"]';
  await page.waitForSelector(pay);
  assert.equal(await page.$eval(pay, el => getComputedStyle(el).color), 'rgb(172, 52, 56)');
  assert.match(await page.$eval(pay, el => el.closest('tr').innerText), /Complete – Pending Payout/);
  await page.click(pay);
  assert.deepEqual(await page.evaluate(() => window.opened.slice(0, 2)), ['payouts', 4]);
  for (const width of [390, 320]) {
    await page.setViewport({ width, height: 844 });
    await page.waitForSelector('.em-finance .ap-mobile-sort select', { visible: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.$eval('.em-finance .pp-table-wrap', el => el.scrollWidth <= el.clientWidth), true);
    // Labels follow hidden columns, including the footer whose first cell spans four columns.
    for (const section of ['tbody', 'tfoot']) {
      assert.deepEqual(await page.$$eval(section + ' tr:first-child [data-amount]', cells =>
        cells.map(cell => cell.dataset.columnLabel)), ['Paid', 'Billed', 'Collected', 'Est. 4M fee',
        'Owing to organiser', 'Paid to organiser', 'Still owed']);
    }
  }
  await page.select('.em-finance .ap-mobile-sort select', '0:1');
  assert.equal(await page.$eval('.em-finance tbody tr:first-child td:first-child button', n => n.textContent), 'Cape Town Classic');
  await page.evaluate(() => window.show(true, false));
  await page.waitForSelector('.em-table tbody td[data-column-label="Event tier"]', { visible: true });
  assert.equal(await page.$eval('.em-directory .pp-table-wrap', el => el.scrollWidth <= el.clientWidth), true);
  const outstanding = '.em-table .em-settlement > button[aria-label*="Nabob Grand Slam"]';
  await page.waitForSelector(outstanding, { visible: true });
  assert.equal(await page.$eval(outstanding, button =>
    button.scrollWidth <= button.clientWidth && button.offsetWidth <= button.parentElement.clientWidth), true);
  await page.click('.em-columns summary');
  assert.equal(await page.$eval('.em-columns > div', el => el.scrollWidth <= el.clientWidth), true);
  await page.click('[aria-label="Move Event tier up"]');
  await page.click('.em-columns .em-column-choice input');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.em-table tbody td:first-child[data-field=tier]');
  assert.equal(await page.$eval('.em-table tbody td:first-child', el => el.dataset.columnLabel), 'Event tier');
  await page.click('.em-table .em-row-actions button');
  assert.equal(await page.evaluate(() => window.opened[0]), 'event');
  assert.deepEqual(errors, []);
});
