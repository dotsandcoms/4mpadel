import assert from 'node:assert/strict';
import test from 'node:test';
import { agreementConfirmation, agreementTerms, agreementText } from '../supabase/functions/_shared/sapa-host-agreement.js';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { playingLevel } from '../src/utils/playingLevel.js';
import { createPlayerProfileDraft, profilePatch } from '../src/pages/admin-preview/playerProfileEdit.js';
import { playerCreationPayload, validateNewPlayerIdentity } from '../src/pages/admin-preview/playerAccountActions.js';
import { prepareSapaSubmission, tournamentPolicy } from '../src/components/admin/eventSapaTier.js';
import { lifecycleAction } from '../src/pages/admin-preview/settlementReview.js';

test('player level mapping leaves age divisions and independent ratings alone and keeps ID out of review data', () => {
  for (const [value, label] of [["Men's Advanced", 'Advanced'], ['Ladies Open (Pro/Elite)', 'Open'],
    ['Beginner', 'Beginner'], ['Ladies Juniors', ''], ['Unranked', ''], ['35+', '']]) {
    assert.equal(playingLevel(value), label);
    const player = { name: 'Test', category: value, level: '4.3' };
    const draft = createPlayerProfileDraft(player);
    assert.equal(draft.category, label);
    assert.deepEqual(profilePatch(player, { ...draft, bio: 'Fixtures' }), { bio: 'Fixtures' });
    assert.deepEqual(profilePatch(player, { ...draft, category: 'Intermediate' }), { category: 'Intermediate' });
  }
  const draft = { name: 'Test', identity: 'P0001', birth: '1998-02-27' };
  assert.throws(() => validateNewPlayerIdentity({ ...draft, identity: '  ' }), /ID or passport/);
  assert.throws(() => validateNewPlayerIdentity({ ...draft, birth: '1998-02-29' }), /valid date/);
  validateNewPlayerIdentity(draft);
  const publicFields = JSON.stringify(playerCreationPayload(draft));
  assert.doesNotMatch(publicFields, /P0001|1998|id_number|date_of_birth/);
});

test('new high tiers require acceptance while approved events and leagues keep their existing workflow', () => {
  assert.deepEqual(tournamentPolicy('None', null, true).hostTiers, ['None','Bronze','Silver']);
  for (const tier of ['Gold', 'Super Gold', 'Major']) {
    const policy = tournamentPolicy(tier, null, false);
    const event = { is_visible: true, sapa_status: tier, rules_regs: 'Terms' };
    prepareSapaSubmission(event, policy, null, 'publish');
    assert.equal(event.is_visible, true);
    assert.equal(event.sanction_status, 'draft');
    const hidden = { ...event };
    prepareSapaSubmission(hidden, policy, null, 'publish', false);
    assert.equal(hidden.is_visible, false);
    const draft = { ...event };
    prepareSapaSubmission(draft, policy, null, 'draft');
    assert.equal(draft.is_visible, false);
    assert.equal(draft.sapa_rules_status, 'draft');
    assert.equal(event.sapa_rules_status, 'pending');
    assert.equal(event.license_required_default, true);
    assert.equal(tournamentPolicy(tier, { id: 42, sapa_status: tier }, true).licence, null);
    assert.equal(tournamentPolicy(tier, null, false, true).licence, null);
    const pendingDraft = { ...event };
    prepareSapaSubmission(pendingDraft, policy, event, 'draft');
    assert.equal('sapa_rules_status' in pendingDraft, false);
    assert.equal(pendingDraft.is_visible, true);
    const saved = { ...event, sapa_review_key: 'key', sapa_rules_status: 'accepted', is_visible: true };
    const payload = { ...saved };
    prepareSapaSubmission(payload, policy, saved, 'publish');
    assert.equal(payload.is_visible, true);
    payload.rules_regs = 'Revised';
    prepareSapaSubmission(payload, policy, saved, 'publish');
    assert.equal(payload.is_visible, true);
    assert.equal(payload.sapa_rules_status, 'pending');
  }
  const event = { sapa_review_key: 'key', sanction_status: 'approved', registration_closes_at: '2020-01-01' };
  assert.equal(lifecycleAction(event).label, 'Review entries');
  assert.equal(lifecycleAction({ ...event, event_status: 'cancelled', cancellation_refund_status: 'complete' }).label, 'Refunds complete');
});

