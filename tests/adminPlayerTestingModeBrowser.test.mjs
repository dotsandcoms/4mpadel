import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { BrowserRouter } from 'react-router-dom';
  import './src/pages/AdminPreview.css';
  import PlayersWorkspace from './src/pages/admin-preview/PlayersWorkspace';
  const operator = { id:'staff',email:'staff@example.test' };
  const player = {id:42, name:'Alex Example', email:'alex_42@example.test', home_club:'Court Club',
    category:'Mixed Open', paid_registration:true, license_type:'full', rank_label:'23', points:180,
    rankings:[{org:'SAPA',age_group:'Open',rank:23,points:180},{org:'SAPA',age_group:'Senior',rank:6,points:246}]};
  const fixtureEvent = {id:33,event_name:'Fictional December Open',is_manual:true,start_date:'2035-12-15',event_status:'open'};
  const division = {id:88,event_id:33,name:'Mixed',entry_fee:250,is_active:true};
  const partner = {id:22,name:'Fictional Partner',email:'partner@example.test'};
  window.writes=[]; window.emails=[]; window.activity=[];
  const result = data => ({ data, error:null });
  window.access = true;
  window.logs = [];
  const client = window.fixtureClient = {
    auth:{ getUser:async () => result({user:window.changed ? {id:'new-user'} : operator}) },
    rpc(name,args) {
      const request=this.response(name,args);
      request.abortSignal=()=>request;
      return request;
    },
    async response(name,args) {
      window.logs.push([name,args]);
      if(name === 'can_manage_event') return result(args.p_event_id===33 && !window.denyEvent);
      if(name === 'find_registration_partner') return result([player,partner]);
      if(name === 'account_is_active') return result(true);
      if(name === 'is_super_admin' && args.user_email === operator.email) return result(window.access);
      if(name === 'get_public_player_upcoming_fixtures') return result(null);
      if(name === 'get_public_player_competition_results') return result({playerId:'42', matches:[{
        id:'00000000-0000-4000-8000-000000000001', eventId:'11', eventName:'Fixture Cup', divisionName:'Open', roundLabel:'Final',
        playedAt:'2025-07-01T13:00:00Z', teamOne:['Alex','Kai'], teamTwo:['Mel','Finn'], playerTeam:1, winnerTeam:1,
        retired:false,sets:[], resultSummary:[2,1]
      }]});
      throw Error('Unexpected RPC ' + name);
    },
    from(table) {
      let offset=0, filter={}, fields='', patch=null, entries=null;
      return {
        async maybeSingle(){return result({role:'super_admin'})},
        update(values){patch=values;return this}, insert(values){entries=values;return this},
        not(){return this},
        select(value) {fields=value; return this}, order(){return this}, neq(){return this}, limit(){return this},
        is(){return this}, in(){return this}, abortSignal(){return this}, range(value){offset=value;return this},
        eq(field,value){filter[field]=value;return this}, ilike(field,value){filter[field]=value;return this},
        async single(){
          if(table==='calendar' && filter.id===33) return result(fixtureEvent);
          if(table==='tournament_divisions' && filter.id===88 && filter.event_id===33) return result(division);
          if(table!=='players' || filter.id!==42) throw Error('Wrong player');
          if(patch) {window.writes.push({table,filter,patch}); Object.assign(player,patch)}
          return result(window.stale ? {...player,email:'another@example.test'} : player);
        },
        then(yes,no) {
          window.logs.push([table,filter]);
          let rows=[];
          if(table==='players') rows=[{...player}];
          if(table==='calendar') rows=[fixtureEvent,{...fixtureEvent,id:99,event_name:'Cancelled Cup',event_status:'cancelled'}];
          if(table==='tournament_divisions') rows=[division];
          if(table==='event_registrations') rows=[
            {id:1,event_id:11,email:player.email,payment_status:'pending',status:'registered',calendar:{id:11,event_name:'Summer Series',start_date:'2035-01-01',venue:'Court Club'}},
            {id:2,event_id:12,partner_email:player.email,partner_payment_status:'paid',calendar:{id:12,event_name:'Partner Cup',start_date:'2024-01-01'}},
            {id:3,event_id:13,email:'alexX42@example.test',calendar:{id:13,event_name:'Other person',start_date:'2024-01-01'}}
          ];
          if(table==='event_registrations' && filter.event_id===33) rows=[];
          if(entries){window.writes.push({table,entries});rows=entries.map((_,i)=>({id:i+10}));}
          if(table==='payments' && fields.includes('amount')) rows=[
            {id:4,player_id:42,amount:280,status:'success',payment_type:'event_entry_fee',created_at:'2024-01-01'},
            {id:5,player_id:1,amount:180,status:'success',payment_type:'Other person'}
          ];
          if(table==='temporary_licenses') rows=[{id:6,player_id:42,event_name:'Autumn Open',event_date:'2025-05-01'}];
          if(window.revoke && table==='event_registrations') window.access=false;
          return Promise.resolve(result(offset?[]:rows)).then(yes,no);
        }
      }
    }
  };
  const root = createRoot(document.getElementById('root'));
  window.render = (role='super_admin', scopeId='all') => root.render(
    <BrowserRouter><PlayersWorkspace session={{user:operator}} client={client} scopeId={scopeId} canManageLicences
      permissions={{role,allowed_tabs:['players']}} /></BrowserRouter>);
  window.render();
