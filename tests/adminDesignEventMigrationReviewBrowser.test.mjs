import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixtureUrl = 'http://migration-review.fixture.invalid/';
const defaultEvidence = { draw: 'published', schedule: 'published', roster: 'published', results: 'published', points: 'published' };
const event = fields => ({ eventType: 'tournament', startDate: '2026-10-12', endDate: '2026-10-18', providerId: null,
  state: 'native', evidence: defaultEvidence, archiveStatus: 'idle', archiveUpdatedAt: null,
  queueEligible: false, linkConflict: false, ...fields });
const publishedAt = '2026-11-22T12:00:00+02:00';
const providerId = '9007199254741001';
const events = [
  event({ eventId: '101', eventName: 'Native Nationals' }),
  event({ eventId: '102', eventName: 'RankedIn Autumn Open', providerId, state: 'rankedin', queueEligible: true,
    evidence: { ...defaultEvidence, draw: 'provider', schedule: 'provider', roster: 'provider', results: 'provider', points: 'provider' } }),
  event({ eventId: '103', eventName: 'Partially Archived Open', providerId: '755', state: 'rankedin', archiveStatus: 'complete',
    archiveUpdatedAt: publishedAt, evidence: { ...defaultEvidence, draw: 'archived', schedule: 'provider',
      roster: 'archived', results: 'archived', points: 'pending' } }),
  event({ eventId: '104', eventName: 'Spring Team League', eventType: 'team_league', evidence: { ...defaultEvidence, points: 'not_applicable' } }),
  event({ eventId: '105', eventName: 'Conflicting Quick Event', eventType: 'quick_event', state: 'excluded', providerId: '756', linkConflict: true,
    evidence: { draw: 'not_applicable', schedule: 'not_applicable', roster: 'pending', results: 'pending', points: 'not_applicable' } }),
  ...Array.from({ length: 21 }, (_, index) => event({ eventId: String(106 + index), eventName: `Draft event ${index + 1}`, state: 'setup' })),
];

