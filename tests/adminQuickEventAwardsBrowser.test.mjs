import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('Quick Event awards review complete standings and never send player IDs or points', async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, outdir: 'fixture', jsx: 'automatic',
    stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
      import {createRoot} from 'react-dom/client';
      import './src/pages/AdminPreview.css';
      import QuickEventAwards from './src/pages/admin-preview/QuickEventAwards.jsx';
      const entries = [{id:'r1',members:[{name:'Alex',id:'20'}]},{id:'r2',members:[{name:'Sam',id:'30'}]},
        {id:'r3',members:[{name:'Lee',id:'40'}]}];
      window.calls = [];
      const client = {rpc: async (name, args) => {
        window.calls.push({name, args});
        if (window.fail) return {error:{code:'PGRST202'}};
        if (args.p_places?.r1==='2') return {error:{code:'P0001',message:'Resolve ties first.'}};
        const state = args.p_expected ? 'awarded' : args.p_places || window.draw ? 'review' : 'ready';
        return {data: {state, entries, version: state === 'review' ? 'reviewed' : null,
          awards:entries.map((e,i)=>({...e.members[0],place:i+1,points:[120,72,43][i]})),
          format:'Americano',method:window.draw?'americano':'official_standings',
          divisionName:'Open',eventName:'Fictional Quick',category:2,tier:'Bronze'}};
      }};
      createRoot(document.querySelector('main')).render(<QuickEventAwards client={client}
        event={{id:71,sapa_status:'Bronze'}} />);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setRequestInterception(true);
  page.on('request', r => r.abort().catch(() => {}));
  await page.setContent('<style>body{margin:0}.ap-root{display:block!important;padding:14px}</style><div class="ap-root"><main class="ap-command-centre-grid ap-live-event-grid"></main></div>');
  await page.addStyleTag({ content: outputFiles.find(f => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: outputFiles.find(f => f.path.endsWith('.js')).text });
  const click = selector => page.$eval('.ap-quick-award ' + selector, b => b.click());
  await page.waitForSelector('.ap-quick-award');
  await page.evaluate(() => { window.fail = true; });
  await click('button');
  await page.waitForSelector('[role=alert]');
  await page.evaluate(() => { window.fail = false; });
  await click('button');
  const fill = async values => page.$$eval('.ap-enter-places input', (inputs, places) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    inputs.forEach((field, i) => {
      setValue.call(field, places[i]);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }, values);
  await page.waitForSelector('.ap-enter-places input');
  assert.equal(await page.$eval('.ap-primary', el => el.disabled), true);
  await fill(['2','2','3']);
  await click('.ap-primary');
  await page.waitForSelector('[role=alert]');
  await fill(['1','2','3']);
  await click('.ap-primary');
  await page.waitForSelector('.ap-places');
  for (const width of [390, 1280]) {
    await page.setViewport({width, height:750});
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await click('.ap-secondary');
  await page.waitForSelector('.ap-enter-places');
  assert.deepEqual(await page.$$eval('input', els => els.map(el => el.value)), ['1','2','3']);
  await click('.ap-primary');
  await page.waitForSelector('.ap-places');
  assert.equal(await page.evaluate(() => window.calls.some(c => c.args.p_expected)), false);
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1).args), {
    p_event_id:71, p_places:{r1:'1',r2:'2',r3:'3'},
  });
  await click('.ap-secondary');
  await click('.ap-secondary');
  await page.evaluate(() => { window.draw = true; });
  await click('button');
  await page.waitForSelector('.ap-places');
  assert.equal(await page.$('input'), null);
  await click('.ap-primary');
  await page.waitForFunction(() => document.body.innerText.includes('Points awarded'));
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), {
    name:'admin_quick_event_standings', args:{p_event_id:71,p_expected:'reviewed'},
  });
  assert.deepEqual(await page.$$eval('.ap-places strong', els => els.map(el => el.textContent)), ['120','72','43']);
  assert.equal(await page.$('button'), null);
});