`;

test('Impersonate opens the selected player for reviewed actions under the current super admin', async t => {
  const { outputFiles } = await build({
    bundle:true, write:false, outdir:'fixture', jsx:'automatic', loader:{'.png':'dataurl','.svg':'dataurl'},
    stdin:{resolveDir:process.cwd(),contents:fixture,loader:'jsx'},
    define:{'import.meta.env':'{}'},
    plugins:[{name:'offline',setup(builder){
      builder.onResolve({filter:/supabaseClient(?:\.js)?$/},()=>({path:'client',namespace:'stub'}));
      builder.onResolve({filter:/utils\/(emails|eventActivityLog)(?:\.js)?$/},()=>({path:'notice',namespace:'stub'}));
      builder.onLoad({filter:/.*/,namespace:'stub'},({path})=>({contents:path==='notice'
        ? 'export const sendEmail=async (email)=>{window.emails.push(email);return {success:true}};export const logEventActivity=async row=>window.activity.push(row);'
        : 'export const supabase={auth:{getUser:()=>window.fixtureClient.auth.getUser()},rpc:(name,args)=>({abortSignal:()=>window.fixtureClient.rpc(name,args)})};'}));
    }}],
  });
  const browser = await puppeteer.launch({headless:true,args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const url = 'https://fixture.invalid/admin-preview/players?view=directory&player=42';
  await page.setRequestInterception(true);
  page.on('request', request => request.url() === url ? request.respond({
    contentType:'text/html', body:'<!doctype html><meta charset="utf-8"><style>body{margin:0}.ap-root{display:block!important}</style><div id="root" class="ap-root"></div>',
  }) : request.abort());
  await page.goto(url);
  await page.addStyleTag({content:outputFiles.find(file=>file.path.endsWith('.css')).text});
  await page.addScriptTag({content:outputFiles.find(file=>file.path.endsWith('.js')).text});
  const wait = (fn, ...args) => page.waitForFunction(fn,{ polling:40 },...args);
  const click = label => page.evaluate(name => {
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    const btn = [...dialog.querySelectorAll('button')].find(el => el.textContent.trim()===name);
    if (!btn) throw Error('Button missing: '+name);
    btn.focus(); btn.click();
  }, label);
  const see = text => wait(value=>document.querySelector('.pp-testing[open]')?.innerText.includes(value),text);
  const closed = () => wait(()=>!document.querySelector('.pp-testing') && document.querySelector('.pp-manage-grid'));
  const open = async () => { await click('Impersonate'); await see('Summer Series'); };
  try {
    await wait(()=>document.querySelector('.pp-player-drawer[open]'));
    await click('Manage');
    await wait(()=>document.querySelector('.pp-manage-grid'));
    assert.match(await page.$eval('.pp-manage-grid',el=>el.innerText),/Reset password[\s\S]*Impersonate[\s\S]*Preview player account/);
    await open();
    await see('Partner Cup');
    assert.equal(page.url(),url);
    for (const width of [1280,390,320]) {
      await page.setViewport({width,height:780});
      assert.ok(await page.$eval('.pp-testing',el=>el.scrollWidth<=innerWidth && el.offsetWidth===innerWidth
        && el.querySelector('.pp-dialog-header h2').scrollWidth<=el.querySelector('.pp-dialog-header h2').clientWidth
        && el.querySelector('.pp-test-scroll').scrollWidth<=innerWidth && el.querySelector('button').getBoundingClientRect().right<=innerWidth));
    }
    assert.doesNotMatch(await page.$eval('.pp-testing',el=>el.innerText),/Other person|Reset password|Read only/);
    assert.equal(await page.$eval('.pp-testing .pp-manage-entry',el=>el.getAttribute('href')), '/admin-preview/event?event=11&tab=Registrations&registration=1');
    assert.equal(await page.$$eval('.pp-testing a[href^="/admin-preview/payment?"]',els=>els.map(el=>el.search).join(',')),'?event=11&registration=1');
    assert.match(await page.$eval('.pp-testing .pp-test-actions a',el=>el.getAttribute('href')), /license_player=42/);
    for (const [tab,expected] of [['My Matches','Sets 2–1'],['My Rankings','SAPA'],['Payments','Event entry fee'],['My Profile','Autumn Open']]) {
      await click(tab); await see(expected);
      assert.doesNotMatch(await page.$eval('.pp-testing',el=>el.innerText),/Other person/);
    }
    const writes = () => page.evaluate(()=>window.writes);
    assert.deepEqual(await writes(),[]);
    await page.setViewport({width:1100,height:850});
    await click('Edit profile');
    await wait(()=>document.querySelector('.pp-profile-editor input[name="name"]'));
    assert.equal(await page.$eval('.pp-profile-editor input[name="email"]',el=>el.readOnly),true);
    assert.equal(await page.$('.pp-profile-editor input[name="points"]'),null);
    await page.$eval('.pp-profile-editor input[name="name"]',input=>{input.focus();input.select()});
    await page.keyboard.type('Alex Updated');
    await click('Review changes');
    await wait(()=>document.querySelector('.pp-profile-editor')?.innerText.includes('Confirm profile changes'));
    assert.deepEqual(await writes(),[]);
    await click('Confirm profile changes');
    await see('Profile changes saved');
    await see('Autumn Open');
    assert.equal((await writes())[0].filter.id,42);
    assert.deepEqual((await writes())[0].patch,{name:'Alex Updated'});
    await see('Alex Updated');
    await click('My Rankings'); await see('Make primary');
    await click('Make primary');
    await wait(()=>document.querySelector('.pp-player-action[open]'));
    await page.evaluate(()=>{window.access=false});
    await click('Confirm ranking');
    await wait(()=>document.querySelector('.pp-player-action [role="alert"]')?.innerText.includes('super admin'));
    assert.equal((await writes()).length,1);
    await page.keyboard.press('Escape');
    await wait(()=>!document.querySelector('.pp-player-action'));
    await page.evaluate(()=>{window.access=true});
    await click('Make primary');
    await wait(()=>document.querySelector('.pp-player-action[open]'));
    await click('Confirm ranking'); await see('Primary ranking updated'); await see('Senior');
    assert.equal((await writes())[1].filter.id,42);
    assert.deepEqual((await writes())[1].patch,{preferred_ranking:'SAPA|Senior|',rank_label:'6',active_ranking_label:'SAPA - Senior',points:246});
    const selectEvent = async () => {
      await click('Register for an event');
      await wait(()=>document.querySelector('.pp-player-action select option[value="33"]'));
      assert.equal(await page.$('.pp-player-action select option[value="99"]'),null);
      await page.select('.pp-player-action select','33');
    };
    await page.evaluate(()=>{window.denyEvent=true});
    await selectEvent();
    await wait(()=>document.querySelector('.pp-player-action [role="alert"]')?.innerText.includes('Event Manager'));
    await page.keyboard.press('Escape');
    await wait(()=>!document.querySelector('.pp-player-action'));
    await page.evaluate(()=>{window.denyEvent=false});
    await selectEvent();
    await wait(()=>document.querySelector('.pp-fixed-player'));
    await click('Review player (pending)');
    await wait(()=>document.querySelector('.pp-player-action')?.innerText.includes('Confirm and add pending'));
    await page.evaluate(()=>{window.stale=true});
    await click('Confirm and add pending');
    await wait(()=>document.querySelector('.pp-player-action [role="alert"]')?.innerText.includes('record changed'));
    assert.equal((await writes()).length,2);
    assert.deepEqual(await page.evaluate(()=>window.emails),[]);
    await page.keyboard.press('Escape');
    await wait(()=>!document.querySelector('.pp-player-action'));
    await page.evaluate(()=>{window.stale=false});
    await selectEvent();
    await wait(()=>document.querySelector('.pp-fixed-player'));
    assert.match(await page.$eval('.pp-fixed-player',el=>el.innerText),/Alex Updated/);
    assert.equal(await page.$('[aria-label="First player"] input'),null);
    await click('Full team');
    await wait(()=>document.querySelector('[aria-label="Second player"] input'));
    await page.type('[aria-label="Second player"] input','partner');
    await wait(()=>document.querySelector('button[aria-label^="Select Fictional Partner"]'));
    await page.$eval('button[aria-label^="Select Fictional Partner"]',el=>el.click());
    await click('Review team (pending)');
    await wait(()=>document.querySelector('.pp-player-action')?.innerText.includes('Confirm and add pending'));
    assert.match(await page.$eval('.pp-player-action',el=>el.innerText),/500/);
    assert.equal((await writes()).length,2);
    assert.deepEqual(await page.evaluate(()=>window.emails),[]);
    await click('Confirm and add pending');
    await wait(()=>document.querySelector('.pp-player-action')?.innerText.includes('Registration added'));
    const registration = (await writes())[2];
    assert.equal(registration.table,'event_registrations');
    assert.deepEqual(registration.entries.map(row=>[row.email,row.partner_email,row.registered_by,row.event_id,row.division_id,row.payment_status]),[
      ['alex_42@example.test','partner@example.test','staff@example.test',33,88,'pending'],
      ['partner@example.test','alex_42@example.test','staff@example.test',33,88,'pending'],
    ]);
    assert.deepEqual(await page.evaluate(()=>window.emails),['alex_42@example.test','partner@example.test']);
    assert.equal(await page.evaluate(()=>window.activity.length),2);
    await click('Return to My Events');
    await see('Registration added');
    const logs = await page.evaluate(()=>window.logs);
    assert.ok(logs.some(([table,args])=>table==='payments' && args.player_id===42));
    assert.ok(logs.some(([table,args])=>table==='event_registrations' && args.partner_email==='alex\\_42@example.test'));
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('admin_test_login_email')),null);
    await click('Exit impersonation'); await closed();
    assert.equal(await page.evaluate(()=>document.activeElement.textContent.trim()),'Impersonate');
    await click('Preview player account');
    await wait(()=>document.querySelector('.pp-account-dialog[open]')?.innerText.includes('Summer Series'));
    await click('Close'); await wait(()=>!document.querySelector('.pp-account-dialog'));
    await click('Reset password');
    await wait(()=>document.querySelector('.pp-account-dialog[open]')?.innerText.includes('Send password reset email'));
    await click('Close'); await wait(()=>!document.querySelector('.pp-account-dialog'));
    await open(); await page.keyboard.press('Escape'); await closed();
    await open(); await page.goBack(); await closed();
    await page.evaluate(()=>{window.revoke=true});
    await click('Impersonate'); await see('currently authorised super admin');
    assert.doesNotMatch(await page.$eval('.pp-testing',el=>el.innerText),/Summer Series/);
    await page.evaluate(()=>{window.revoke=false;window.access=true;window.stale=true});
    await click('Try again'); await see('record changed');
    await page.evaluate(()=>{window.stale=false;window.changed=true});
    await click('Try again'); await see('signed-in account changed');
    await page.evaluate(()=>{window.changed=false});
    await click('Try again'); await see('Summer Series');
    await page.evaluate(()=>window.render('custom'));
    await wait(()=>!document.querySelector('.pp-testing') && !document.querySelector('.pp-manage-grid')?.innerText.includes('Impersonate'));
    await page.evaluate(()=>window.render('super_admin','club'));
    await wait(()=>document.querySelector('.pp-player-drawer[open]'));
    await click('Manage');
    await wait(()=>document.querySelector('.pp-drawer-body')?.innerText.includes('Platform admin access'));
    assert.deepEqual(errors,[]);
  } catch (error) {
    throw Error([error.message,...errors,await page.evaluate(()=>document.querySelector('dialog:last-of-type')?.innerText.slice(0,600))].join('\n'),{cause:error});
  }
});
