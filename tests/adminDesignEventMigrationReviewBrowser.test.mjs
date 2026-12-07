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
const bulkTournament = event({ eventId: '9007199254741003', eventName: 'Autumn Open tournament archive', providerId,
  state: 'rankedin', queueEligible: true });
const bulkClub = event({ eventId: '202', eventName: 'Club League End of Season Doubles Championship Archive', providerId: '4322',
  eventType: 'club_league', state: 'rankedin', queueEligible: true });
const bulkTeam = event({ eventId: '203', eventName: 'Regional team league archive', providerId: '8003',
  eventType: 'team_league', state: 'rankedin', queueEligible: true });
const bulkQueued = event({ eventId: '204', eventName: 'Summer Open archive', providerId: '8004', state: 'rankedin', queueEligible: true });
const bulkAnotherPage = event({ eventId: '250', eventName: 'Second page archive', providerId: '8050', state: 'rankedin', queueEligible: true });
const bulkFirstPage = [bulkTournament, bulkClub, bulkTeam, bulkQueued, events[0], events[4], ...events.slice(5, 24)];
const player = fields => ({ rankedinId: null, status: 'missing_link', verifiedMatches: null, verifiedAt: null,
  captureStatus: null, captureStage: null, captureIssue: null, captureAt: null, unavailableReason: null, reviewToken: null, ...fields });
