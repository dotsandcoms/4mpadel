import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('Quick Event awards require a reviewed entry and show each winner once', async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, outdir: 'fixture', jsx: 'automatic',
    stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
      import {createRoot} from 'react-dom/client';
      import './src/pages/AdminPreview.css';
      import QuickEventAwards from './src/pages/admin-preview/QuickEventAwards.jsx';
      const registrations = [
        {id:'r1',email:'a@example.invalid',partner_email:'b@example.invalid',full_name:'Alex',partner_name:'Sam',status:'registered'},
        {id:'r2',email:'B@example.invalid',partner_email:'a@example.invalid',full_name:'Sam',partner_name:'Alex',status:'registered'},
        {id:'r3',email:'c@example.invalid',full_name:'Withdrawn',status:'withdrawn'},
      ];
      window.calls = [];
      const client = {rpc: async (name, args) => {
        window.calls.push({name, args});
        if (window.fail) return {error:{code:'PGRST202'}};
        const state = args.p_expected ? 'awarded' : args.p_registration_id ? 'review' : 'ready';
        return {data: {state, version: state === 'review' ? 'reviewed' : null, points:120,
          winners:[{id:20, name:'Alex', points:120},{id:30,name:'Sam',points:120}],
          divisionName:'Open',eventName:'Fictional Quick',category:2,tier:'Bronze'}};
      }};
      createRoot(document.querySelector('main')).render(<QuickEventAwards client={client}
        event={{id:71,sapa_status:'Bronze'}} registrations={registrations}/>);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setRequestInterception(true);
  page.on('request', r => r.abort().catch(() => {}));
  await page.setContent('<div class="admin-preview"><main class="ap-command-centre-grid ap-live-event-grid"></main></div>');
  await page.addStyleTag({ content: outputFiles.find(f => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: outputFiles.find(f => f.path.endsWith('.js')).text });
  const click = selector => page.$eval('.ap-quick-award ' + selector, button => button.click());
  await page.waitForSelector('.ap-quick-award');
  await page.evaluate(() => { window.fail = true; });
  await click('button');
  await page.waitForSelector('[role=alert]');
  await page.evaluate(() => { window.fail = false; });
  await click('button');
  await page.waitForSelector('select');
  assert.deepEqual(await page.$$eval('option', rows => rows.map(row => row.textContent)), ['Choose a player or pair', 'Alex / Sam']);
  assert.equal(await page.$eval('.ap-primary', el => el.disabled), true);
  await page.select('select', 'r1');
  await click('.ap-primary');
  await page.waitForSelector('.ap-quick-winner');
  for (const width of [390, 1280]) {
    await page.setViewport({width, height:750});
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await click('.ap-secondary');
  await page.waitForSelector('select');
  await click('.ap-primary');
  await page.waitForSelector('.ap-quick-winner');
  assert.equal(await page.evaluate(() => window.calls.some(c => c.args.p_expected)), false);
  await click('.ap-primary');
  await page.waitForFunction(() => document.body.innerText.includes('Winner points awarded'));
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), {
    name: 'admin_quick_event_winner_points', args: { p_event_id: 71, p_registration_id: 'r1', p_expected: 'reviewed' },
  });
  assert.deepEqual(await page.$$eval('.ap-quick-winner strong', els => els.map(el => el.textContent)), ['120 points', '120 points']);
  assert.equal(await page.$('button'), null);
});
