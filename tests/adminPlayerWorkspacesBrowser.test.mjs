import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const compatibility = new Set(JSON.parse(await readFile(new URL('../admin-review-compat/paths.json', import.meta.url), 'utf8')));
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { BrowserRouter } from 'react-router-dom';
  import AdminPreview from './src/pages/AdminPreview.jsx';
  const actor = { id:'operator', email:'staff@example.test' };
  const player = { id:42, name:'Alex Example', email:'alex_42@example.test' };
  const org = { id:'club-org', name:'Coastal Association', status:'approved' };
  const club = { id:'linked-club', name:'East Club', status:'published' };
  const ok = data => ({ data, error:null });
  window.mode = 'none';
  window.calls = [];
  window.actor = actor;
  const summary = id => ({
    id, stats:{entries:0,billed:0,collected:0,outstanding:0,paidCount:0,compedCount:0,uniquePlayersCount:0,licenses:{full:0,temp:0,none:0}},
    settlement:{basis:'current_registrations_v1',issues:[],activeEntries:0,grossEntryFees:0,totalAmountBilled:0,pendingAmount:0,
      paid4M:0,paidClub:0,compedEntries:0,commission:0,interimPaid:0,organiserRetained:0,entryFeesRefunded:0,dueToOrg:0},
  });
  window.client = {
    functions:{invoke:async (name,{body})=>{
      if(name!=='event-finance-summary')throw Error('Unexpected operation: '+name);
      window.calls.push([name,body.event_ids]);
      return ok({summaries:body.event_ids.map(summary)});
    }},
    auth: { getUser:async () => ok({user:actor}) },
    rpc(name,args) {
      window.calls.push([name,args]);
      const result=Promise.resolve(ok(name==='is_super_admin'? args.user_email===actor.email && !window.revoke :
        name==='account_is_active' ? true : []));
      result.abortSignal=()=>result;
      return result;
    },
    from(table) {
      let offset=0, filters={}, fields='';
      const query={
        range(from){offset=from;return query}, order(){return query}, limit(){return query},
        select(projection){fields=projection;return query}, abortSignal(){return query}, neq(){return query},
        is(){return query}, or(){return query}, not(){return query}, gte(){return query}, lte(){return query},
        eq(field,v){filters[field]=v;return query}, in(field,v){filters[field]=v;return query},
        ilike(field,v){filters[field]=v;return query},
        async single(){if(table==='players' && filters.id===42)return ok(player);throw Error('Unexpected single '+table)},
        maybeSingle(){const result=Promise.resolve(ok(null));result.abortSignal=()=>result;return result},
        then(yes,no) {
          window.calls.push([table,filters]);
          let rows=[];
          if(table==='temporary_licenses' && window.holdProfile) {
            window.finishProfile=()=>yes(ok([]));
            return;
          }
          if(table==='players') rows=[player];
          if(table==='players' && filters.email && window.mode==='ambiguous')rows.push({...player,id:43});
          if(table==='organisation_members'){
            rows=[{user_email:'alexX42@example.test',role:'owner',organisations:{...org,id:'other',name:'Other host'}}];
            if(window.mode==='host') rows.push({user_email:player.email.toUpperCase(),role:'admin',organisations:org});
          }
          if(table==='club_members' && window.mode==='host'){
            rows=[club,{...club,id:'north-club',name:'North Club'}].map(c=>({user_email:player.email,role:'owner',clubs:c}));
          }
          if(table==='organisations' && filters.created_by===42 && window.mode==='legacy')rows=[{...org,created_by:42}];
          if(table==='organisations' && filters.id===org.id)rows=[org];
          if(table==='clubs' && filters.id===club.id)rows=[club];
          if(table==='clubs' && filters.id==='north-club')rows=[{...club,id:'north-club',name:'North Club'}];
          if(table==='admin_sidebar_permissions' && window.mode==='platform') rows=[{role:'super_admin',email:player.email}];
          if(table==='admin_sidebar_permissions' && window.mode==='custom') rows=[{role:'custom',email:player.email,allowed_tabs:['event-mgmt','players'],module_permissions:{'event-mgmt':{allowedEvents:[75]}}}];
          if(table==='calendar' && (filters.organisation_id===org.id || filters.club_id || filters.id?.includes?.(75)))
            rows=[{id:75,event_name:'Coastal Open',finance_managed:true,sapa_status:'Silver',start_date:'2035-11-02',organisation_id:org.id,club_id:club.id,is_manual:true,is_visible:true}];
          return Promise.resolve(ok(offset?[]:rows)).then(yes,no);
        }
      };
      return query;
    }
  };
  createRoot(document.getElementById('root')).render(<BrowserRouter>
    <AdminPreview session={{user:actor}} permissions={{role:'super_admin'}} />
  </BrowserRouter>);
