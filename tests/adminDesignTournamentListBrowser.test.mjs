import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter } from 'react-router-dom';
  import TournamentAdminWorkspace from './src/pages/admin-preview/TournamentAdminWorkspace.jsx';

  const actor={id:'delegated-organiser'};
  const first={id:77,event_name:'Verified Open',start_date:'2035-02-02',end_date:'2035-02-03',venue:'Harbour Courts',
    slug:'verified-open',capabilities:['results']};
  const second={id:'78',event_name:'Verified Cup',start_date:'2035-01-21',end_date:'2035-01-22',venue:null,
    slug:'verified-cup',capabilities:['schedule']};
  const {mode}=window;
  const scopeId=mode==='tenant'?'org:fixture':'all';
  const verifiedEventList=mode==='absent'?undefined:{userId:mode==='foreign'?'other':actor.id,
    scopeId:mode==='wrong-scope'?'org:other':scopeId,events:mode==='empty'?[]:mode==='malformed'?[{...first,capabilities:'results'}]:[first,second]};
  const requests=window.requests=[];
  const client={async rpc(name,args){return new Promise(resolve=>requests.push({name,args,resolve}));}};
  window.finish=(index,outcome)=>{
    const request=requests[index];
    if(outcome==='denied') request.resolve({error:{code:'42501',message:'Tournament assignment expired.'}});
    else if(outcome==='fresh-list') request.resolve({data:[{...second,event_name:'Refreshed Cup'}]});
    else if(outcome==='malformed-list') request.resolve({data:[{...second,id:false}]});
    else request.resolve({data:{event:{...first,id:outcome==='wrong-detail'?78:77,event_name:'Fresh Open',is_visible:true},
      capabilities:['finance'],divisions:[],draws:[],entries:[],matches:[],sets:[],standings:[],confirmations:[],registrations:[],
      audit:[],access:[],finalisations:[],settings:{}}});
  };
  createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[
    '/admin-preview/tournaments'+(mode==='direct'?'?event=77':'')]}>
    <TournamentAdminWorkspace client={client} session={{user:actor}} scopeId={scopeId} verifiedEventList={verifiedEventList}/>
  </MemoryRouter>);
`;

test('delegated Tournament Manager renders verified list cards during refresh and opens only fresh event details', async t => {
    const bundle = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
        write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' },
        define: { 'import.meta.env': '{}' }, plugins: [{ name: 'fixture-client', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'client', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;' }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const open = async mode => {
        const page = await browser.newPage();
        t.after(() => page.isClosed() || page.close());
        await page.setRequestInterception(true);
        page.on('request', request => request.abort());
        await page.setContent('<div id="root"></div>');
        await page.evaluate(mode => { window.mode = mode; }, mode);
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        await page.waitForFunction(() => window.requests?.length === 1);
        return page;
    };
    const list = await open('delegated');
    const cardSelector = '.tm-event-card';
    assert.equal(await list.$eval('[role=status]', line => line.textContent), 'Refreshing tournaments…');
    assert.deepEqual(await list.$$eval(cardSelector, cards => cards.map(card => [card.querySelector('h2').textContent,
        card.querySelector('p').textContent, card.getAttribute('href')])), [
        ['Verified Open','2035-02-02 · Harbour Courts','/admin-preview/tournaments?event=77&workspace=results'],
        ['Verified Cup','2035-01-21 · Venue to be confirmed','/admin-preview/tournaments?event=78&workspace=overview'],
    ]);
    const search = 'input[aria-label="Search tournaments"]';
    await list.type(search, 'harbour');
    await list.waitForFunction(selector => document.querySelectorAll(selector).length === 1, {}, cardSelector);
    await list.click(cardSelector);
    await list.waitForFunction(() => window.requests.length === 2);
    assert.deepEqual(await list.evaluate(() => window.requests.map(({name,args}) => [name,args])), [
        ['tm_list_events',{}],['tm_snapshot',{p_event:'77'}],
    ]);
    assert.equal(await list.$eval('[role=status]', line => line.textContent), 'Loading this tournament…');
    assert.equal(await list.$(cardSelector), null);
    assert.equal(await list.$('nav[aria-label="Tournament workspaces"]'), null);
    await list.evaluate(() => window.finish(0,'fresh-list'));
    await list.evaluate(() => window.finish(1,'detail'));
    const nav='nav[aria-label="Tournament workspaces"]';
    await list.waitForSelector(nav);
    assert.equal(await list.$eval('h1', heading => heading.textContent), 'Fresh Open');
    assert.deepEqual(await list.$$eval(`${nav} a`, links => links.map(link => link.textContent)), ['Overview','Finances','Activity log']);

    const empty = await open('empty');
    assert.equal(await empty.$eval('.tm-empty h2', heading => heading.textContent), 'No tournaments assigned');
    assert.equal(await empty.$eval('[role=status]', line => line.textContent), 'Refreshing tournaments…');
    await empty.evaluate(() => window.finish(0,'fresh-list'));
    await empty.waitForSelector(cardSelector);
    assert.equal(await empty.$eval(`${cardSelector} h2`, heading => heading.textContent), 'Refreshed Cup');
    assert.equal(await empty.$('.tm-empty'), null);

    for (const mode of ['absent','foreign','wrong-scope','tenant','malformed']) {
        const waiting = await open(mode);
        assert.equal(await waiting.$(cardSelector), null, mode);
        assert.equal(await waiting.$('.tm-empty'), null, mode);
        assert.equal(await waiting.$eval('[role=status]', line => line.textContent), 'Loading tournaments…', mode);
        await waiting.close();
    }

    const denied = await open('delegated');
    await denied.waitForSelector(cardSelector);
    await denied.evaluate(() => window.finish(0,'denied'));
    await denied.waitForSelector('[role=alert]');
    assert.equal(await denied.$eval('[role=alert]', line => line.textContent), 'Tournament assignment expired.');
    assert.equal(await denied.$(cardSelector), null);
    await denied.$$eval('button', buttons => buttons.find(button => button.textContent === 'Try again').click());
    await denied.waitForFunction(() => window.requests.length === 2);
    await denied.evaluate(() => window.finish(1,'malformed-list'));
    await denied.waitForSelector('[role=alert]');
    assert.match(await denied.$eval('[role=alert]', line => line.textContent), /unexpected response/);
    assert.equal(await denied.$(cardSelector), null);

    const direct = await open('direct');
    assert.deepEqual(await direct.evaluate(() => window.requests.map(({name,args}) => [name,args])), [['tm_snapshot',{p_event:'77'}]]);
    assert.equal(await direct.$(cardSelector), null);
    await direct.evaluate(() => window.finish(0,'wrong-detail'));
    await direct.waitForSelector('[role=alert]');
    assert.match(await direct.$eval('[role=alert]', line => line.textContent), /requested tournament snapshot was not returned/);
    assert.equal(await direct.$(nav), null);
});