test('host can accept or decline current rules, check entries and open cancellation without issuing a refund', { timeout: 30000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', outdir: 'dist',
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import Lifecycle,{RulesQueue} from './src/pages/admin-preview/SapaLifecycle.jsx';
      import {LicenceSalesOverview} from './src/pages/admin-preview/PreviewLicenceSales.jsx';
      import './src/pages/AdminPreview.css';
      const root = createRoot(document.getElementById('app'));
      const session = {user:{id:'host'}};
      window.requests = [];
      const client = {auth:{getUser:async()=>({data:session})},rpc:async(name,args)=>{
        window.requests.push([name,args]);
        return {data:{event_id:42,action:args.p_action,status:args.p_action==='accept'?'accepted':'declined',reviewed_at:'2026-01-01'}};
      }};
      const event = {id:42, event_name:'Test Gold Tournament - Age Groups',sapa_status:'Gold',start_date:'2027-09-02',end_date:'2027-09-05',
        organisation_id:'club',sapa_review_key:'first',sapa_rules_status:'pending',
        rules_regs:'<p>Check in on time</p><img src=x onerror="window.unsafe=true">',registration_closes_at:'2020-01-01'};
      const read = async()=>({all_time_temporary:14,series:[{month:'2025-11-01',total:4},{month:'2026-02-01',total:7}]});
      window.openStage = key => root.render(<MemoryRouter>
        {key === 'sales' ? <LicenceSalesOverview read={read} year="" years={[]} />
          : key === 'entries' ? <Lifecycle key={key} client={client} session={session} scopeId="org:club"
            event={{...event,sapa_rules_status:'accepted',sanction_status:'approved',sapa_review_key:key}}
            entries={2} cancel={value=>window.cancelScope=value} />
          : <RulesQueue client={client} session={session} hostId="club"
              events={[{...event,organisation_id:'stranger'}, {...event,sapa_review_key:key}]} />}
      </MemoryRouter>);
      window.openStage('first');
    ` },
  });
  const browser = await puppeteer.launch({headless:true,args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(4500);
  await page.setViewport({width:320,height:760});
  await page.setContent('<!doctype html><div class="ap-root" id="app"></div>');
  await page.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
  await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
  await page.waitForSelector('summary');
  assert.equal(await page.$$eval('summary', nodes=>nodes.length),1);
  assert.equal(await page.$eval('summary', node => {
    const bounds = node.getBoundingClientRect();
    return !node.parentElement.open && bounds.right <= innerWidth && node.scrollWidth <= node.clientWidth;
  }), true);
  await page.keyboard.press('Tab');
  assert.equal(await page.$eval('summary', node => node === document.activeElement), true);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.ap-host-agreement[open] .ap-sapa-terms', {visible:true});
  await page.setViewport({width:800,height:600});
  assert.equal(await page.$('.ap-sapa-terms img'),null);
  assert.deepEqual(await page.$$eval('.ap-sapa-terms li', nodes=>nodes.map(n=>[n.firstChild.textContent,n.lastChild.textContent])),agreementTerms);
  assert.equal(await page.$eval('.ap-sapa-confirm',n=>n.textContent.trim()),agreementConfirmation);
  assert.doesNotMatch(await page.$eval('.ap-sapa-terms',n=>n.innerText), /Check in on time/);
  assert.equal(await page.$eval('.ap-primary', n=>n.disabled),true);
  await page.click('[type=checkbox]');
  await page.click('.ap-primary');
  await page.waitForSelector('[role=status]');
  await page.evaluate(()=>window.openStage('second'));
  await page.waitForSelector('summary');
  await page.click('summary');
  assert.equal(await page.$eval('.ap-secondary', n=>n.disabled),true);
  await page.type('[aria-label="Reason for declining"]','Dates unavailable');
  await page.click('.ap-secondary');
  await page.waitForSelector('[role=status]');
  await page.evaluate(()=>window.openStage('entries'));
  await page.waitForSelector('section.ap-sapa-review');
  await page.click('.ap-secondary');
  assert.equal(await page.evaluate(()=>window.cancelScope),'event');
  await page.click('.ap-primary');
  await page.waitForSelector('[role=status]');
  assert.deepEqual(await page.evaluate(()=>window.requests), ['accept','decline','proceed'].map((action,i)=>
    ['decide_sapa_event',{p_event_id:42,p_review_key:['first','second','entries'][i],p_action:action,p_reason:i===1?'Dates unavailable':null,
      ...(i===2?{}:{p_agreement:agreementText,p_confirmed:i===0})}]));
  await page.evaluate(()=>window.openStage('sales'));
  await page.waitForSelector('.lw-months time');
  assert.equal(await page.$eval('.lw-months time',n=>n.dateTime),'2026-02');
  await page.click('.lw-months th button');
  assert.equal(await page.$eval('.lw-months time',n=>n.dateTime),'2025-11');
  await page.click('.lw-months .ap-collapse-title');
  assert.equal(await page.$eval('.lw-months table',n=>n.getClientRects().length),0);
  await page.click('.lw-months .ap-collapse-title');
  assert.equal(await page.$eval('.lw-months time',n=>n.dateTime),'2025-11');
  assert.deepEqual(errors,[]);
});

test('Players starts compact and private signup fields never reach the review, directory or profile payload', { timeout: 30000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'offline', setup(builder) {
      builder.onResolve({ filter: /supabaseClient/ }, () => ({ path: 'client', namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const supabase = {};' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import Players from './src/pages/admin-preview/PlayersWorkspace.jsx';
      const session = {user:{id:'staff',email:'staff@example.test'}};
      const client = {auth:{getUser:async()=>({data:session})},
        rpc:async(name,params) => {
          if(name==='admin_create_player') { window.creation = params; return {data:2}; }
          return {data:true};
        },
        from: table=>({
          select(){return this;},order(){return this;},not(){return this;},eq(){return this;},in(){return this;},
          range(offset){this.start=offset;return this;},
          abortSignal(){return {data:this.start || table !== 'players' ? [] :
            [{id:1, name:'Existing', category:'Ladies Advanced', approved:true, paid_registration:false, age:31}]};},
          single(){return {data:{id:2,...window.creation.p_profile,age:24,created_at:'2026-03-01'}};}
        })};
      createRoot(document.getElementById('app')).render(<MemoryRouter>
        <Players client={client} session={session} permissions={{role:'super_admin'}} scopeId="all" />
      </MemoryRouter>);
    ` },
  });
  const browser = await puppeteer.launch({headless:true,args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors=[];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(4500);
  await page.setContent('<!doctype html><div class="ap-root" id="app"></div>');
  await page.addScriptTag({content:outputFiles[0].text});
  await page.waitForSelector('.pp-player-row');
  assert.equal(await page.$$eval('.pp-chart:not([open])',nodes=>nodes.length),4);
  assert.match(await page.$eval('.pp-player-row',n=>n.innerText),/Approved/);
  assert.match(await page.$eval('.pp-player-row',n=>n.innerText),/Advanced/);
  await page.click('.pp-section-title .ap-collapse-title');
  assert.equal(await page.$('.pp-player-row'),null);
  await page.click('.pp-workspace-tabs button:nth-child(2)');
  await page.waitForSelector('.pp-player-row');
  await page.click('.pp-heading .ap-primary');
  await page.waitForSelector('input[name=identity]');
  await page.type('input[name=name]','New player');
  await page.type('input[name=identity]','P123456');
  await page.$eval('input[name=birth]',el=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'2002-01-19');
    el.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await page.click('.pp-full-profile footer .ap-primary');
  await page.waitForSelector('.pp-full-profile .pp-facts');
  assert.doesNotMatch(await page.$eval('body',n=>n.innerText),/P123456|2002-01-19/);
  await page.click('.pp-full-profile footer .ap-primary');
  await page.waitForFunction(()=>document.querySelectorAll('.pp-player-row').length===2);
  const created = await page.evaluate(()=>window.creation);
  assert.equal(created.p_identity,'P123456');
  assert.equal(created.p_birth,'2002-01-19');
  assert.doesNotMatch(JSON.stringify(created.p_profile),/P123456|2002-01-19|id_number/);
  assert.doesNotMatch(await page.$eval('body',n=>n.innerText),/P123456|2002-01-19/);
  assert.deepEqual(errors,[]);
});
