import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixtureUrl = 'http://calendar-handover.fixture.invalid/';
const providerId = '9007199254741001';
const providerUrl = 'https://www.rankedin.com/en/tournament/' + providerId;
const reviewToken = 'd'.repeat(64);

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter } from 'react-router-dom';
  import CalendarWorkspace from './src/pages/admin-preview/CalendarWorkspace.jsx';
  import './src/pages/AdminPreview.css';

  const user = { id: 'fixture-operator', email: 'admin@fixture.invalid' };
  const match = { id: 101, event_name: 'Upcoming Open for handover', start_date: '2099-11-12', end_date: '2099-11-13',
    slug: 'upcoming-open', is_manual: true, is_visible: true, organisation_id: 'fixture-org',
    rankedin_id: '${providerId}', rankedin_url: '${providerUrl}' };
  const rows = [match];
  if(window.mode==='weekly')Object.assign(match,{is_weekly:true,series_id:'new-synthetic-series'});
  if(window.mode==='quick')match.is_quick_event=true;
  if(window.mode==='league')match.is_league=true;
  if(window.mode==='imported')match.is_manual=false;
  if(window.mode==='unlinked')Object.assign(match,{rankedin_id:null,rankedin_url:null});
  let committed = null;
  const receipt = fields => ({ eventId: '101', eventName: match.event_name,
    startDate: match.start_date, state: 'ready', providerId: '${providerId}', reason: null,
    reviewToken: '${reviewToken}', handedOverAt: null, sourceCheck: null, ...fields });
  const source = (state, reason = null) => ({ state, reason, providerId: '${providerId}', checkedAt: '2026-12-03T06:00:00Z' });
  const reconciliation = () => ({eventId:'101',providerId:'${providerId}',checkedAt:'2026-12-03T06:00:00Z',
    sourceCoverage:{state:'limited',knownPeople:4,reportedPeople:5,recoveredPeople:1},summary:{providerTeams:3,matched:1,needsReview:2,localOnly:null},classes:[
      {classId:'7001',name:'Open Doubles',divisionId:'10000000-0000-4000-8000-000000000001',divisionName:'4M Doubles',status:'mapped',teams:[
        {entryId:'150',status:'matched',sourceIssue:null,identityEvidence:'profile',players:[{providerId:'R000000001',name:'Fixture One',playerId:'91'},
          {providerId:'R000000002',name:'Fixture Two',playerId:'92'}]},
        {entryId:'151',status:'partial_team',sourceIssue:'missing_player',players:[{providerId:'R000000003',name:'Fixture Solo',playerId:'93'},
          {providerId:null,name:null,playerId:null}]},
      ]},
      {classId:'7002',name:'Unlinked division',divisionId:null,divisionName:null,status:'missing_division',teams:[
        {entryId:'152',status:'invalid_class_link',sourceIssue:null,players:[{providerId:'R000000004',name:null,playerId:null},
          {providerId:'R000000005',name:null,playerId:null}]},
      ]},
    ]});
  const client = {
    auth: { getUser:async()=>({data:{user}}) },
    from(table) {
      let selected=table==='calendar'?rows:[];
      let range;
      const query={select(){return query;},order(){return query;},eq(key,value){selected=selected.filter(row=>row[key]===value);return query;},
        in(key,values){selected=selected.filter(row=>values.includes(row[key]));return query;},range(a,b){range=[a,b];return query;},abortSignal(){return query;},
        then(resolve,reject){return Promise.resolve({data:structuredClone(range?selected.slice(range[0],range[1]+1):selected)}).then(resolve,reject);}};
      return query;
    },
    async rpc(name,args={}) {
      window.calls.push([name,args]);
      if(name==='account_is_active')return {data:!window.revoked};
      if(name==='is_super_admin')return {data:window.mode!=='tenant'};
      if(name==='review_admin_event_competition_handover'){
        if(args.p_event!=='101')throw Error('History read used the wrong event');
        if(committed)return {data:committed};
        return {data:receipt({state:'unlinked',providerId:null,reviewToken:null})};
      }
      throw Error('Unexpected RPC '+name);
    },
    functions: { async invoke(name,{body}) {
      if(name!=='event-competition-handover'||body.eventId!=='101')throw Error('A different event escaped its exact review');
      window.calls.push(['edge-'+body.action,body]);
      if(body.action==='roster'){
        if(window.rosterUnavailable)return {error:{context:{status:502}}};
        const report=reconciliation();
        if(window.foreignRoster)report.providerId='7620';
        return {data:report};
      }
      if(body.action==='review'){
        if(window.mode==='missing')return {error:{context:{status:404}}};
        if(window.foreignEvent)return {data:receipt({eventId:'102',sourceCheck:source('clear')})};
        if(committed)return {data:committed};
        if(window.mode==='blocked')return {data:receipt({state:'blocked',reason:'A RankedIn result is already recorded.',reviewToken:null})};
        if(window.providerDown)return {data:receipt({sourceCheck:source('unavailable','source_unavailable')})};
        if(window.foreignSource)return {data:receipt({sourceCheck:{...source('clear'),providerId:'7620'}})};
        return {data:receipt({sourceCheck:source('clear')})};
      }
      if(body.action==='confirm'){
        if(body.reviewToken!=='${reviewToken}')throw Error('The request escaped its exact review');
        if(window.stale)return {error:{context:{status:409}}};
        if(window.enteredSinceReview)return {data:receipt({sourceCheck:source('blocked','external_entries')})};
        if(window.foreignReceipt)return {data:receipt({state:'complete',providerId:'102',reviewToken:null,handedOverAt:'2026-12-03T06:00:00Z'})};
        await new Promise(resolve=>{window.finishHandover=resolve;});
        committed=receipt({state:'complete',reviewToken:null,handedOverAt:'2026-12-03T06:00:00Z'});
        Object.assign(match,{rankedin_id:null,rankedin_url:null});
        return {data:committed};
      }
      throw Error('Unexpected handover action '+body.action);
    } },
  };
  const scopeId=window.mode==='tenant'?'org:fixture-org':'all';
  const permissions=window.mode==='tenant'?{role:'org_owner',orgs:[{id:'fixture-org',member_role:'owner'}]}:{role:'super_admin'};
  createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={['/admin-preview/calendar?calView=list&calendarEvent=101']}>
    <main className="ap-root"><div className="ap-app"><div className="ap-main">
      <CalendarWorkspace client={client} session={{user}} scopeId={scopeId} scope={{id:scopeId}} permissions={permissions} canManageEvents />
    </div></div></main>
  </MemoryRouter>);
