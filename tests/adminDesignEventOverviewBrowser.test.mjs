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
  const client = {
    auth: { getUser:async token=>({data:{user:window.mode==='auth'&&token?{id:'different-user'}:session.user}}) },
    from(table) {
      if (table!=='event_management_completion') throw new Error('Unexpected raw record request: '+table);
      const query={select:()=>query,in:()=>query,order:()=>query,range:()=>query,then:resolve=>resolve({data:[]})};
      return query;
    },
    functions: { async invoke(name,{body,headers,signal}) {
      const ids=body.event_ids;
      window.summaryCalls.push([name,ids,headers?.Authorization,Boolean(signal)]);
      const summaries=buildFinanceOverviewSummaries({events:events.filter(event=>ids.includes(event.id)),
        registrations,divisions,payments,participants});
      return {data:{summaries:window.mode==='partial'&&ids.length===1?[]:summaries}};
    } },
  };
  createRoot(document.querySelector('.ap-main')).render(<EventManagerDashboard events={events} registrations={[]} go={()=>{}}
    client={client} session={session} scopeId="org:fixture" canReadSnapshots />);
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
    if (process.env.FOURM_EVENT_OVERVIEW_SCREENSHOT) await page.screenshot({ path: process.env.FOURM_EVENT_OVERVIEW_SCREENSHOT });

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
    assert.deepEqual(await partial.$$eval('tbody tr', rows => rows.map(row => row.cells[4].textContent)), Array(6).fill('Unavailable'));
    await partial.evaluate(() => { window.mode = 'normal'; });
    await partial.$$eval('[role=alert] button', buttons => buttons.find(button => button.textContent === 'Retry snapshots').click());
    await partial.waitForFunction(() => document.querySelector('.em-comped')?.textContent === '1 comped');

    const wrongUser = await open('auth');
    await wrongUser.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('Sign in again'));
    assert.deepEqual(await wrongUser.evaluate(() => window.summaryCalls), []);
    assert.equal(await wrongUser.$eval('tbody tr', row => row.cells[4].textContent), 'Unavailable');
});