`;

test('the operator can open a player’s actual Admin navigation, switch scopes and exit without changing identity', async t => {
  const built = await build({
    stdin:{contents:fixture,loader:'jsx',resolveDir:process.cwd()}, bundle:true, write:false,
    format:'iife', jsx:'automatic', outfile:'player-workspace-fixture.js', define:{ 'import.meta.env':'{}' },
    loader:{'.png':'dataurl','.jpg':'dataurl','.jpeg':'dataurl','.svg':'dataurl'},
    plugins:[{name:'offline',setup(builder) {
      builder.onResolve({filter:/\/supabaseClient(?:\.js)?$/},()=>({path:'stub',namespace:'fixture'}));
      builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export const supabase=new Proxy({}, {get:(_,k)=>window.client[k]});
        export const isSupabaseConfigured=()=>true;
      `}));
      builder.onLoad({filter:/\.[jt]sx?$/,namespace:'file'},async ({path})=>{
        const source=relative(process.cwd(),path).split(sep).join('/');
        if (compatibility.has(source)) return {
          contents:await readFile(new URL('../admin-review-compat/'+source,import.meta.url),'utf8'),
          loader:source.endsWith('.jsx')?'jsx':'js',
        };
      });
    }}],
  });
  const browser=await puppeteer.launch({headless:true,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.setViewport({width:1366,height:840});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const url='https://fixture.invalid/admin-preview/players?view=directory&player=42';
  await page.setRequestInterception(true);
  page.on('request',request=>request.url()===url ? request.respond({contentType:'text/html',body:'<!doctype html><div id="root"></div>'}) : request.abort());
  await page.goto(url);
  await page.addStyleTag({content:built.outputFiles.find(f=>f.path.endsWith('.css')).text});
  await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js')).text});
  const click=async (parent,label)=>{
    const handle=await page.waitForFunction((selector,text)=>[...document.querySelectorAll(selector+' button')].find(b=>b.textContent.trim()===text&&!b.disabled && b.closest('dialog')?.open!==false),{polling:40},parent,label);
    await handle.evaluate(button=>{button.focus();button.click()});
    await handle.dispose();
  };
  const see=text=>page.waitForFunction(s=>document.body.innerText.includes(s),{polling:50},text);
  const open=async mode=>{
    await page.evaluate(m=>{window.mode=m},mode);
    await click('.pp-testing','Open Admin');
  };
  const sidebar=()=>page.$$eval('.ap-nav-destination',buttons=>buttons.map(b=>b.getAttribute('aria-label')));
  try {
    await click('.pp-player-drawer','Manage');
    await click('.pp-manage-grid','Impersonate');
    await page.waitForSelector('.pp-testing .pp-open-admin:enabled');
    await page.evaluate(()=>{window.holdProfile=true});
    await click('.pp-testing','My Profile');
    await page.waitForFunction(()=>window.finishProfile);
    assert.ok(await page.$eval('.pp-testing .pp-dialog-header .pp-open-admin',button=>
      button.disabled && button.offsetWidth>0 && button.textContent.trim()==='Open Admin'));
    await page.evaluate(()=>{window.holdProfile=false;window.finishProfile()});
    await see('No temporary licences on record.');
    for (const width of [320,390,768,1366]) {
      await page.setViewport({width,height:640});
      assert.ok(await page.$eval('.pp-testing',dialog=>{
        const header=dialog.querySelector('.pp-dialog-header');
        const scroll=dialog.querySelector('.pp-test-scroll');
        const admin=header.querySelector('.pp-open-admin');
        const tabs=[...dialog.querySelectorAll('nav button')];
        const inView=element=>{
          const rect=element.getBoundingClientRect();
          return rect.left>=0 && rect.right<=innerWidth && rect.width>0 && element.scrollWidth<=element.clientWidth+1;
        };
        scroll.scrollTop=scroll.scrollHeight;
        return admin?.textContent.trim()==='Open Admin' && !admin.disabled
          && header.getBoundingClientRect().top===0 && [...header.querySelectorAll('button')].every(inView)
          && tabs.length===5 && tabs.every(inView) && scroll.scrollWidth<=scroll.clientWidth;
      }), 'Player navigation and Admin controls must fit at '+width+'px');
    }
    await open('none');
    await see('no organisation, club, federation or Admin workspaces assigned');
    await open('ambiguous');
    await see('does not identify a single player');
    await open('host');
    await page.waitForSelector('.pp-workspace-banner');
    await see('Coastal Open');
    await page.waitForFunction(()=>window.calls.some(([name,ids])=>name==='event-finance-summary' && ids.length===1 && ids[0]===75));
    assert.match(await page.$eval('.pp-workspace-banner',el=>el.innerText),/Alex Example/);
    assert.ok((await sidebar()).includes('Organisations'));
    assert.ok((await sidebar()).includes('Clubs'));
    assert.ok(!(await sidebar()).includes('Players'));
    assert.ok(!(await sidebar()).includes('Access & permissions'));
    await page.click('.ap-scope-trigger');
    const choice=await page.waitForFunction(()=>[...document.querySelectorAll('.ap-scope-menu button')].find(b=>b.innerText.includes('North Club')));
    await choice.evaluate(b=>b.click());
    await page.waitForFunction(()=>window.calls.some(([key,filters])=>key==='calendar' && filters.club_id==='north-club'));
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('4m-admin-preview-workspace:operator')),null);
    for (const width of [320,390,1280]) {
      await page.setViewport({width,height:860});
      assert.ok(await page.$eval('.pp-workspace-banner',el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth+1));
    }
    await page.click('[aria-label="Organisations"].ap-nav-destination');
    await page.waitForFunction(()=>window.calls.some(([key,filters])=>key==='organisations' && filters.id==='club-org'));
    await page.click('[aria-label="Clubs"].ap-nav-destination');
    await see('North Club');
    await click('.pp-workspace-banner','Player view');
    await page.waitForSelector('.pp-testing[open]');
    await open('legacy');
    await see('Coastal Open');
    await click('.pp-workspace-banner','Player view');
    await open('platform');
    await page.waitForSelector('.pp-workspace-banner');
    assert.ok((await sidebar()).includes('Players'));
    assert.ok((await sidebar()).includes('Access & permissions'));
    assert.ok(!(await sidebar()).includes('Account security'));
    await click('.pp-workspace-banner','Player view');
    await open('custom');
    await page.waitForFunction(()=>window.calls.some(([key,filters])=>key==='calendar' && filters.id?.[0]===75));
    assert.ok((await sidebar()).includes('Players'));
    assert.ok(!(await sidebar()).includes('Organisations'));
    await page.evaluate(()=>{window.mode='none';window.dispatchEvent(new Event('focus'))});
    await see('Workspace access changed');
    await click('main','Exit impersonation');
    await page.waitForSelector('.pp-manage-grid');
    assert.ok((await sidebar()).includes('Access & permissions'));
    assert.equal(page.url(),url);
    assert.equal(await page.evaluate(()=>window.calls.some(([method,args])=>method==='is_super_admin' && args.user_email!==window.actor.email)),false);
    assert.deepEqual(errors,[]);
  } catch(error) {
    console.error(errors,await page.evaluate(()=>[document.body.innerText.slice(-435).replaceAll("\n"," "),JSON.stringify(window.calls?.slice(-6))]));
    throw error;
  }
});