`;

const wait = (page, selector, expected) => page.waitForFunction((selector, text) =>
  [...document.querySelectorAll(selector)].some(node => node.textContent.includes(text)), { polling: 50 }, selector, expected);
async function click(page, label) {
  const button = await page.waitForFunction(label => [...document.querySelectorAll('button')].find(node =>
    !node.disabled && node.textContent.trim() === label), { polling: 50 }, label);
  await button.asElement().focus();
  await page.keyboard.press('Enter');
}
const calls = (page, method) => page.evaluate(method => window.calls.filter(([name]) => name === method).map(([,args]) => args), method);
const reviewCall = 'edge-review';
const confirmCall = 'edge-confirm';
const historyCall = 'review_admin_event_competition_handover';

test('Calendar competition handover uses an exact reviewed source', async t => {
  const bundle = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife',
    platform: 'browser', jsx: 'automatic', outfile: 'fixture.js', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'local-calendar-fixture', setup(builder) {
      builder.onResolve({ filter: /\/(?:supabaseClient|AdvancedEventDetailsDialog|QuickEventDetailsDialog|EventBuilder|QuickEventBuilder)(?:\.jsx?)?$/ }, args =>
        ({ path: args.path.split('/').pop(), namespace: 'test' }));
      builder.onLoad({ filter: /./, namespace: 'test' }, args => ({ contents: args.path.startsWith('supabaseClient')
        ? 'export const supabase={};export const isSupabaseConfigured=()=>false;' : 'export default ()=>null;' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());

  async function withPage(mode, width, assertions) {
    const page = await browser.newPage();
    const errors = [];
    const requests = [];
    page.setDefaultTimeout(6500);
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.setViewport({ width, height: 850 });
      await page.setRequestInterception(true);
      page.on('request', request => {
        requests.push(request.url());
        if (request.url() === fixtureUrl) request.respond({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>' });
        else request.abort();
      });
      await page.goto(fixtureUrl);
      await page.evaluate(mode => { window.mode = mode; window.calls = []; }, mode);
      await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text });
      await wait(page, 'dialog h3', 'Upcoming Open for handover');
      await click(page, 'Source');
      await assertions(page);
      assert.deepEqual(errors, []);
      assert.equal(requests.some(url => /rankedin/i.test(url)), false);
    } finally { await page.close(); }
  }

  await t.test('reviews without writing, confirms once and displays only a historical link on the refreshed Source tab', () => withPage('admin', 390, async page => {
    await wait(page, '.cw-record-body', 'RankedIn linked');
    assert.deepEqual(await calls(page, reviewCall), []);
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog', 'using its existing entries and payments');
    await wait(page, '.ap-payment-dialog [role=status]', 'Clear for handover');
    assert.equal(await page.$eval('.ap-payment-dialog a', node => node.href), providerUrl);
    assert.equal(await page.$eval('.ap-payment-dialog', node => node.scrollWidth <= node.clientWidth), true);
    await click(page, 'Back to source');
    await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Review move to 4M');
    assert.deepEqual(await calls(page, confirmCall), []);
    await click(page, 'Review move to 4M');
    await click(page, 'Confirm move to 4M');
    await page.waitForFunction(() => typeof window.finishHandover === 'function');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.ap-payment-dialog button')]
      .find(button => button.textContent.trim() === 'Moving to 4M…')?.disabled), true);
    assert.equal(await page.$('.ap-payment-dialog [aria-label="Historical competition source"]'), null);
    await page.evaluate(() => window.finishHandover());
    await wait(page, '.ap-payment-dialog [role=status]', 'results now run from 4M');
    assert.deepEqual(await calls(page, confirmCall), [{ action: 'confirm', eventId: '101', reviewToken }]);
    await click(page, 'Done');
    await wait(page, '.cw-record-body [aria-label="Historical competition source"]', 'Historical RankedIn event');
    assert.equal(await page.$eval('.cw-record-body [aria-label="Historical competition source"] a', node => node.href), providerUrl);
    assert.equal(await page.$eval('.cw-record-body .pp-facts dd', node => node.textContent), '4M');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cw-record-body button')].some(button =>
      ['Review move to 4M', 'Refresh RankedIn cache'].includes(button.textContent.trim()))), false);
    assert.deepEqual(await calls(page, reviewCall), Array(2).fill({ action: 'review', eventId: '101' }));
    assert.deepEqual(await calls(page, historyCall), [{ p_event: '101' }]);
  }));

  await t.test('blocked or mismatched reviews do not enable confirmation, and writes recheck authority', async () => {
    await withPage('blocked', 1280, async page => {
      await click(page, 'Review move to 4M');
      await wait(page, '.ap-payment-dialog [role=status]', 'A RankedIn result is already recorded');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      assert.deepEqual(await calls(page, confirmCall), []);
    });
    await withPage('admin', 1280, async page => {
      await page.evaluate(() => { window.foreignEvent = true; });
      await click(page, 'Review move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'did not confirm this exact event handover');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      await page.evaluate(() => { window.foreignEvent = false; });
      await click(page, 'Review again');
      await wait(page, '.ap-payment-dialog', 'Confirm move to 4M');
      await page.evaluate(() => { window.revoked = true; });
      await click(page, 'Confirm move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'verified super-admin');
      assert.deepEqual(await calls(page, confirmCall), []);

      await click(page, 'Back to source');
      await page.evaluate(() => { window.revoked = false; window.stale = true; });
      await click(page, 'Review move to 4M');
      await click(page, 'Confirm move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'changed after review');
      assert.equal(await page.$eval('.ap-payment-dialog button[type=submit]', button => button.disabled), true);
      await click(page, 'Back to source');
      await wait(page, '.cw-record-body', 'RankedIn linked');
      assert.equal((await calls(page, confirmCall)).length, 1);
      await page.evaluate(() => { window.stale = false; window.foreignReceipt = true; });
      await click(page, 'Review move to 4M');
      await click(page, 'Confirm move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'did not confirm this exact event handover');
      assert.equal(await page.$('.ap-payment-dialog [aria-label="Historical competition source"]'), null);
    });
    await withPage('missing', 1280, async page => {
      await click(page, 'Review move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'Competition handover is unavailable');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      assert.deepEqual(await calls(page, confirmCall), []);
    });
  });

  await t.test('unavailable, foreign, and newly registered RankedIn data stop the move', () => withPage('admin', 390, async page => {
    await page.evaluate(() => { window.providerDown = true; });
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog [role=status]', 'Check unavailable');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    await page.evaluate(() => { window.providerDown = false; window.foreignSource = true; });
    await click(page, 'Review again');
    await wait(page, '.ap-payment-dialog [role=alert]', 'did not confirm this exact event handover');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    await page.evaluate(() => { window.foreignSource = false; window.enteredSinceReview = true; });
    await click(page, 'Review again');
    await wait(page, '.ap-payment-dialog [role=status]', 'Clear for handover');
    await click(page, 'Confirm move to 4M');
    await wait(page, '.ap-payment-dialog [role=status]', 'Handover blocked');
    await wait(page, '.ap-payment-dialog', 'RankedIn has registrations that need to be reconciled');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    assert.equal(await page.$('.ap-payment-dialog [aria-label="Historical competition source"]'), null);
    await click(page, 'Compare rosters');
    await wait(page, '.rr-dialog', 'Limited source coverage');
    assert.equal(await page.$('dialog.ap-payment-dialog'), null);
    assert.deepEqual(await calls(page, 'edge-roster'), [{ action: 'roster', eventId: '101' }]);
    assert.deepEqual(await calls(page, confirmCall), [{ action: 'confirm', eventId: '101', reviewToken }]);
  }));

  await t.test('compares published or imported rosters, separates issues from matched pairs, and retries read-only', async () => {
    await withPage('blocked', 320, async page => {
      await page.evaluate(() => { window.rosterUnavailable = true; });
      await click(page, 'Compare RankedIn roster');
      await wait(page, '.rr-dialog [role=alert]', 'RankedIn roster evidence is unavailable');
      await page.evaluate(() => { window.rosterUnavailable = false; window.foreignRoster = true; });
      await click(page, 'Compare again');
      await wait(page, '.rr-dialog [role=alert]', 'could not verify this exact roster comparison');
      await page.evaluate(() => { window.foreignRoster = false; });
      await click(page, 'Compare again');
      await wait(page, '.rr-dialog .rr-team', 'RankedIn player identity missing');
      await wait(page, '.rr-dialog .rr-coverage-note', 'Verified 1 additional identity from RankedIn profiles.');
      await wait(page, '.rr-dialog summary', 'Division link needed');
      assert.equal(await page.$eval('.rr-dialog .rr-body', el => el.scrollWidth <= el.clientWidth), true);
      assert.deepEqual(await page.$$eval('.rr-dialog .rr-metrics dd', nodes => nodes.map(node => node.textContent)), ['3', '1', '2', 'Unverified']);
      assert.equal(await page.$$eval('.rr-dialog .rr-team strong', nodes => nodes.some(node => node.textContent.includes('Fixture One'))), false);
      await click(page, 'All entries');
      await wait(page, '.rr-dialog .rr-team', 'Fixture One / Fixture Two');
      await wait(page, '.rr-dialog .rr-team', 'Pair matched');
      await wait(page, '.rr-dialog .rr-team small', 'RankedIn profiles checked');
      assert.equal(await page.$eval('.rr-dialog a[href$="&tab=statement"]', link => link.textContent), 'Check payments');
      assert.equal(await page.$eval('.rr-dialog a[href$="&tab=teams"]', link => link.textContent), 'Open 4M teams');
      assert.deepEqual(await calls(page, reviewCall), []);
      assert.deepEqual(await calls(page, confirmCall), []);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.rr-dialog', { hidden: true });
      await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Compare RankedIn roster');
    });
    await withPage('imported', 1280, async page => {
      await click(page, 'Compare RankedIn roster');
      await wait(page, '.rr-dialog', 'Matched pairs');
      assert.deepEqual(await calls(page, 'edge-roster'), [{ action: 'roster', eventId: '101' }]);
      assert.deepEqual(await calls(page, confirmCall), []);
    });
  });

  await t.test('calendar-only shapes and restricted workspaces expose no handover action', async () => {
    for (const mode of ['tenant', 'weekly', 'quick', 'league', 'imported']) await withPage(mode, 1280, async page => {
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cw-record-body button')]
        .some(button => button.textContent.trim() === 'Review move to 4M')), false);
      if (mode !== 'imported') assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cw-record-body button')]
        .some(button => button.textContent.trim() === 'Compare RankedIn roster')), false);
      assert.deepEqual(await calls(page, reviewCall), []);
    });
    await withPage('unlinked', 1280, async page => {
      await page.waitForFunction(method => window.calls.some(([name]) => name === method), {}, historyCall);
      assert.equal(await page.$('.cw-record-body [aria-label="Historical competition source"]'), null);
      assert.deepEqual(await calls(page, reviewCall), []);
      assert.deepEqual(await calls(page, confirmCall), []);
    });
  });
});