const fixturePlayers = [
  player({ playerId: '9007199254741008', displayName: 'Archive Candidate', rankedinId: 'R123456789', status: 'unavailable',
    captureStatus: 'gap', captureStage: 'matches', captureIssue: 'player_match_total_inconsistent', captureAt: publishedAt,
    unavailableReason: 'archive_missing', reviewToken: 'a'.repeat(64) }),
  player({ playerId: '202', displayName: 'Verified Player', rankedinId: 'R223456789', status: 'verified',
    verifiedMatches: 0, verifiedAt: publishedAt, captureStatus: 'complete', captureStage: 'matches', reviewToken: 'b'.repeat(64) }),
  player({ playerId: '203', displayName: 'Duplicate Owner', rankedinId: 'R323456789', status: 'shared_link' }),
  ...Array.from({ length: 23 }, (_, index) => player({ playerId: String(204 + index), displayName: `4M player ${index + 1}` })),
];
const fixtureParticipation = [
  { playerId: fixturePlayers[0].playerId, providerId: fixturePlayers[0].rankedinId, stage: 'participation',
    captureStatus: 'gap', captureIssue: 'player_participation_rows_unverified', captureAt: publishedAt,
    reviewToken: 'c'.repeat(64), verifiedEvents: null, verifiedAt: null },
  { playerId: fixturePlayers[1].playerId, providerId: fixturePlayers[1].rankedinId, stage: 'participation',
    captureStatus: 'complete', captureIssue: null, captureAt: publishedAt,
    reviewToken: 'd'.repeat(64), verifiedEvents: 3, verifiedAt: publishedAt },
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
        if(name==='admin_preview_rankedin_player_history'){
          const summary={total:0,verified:0,unavailable:0,sharedLink:0,invalidLink:0,missingLink:0};
          const keys={verified:'verified',unavailable:'unavailable',shared_link:'sharedLink',invalid_link:'invalidLink',missing_link:'missingLink'};
          const matched=window.fixturePlayers.filter(row=>[row.displayName,row.playerId,row.rankedinId].some(field=>
            String(field||'').toLowerCase().includes((args.p_search||'').toLowerCase())));
          for(const row of matched){summary.total++;summary[keys[row.status]]++;}
          const rows=matched.filter(row=>!args.p_status||row.status===args.p_status);
          const start=(args.p_page-1)*args.p_page_size;
          return {data:{page:args.p_page,pageSize:args.p_page_size,total:rows.length,summary,rows:rows.slice(start,start+args.p_page_size)}};
        }
        if(name==='get_public_player_rankedin_participation'){
          const row=window.fixturePlayers.find(player=>player.playerId===args.p_player_id&&player.rankedinId===args.p_rankedin_id);
          if(row?.status!=='verified')return {data:null};
          if(args.p_offset!==0||args.p_limit!==1)throw Error('The history review needs only the verified total');
          return {data:{source:'archive',coverage:'complete-provider-feed',playerId:row.playerId,rankedinId:row.rankedinId,
            providerPlayerId:'27',snapshotId:'01234567-0123-4123-8123-0123456789ab',projectionId:'0'.repeat(32),
            updatedAt:'2026-12-04T08:00:00Z',total:3,events:[{providerId:'41',kind:'tournament',name:'Archived Open'}]}};
        }
        if(name==='review_admin_player_participation_capture'){
          if(window.pauseParticipationRead)await new Promise(resolve=>{window.resumeParticipationRead=resolve;});
          if(window.participationReadError)return {error:{code:window.participationReadError}};
          const capture=window.fixtureParticipation.find(job=>job.playerId===args.p_player&&job.providerId===args.p_expected_provider_id);
          if(!capture)throw Error('Participation lookup escaped the exact linked player');
          return {data:{...capture,...window.foreignParticipationReview&&{providerId:'R000000001'}}};
        }
        if(name==='request_admin_player_participation_capture'){
          const capture=window.fixtureParticipation.find(job=>job.playerId===args.p_player&&job.providerId===args.p_expected_provider_id);
          if(!capture?.reviewToken||capture.reviewToken!==args.p_review_token)throw Error('Participation request escaped exact review');
          if(window.pauseParticipationRequest)await new Promise(resolve=>{window.resumeParticipationRequest=resolve;});
          if(window.participationRequestError)return {error:{code:window.participationRequestError}};
          const receipt={playerId:capture.playerId,providerId:capture.providerId,stage:capture.stage,status:'queued',requestedAt:'2026-12-04T08:00:00Z'};
          if(window.foreignParticipationReceipt)return {data:{...receipt,stage:'profile'}};
          capture.captureStatus='queued';
          capture.captureIssue=null;
          capture.reviewToken=null;
          return {data:receipt};
        }
        if(name==='request_admin_player_history_capture'){
          const row=window.fixturePlayers.find(player=>player.playerId===args.p_player);
          if(!row?.reviewToken||row.reviewToken!==args.p_review_token||row.rankedinId!==args.p_expected_provider_id)throw Error('Player capture escaped exact review');
          if(window.playerChanged)return {error:{code:'40001'}};
          row.captureStatus='queued';
          return {data:{playerId:row.playerId,providerId:row.rankedinId,status:'queued',requestedAt:'2026-12-04T08:00:00Z',stage:row.captureStage}};
        }
        if(name==='get_admin_event_migration_review'){
          if(window.readError)return {error:{code:window.readError}};
          const matching=source.filter(row=>[row.eventName,row.eventId,row.providerId].some(field=>
            String(field||'').toLowerCase().includes(args.p_search.toLowerCase())));
          const counts={native:0,archived:0,rankedin:0,setup:0,excluded:0};
          matching.forEach(row=>counts[row.state]++);
          const scope=matching.filter(row=>args.p_filter==='all'||row.state===args.p_filter);
          const gaps=row=>row.state==='excluded'?[]:Object.keys(row.evidence).filter(field=>['provider','pending'].includes(row.evidence[field]));
          const matches=(row,field)=>field==='any'?gaps(row).length>0:gaps(row).includes(field);
          const evidenceGaps=window.enableEvidenceFilter?Object.fromEntries(['any','draw','schedule','roster','results','points']
            .map(field=>[field,scope.filter(row=>matches(row,field)).length])):undefined;
          const rows=args.p_evidence?scope.filter(row=>matches(row,args.p_evidence)):scope;
          return {data:{total:rows.length,offset:args.p_offset,limit:args.p_limit,counts,evidenceGaps,events:rows.slice(args.p_offset,args.p_offset+args.p_limit)}};
        }
        if(['get_admin_archived_timetable','review_admin_archived_timetable','save_admin_archived_timetable'].includes(name)){
          if(args.p_event!=='103'||args.p_provider!=='755')throw Error('Timetable escaped exact archive scope');
          const timetable=window.privateTimetable??{eventId:'103',providerId:'755',evidenceKey:'a'.repeat(64),revision:0,
            startDate:'2026-10-12',endDate:'2026-10-18',matches:[{classId:'17',matchId:'29',division:'Open'}],saved:null};
          if(name==='get_admin_archived_timetable')return {data:timetable};
          if(args.p_evidence_key!==timetable.evidenceKey||args.p_expected_revision!==timetable.revision)throw Error('Stale revision was submitted');
          if(name==='review_admin_archived_timetable')return {data:{...timetable,reference:args.p_reference,
            bookings:args.p_bookings,reviewKey:'b'.repeat(64)}};
          if(args.p_review_key!=='b'.repeat(64))throw Error('Save escaped timetable review');
          window.privateTimetable={...timetable,revision:timetable.revision+1,saved:{reference:args.p_reference,
            bookings:args.p_bookings,stale:false,recordedAt:'2026-12-07T12:00:00Z'}};
          return {data:window.privateTimetable};
        }
        if(name==='request_admin_event_archive'){
          const row=source.find(event=>event.eventId===args.p_event);
          if(!row?.queueEligible||row.providerId!==args.p_expected_provider_id||row.eventType!==args.p_expected_event_type)throw Error('Archive request escaped exact review');
          if(window.foreignReceipt)return {data:{eventId:'999',providerId:row.providerId,status:'queued',requestedAt:'2026-12-02T08:00:00Z'}};
          row.archiveStatus='queued';row.queueEligible=false;row.archiveUpdatedAt='2026-12-02T08:00:00Z';
          return {data:{eventId:row.eventId,providerId:row.providerId,eventType:row.eventType,status:'queued',requestedAt:row.archiveUpdatedAt}};
        }
        if(name==='request_admin_event_archives'){
          if(window.batchRpcError)return {error:{code:window.batchRpcError}};
          const requestedAt='2026-12-02T08:00:00Z';
          const receipts=args.p_events.map(target=>{
            const row=source.find(event=>event.eventId===target.eventId);
            if(!row?.queueEligible||row.providerId!==target.providerId||row.eventType!==target.eventType)throw Error('Batch request escaped exact review');
            if(window.foreignBatchTarget)return {...target,providerId:'999',status:'queued',requestedAt};
            const status=window.batchOutcomes?.[row.eventId]||'queued';
            if(status==='changed'){
              row.providerId='8150';
              return {...target,status,requestedAt:null};
            }
            row.archiveStatus=status==='running'?'running':'queued';
            row.queueEligible=false;
            row.archiveUpdatedAt=requestedAt;
            return {...target,status,requestedAt};
          });
          return {data:{receipts}};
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
const batchCalls = page => page.evaluate(() => window.calls.filter(([name]) => name === 'request_admin_event_archives').map(([,args]) => args));
const participationCalls = (page, operation) => page.evaluate(operation => window.calls
  .filter(([name]) => name === operation).map(([, args]) => args), operation);
const participationReviews = page => participationCalls(page, 'review_admin_player_participation_capture');
const participationRequests = page => participationCalls(page, 'request_admin_player_participation_capture');
const archiveSection = 'section[aria-label="Past-event archive"]';
const target = ({ eventId, providerId, eventType }) => ({ eventId, providerId, eventType });
const archiveCheckbox = name => `dialog input[aria-label=${JSON.stringify('Select archive for ' + name)}]`;
const checkArchive = async (page, name) => {
  const checkbox = await page.waitForSelector(archiveCheckbox(name), { visible: true });
  await checkbox.focus();
  await page.keyboard.press('Space');
};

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
        ? request.respond({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main>' }) : request.abort());
      await page.goto(fixtureUrl);
      await page.evaluate((mode, events) => { window.mode = mode; window.fixtureEvents = events; window.calls = []; }, mode, fixtureEvents);
      await page.evaluate((players, participation) => { window.fixturePlayers = players; window.fixtureParticipation = participation; },
        fixturePlayers, fixtureParticipation);
      await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text });
      await wait(page, 'h1', 'Calendar');
      try {
        await assertions(page);
      } catch (error) {
        if (errors.length) error.message += `\nBrowser errors:\n${errors.join('\n')}`;
        throw error;
      }
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }

  await t.test('source counts, pagination, search, partial evidence and exact links', () => withPage('admin', 1280, async page => {
    await click(page, 'Migration review');
    await wait(page, 'dialog nav', '1–25 of 26 events');
    assert.equal(await page.$$('dialog select').then(selects => selects.length), 1);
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

  await t.test('staff find outstanding schedules across pages and can narrow by source and search on a phone', () => {
    const withheld = event({ eventId: '411', eventName: 'Archive without published dates', state: 'archived', providerId: '711',
      evidence: { ...defaultEvidence, schedule: 'not_applicable' } });
    return withPage('admin', 390, async page => {
      await page.evaluate(() => { window.enableEvidenceFilter = true; });
      await click(page, 'Migration review');
      await wait(page, 'dialog nav', '1–25 of 27 events');
      await wait(page, 'dialog select', 'All sources');
      const select = 'dialog .emr-filters label:nth-of-type(3) select';
      await wait(page, select, 'Schedule gaps (2)');
      await click(page, 'Next');
      await wait(page, 'dialog nav', '26–27 of 27 events');
      await page.select(select, 'schedule');
      await wait(page, 'dialog nav', '1–2 of 2 events');
      await wait(page, 'dialog .emr-events', 'Schedule · On RankedIn');
      assert.deepEqual(await page.$$eval('.emr-event-name strong', names => names.map(name => name.textContent)),
        ['RankedIn Autumn Open', 'Partially Archived Open']);
      await page.select('dialog .emr-filters label:nth-of-type(2) select', 'rankedin');
      await wait(page, select, 'Schedule gaps (2)');
      await page.type('dialog input[type=search]', 'Partially');
      await click(page, 'Search');
      await wait(page, 'dialog nav', '1–1 of 1 events');
      await wait(page, select, 'Schedule gaps (1)');
      const sent = await page.evaluate(() => window.calls.filter(([name]) => name === 'get_admin_event_migration_review').at(-1));
      assert.deepEqual(sent[1], { p_search: 'Partially', p_filter: 'rankedin', p_evidence: 'schedule', p_limit: 25, p_offset: 0 });
      await page.select(select, 'draw');
      await wait(page, 'dialog [role=status]', 'No events match this evidence filter');
      assert.deepEqual(await queueCalls(page), []);
      assert.deepEqual(await batchCalls(page), []);
      assert.equal(await page.$eval('dialog .emr-body', node => node.scrollWidth <= node.clientWidth), true);
    }, [...events, withheld]);
  });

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

  await t.test('an incomplete tournament schedule can refresh while archived results remain accessible', () => {
    const partial = event({ eventId: '311', eventName: 'Tournament Schedule Review', providerId: '75314',
      archiveStatus: 'needs_review', state: 'rankedin', archiveUpdatedAt: publishedAt, queueEligible: true,
      evidence: { draw: 'archived', schedule: 'pending', roster: 'archived', results: 'archived', points: 'archived' } });
    return withPage('admin', 390, async page => {
      await click(page, 'Migration review');
      await wait(page, 'dialog .emr-events', partial.eventName);
      await review(page, partial.eventName);
      await wait(page, '.emr-warning', 'missing court or start-time details');
      await page.waitForSelector('dialog a[href="https://4mpadel.co.za/calendar/fixture-311?tab=results"]');
      await click(page, 'Review archive request');
      await click(page, 'Cancel');
      assert.deepEqual(await queueCalls(page), []);
      await click(page, 'Review archive request');
      await click(page, 'Queue archive');
      await wait(page, 'dialog [role=status]', 'Archive queued for Tournament Schedule Review');
      assert.deepEqual(await queueCalls(page), [{ p_event: '311', p_expected_provider_id: '75314', p_expected_event_type: 'tournament' }]);
      await page.waitForSelector('dialog a[href="https://4mpadel.co.za/calendar/fixture-311?tab=results"]');
      assert.equal(await page.$eval('dialog .emr-body', node => node.scrollWidth <= node.clientWidth), true);
    }, [partial]);
  });

  await t.test('an organiser timetable is reviewed and saved for the exact private archive on a phone', () => withPage('admin', 390, async page => {
    await click(page, 'Migration review');
    await wait(page, 'dialog .emr-events', 'Partially Archived Open');
    await review(page, 'Partially Archived Open');
    await click(page, 'Private timetable');
    const dialog = 'dialog[aria-label="Private archive timetable"]';
    await wait(page, dialog, '1 played match');
    await page.type(`${dialog} input[required]`, 'Organiser-approved schedule');
    await page.type(`${dialog} textarea`, 'classId,matchId,startSast,court\n17,29,2026-10-13 14:45,Court 2');
    await click(page, 'Review private timetable');
    await wait(page, dialog, '2026-10-13 14:45');
    assert.equal(await page.evaluate(() => window.calls.some(([name]) => name==='save_admin_archived_timetable')), false);
    await page.evaluate(() => { window.revoked = true; });
    await click(page, 'Confirm private timetable');
    await wait(page, `${dialog} [role=alert]`, 'verified super-admin account');
    assert.equal(await page.evaluate(() => window.calls.some(([name]) => name==='save_admin_archived_timetable')), false);
    await page.evaluate(() => { window.revoked = false; });
    await click(page, 'Confirm private timetable');
    await wait(page, `${dialog} [role=status]`, 'Private timetable saved for 1 played match.');
    assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name==='save_admin_archived_timetable')), [
      ['save_admin_archived_timetable', {p_event:'103',p_provider:'755',p_expected_revision:0,p_evidence_key:'a'.repeat(64),
        p_reference:'Organiser-approved schedule',p_bookings:[{classId:'17',matchId:'29',startSast:'2026-10-13 14:45',court:'Court 2'}],p_review_key:'b'.repeat(64)}],
    ]);
    assert.equal(await page.$eval(`${dialog} .emr-body`, node => node.scrollWidth <= node.clientWidth), true);
    await click(page, 'Close timetable');
    await wait(page, 'dialog[aria-label="Migration review"]', 'Partially Archived Open');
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

  await t.test('a historical SAPA archive remains readable while an exact award identity refresh is reviewed and queued', () => {
    const archived = event({ eventId: '310', eventName: 'Archived SAPA Open', providerId,
      state: 'archived', archiveUpdatedAt: publishedAt, queueEligible: true, awardIdentityRefresh: true,
      evidence: Object.fromEntries(Object.keys(defaultEvidence).map(key => [key, 'archived'])) });
    return withPage('admin', 390, async page => {
      await click(page, 'Migration review');
      await wait(page, 'dialog .emr-events', archived.eventName);
      await review(page, archived.eventName);
      await wait(page, '.emr-detail', 'Refresh the player identities');
      await wait(page, '.emr-detail a', 'Open 4M archive');
      await click(page, 'Review award identity refresh');
      await wait(page, '.emr-confirm', 'This archive stays available');
      assert.deepEqual(await queueCalls(page), []);
      await click(page, 'Cancel');
      assert.deepEqual(await queueCalls(page), []);
      await click(page, 'Review award identity refresh');
      await page.evaluate(() => { window.foreignReceipt = true; });
      await click(page, 'Refresh award identities');
      await wait(page, 'dialog [role=alert]', 'did not confirm this exact archive request');
      await page.evaluate(() => { window.foreignReceipt = false; });
      await click(page, 'Review award identity refresh');
      await click(page, 'Refresh award identities');
      await wait(page, 'dialog [role=status]', `Archive queued for ${archived.eventName}`);
      await wait(page, 'dialog .emr-events', 'Capture queued');
      await wait(page, '.emr-detail a', 'Open 4M archive');
      assert.deepEqual(await queueCalls(page), Array(2).fill({ p_event: archived.eventId, p_expected_provider_id: providerId,
        p_expected_event_type: 'tournament' }));
    }, [archived]);
  });

  await t.test('batch review confirms exact targets once and refreshes from a partial receipt on a phone', () => withPage('admin', 390, async page => {
    await click(page, 'Migration review');
    await wait(page, 'dialog .emr-events', bulkTournament.eventName);
    assert.equal(await page.$(archiveCheckbox('Conflicting Quick Event')), null);
    for (const row of [bulkQueued, bulkClub, bulkTournament, bulkTeam]) await checkArchive(page, row.eventName);
    await wait(page, '.emr-batch-toolbar', '4 events selected');
    await click(page, 'Review selected archives');
    await page.waitForFunction(() => document.activeElement === document.querySelector('.emr-batch-review h3'));
    await wait(page, '.emr-batch-review h3', 'Review 4 archive requests');
    assert.deepEqual(await page.$$eval('.emr-batch-review li', nodes => nodes.map(node => [node.querySelector('strong').textContent, node.querySelector('small').textContent])), [
      [bulkTournament.eventName, `Tournament · 4M #${bulkTournament.eventId} · RankedIn #${bulkTournament.providerId}`],
      [bulkClub.eventName, 'Club league · 4M #202 · RankedIn #4322'],
      [bulkTeam.eventName, 'Team league · 4M #203 · RankedIn #8003'],
      [bulkQueued.eventName, 'Tournament · 4M #204 · RankedIn #8004'],
    ]);
    assert.deepEqual(await batchCalls(page), []);
    assert.deepEqual(await queueCalls(page), []);
    assert.equal(await page.$('dialog .emr-filters'), null);
    assert.equal(await page.$('dialog nav'), null);
    assert.equal(await page.$eval('dialog .emr-body', node => node.scrollWidth <= node.clientWidth), true);
    await click(page, 'Back to events');
    await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Review selected archives');
    await wait(page, '.emr-batch-toolbar', '4 events selected');
    assert.deepEqual(await batchCalls(page), []);
    await click(page, 'Review selected archives');
    await page.evaluate(() => { window.batchOutcomes = { '202': 'running', '203': 'changed', '204': 'already_queued' }; });
    await click(page, 'Queue selected archives');
    await wait(page, '.emr-batch-result [role=status]', '3 archive requests confirmed · 1 event needs another review');
    assert.deepEqual(await page.$$eval('.emr-batch-result li', nodes => nodes.map(node => [node.querySelector('strong').textContent, node.querySelector('.ap-status').textContent])), [
      [bulkTournament.eventName, 'Archive queued'], [bulkClub.eventName, 'Archive capture already running'],
      [bulkTeam.eventName, 'Source changed · review again'], [bulkQueued.eventName, 'Archive already queued'],
    ]);
    assert.deepEqual(await batchCalls(page), [{ p_events: [bulkTournament, bulkClub, bulkTeam, bulkQueued].map(target) }]);
    assert.deepEqual(await queueCalls(page), []);
    await page.waitForSelector(archiveCheckbox(bulkTeam.eventName));
    assert.equal(await page.$eval(archiveCheckbox(bulkTeam.eventName), node => node.checked), false);
    for (const row of [bulkTournament, bulkClub, bulkQueued]) assert.equal(await page.$(archiveCheckbox(row.eventName)), null);
    await review(page, bulkTeam.eventName);
    await wait(page, '.emr-detail-context', 'RankedIn #8150');
  }, bulkFirstPage));

  await t.test('paging, filtering and search clear the prior page selection', () => withPage('admin', 1280, async page => {
    await click(page, 'Migration review');
    await wait(page, 'dialog nav', '1–25 of 26 events');
    await checkArchive(page, bulkTournament.eventName);
    await wait(page, '.emr-batch-toolbar', '1 event selected');
    await click(page, 'Next');
    await wait(page, 'dialog nav', '26–26 of 26 events');
    assert.equal(await page.$(archiveCheckbox(bulkTournament.eventName)), null);
    await wait(page, '.emr-batch-toolbar', 'Select eligible events on this page');
    await checkArchive(page, bulkAnotherPage.eventName);
    await page.select('dialog select', 'rankedin');
    await wait(page, 'dialog nav', '1–5 of 5 events');
    assert.equal(await page.$eval(archiveCheckbox(bulkAnotherPage.eventName), checkbox => checkbox.checked), false);
    await checkArchive(page, bulkClub.eventName);
    await page.type('dialog input[type=search]', 'Regional');
    await click(page, 'Search');
    await wait(page, 'dialog nav', '1–1 of 1 events');
    assert.equal(await page.$(archiveCheckbox(bulkClub.eventName)), null);
    await checkArchive(page, bulkTeam.eventName);
    await click(page, 'Review selected archives');
    assert.deepEqual(await page.$$eval('.emr-batch-review li strong', nodes => nodes.map(node => node.textContent)), [bulkTeam.eventName]);
    assert.deepEqual(await batchCalls(page), []);
  }, [...bulkFirstPage, bulkAnotherPage]));

  await t.test('batch confirmation rechecks access, rejects foreign receipts, and preserves explicit single requests', () => withPage('admin', 1280, async page => {
    await click(page, 'Migration review');
    await checkArchive(page, bulkTournament.eventName);
    await click(page, 'Review selected archives');
    await page.evaluate(() => { window.revoked = true; });
    await click(page, 'Queue selected archives');
    await wait(page, 'dialog [role=alert]', 'verified super-admin');
    assert.deepEqual(await batchCalls(page), []);
    await page.evaluate(() => { window.revoked = false; window.foreignBatchTarget = true; });
    await checkArchive(page, bulkTournament.eventName);
    await click(page, 'Review selected archives');
    await click(page, 'Queue selected archives');
    await wait(page, 'dialog [role=alert]', 'did not confirm the exact batch');
    assert.equal(await page.$('.emr-batch-result'), null);
    assert.deepEqual(await batchCalls(page), [{ p_events: [target(bulkTournament)] }]);
    assert.deepEqual(await queueCalls(page), []);
    await page.evaluate(() => { window.foreignBatchTarget = false; window.batchRpcError = 'PGRST202'; });
    await checkArchive(page, bulkTournament.eventName);
    await click(page, 'Review selected archives');
    await click(page, 'Queue selected archives');
    await wait(page, 'dialog [role=alert]', 'Batch archive requests are unavailable');
    assert.deepEqual(await batchCalls(page), Array(2).fill({ p_events: [target(bulkTournament)] }));
    assert.deepEqual(await queueCalls(page), []);
    await page.waitForSelector('.emr-events');
    await review(page, bulkTournament.eventName);
    await click(page, 'Review archive request');
    await click(page, 'Queue archive');
    await wait(page, 'dialog [role=status]', 'Archive queued for Autumn Open tournament archive');
    assert.deepEqual(await queueCalls(page), [{ p_event: bulkTournament.eventId, p_expected_provider_id: providerId, p_expected_event_type: 'tournament' }]);
  }, [bulkTournament]));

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
      assert.equal(await page.$$eval('button', nodes => nodes.some(node => node.textContent.trim() === 'Player history review')), false);
      assert.deepEqual(await page.evaluate(() => window.calls), []);
    });
  });

  await t.test('player history separates verified matches from capture gaps and rechecks the exact request', () => withPage('admin', 390, async page => {
    const requests = () => page.evaluate(() => window.calls.filter(([name]) => name === 'request_admin_player_history_capture').map(([, args]) => args));
    await click(page, 'Player history review');
    await wait(page, 'dialog nav', '26 players · Page 1 of 2');
    await click(page, 'Next');
    await wait(page, 'dialog nav', 'Page 2 of 2');
    await page.select('dialog select', 'verified');
    await wait(page, 'dialog nav', '1 player · Page 1 of 1');
    assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'get_public_player_rankedin_participation')), false);
    await review(page, 'Verified Player');
    await wait(page, '.emr-detail', '0 verified matches');
    await wait(page, '.emr-detail', '3 verified past events');
    await page.select('dialog select', 'shared_link');
    await wait(page, '.emr-row-toggle', 'Duplicate Owner');
    await review(page, 'Duplicate Owner');
    await wait(page, '.emr-detail', 'Resolve the duplicate');
    assert.equal(await page.$('.emr-row-actions'), null);
    await page.select('dialog select', 'unavailable');
    await page.type('dialog input[type=search]', '9007199254741008');
    await click(page, 'Search');
    await wait(page, '.emr-row-toggle', 'Archive Candidate');
    await review(page, 'Archive Candidate');
    await wait(page, '.emr-warning', 'match total changed');
    await wait(page, '.emr-detail', 'Past-event archive unavailable');
    await click(page, 'Review capture');
    await wait(page, '.emr-confirm', 'R123456789');
    await click(page, 'Cancel');
    assert.deepEqual(await requests(), []);
    await click(page, 'Review capture');
    await page.evaluate(() => { window.revoked = true; });
    await click(page, 'Queue capture');
    await wait(page, 'dialog [role=alert]', 'verified super-admin');
    assert.deepEqual(await requests(), []);
    await page.evaluate(() => { window.revoked = false; window.playerChanged = true; });
    await click(page, 'Review capture');
    await click(page, 'Queue capture');
    await wait(page, 'dialog [role=alert]', 'capture status changed');
    await page.evaluate(() => { window.playerChanged = false; });
    await click(page, 'Review capture');
    await click(page, 'Queue capture');
    await wait(page, 'dialog [role=status]', 'Capture queued for Archive Candidate');
    await wait(page, '.emr-row-toggle', 'Capture queued');
    assert.deepEqual(await requests(), Array(2).fill({
      p_player: '9007199254741008', p_expected_provider_id: 'R123456789', p_review_token: 'a'.repeat(64),
    }));
    assert.equal(await page.$eval('dialog .emr-body', el => el.scrollWidth <= el.clientWidth), true);
    await click(page, 'Done');
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), 'Player history review');
  }));

  await t.test('past-event capture uses the reviewed player and keeps verified events visible while queuing', () => withPage('admin', 390, async page => {
    await click(page, 'Player history review');
    await wait(page, '.emr-row-toggle', 'Verified Player');
    assert.deepEqual(await participationReviews(page), []);
    await review(page, 'Verified Player');
    await wait(page, archiveSection, '3 verified past events');
    await wait(page, `${archiveSection} [role=status]`, 'Past-event capture finished');
    assert.deepEqual(await participationReviews(page), [{ p_player: '202', p_expected_provider_id: 'R223456789' }]);
    assert.deepEqual(await participationCalls(page, 'get_public_player_rankedin_participation'), []);
    await click(page, 'Review past-event capture');
    await wait(page, '.emr-confirm', 'Queue past-event capture for Verified Player?');
    await wait(page, '.emr-confirm', 'R223456789');
    await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Cancel');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Review past-event capture');
    assert.deepEqual(await participationRequests(page), []);
    await click(page, 'Review past-event capture');
    await page.evaluate(() => { window.pauseParticipationRequest = true; });
    await click(page, 'Queue past-event capture');
    await page.waitForFunction(() => Boolean(window.resumeParticipationRequest));
    await wait(page, archiveSection, '3 verified past events');
    await wait(page, '.emr-detail', '0 verified matches');
    assert.equal(await page.$eval('.emr-confirm .ap-primary', node => node.disabled), true);
    await page.evaluate(() => { window.pauseParticipationRead = true; window.resumeParticipationRequest(); });
    await wait(page, 'dialog .emr-notice', 'Past-event capture queued for Verified Player.');
    await wait(page, archiveSection, 'Checking the past-event archive');
    await wait(page, archiveSection, '3 verified past events');
    await page.waitForFunction(() => Boolean(window.resumeParticipationRead));
    await page.evaluate(() => window.resumeParticipationRead());
    await wait(page, `${archiveSection} [role=status]`, 'Past-event capture queued');
    assert.deepEqual(await participationRequests(page), [
      { p_player: '202', p_expected_provider_id: 'R223456789', p_review_token: 'd'.repeat(64) },
    ]);
    assert.deepEqual(await participationCalls(page, 'request_admin_player_history_capture'), []);
    assert.equal(await page.$(`${archiveSection} button`), null);
    await click(page, 'Review capture');
    await wait(page, '.emr-confirm', 'capture the match history');
    assert.equal(await page.$eval('dialog .emr-body', node => node.scrollWidth <= node.clientWidth), true);
  }));

  await t.test('past-event retry checks authority and refreshes stale or mismatched requests', () => withPage('admin', 800, async page => {
    await click(page, 'Player history review');
    await wait(page, '.emr-row-toggle', 'Archive Candidate');
    await review(page, 'Archive Candidate');
    await wait(page, archiveSection, 'Some past-event records could not be verified');
    await click(page, 'Review past-event capture');
    await page.evaluate(() => { window.revoked = true; });
    await click(page, 'Retry past-event capture');
    await wait(page, 'dialog [role=alert]', 'verified super-admin');
    assert.deepEqual(await participationRequests(page), []);

    await page.evaluate(() => { window.revoked = false; window.participationRequestError = '42501'; });
    await click(page, 'Review past-event capture');
    await click(page, 'Retry past-event capture');
    await wait(page, 'dialog [role=alert]', 'no longer has access to queue past-event capture');

    await page.evaluate(() => { window.participationRequestError = '40001'; });
    await click(page, 'Review past-event capture');
    await click(page, 'Retry past-event capture');
    await wait(page, 'dialog [role=alert]', 'past-event capture status changed');

    await page.evaluate(() => { window.participationRequestError = null; window.foreignParticipationReceipt = true; });
    await click(page, 'Review past-event capture');
    await click(page, 'Retry past-event capture');
    await wait(page, 'dialog [role=alert]', 'did not confirm this exact past-event capture');

    await page.evaluate(() => { window.foreignParticipationReceipt = false; });
    await click(page, 'Review past-event capture');
    await click(page, 'Retry past-event capture');
    await wait(page, `${archiveSection} [role=status]`, 'Past-event capture queued');
    assert.deepEqual(await participationRequests(page), Array(4).fill({
      p_player: '9007199254741008', p_expected_provider_id: 'R123456789', p_review_token: 'c'.repeat(64),
    }));
    assert.equal((await participationReviews(page)).length, 6);
    await click(page, 'Review capture');
    await wait(page, '.emr-confirm', 'capture the match history');
  }));

  await t.test('a queued routine capture can be prioritized once', () => withPage('admin', 390, async page => {
    await page.evaluate(() => { window.fixtureParticipation[1].captureStatus = 'queued'; });
    await click(page, 'Player history review');
    await wait(page, '.emr-row-toggle', 'Verified Player');
    await review(page, 'Verified Player');
    await wait(page, archiveSection, 'Past-event capture queued');
    await click(page, 'Review past-event capture');
    await wait(page, '.emr-confirm', 'This moves the queued job ahead of routine captures.');
    await click(page, 'Prioritize past-event capture');
    await wait(page, 'dialog .emr-notice', 'Past-event capture prioritized for Verified Player.');
    await wait(page, archiveSection, 'Past-event capture queued');
    assert.equal(await page.$(`${archiveSection} button`), null);
    assert.deepEqual(await participationRequests(page), [{
      p_player: '202', p_expected_provider_id: 'R223456789', p_review_token: 'd'.repeat(64),
    }]);
  }));

  await t.test('past-event loading and unsupported or mismatched review preserve match controls', () => withPage('admin', 390, async page => {
    await page.evaluate(() => { window.pauseParticipationRead = true; window.participationReadError = 'PGRST202'; });
    await click(page, 'Player history review');
    await wait(page, '.emr-row-toggle', 'Verified Player');
    await review(page, 'Verified Player');
    await wait(page, archiveSection, 'Checking the past-event archive');
    assert.equal(await page.$(`${archiveSection} button`), null);
    await click(page, 'Review capture');
    await wait(page, '.emr-confirm', 'capture the match history');
    await click(page, 'Cancel');
    await page.evaluate(() => { window.pauseParticipationRead = false; window.resumeParticipationRead(); });
    await wait(page, archiveSection, 'Past-event capture is unavailable on this connection');
    await wait(page, archiveSection, '3 verified past events');
    assert.equal(await page.$(`${archiveSection} button`), null);
    assert.deepEqual(await participationCalls(page, 'get_public_player_rankedin_participation'), [
      { p_player_id: '202', p_rankedin_id: 'R223456789', p_limit: 1, p_offset: 0 },
    ]);
    await page.evaluate(() => { window.participationReadError = null; window.foreignParticipationReview = true; });
    await click(page, 'Refresh history status');
    await wait(page, archiveSection, 'Could not confirm past-event capture status');
    assert.equal(await page.$(`${archiveSection} button`), null);
    assert.deepEqual(await participationRequests(page), []);
    await page.evaluate(() => {
      window.foreignParticipationReview = false;
      window.fixtureParticipation[1].verifiedEvents = 0;
    });
    await click(page, 'Refresh history status');
    await wait(page, archiveSection, '0 verified past events');
    await page.evaluate(() => {
      Object.assign(window.fixtureParticipation[0], { stage: 'profile', captureStatus: 'idle', captureIssue: null, captureAt: null });
    });
    await review(page, 'Archive Candidate');
    await wait(page, archiveSection, 'RankedIn profile check available');
    await click(page, 'Review past-event capture');
    await wait(page, '.emr-confirm', 'check the linked profile before capturing past events');
    await click(page, 'Queue past-event capture');
    await wait(page, 'dialog .emr-notice', 'RankedIn profile check queued for Archive Candidate.');
  }));
});
