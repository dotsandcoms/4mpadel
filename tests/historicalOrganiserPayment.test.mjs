import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('Super Admin records a past external transfer once while normal payouts stay on hold', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, outdir: 'dist', platform: 'browser', jsx: 'automatic',
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'offline', setup(builder) {
      builder.onResolve({ filter: /supabaseClient/ }, () => ({ path: 'client', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const supabase = window.client;' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import './src/pages/AdminPreview.css';
      import Payouts from './src/pages/admin-preview/PayoutsWorkspace.jsx';
      const root = createRoot(document.getElementById('app'));
      const session = { user: { id: 'actor' } };
      let key = 0;
      window.show = (role='super_admin') => root.render(<Payouts key={++key} session={session}
        scopeId={role === 'super_admin' ? 'all' : 'org:club'}
        permissions={{role, orgs:[{id:'club',member_role:'owner'}]}}
        initialEventId={42} initialOrganisationId="club" client={window.client} />);
      window.show();
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setViewport({ width: 1280, height: 900 });
  await page.setContent('<!DOCTYPE html><div class="ap-root" style="display:block"><main id="app" class="ap-main"></main></div>');
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.evaluate(() => {
    const event = { id:42, event_name:'Past Open', is_manual:true, finance_managed:true, organisation_id:'club',
      start_date:'2025-02-01', end_date:'2025-02-02', entry_fee:4000, organiser_interim_payments:null };
    const entry = { id:'r', event_id:42, full_name:'Player', email:'player@example.test', division:'Open', status:'registered', payment_status:'paid' };
    const payment = { id:'p', reference:'REGEV-42-p', event_id:42, payment_type:'event_entry_fee', status:'success',
      amount:4000, payment_method:'paystack', metadata:{registration_id:entry.id,email:entry.email} };
    window.calls = [];
    window.state = {event_id:42,stage:'Complete',days:5,sapa:true,draws:0,hold:'results'};
    window.request = {id:'original',event_id:42,organisation_id:'club',event_name:'Past Open',
      created_at:'2025-02-03',amount:3800,last_four:'1234',status:'cancelled'};
    window.client = {
      auth:{ getUser:async () => ({data:{ user:{id:'actor'} }}) },
      functions:{ invoke:async name => {
        window.calls.push(name);
        if (name !== 'event-cash-receipts') throw Error('Unexpected message or side effect');
        return {data:{}};
      }},
      from(table) {
        const rows = table === 'organisations' ? [{id:'club',name:'Historic Club'}] : [event];
        return {
          select() { return this; }, order() { return this; }, eq() { return this; },
          single() { return {data:structuredClone(event)}; },
          range(start,end) { return {data:structuredClone(rows.slice(start,end+1)), abortSignal() {return this;}}; },
        };
      },
      async rpc(name,args) {
        if (name === 'organisation_banking') {
          if (args.p_action === 'summary') return {data:{saved:true,bank_name:'Example Bank',last_four:'1234'}};
          if (['list','list_payouts'].includes(args.p_action)) return {data:{can_process:true,requests:[structuredClone(window.request)]}};
        }
        if (name === 'event_settlement_status') return {data:[structuredClone(window.state)]};
        if (name === 'event_finance_overview_source') return {data:{events:[{...structuredClone(event),organiser_fee_bps:500}],
          registrations:[entry],payments:[payment],divisions:[],refunds:[]}};
        if (name === 'historical_payment_reference' && args.p_event_id === 42 && args.p_record_id === 'saved') return {data:'EFT-42'};
        window.calls.push([name,args]);
        if (name !== 'record_historical_organiser_payment') throw Error('Unexpected RPC');
        if (window.stale) return {error:{code:'40001'}};
        const row = {source:'historical',id:'saved',amount:args.p_amount,paid_at:args.p_paid_at,note:'Historical payment'};
        event.organiser_interim_payments = [row];
        return {data:row};
      },
    };
  });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  const dialog = 'dialog.po-historical';
  const submit = dialog+' button[type="submit"]';
  const open = '.po-settlement .po-section-header button';
  await page.waitForSelector(open);
  assert.match(await page.$eval('.po-guidance', el => el.innerText), /Confirm the results/);
  assert.equal(await page.$('.po-settlement input[type="number"]'),null);
  assert.match(await page.$eval('[data-field="dueToOrg"]', el => el.innerText), /3\s?800,00/);
  async function reviewPayment(reference) {
    await page.click(open);
    await page.waitForSelector(dialog+'[open]');
    await page.type(dialog+' [name="amount"]','2500,50');
    await page.type(dialog+' [name="reference"]',reference);
    assert.equal(await page.$eval(submit, b=>b.disabled),true);
    await page.$eval(dialog+' [name="paidAt"]', el => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'2025-02-10');
      el.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await page.click(submit);
    await page.waitForSelector(dialog+' .ap-payment-person');
  }
  await reviewPayment(' EFT-42 ');
  assert.match(await page.$eval(dialog, el => el.innerText), /2\s?500,50[\s\S]*2025-02-10[\s\S]*EFT-42[\s\S]*1\s?299,50/);
  await page.click(dialog+' footer .ap-secondary');
  assert.equal(await page.$eval(dialog+' [name="reference"]',el=>el.value.trim()),'EFT-42');
  await page.setViewport({width:360,height:750});
  assert.equal(await page.$eval(dialog, el => el.scrollWidth<=el.clientWidth),true);
  await page.click(submit);
  await page.waitForSelector(dialog+' .ap-payment-person');
  await page.click(submit);
  await page.waitForSelector(dialog+' [role="status"]');
  await page.click(submit);
  await page.waitForFunction(() => document.querySelector('.po-settlement summary')?.innerText.includes('(1)'));
  assert.match(await page.$eval('[data-field="dueToOrg"]', el => el.innerText),/1\s?299,50/);
  assert.match(await page.$eval('[data-field="interimPaid"]', el => el.innerText),/2\s?500,50/);
  assert.match(await page.$eval('.po-history', el => el.innerText),/Cancelled/);
  assert.equal(await page.$('.po-settlement details button'),null);
  assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call !== 'event-cash-receipts')), [
    ['record_historical_organiser_payment',{p_event_id:42,p_organisation_id:'club',p_amount:2500.50,
      p_paid_at:'2025-02-10',p_reference:'EFT-42',p_expected_payments:[]}],
  ]);
  // A different admin updated the ledger after the review was opened.
  await page.evaluate(() => { window.stale = true; });
  await reviewPayment('EFT-43');
  assert.match(await page.$eval(dialog, el => el.innerText),/already exists[\s\S]*exceeds the balance/);
  await page.click(submit);
  await page.waitForFunction(() => document.querySelector('dialog.po-historical')?.innerText.includes('Payout history changed'));
  await page.click(submit);
  await page.waitForSelector(open);
  assert.match(await page.$eval('[data-field="dueToOrg"]', el => el.innerText),/1\s?299,50/);
  await page.click('[data-tour-tab="Recorded payouts"]');
  await page.waitForSelector('[aria-label="View payout details for Past Open"]');
  assert.doesNotMatch(await page.$eval('body', el=>el.innerText),/EFT-42/);
  await page.click('[aria-label="View payout details for Past Open"]');
  await page.waitForFunction(() => document.querySelector('.fo-ledger-drawer')?.innerText.includes('EFT-42'));
  await page.keyboard.press('Escape');
  for (const scenario of ['owner','active','draw','today']) {
    await page.evaluate(mode => {
      window.request.status = mode==='active' ? 'approved':'cancelled';
      window.state.draws = mode==='draw' ? 1 : 0;
      window.state.days = mode==='today' ? 0 : 5;
      window.show(mode==='owner' ? 'owner':'super_admin');
    },scenario);
    await page.waitForSelector('.po-totals');
    assert.equal(await page.$(open),null,scenario);
  }
  assert.deepEqual(errors, []);
});
