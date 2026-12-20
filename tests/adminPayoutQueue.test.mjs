import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('platform admin approves a request and records the actual payment in separate payout stages', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'payout-fixture', setup(builder) {
      builder.onResolve({ filter: /supabaseClient/ }, args => ({ path: args.path, namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const supabase = window.client;' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import Payouts from './src/pages/admin-preview/PayoutsWorkspace.jsx';
      const root = createRoot(document.getElementById('app'));
      const session = { user: { id: 'admin' } };
      window.show = (role = 'super_admin', key = 'payouts') => {
        const pending = window.rows.filter(row => row.status === 'pending');
        root.render(<Payouts key={key} session={session} scopeId="all" permissions={{role}}
          pendingCount={pending.length} pendingRevision={pending.map(row => row.id).join(',')}
          onPayoutChange={() => window.show(role, key)} />);
      };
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
  await page.evaluate(() => {
    const organisations = [{ id:'north', name:'North Padel' }, { id:'south', name:'South Padel' }];
    window.rows = [
      { id:'a', event_id:9, event_name:'Winter Open', organisation_id:'north', amount:4500, created_at:'2026-06-12T12:00:00Z', status:'pending' },
      { id:'b', event_id:23, event_name:'Summer Series Finals', organisation_id:'south', amount:11850, created_at:'2026-04-19T22:30:00Z', status:'pending' },
      { id:'old', event_id:12, event_name:'Prior Cup', organisation_id:'south', amount:200, paid_amount:200, created_at:'2026-03-10T12:00:00Z', resolved_at:'2026-03-11T12:00:00Z', status:'paid' },
      { id:'cancelled', event_id:13, event_name:'Cancelled Cup', organisation_id:'south', amount:100, created_at:'2026-03-22T12:00:00Z', resolved_at:'2026-03-23T12:00:00Z', status:'cancelled' },
    ].map(row => ({ ...row, organisation_name:organisations.find(org => org.id === row.organisation_id).name, last_four:'1234' }));
    const events = window.rows.map(row => ({
      id:row.event_id, event_name:row.event_name, organiser_name:row.organisation_name, organisation_id:row.organisation_id,
      is_manual:true, start_date:'2026-02-01', organiser_interim_payments: row.id === 'old'
        ? [{ id:'old', request_id:'old', amount:200, paid_at:'2026-03-11' }] : [],
    }));
    window.writes = [];
    let verified = false;
    window.client = {
      auth: {
        getUser: async () => ({ data: { user:{ id:'admin' } } }),
        mfa: {
          listFactors: async () => ({ data: { totp:[{ id:'test-factor', status:'verified' }] } }),
          challengeAndVerify: async ({ factorId, code }) => {
            verified = factorId === 'test-factor' && code === '123456';
            return verified ? { data:{} } : { error:{ message:'Wrong code' } };
          },
        },
      },
      functions: { invoke: async name => {
        if (name !== 'event-cash-receipts') throw Error('Unexpected operation');
        return { data:{} };
      } },
      from(table) {
        let rows = table === 'organisations' ? organisations : events;
        return {
          select() { return this; }, order() { return this; },
          eq(field, value) {
            if (field !== 'status' || table !== 'organisations') rows = rows.filter(row => row[field] === value);
            return this;
          },
          single() {
            const [row] = rows;
            window.loaded = [row.organisation_id, row.id];
            return { data:row };
          },
          range(start, end) { return { data:rows.slice(start, end + 1), abortSignal() { return this; } }; },
        };
      },
      rpc(name, { p_action, p_org_id, p_event_ids, p_data = {} }) {
        if (name === 'event_settlement_status') return { data:p_event_ids.map(event_id => ({
          event_id, stage:'Complete', days:3, sapa:event_id === 23, hold:event_id === 23 ? 'signoff' : null,
        })) };
        if (name === 'event_finance_overview_source') {
          return { data:{ events:[{ id:p_event_ids[0] }], registrations:[], payments:[], divisions:[], refunds:[] } };
        }
        if (name !== 'organisation_banking') throw Error(`Unexpected RPC ${name}`);
        if (window.offline && p_action === 'list_payouts') return { error:{ message:'Unavailable' } };
        const requests = window.rows.filter(row => (!p_org_id || row.organisation_id === p_org_id)
          && (!p_data.event_id || row.event_id === p_data.event_id));
        if (p_action === 'summary') return { data:{ saved:false } };
        if (p_action === 'list' || p_action === 'list_payouts') return { data:{ can_process:true, requests:structuredClone(requests) } };
        if (!verified) return { error:{ message:'MFA_REQUIRED:' } };
        verified = false;
        window.writes.push([p_action, p_org_id, p_data]);
        const row = requests.find(row => row.id === p_data.request_id);
        if (p_action === 'approve' && row?.status === 'pending') {
          row.status = 'approved';
          row.approved_at = '2026-06-13T12:00:00Z';
          return { data:{ request_id:row.id, status:row.status, approved_at:row.approved_at } };
        }
        if (p_action === 'settle' && row?.status === 'approved' && Number(p_data.amount) > 0) {
          row.status = 'paid';
          row.paid_amount = Number(p_data.amount);
          row.resolved_at = '2026-06-14T12:00:00Z';
          const event = events.find(event => event.id === row.event_id);
          event.organiser_interim_payments.push({ id:row.id, request_id:row.id, amount:row.paid_amount, paid_at:'2026-06-14' });
          return { data:{ request_id:row.id, status:row.status, paid_amount:row.paid_amount, interim_payments:event.organiser_interim_payments } };
        }
        throw Error(`Unexpected payout action ${p_action}`);
      },
    };
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  const tab = label => `[aria-label="Payout views"] button[data-tour-tab="${label}"]`;
  const queue = label => `.po-queue[aria-label="${label}"]`;
  const requests = queue('Payout requests awaiting approval');
  const pending = queue('Pending payouts');
  const settled = queue('Settled payouts');
  const highlighted = 'tr[data-highlighted="true"]';
  const amountField = '.po-history input[type="number"]';
  async function clickButton(selector, label) {
    await page.waitForFunction((selector, label) => [...document.querySelectorAll(`${selector} button`)]
      .some(button => button.textContent.trim() === label && !button.disabled), {}, selector, label);
    const button = await page.evaluateHandle((selector, label) => [...document.querySelectorAll(`${selector} button`)]
      .find(button => button.textContent.trim() === label && !button.disabled), selector, label);
    await button.click();
    await button.dispose();
  }
  async function review(stage, label) {
    const button = `${stage} button[aria-label="Review ${label}"]`;
    await page.waitForSelector(button);
    await page.click(button);
    await page.waitForSelector(highlighted);
  }
  async function verify(code = '123456') {
    const panel = '[aria-label="Authenticator verification"]';
    const input = `${panel} input[name="messaging-authenticator-code"]`;
    await page.waitForSelector(input);
    await page.$eval(input, element => element.select());
    await page.type(input, code);
    await clickButton(panel, 'Verify code');
  }

  const requestsTab = tab('Payout requests');
  await page.waitForSelector(`${requestsTab} .ap-tab-count`);
  assert.equal(await page.$eval(`${requestsTab} .ap-tab-count`, node => node.textContent), '2 awaiting approval');
  await page.click(requestsTab);
  await page.waitForSelector(`${requests} li:nth-child(2)`);
  const requestQueue = await page.$eval(requests, node => node.innerText);
  assert.match(requestQueue, /Summer Series Finals[\s\S]*South Padel[\s\S]*20 Apr 2026[\s\S]*11\s?850/);
  assert.doesNotMatch(requestQueue, /Prior Cup|Cancelled Cup|1234/);

  await review(requests, 'Summer Series Finals for South Padel');
  await page.waitForSelector('.po-totals');
  assert.deepEqual(await page.evaluate(() => window.loaded), ['south',23]);
  const held = await page.$eval(highlighted, row => row.textContent);
  assert.match(held, /Summer Series Finals/);
  assert.match(held, /sign off the SAPA results/);
  assert.match(held, /Cancel request/);
  assert.doesNotMatch(held, /Record payout/);
  assert.equal(await page.$eval(highlighted, row => [...row.querySelectorAll('button')]
    .some(button => button.textContent.trim() === 'Approve payout' && !button.disabled)), false);

  await review(requests, 'Winter Open for North Padel');
  await page.waitForFunction(() => document.querySelector('tr[data-highlighted="true"]')?.textContent.includes('Winter Open'));
  await page.waitForSelector('.po-totals');
  assert.deepEqual(await page.evaluate(() => window.loaded), ['north',9]);
  await clickButton(highlighted, 'Approve payout');
  await verify('654321');
  await page.waitForFunction(() => document.body.innerText.includes('Code could not be verified'));
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await verify();
  await page.waitForFunction(selector => {
    const list = document.querySelector(`${selector} ul`);
    return list?.textContent.includes('Summer Series Finals') && !list.textContent.includes('Winter Open');
  }, {}, requests);
  assert.match(await page.$eval('.po-workspace', node => node.innerText), /Payout approved.*Pending payouts/);
  assert.deepEqual(await page.evaluate(() => window.writes), [['approve','north',{ request_id:'a' }]]);
  assert.equal(await page.$eval(`${requestsTab} .ap-tab-count`, node => node.textContent), '1 awaiting approval');
  assert.equal(await page.$eval(`${tab('Pending payouts')} .ap-tab-count`, node => node.textContent), '1 awaiting payment');

  await page.click(tab('Pending payouts'));
  await review(pending, 'Winter Open for North Padel');
  assert.doesNotMatch(await page.$eval(pending, node => node.innerText), /Summer Series Finals|Prior Cup|Cancelled Cup|1234/);
  await clickButton(highlighted, 'Record payout');
  await page.waitForSelector(amountField);
  assert.equal(await page.$eval(amountField, input => input.value), '');
  await page.type(amountField, '4250.50');
  await clickButton('.po-history', 'Review payment');
  await verify();
  await page.waitForFunction(() => document.body.innerText.includes('No approved payouts are waiting to be paid.'));
  assert.match(await page.$eval('.po-workspace', node => node.innerText), /Payment recorded.*Settled payouts/);
  assert.deepEqual(await page.evaluate(() => window.writes.map(([action, org, data]) =>
    [action, org, data.request_id, data.amount == null ? null : Number(data.amount)])), [
    ['approve','north','a',null], ['settle','north','a',4250.50],
  ]);

  await page.evaluate(() => window.show('super_admin','reloaded'));
  // Wait for the new root. The outgoing Pending view has a Settled tab too.
  await page.waitForSelector(tab('Recorded payouts') + '[aria-pressed="true"]');
  await page.click(tab('Settled payouts'));
  await page.waitForSelector(`${settled} li:nth-child(2)`);
  const settledQueue = await page.$eval(settled, node => node.innerText);
  assert.match(settledQueue, /Winter Open[\s\S]*North Padel[\s\S]*4\s?250,50/);
  assert.match(settledQueue, /Prior Cup[\s\S]*South Padel[\s\S]*200,00/);
  assert.doesNotMatch(settledQueue, /Summer Series Finals|Cancelled Cup|1234/);

  await page.click(tab('Recorded payouts'));
  const ledger = '[aria-label="Recorded organiser payouts"]';
  await page.waitForSelector(`${ledger} [aria-label="View payout details for Winter Open"]`);
  assert.match(await page.$eval(ledger, node => node.innerText), /Winter Open[\s\S]*4\s?250,50/);

  await page.evaluate(() => { window.offline = true; });
  await page.click(requestsTab);
  await clickButton(requests, 'Refresh');
  await page.waitForSelector(`${requests} [role="alert"]`);
  assert.equal(await page.$(`${requests} li`), null);
  await page.evaluate(() => window.show('organiser'));
  await page.waitForFunction(() => !document.querySelector('.po-queue'));
  assert.equal(await page.$('[aria-label="Payout views"]'), null);
  assert.deepEqual(errors, []);
});
