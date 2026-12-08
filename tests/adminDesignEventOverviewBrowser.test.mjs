import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { registrationCloseState } from '../src/utils/eventRegistrationClose.js';
import { loadRegistrationShortcuts } from '../src/pages/admin-preview/eventManagerData.js';

const now = Date.parse('2035-01-03T12:00:00Z');
test('the shared deadline uses the exact instant and whole days remaining', () => {
    for (const value of [null, '', 0, 'not a date']) {
        assert.deepEqual(registrationCloseState(value, now), { value: '—', label: 'Not set', tone: 'neutral' });
    }
    assert.deepEqual(registrationCloseState('2035-01-03T14:00:00+02:00', now), { value: 'Closed', label: '', tone: 'danger' });
    assert.deepEqual(registrationCloseState('2035-01-04T13:59:59+02:00', now), { value: 'Today', label: '', tone: 'warning' });
    assert.deepEqual(registrationCloseState('2035-01-04T14:00:00+02:00', now), { value: '1', label: 'Day', tone: 'positive' });
    assert.deepEqual(registrationCloseState('2035-01-06T08:00:00+02:00', now), { value: '2', label: 'Days', tone: 'positive' });
});

test('Event Manager command shortcuts read only an eight-row shortlist in event batch order', async () => {
    const events = Array.from({ length: 101 }, (_, index) => ({ id: index + 1 }));
    const controller = new AbortController();
    const calls = [];
    const client = { from(table) {
        assert.equal(table, 'event_registrations');
        let ids, limit;
        const query = {
            select(columns) { assert.equal(columns, 'id,event_id,full_name,email'); return query; },
            in(field, filter) { assert.equal(field, 'event_id'); ids = filter; return query; },
            order(field) { assert.equal(field, 'id'); return query; },
            limit(count) { limit = count; return query; },
            abortSignal(signal) {
                assert.equal(signal, controller.signal);
                calls.push({ ids, limit });
                const rowIds = ids[0] === 1 ? [91, 92] : [1, 2, 3, 4, 5, 6, 7, 8];
                return Promise.resolve({ data: rowIds.slice(0, limit).map(id => ({ id })) });
            },
        };
        return query;
    } };
    assert.deepEqual((await loadRegistrationShortcuts(client, events, controller.signal)).map(row => row.id), [91, 92, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(calls, [{ ids: events.slice(0, 50).map(event => event.id), limit: 8 },
        { ids: events.slice(50, 100).map(event => event.id), limit: 6 }]);
});

const fixture = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import EventManagerDashboard from './src/pages/admin-preview/EventManagerDashboard.jsx';
  import { buildFinanceOverviewSummaries } from './src/utils/eventFinanceSummary.js';
  import './src/pages/AdminPreview.css';

  Date.now = () => ${now};
  const names = ['Cape Pairs Open','Coastal Doubles','City Open','Highveld Pairs','Garden Route Cup','Valley Open','Bronze Cup'];
  const deadlines = ['2035-01-06T08:00:00+02:00','2035-01-04T08:00:00+02:00','2035-01-03T14:00:00+02:00',
    null,'2035-01-04T14:00:00+02:00','2035-01-08T18:30:00+02:00',null];
  const events = names.map((event_name,index) => ({ id:index+51,event_name,finance_managed:true,sapa_status:index===6?'Bronze':'Silver',
    is_manual:index!==1,entry_fee:450,start_date:'2035-02-01',registration_closes_at:deadlines[index],
    organisations:{name:'Fictional Padel'},clubs:{name:'Fictional Padel Club'} }));
  const session = { user:{ id:'fixture-organiser' }, access_token:'fixture-token' };
  const otherSession = { user:{ id:'other-organiser' }, access_token:'other-token' };
  let activeActor = session.user;
  const reg = { event_id:51,status:'registered',division_id:'doubles',division:'Doubles',payment_status:'paid' };
  const registrations = [
    {...reg,id:'paid',email:'paid@example.test'},
    {...reg,id:'duplicate',email:'paid@example.test',payment_status:'pending'},
    {...reg,id:'comped',email:'comped@example.test'},
    {...reg,id:'unverified',email:'unverified@example.test'},
    {...reg,id:'pending',email:'pending@example.test',payment_status:'pending'},
    {...reg,id:'removed',email:'removed@example.test',status:'cancelled'},
    {...reg,id:'withdrawn',email:'withdrawn@example.test',status:'withdrawn'},
  ];
  const payment = { event_id:51,status:'success',payment_type:'event_entry_fee' };
  const payments = [
    {...payment,id:'p1',reference:'PX-1',payment_method:'paystack',amount:450,metadata:{registration_id:'paid'}},
    {...payment,id:'p2',reference:'PX-2',payment_method:'manual',amount:0,metadata:{registration_id:'comped',free_entry:true}},
    {...payment,id:'p3',reference:'PX-3',payment_method:'paystack',amount:450,metadata:{registration_id:'removed'}},
  ];
  const divisions = [{ id:'doubles',event_id:51,name:'Doubles',entry_fee:450 }];
  const participants = [{ id:'imported',event_id:52,class_name:'Open',full_name:'Fictional queued player',is_paid:false }];
  window.summaryCalls=[];
  window.openedEvents=[];
  window.pendingTotals=[];
  window.startedAt=performance.now();
  const defer = callback => new Promise(resolve => callback(resolve));
  const client = {
    auth: { getUser:async token=>({data:{user:window.mode==='auth'&&token?{id:'different-user'}:
      token==='other-token'?otherSession.user:token==='fixture-token'?session.user:activeActor}}) },
    from(table) {
      if (table!=='event_management_completion') throw new Error('Unexpected raw record request: '+table);
      const priorActor = activeActor === session.user;
      let from;
      const query={select:()=>query,in:()=>query,order:()=>query,range:start=>{from=start; return query;},
        then:resolve=>{
          if (['delayed','completed-filter','scope-change'].includes(window.mode) && priorActor && from===0)
            return defer(finish=>{window.releaseStatus=()=>finish({data:window.mode==='delayed'?[]:[{event_id:56,completed_at:'2035-01-01'}]});}).then(resolve);
          if (window.mode==='status-error') return resolve({error:{message:'Fictional status delay'}});
          return resolve({data:[]});
        },
      };
      return query;
    },
    functions: { async invoke(name,{body,headers,signal}) {
      const ids=body.event_ids;
      window.summaryCalls.push([name,ids,headers?.Authorization,Boolean(signal)]);
      const priorActor = headers.Authorization==='Bearer fixture-token';
      if (['delayed','scope-change'].includes(window.mode) && priorActor) await defer(release=>window.pendingTotals.push({ ids, release, signal }));
      const summaries=buildFinanceOverviewSummaries({events:events.filter(event=>ids.includes(event.id)),
        registrations:priorActor?registrations:[],divisions,payments,participants});
      return {data:{summaries:window.mode==='partial'&&ids.length===1?[]:summaries}};
    } },
  };
  function Fixture() {
    const [actor, setActor] = useState(session);
    activeActor=actor.user;
    window.switchOrganiser=()=>setActor(otherSession);
    return <EventManagerDashboard events={events} registrations={[]} go={(page,{event}={})=>window.openedEvents.push([page,event?.id])}
      client={client} session={actor} scopeId={actor===session?'org:fixture':'org:other'} canReadSnapshots />;
  }
  createRoot(document.querySelector('.ap-main')).render(<Fixture />);
`;

test('Event Manager displays the legacy registration deadline and reconciled entry counts', async t => {
    const buildResult = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() },
        bundle: true, write: false, format: 'iife', jsx: 'automatic', outfile: 'fixture.js', define: { 'import.meta.env': '{}' },
        plugins: [{ name: 'fixture-client', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'client', namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};' }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const open = async mode => {
        const page = await browser.newPage();
        t.after(() => page.isClosed() || page.close());
        await page.setRequestInterception(true);
        page.on('request', request => request.abort());
        await page.setViewport({ width: 1536, height: 940 });
        await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
        await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><div class="ap-root" style="display:block"><main class="ap-main"></main></div>');
        await page.evaluate(mode => { window.mode = mode; }, mode);
        await page.addStyleTag({ content: buildResult.outputFiles.find(file => file.path.endsWith('.css')).text });
        await page.addScriptTag({ content: buildResult.outputFiles.find(file => file.path.endsWith('.js')).text });
        return page;
    };
    const page = await open('normal');
    await page.waitForFunction(() => document.querySelector('.em-comped')?.textContent === '1 comped');
    assert.deepEqual(await page.$$eval('thead th', cells => cells.map(cell => cell.textContent).slice(3, 5)), ['Registration closes in', 'Entries']);
    assert.deepEqual(await page.$$eval('tbody tr', rows => rows.slice(0, 5).map(row => [
        row.cells[3].querySelector('.ap-status')?.textContent ?? row.cells[3].innerText.replace(/\s+/g, ' '),
        row.cells[4].querySelector('strong').textContent,[...row.cells[4].querySelectorAll('small')].map(line => line.textContent)])), [
        ['2 Days','4',['1 paid','1 comped']], ['Today','1',['0 paid']], ['Closed','0',['0 paid']], ['— Not set','0',['0 paid']], ['1 Day','0',['0 paid']],
    ]);
    assert.deepEqual(await page.evaluate(() => window.summaryCalls), [
        ['event-finance-summary',[51,52,53,54,55],'Bearer fixture-token',true],
        ['event-finance-summary',[56],'Bearer fixture-token',true],
    ]);
    if (process.env.FOURM_EVENT_OVERVIEW_SCREENSHOT) await page.screenshot({ path: process.env.FOURM_EVENT_OVERVIEW_SCREENSHOT, fullPage: true });

    await page.setViewport({ width: 390, height: 844 });
    const mobile = await page.$eval('.pp-table-wrap', element => {
        element.scrollLeft = element.scrollWidth;
        return { tableWidth:element.scrollWidth, visible:element.clientWidth, scrolled:element.scrollLeft,
            pageWidth:document.documentElement.scrollWidth };
    });
    assert.ok(mobile.tableWidth > mobile.visible && mobile.scrolled > 0);
    assert.equal(mobile.pageWidth, 390);

    const partial = await open('partial');
    await partial.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('Incomplete event summaries'));
    assert.deepEqual(await partial.$$eval('tbody tr', rows => rows.slice(0, 5).map(row => row.cells[4].querySelector('strong').textContent)), ['4','1','0','0','0']);
    assert.equal(await partial.$eval('tbody tr:last-child', row => row.cells[4].textContent), 'Unavailable');
    await partial.evaluate(() => { window.mode = 'normal'; });
    await partial.$$eval('[role=alert] button', buttons => buttons.find(button => button.textContent === 'Retry totals').click());
    await partial.waitForFunction(() => document.querySelector('tbody tr:last-child .em-entries-total')?.textContent === '0');

    const wrongUser = await open('auth');
    await wrongUser.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('Sign in again'));
    assert.deepEqual(await wrongUser.evaluate(() => window.summaryCalls), []);
    assert.equal(await wrongUser.$eval('tbody tr', row => row.cells[4].textContent), 'Unavailable');

    const delayed = await open('delayed');
    await delayed.waitForSelector('button[aria-label="Open Cape Pairs Open"]');
    const firstRow = await delayed.evaluate(() => performance.now() - window.startedAt);
    await delayed.click('button[aria-label="Open Cape Pairs Open"]');
    assert.deepEqual(await delayed.evaluate(() => window.openedEvents), [['event',51]]);
    assert.equal(await delayed.$eval('tbody tr', row => row.cells[4].textContent), 'Loading…');
    assert.equal(await delayed.$eval('tbody tr', row => row.cells[7].textContent), 'Checking status…');
    assert.deepEqual(await delayed.$eval('progress', progress => [progress.value,progress.max]), [0,6]);
    await delayed.waitForFunction(() => window.pendingTotals.length === 1 && Boolean(window.releaseStatus));
    await delayed.evaluate(() => window.pendingTotals[0].release());
    await delayed.waitForFunction(() => document.querySelector('progress')?.value === 5 && window.pendingTotals.length === 2);
    const firstBatch = await delayed.evaluate(() => performance.now() - window.startedAt);
    assert.equal(await delayed.$eval('.em-totals-progress span', line => line.textContent), '5 of 6 events updated');
    assert.equal(await delayed.$eval('tbody tr', row => row.cells[4].querySelector('strong').textContent), '4');
    assert.equal(await delayed.$eval('tbody tr:last-child', row => row.cells[4].textContent), 'Loading…');
    assert.equal(await delayed.$eval('[data-state="Completed"] strong', count => count.textContent), '—');
    await delayed.evaluate(() => window.pendingTotals[1].release());
    await delayed.waitForFunction(() => Boolean(document.querySelector('tbody tr:last-child .em-entries-total')) && !document.querySelector('progress'));
    const lastBatch = await delayed.evaluate(() => performance.now() - window.startedAt);
    assert.ok(lastBatch > firstBatch && firstBatch > firstRow);
    t.diagnostic(`Synthetic elapsed milliseconds: first openable row ${Math.round(firstRow)}, first five totals ${Math.round(firstBatch)}, all six totals ${Math.round(lastBatch)}`);
    await delayed.evaluate(() => window.releaseStatus());
    await delayed.waitForFunction(() => document.querySelector('tbody tr').cells[7].textContent === 'Upcoming');

    const statusError = await open('status-error');
    await statusError.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('Fictional status delay'));
    assert.equal(await statusError.$eval('tbody tr', row => row.cells[7].textContent), 'Status unavailable');
    await statusError.waitForSelector('.em-comped');
    await statusError.evaluate(() => { window.mode = 'normal'; });
    await statusError.$$eval('[role=alert] button', buttons => buttons.find(button => button.textContent === 'Retry status').click());
    await statusError.waitForFunction(() => document.querySelector('tbody tr').cells[7].textContent === 'Upcoming');
    assert.equal(await statusError.evaluate(() => window.summaryCalls.length), 2);

    const completedFilter = await open('completed-filter');
    await completedFilter.waitForFunction(() => Boolean(window.releaseStatus));
    await completedFilter.click('[data-state="Completed"]');
    await completedFilter.waitForFunction(() => document.querySelector('[data-state="Completed"]').getAttribute('aria-pressed') === 'true');
    assert.match(await completedFilter.$eval('.em-note[role=status]', note => note.textContent), /Showing all matching events/);
    assert.deepEqual(await completedFilter.$$eval('tbody tr', rows => rows.map(row => row.cells[7].textContent)), Array(6).fill('Checking status…'));
    await completedFilter.evaluate(() => window.releaseStatus());
    await completedFilter.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1 && document.querySelector('tbody tr').cells[7].textContent === 'Completed');
    assert.match(await completedFilter.$eval('tbody tr', row => row.cells[0].textContent), /Valley Open/);

    const scopeChange = await open('scope-change');
    await scopeChange.waitForFunction(() => window.pendingTotals.length === 1 && Boolean(window.releaseStatus));
    await scopeChange.evaluate(() => window.pendingTotals[0].release());
    await scopeChange.waitForFunction(() => document.querySelector('.em-comped')?.textContent === '1 comped' && window.pendingTotals.length === 2);
    await scopeChange.evaluate(() => window.switchOrganiser());
    await scopeChange.waitForFunction(() => document.querySelector('tbody tr .em-entries-total')?.textContent === '0' && !document.querySelector('progress'));
    await scopeChange.evaluate(() => { window.pendingTotals[1].release(); window.releaseStatus(); });
    await scopeChange.waitForFunction(() => window.pendingTotals[1].signal.aborted && document.querySelector('tbody tr:last-child').cells[7].textContent === 'Upcoming');
    assert.equal(await scopeChange.$eval('tbody tr .em-entries-total', total => total.textContent), '0');
    assert.equal(await scopeChange.$('.em-comped'), null);
});
