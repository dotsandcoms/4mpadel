import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { canRequestDrawPublication, createPublicationRequest } from '../src/pages/admin-preview/drawPublication.js';

test('Quick Event publication uses the same event-scoped roles and exclusions as ordinary draws', () => {
  for (const quick of [true, false]) {
    const event = { id: 612, is_manual: true, is_quick_event: quick };
    assert.equal(canRequestDrawPublication(event, { tournamentWorkspaces: ['results'] }), false);
    for (const access of [{ canOperateHostDraw: true }, { assignedDrawScoring: true }, { tournamentWorkspaces: ['draws'] }]) {
      assert.equal(canRequestDrawPublication(event, access), true);
      for (const excluded of [{ is_league: true }, { is_weekly: true }, { is_manual: false }, { cancelled_at: '2026-12-01' }, { event_status: 'cancelled' }]) {
        assert.equal(canRequestDrawPublication({ ...event, ...excluded }, access), false);
      }
    }
  }
});

test('publication checks the workspace and actor before writing, and verifies the receipt', async () => {
  const calls = [];
  const auth = { getUser: async () => ({ data: { user: { id: 'a' } } }) };
  const client = { auth, rpc: async (...args) => { calls.push(args); return { data: {
    eventId: '1', organisationId: 'host', available: true, draws: [],
  } }; } };
  const options = { userId: 'a', scopeId: 'org:host', hostEvent: { id: 1, organisationId: 'host' } };
  const choice = { id: 'draft', review: 'a'.repeat(32), notify: false };
  const save = createPublicationRequest(client, options);
  await assert.rejects(save(2, choice, () => true), /changed/);
  await assert.rejects(save(1, choice, () => false), /changed/);
  await assert.rejects(createPublicationRequest(client, { ...options, userId: 'b' })(1, choice, () => true), /changed/);
  assert.equal(calls.length, 0);
  await assert.rejects(save(1, choice, () => true), /changed/);
  assert.deepEqual(calls[0], ['tm_draw_publication', { p_event: 1, p_organisation: 'host',
    p_draw: 'draft', p_review: choice.review, p_notify: false }]);
});

test('saved division switches keep drafts private until confirmed and allow later player alerts', async t => {
  const files = await build({
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import EventDrawWorkspace from './src/pages/admin-preview/EventDrawWorkspace.jsx';
      import './src/pages/AdminPreview.css';
      import { canRequestDrawPublication } from './src/pages/admin-preview/drawPublication.js';
      const event = {id: 7, is_manual: true, is_quick_event: true, event_name: 'The Invitational', is_visible: true};
      const draw = { id:'one', format:'knockout', status:'draft', division_id:'division', review:'initial',
        matches:1, pairings:[{round:'Final', one:'Alex / Jamie', two:'Taylor / Sam'}], notify:false };
      window.writes = [];
      async function request(eventId, choice) {
        if (choice) {
          window.writes.push(choice.notify);
          Object.assign(draw,{status:'published',notify:choice.notify,review:String(window.writes.length)});
        }
        return {eventId:'7', available:true,draws:[{...draw}]};
      }
      createRoot(document.getElementById('app')).render(<EventDrawWorkspace event={event}
        divisions={[{id:'division',name:'Intermediate'},{id:'other',name:'Advanced'}]} draws={[]}
        registrationCount={()=>4} onDrawDetails={()=>{}} publicationRequest={canRequestDrawPublication(event, {tournamentWorkspaces:['draws']}) ? request : undefined} />);
    ` },
    jsx: 'automatic', bundle: true, write: false, outdir: 'out', format: 'iife',
    loader: { '.woff2': 'empty', '.woff': 'empty' }, define: { 'import.meta.env': '{}' },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setViewport({ width: 1140, height: 740 });
  await page.setContent('<body style="margin:0"><div class="ap-root" style="display:block"><div id="app" class="ap-main" style="padding:12px"></div></div></body>');
  await page.addStyleTag({ content: files.outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.addScriptTag({ content: files.outputFiles.find(file => file.path.endsWith('.js')).text });
  const publish = 'input[role=switch][aria-label="Publish draw"]';
  const notify = 'input[role=switch][aria-label="Send push notifications"]';
  const button = '.draw-release button';
  await page.waitForSelector(publish);
  assert.equal(await page.$$eval('[role=switch]', nodes => nodes.length), 2);
  assert.equal(await page.$eval(notify, el => el.disabled), true);
  await page.focus(publish);
  await page.keyboard.press('Space');
  await page.click('.draw-release summary');
  assert.match(await page.$eval('.draw-release', el => el.innerText), /Alex \/ Jamie vs Taylor \/ Sam/);
  assert.equal(await page.$eval(button, el => el.disabled), true);
  await page.click(notify);
  await page.click('.draw-release-review input');
  assert.equal(await page.$eval(button, el => el.innerText), 'Publish and notify players');
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  if (process.env.DRAW_SCREENSHOT) await page.screenshot({path:process.env.DRAW_SCREENSHOT});
  await page.setViewport({ width: 320, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.click(notify);
  await page.click(button);
  await page.waitForSelector('.draw-release [role=status]');
  assert.equal(await page.$eval(publish, el => el.checked && el.disabled), true);
  await page.click(notify);
  await page.click(button);
  await page.waitForFunction(() => window.writes.length === 2);
  assert.deepEqual(await page.evaluate(() => window.writes), [false,true]);
});