const fixture = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter } from 'react-router-dom';
  import CalendarWorkspace from './src/pages/admin-preview/CalendarWorkspace.jsx';
  import './src/pages/AdminPreview.css';

  const source = window.fixtureEvents;
  const session = { user:{id:'active-staff',email:'operator@fixture.invalid'} };
  const calendar = source.map(row=>({id:Number(row.eventId),event_name:row.eventName,start_date:row.startDate,end_date:row.endDate,
    slug:'fixture-'+row.eventId,organisation_id:'synthetic-org',is_manual:row.providerId===null,
    rankedin_id:row.providerId,is_league:['team_league','club_league'].includes(row.eventType),is_quick_event:row.eventType==='quick_event'}));
  const client = {
    auth: { getUser:async()=>({data:{user:session.user}}) },
    rpc(name,args={}) {
      window.calls.push([name,args]);
      const pending=(async()=>{
        if(name==='account_is_active')return {data:!window.revoked};
        if(name==='is_super_admin')return {data:true};
        if(name==='get_admin_event_migration_review'){
          if(window.readError)return {error:{code:window.readError}};
          const matching=source.filter(row=>[row.eventName,row.eventId,row.providerId].some(field=>
            String(field||'').toLowerCase().includes(args.p_search.toLowerCase())));
          const counts={native:0,archived:0,rankedin:0,setup:0,excluded:0};
          matching.forEach(row=>counts[row.state]++);
          const rows=matching.filter(row=>args.p_filter==='all'||row.state===args.p_filter);
          return {data:{total:rows.length,offset:args.p_offset,limit:args.p_limit,counts,events:rows.slice(args.p_offset,args.p_offset+args.p_limit)}};
        }
        if(name==='request_admin_event_archive'){
          const row=source.find(event=>event.eventId===args.p_event);
          if(!row?.queueEligible||row.providerId!==args.p_expected_provider_id||row.eventType!==args.p_expected_event_type)throw Error('Archive request escaped exact review');
          if(window.foreignReceipt)return {data:{eventId:'999',providerId:row.providerId,status:'queued',requestedAt:'2026-12-02T08:00:00Z'}};
          row.archiveStatus='queued';row.queueEligible=false;row.archiveUpdatedAt='2026-12-02T08:00:00Z';
          return {data:{eventId:row.eventId,providerId:row.providerId,eventType:row.eventType,status:'queued',requestedAt:row.archiveUpdatedAt}};
        }
        throw Error('Unexpected RPC '+name);
      })();
      pending.abortSignal=()=>pending;
      return pending;
    },
    from(table) {
      let rows=table==='calendar'?calendar:[];
      let range;
      const query={select(){return query;}, order(){return query;}, eq(key,value){rows=rows.filter(row=>row[key]===value);return query;},
        in(key,values){rows=rows.filter(row=>values.includes(row[key]));return query;},range(a,b){range=[a,b];return query;},abortSignal(){return query;},
        then(resolve,reject){return Promise.resolve({data:range?rows.slice(range[0],range[1]+1):rows}).then(resolve,reject);}};
      return query;
    },
  };
  const scopeId=window.mode==='tenant'?'org:synthetic-org':'all';
  const permissions=window.mode==='tenant'?{role:'org_owner',orgs:[{id:'synthetic-org',member_role:'owner'}]}:
    window.mode==='calendar-only'?{role:'custom',allowed_tabs:['calendar']}:{role:'super_admin'};
  createRoot(document.getElementById('root')).render(<MemoryRouter><main className="ap-root"><div className="ap-app"><div className="ap-main">
    <CalendarWorkspace client={client} session={session} scopeId={scopeId} scope={{id:scopeId}} permissions={permissions}
      canManageEvents={window.mode!=='calendar-only'} DetailsDialog={({event})=><output>Editing Calendar event #{event.id}</output>}/>
  </div></div></main></MemoryRouter>);
`;

const wait = (page, selector, expected) => page.waitForFunction((selector, text) =>
  [...document.querySelectorAll(selector)].some(node => node.textContent.includes(text)), { polling: 50 }, selector, expected);
async function click(page, label) {
  await page.waitForFunction(label => [...document.querySelectorAll('button')].some(node => !node.disabled && node.textContent.trim() === label), { polling: 50 }, label);
  await page.evaluate(label => {
    const button = [...document.querySelectorAll('button')].find(node => !node.disabled && node.textContent.trim() === label);
    button.focus();
    button.click();
  }, label);
}
const review = (page, eventName) => page.evaluate(name => {
  [...document.querySelectorAll('dialog .emr-row-toggle')].find(node => node.querySelector('strong').textContent === name).click();
}, eventName);
const queueCalls = page => page.evaluate(() => window.calls.filter(([name]) => name === 'request_admin_event_archive').map(([,args]) => args));

test('Calendar migration review shows authoritative evidence and queues only a deliberately confirmed exact event', async t => {
  const bundle = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife',
    platform: 'browser', jsx: 'automatic', outfile: 'fixture.js', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'migration-review-test-client', setup(builder) {
      builder.onResolve({ filter: /\/(?:supabaseClient|AdvancedEventDetailsDialog|QuickEventDetailsDialog|EventBuilder|QuickEventBuilder)(?:\.jsx?)?$/ }, args =>
        ({ path: args.path.split('/').pop(), namespace: 'test' }));
      builder.onLoad({ filter: /./, namespace: 'test' }, args => ({ contents: args.path.startsWith('supabaseClient')
        ? 'export const supabase={};export const isSupabaseConfigured=()=>false;' : 'export default ()=>null;' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());

  async function withPage(mode, width, assertions, fixtureEvents = events) {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.setViewport({ width, height: 850 });
      await page.setRequestInterception(true);
      page.on('request', request => request.url() === fixtureUrl
        ? request.respond({ contentType: 'text/html', body: '<main id="root"></main>' }) : request.abort());
      await page.goto(fixtureUrl);
      await page.evaluate((mode, events) => { window.mode = mode; window.fixtureEvents = events; window.calls = []; }, mode, fixtureEvents);
      await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text });
      await wait(page, 'h1', 'Calendar');
      await assertions(page);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }

  await t.test('source counts, pagination, search, partial evidence and exact links', () => withPage('admin', 1280, async page => {
    await click(page, 'Migration review');
    await wait(page, 'dialog nav', '1–25 of 26 events');
    assert.deepEqual(await page.$$eval('.emr-sources > div', nodes => nodes.map(node => [node.querySelector('dt').textContent, node.querySelector('dd').textContent])),
      [['Native 4M', '2'], ['4M archive', '0'], ['RankedIn', '2'], ['In setup', '21'], ['Out of scope', '1']]);
    await review(page, 'Native Nationals');
    await page.waitForSelector('dialog a[href="/admin-preview/event?event=101&tab=draws"]');
    assert.deepEqual(await page.$$eval('.emr-evidence dt', nodes => nodes.map(node => node.textContent)), ['Draw', 'Schedule', 'Roster', 'Results', 'Points']);
    await review(page, 'Spring Team League');
    await page.waitForSelector('dialog a[href="/admin-preview/event?event=104&tab=team-league"]');
    await review(page, 'Conflicting Quick Event');
    await wait(page, '.emr-warning', 'RankedIn link conflicts');
    assert.equal(await page.$('.emr-queue'), null);
    await review(page, 'Partially Archived Open');
    await wait(page, '.emr-warning', 'missing evidence');
    await page.waitForSelector('dialog a[href="/admin-preview/event?event=103"]');
    await click(page, 'Next');
    await wait(page, 'dialog nav', '26–26 of 26 events');
    await wait(page, 'dialog .emr-events', 'Draft event 21');
    await page.select('select', 'rankedin');
    await wait(page, 'dialog nav', '1–2 of 2 events');
    await page.type('input[type=search]', 'Autumn');
    await click(page, 'Search');
    await wait(page, 'dialog nav', '1–1 of 1 events');
    const read = await page.evaluate(() => window.calls.filter(([name]) => name === 'get_admin_event_migration_review').at(-1));
    assert.deepEqual(read[1], { p_search: 'Autumn', p_filter: 'rankedin', p_limit: 25, p_offset: 0 });
    assert.deepEqual(await queueCalls(page), []);
    await click(page, 'Done');
    await click(page, 'Migration review');
    await wait(page, 'dialog .emr-events', 'Native Nationals');
    await review(page, 'Native Nationals');
    await click(page, 'Edit event details');
    await wait(page, 'output', 'Editing Calendar event #101');
  }));

  await t.test('confirmation, actor refresh, foreign response and authoritative queued status on mobile width', () => withPage('admin', 390, async page => {
    await click(page, 'Migration review');
    await wait(page, 'dialog .emr-events', 'RankedIn Autumn Open');
    await review(page, 'RankedIn Autumn Open');
    await click(page, 'Review archive request');
    await wait(page, '.emr-confirm', 'in the background');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cancel');
    await click(page, 'Cancel');
    assert.deepEqual(await queueCalls(page), []);
    await click(page, 'Review archive request');
    await page.evaluate(() => { window.revoked = true; });
    await click(page, 'Queue archive');
    await wait(page, 'dialog [role=alert]', 'verified super-admin');
    assert.deepEqual(await queueCalls(page), []);
    await page.evaluate(() => { window.revoked = false; window.foreignReceipt = true; });
    await click(page, 'Review archive request');
    await click(page, 'Queue archive');
    await wait(page, 'dialog [role=alert]', 'did not confirm this exact archive request');
    await page.evaluate(() => { window.foreignReceipt = false; });
    await click(page, 'Review archive request');
    await click(page, 'Queue archive');
    await wait(page, 'dialog [role=status]', 'Archive queued for RankedIn Autumn Open');
    await wait(page, 'dialog .emr-events', 'Capture queued');
    assert.deepEqual(await queueCalls(page), Array(2).fill({ p_event: '102', p_expected_provider_id: providerId, p_expected_event_type: 'tournament' }));
    assert.equal(await page.$('.emr-queue'), null);
    assert.equal(await page.$eval('dialog .emr-body', node => node.scrollWidth <= node.clientWidth), true);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'), { polling: 50 });
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), 'Migration review');
  }));

  await t.test('Club League review shows withheld schedule evidence and queues the exact type', () => {
    const captured = event({ eventId: '301', eventName: 'Club League Captured', eventType: 'club_league', providerId: '4322',
      archiveStatus: 'complete', state: 'archived', archiveUpdatedAt: publishedAt,
      evidence: { draw: 'archived', schedule: 'not_applicable', roster: 'archived', results: 'archived', points: 'not_applicable' } });
    const pending = event({ eventId: '302', eventName: 'Club League Pending', eventType: 'club_league', providerId: '4323',
      archiveStatus: 'idle', state: 'rankedin', queueEligible: true });
    return withPage('admin', 390, async page => {
      await click(page, 'Migration review');
      await wait(page, 'dialog .emr-events', 'Club League Captured');
      await review(page, 'Club League Captured');
      await wait(page, 'dialog dl', 'No published dates');
      await wait(page, 'dialog dl', 'No linked ranking');
      await page.waitForSelector('dialog a[href="https://4mpadel.co.za/calendar/fixture-301?tab=results"]');
      assert.equal(await page.$('.emr-queue'), null);
      await review(page, 'Club League Pending');
      await click(page, 'Review archive request');
      await click(page, 'Queue archive');
      await wait(page, 'dialog [role=status]', 'Archive queued for Club League Pending');
      assert.deepEqual(await queueCalls(page), [{ p_event: '302', p_expected_provider_id: '4323', p_expected_event_type: 'club_league' }]);
    }, [captured, pending]);
  });

  await t.test('missing backend and empty results differ, and narrow scopes cannot open the review', async () => {
    await withPage('admin', 1280, async page => {
      await page.evaluate(() => { window.readError = 'PGRST202'; });
      await click(page, 'Migration review');
      await wait(page, 'dialog [role=alert]', 'unavailable in this environment');
      assert.equal(await page.$('.emr-sources'), null);
      await page.evaluate(() => { window.readError = null; window.fixtureEvents.length = 0; });
      await click(page, 'Try again');
      await wait(page, 'dialog [role=status]', 'No events are available for migration review.');
      assert.deepEqual(await queueCalls(page), []);
    });
    for (const mode of ['tenant', 'calendar-only']) await withPage(mode, 1280, async page => {
      assert.equal(await page.$$eval('button', nodes => nodes.some(node => node.textContent.trim() === 'Migration review')), false);
      assert.deepEqual(await page.evaluate(() => window.calls), []);
    });
  });
});
