import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('platform payout queue identifies pending requests and opens the correct organisation, event and history row', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'payout-fixture', setup(builder) {
      builder.onResolve({ filter: /supabaseClient|PreviewAuthenticator/ }, args => ({ path: args.path, namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const supabase = window.client, FreshPreviewVerification = () => null;' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import Payouts from './src/pages/admin-preview/PayoutsWorkspace.jsx';
      const root = createRoot(document.getElementById('app'));
      const session = { user: { id: 'admin' } };
      window.show = (count, role='super_admin', ids='a,b') => root.render(
        <Payouts session={session} scopeId="all" permissions={{role}} pendingCount={count} pendingRevision={ids} />
      );
      window.show(2);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setContent('<!DOCTYPE html><div class="ap-root"><div id="app" class="ap-app"></div></div>');
  await page.evaluate(() => {
    window.calls = [];
    window.orgs = [{id:'north', name:'North Padel'}, {id:'south', name:'South Padel'}];
    window.rows = {
      north: [{id:'a', event_id:9, event_name:'Winter Open', amount:4500, created_at:'2026-06-12T12:00:00Z', status:'pending'}],
      south: [
        {id:'old', event_id:12, event_name:'Prior Cup', amount:200, created_at:'2026-03-10T12:00:00Z', status:'paid'},
        {id:'b', event_id:23, event_name:'Summer Series Finals', amount:11850, created_at:'2026-04-19T22:30:00Z', status:'pending'},
      ],
    };
    window.client = {
      auth: { getUser: async () => ({ data: { user:{ id:'admin' } } }) },
      functions: { invoke: async name => {
        if (name !== 'event-cash-receipts') throw Error('Unexpected operation');
        return { data:{} };
      } },
      from(table) {
        return {
          select() { return this; }, order() { return this; },
          eq(field, value) { this[field] = value; return this; },
          single() {
            window.loaded = [this.organisation_id, this.id];
            return { data:{id:this.id, organisation_id:this.organisation_id, is_manual:true, start_date:'2026-02-01'} };
          },
          range() {
            const data = table === 'organisations' ? window.orgs : (window.rows[this.organisation_id] || []).map(row => ({id:row.event_id,event_name:row.event_name}));
            return { data, abortSignal() { return this; } };
          },
        };
      },
      rpc(name, {p_action, p_org_id, p_event_ids}) {
        if (name === 'event_settlement_status') return { data:p_event_ids.map(event_id => ({
          event_id, stage:'Complete', days:3, sapa:event_id === 23, hold:event_id === 23 ? 'signoff' : null,
        })) };
        if (name === 'event_finance_overview_source') {
          return { data:{ events:[{id:p_event_ids[0]}], registrations:[], payments:[], divisions:[], refunds:[] } };
        }
        window.calls.push([name, p_action, p_org_id]);
        if (window.offline) return { error: { message:'Unavailable' } };
        if (p_action === 'summary') return { data:{ saved:false } };
        if (p_action === 'list') return { data:{ can_process:true, requests:window.rows[p_org_id].map(row => ({...row,last_four:'1234'})) } };
        throw Error('Unexpected payout action');
      },
    };
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  const button = '[aria-label="Payout views"] button:last-child';
  await page.waitForSelector(button + ' .ap-tab-count');
  assert.equal(await page.$eval(button + ' .ap-tab-count', node => node.textContent), '2 pending');
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await page.click(button);
  await page.waitForSelector('.po-queue li:nth-child(2)');
  const queue = await page.$eval('.po-queue', node => node.innerText);
  assert.match(queue, /Summer Series Finals[\s\S]*South Padel[\s\S]*20 Apr 2026[\s\S]*11\s?850/);
  assert.doesNotMatch(queue, /Prior Cup|1234/);
  await page.click('.po-queue li button');
  await page.waitForSelector('.po-totals');
  assert.deepEqual(await page.evaluate(() => window.loaded), ['south',23]);
  const held = await page.$eval('tr[data-highlighted="true"]', row => row.textContent);
  assert.match(held, /sign off the SAPA results/);
  assert.doesNotMatch(held, /Mark paid/);
  assert.match(held, /Cancel request/);
  assert.match(await page.$eval('tr[data-highlighted="true"]', node => node.textContent), /Summer Series Finals/);
  assert.deepEqual(await page.evaluate(() => window.calls.map(call => call[1])), ['list','list','summary','list']);
  await page.click('.po-queue li:last-child button');
  await page.waitForFunction(() => document.querySelector('tr[data-highlighted="true"]')?.textContent.includes('Winter Open'));
  await page.waitForSelector('.po-totals');
  assert.deepEqual(await page.evaluate(() => window.loaded), ['north',9]);
  assert.match(await page.$eval('tr[data-highlighted="true"]', row => row.textContent), /Mark paid/);
  await page.evaluate(() => window.show(0));
  await page.waitForFunction(() => !document.querySelector('.ap-tab-count') && document.body.innerText.includes('No payout requests are waiting'));
  await page.evaluate(() => { window.offline = true; window.show(2); });
  await page.waitForSelector('.po-queue [role="alert"]');
  assert.equal(await page.$('.po-queue li'), null);
  await page.evaluate(() => window.show(2,'organiser'));
  await page.waitForFunction(() => !document.querySelector('.po-queue'));
  assert.equal(await page.$('[aria-label="Payout views"]'), null);
  assert.deepEqual(errors, []);
});
