import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const directory = await mkdtemp(path.join(tmpdir(), '4m-registration-workspace-'));
const script = path.join(directory, 'registrations.js');
let browser;

const synthetic = `
const session = { user: { id: 'operator', email: 'owner@example.invalid' } };
const events = [
  { id: 11, organisation_id: 'north', event_name: 'North Open', is_manual: true },
  { id: 12, organisation_id: 'north', event_name: 'North RankedIn', is_manual: false },
  { id: 21, organisation_id: 'south', event_name: 'South Open', is_manual: true },
];
const registration = (id, eventId, name, extra) => ({ id, event_id: eventId, full_name: name, email: id + '@example.invalid',
    status:'registered', payment_status:'pending', division:'Open', division_id:51, created_at:'2034-12-07', whatsapp_added:false, ...extra });
const registrations = [
  registration('alpha', 11, 'Alpha Player', { payment_status:'paid', payment_method:'eft', whatsapp_added: null }),
  registration('beta', 11, 'Beta Player', { status:'needs_review', division:'Advanced', division_id:52 }),
  registration('zulu', 11, 'Zulu Player', { payment_status:'failed', created_at:'2035-01-01' }),
  registration('withdrawn', 11, 'Former Player', { status:'withdrawn', payment_status:'refunded' }),
  registration('south', 21, 'South confidential player', {}),
  ...Array.from({length: 49}, (_, index) => registration('filler'+index, 11, 'Filler '+String(index).padStart(2,'0'), {})),
];
const receipt = { id:'manual-1', event_id:11, payment_type:'event_entry_fee', status:'success', payment_method:'eft', amount:700,
    reference:'MANUAL-ADMIN-alpha', metadata:{ registration_id:'alpha', source:'manual_event_admin', collection_recipient_name:'North Tennis', payment_note:'Bank transfer checked' } };
const tables = {
  calendar: events,
  event_registrations: registrations,
  tournament_divisions: [{id:51,event_id:11,name:'Open'}, {id:52,event_id:11,name:'Advanced'}, {id:80,event_id:21,name:'South Only'}],
  players: [{id:31,name:'Alpha on file',email:'alpha@example.invalid',contact_number:'+27 12 345 6789'}, {id:41,name:'Synthetic Replacement',email:'replacement@example.invalid'},
    {id:71,name:'South private profile',email:'south@example.invalid'}],
  payments: [receipt, { ...receipt, id:'paystack-zulu', payment_method:'paystack', reference:'PAYSTACK-ZULU', metadata:{registration_id:'zulu'} }, { ...receipt, id:'south-money', event_id:21, reference:'SOUTH-PRIVATE' }],
  payment_refunds: [
    { id:'zulu-refund', event_registration_id:'zulu', payment_id:'paystack-zulu', status:'failed', amount:125, reason:'admin_removal', metadata:{verify_failed:true} },
    { id:'alpha-refund', event_registration_id:'alpha', payment_id:'manual-1', status:'failed', amount:100, reason:'admin_removal' },
    { id:'wrong-payment', event_registration_id:'alpha', payment_id:'south-money', status:'failed', amount:999, reason:'admin_removal' },
  ],
};
const result = data => ({ data, error: null });
window.requests = [];
window.downloads = [];
window.setStale = () => { registrations.find(row=>row.id==='alpha').whatsapp_added = true; };
window.groupRecords = () => registrations.filter(row => ['alpha', 'teammate'].includes(row.id)).map(row => [row.event_id, row.id, row.whatsapp_added]);
const click = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function () {
  if (this.download) { window.downloads.push(this.download); return; }
  return click.call(this);
};
const client = {
  functions: { async invoke(name, {body}) {
    window.requests.push(['edge',name,body]);
    const refund = tables.payment_refunds.find(row=>row.id===body.payment_refund_id);
    if (name!=='paystack-refund' || !refund || body.event_id!==11 || body.reviewed_registration_id!=='zulu' || 'registration_id' in body || window.fixtureRole!=='platform') return {error:{}};
    if (body.action==='reviewed_retry_failed') {
      refund.status='needs_attention'; refund.metadata={...refund.metadata,reviewed_retry:{phase:'held',method:'paystack',reference:'4m-refund-fixture'}};
      return {data:null,error:{context:new Response(JSON.stringify({error:'Refund outcome is unconfirmed. The refund remains held for Paystack reconciliation.'}))}};
    }
    if (body.action==='reconcile_retry') {
      refund.status='processed'; refund.metadata.reviewed_retry.phase='verified';
      return result({status:'processed'});
    }
    return {error:{}};
  } },
  auth: { getUser: async () => result({user:session.user}) },
  rpc(name, args) {
    window.requests.push(['rpc',name,args]);
    let data = null;
    if (name==='can_manage_event') data = args.p_event_id===11 && window.fixtureRole!=='viewer' && !window.fixtureEventGrantRevoked;
    if (name==='is_super_admin') data = window.fixtureRole==='platform';
    if (name==='account_is_active') data = true;
    if (name==='event_license_status') data = args.p_player_ids.map(id=>({player_id:id, eligibility:{full:id===31,temporary:id===41}}));
    if (name==='find_registration_partner') data = [tables.players[1]];
    if (name==='replace_registration_player') {
      const row = registrations.find(row => row.id === args.p_registration_id);
      const player = tables.players.find(row => row.id === args.p_new_player_id);
      if (row && player && row.email===args.p_expected_email) {
        row.full_name=player.name; row.email=player.email;
        data = {registration_id:row.id,new_name:player.name,new_email:player.email};
      }
    }
    if (name==='admin_align_registration_profile_name') {
      const row = registrations.find(row=>row.id===args.p_registration);
      const player = tables.players.find(player=>player.id===args.p_player);
      if (row?.event_id===args.p_event && row.email===player?.email && row.full_name===args.p_expected.entry_name) {
        row.full_name=player.name;
        data={event_id:args.p_event,registration_id:row.id,player_id:player.id,full_name:player.name};
      }
    }
    if (name==='admin_correct_withdrawn_registration_receipt') {
      const row=registrations.find(row=>row.id===args.p_registration);
      const receipt=tables.payments.find(payment=>payment.id===args.p_payment);
      if (window.fixtureRole==='platform' && row?.event_id===args.p_event && row.status==='withdrawn'
        && receipt?.event_id===row.event_id && receipt.metadata.registration_id===row.id) {
        row.payment_method=args.p_method;
        receipt.payment_method=args.p_method;
        receipt.metadata={...receipt.metadata, collection_recipient:args.p_recipient, payment_note:args.p_note};
        data={paymentId:receipt.id,method:args.p_method,recipient:args.p_recipient};
      }
    }
    const request = Promise.resolve(result(data));
    request.abortSignal = () => request;
    return request;
  },
  from(table) {
    const conditions = [];
    const matching = [];
    let single = false, range = null, update = null;
    const query = {
      select() { return query; }, order() { return query; }, abortSignal() { return query; },
      eq(key, value) { conditions.push([key,value]); matching.push(row=>row[key] != null && String(row[key])===String(value)); return query; },
      is(key, value) { conditions.push([key,value]); matching.push(row=>row[key]===value); return query; },
      in(key, values) { conditions.push([key,values]); matching.push(row=>values.includes(row[key])); return query; },
      or(expression) { matching.push(row=>expression.includes('"'+row.email+'"')); return query; },
      range(start,end) { range=[start,end+1]; return query; },
      update(value) { update=value; return query; },
      single() { single=true; return query; }, maybeSingle() { return query.single(); },
      then(resolve, reject) {
        const found = (tables[table] || []).filter(row=>matching.every(fn=>fn(row)));
        const rows = range ? found.slice(...range) : found;
        window.requests.push([update?'write':'read',table,conditions,...(update?[update]:[])]);
        function finish() {
          if (update) rows.forEach(row => Object.assign(row,update));
          const data = rows.map(row=>({...row}));
          return result(single ? data[0] || null : data);
        }
        if (update && window.delayTeamGroupReceipt && Object.hasOwn(update, 'whatsapp_added')) {
          return new Promise(acknowledge => { window.finishTeamGroupWrite = () => acknowledge(finish()); }).then(resolve, reject);
        }
        return Promise.resolve(finish()).then(resolve, reject);
      },
    };
    return query;
  },
};
`;

before(async () => {
  await build({ stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
    import { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
    import { LiveEventCommandCentre } from './src/pages/AdminPreview.jsx';
    import RegistrationsWorkspace from './src/pages/admin-preview/RegistrationsWorkspace.jsx';
    import { loadRegistrationWorkspace } from './src/pages/admin-preview/registrationWorkspaceData.js';
    import './src/pages/AdminPreview.css';
    ${synthetic}
    window.supabaseFixture = client;
    function App() {
      const location = useLocation(), navigate = useNavigate();
      const [revision, setRevision] = useState(0);
      const values = new URLSearchParams(location.search);
      const scopeId = window.fixtureRole === 'platform' ? 'all' : 'org:north';
      const go = (page, payload = {}) => navigate('/admin-preview/'+page+(payload.event ? '?'+new URLSearchParams({ event:payload.event.id, ...(payload.registration ? { registration:payload.registration.id } : {}) }) : ''));
      const scopedEvents = scopeId==='all' ? events : events.filter(event=>event.organisation_id==='north');
      const event = scopedEvents.find(row => String(row.id) === values.get('event'));
      return <div className="ap-root"><main className="ap-main"><output hidden>{location.pathname+location.search}</output>
        {location.pathname.endsWith('/registrations') && <RegistrationsWorkspace client={client} session={session} scopeId={scopeId} events={scopedEvents}
          eventId={values.get('event')} initialRegistrationId={values.get('registration')} canReadLedger={scopeId==='all'} canOpenMessages canOpenPlayer={scopeId==='all'} go={go}/>}
        {location.pathname.endsWith('/event') && values.get('tab') === 'teams' && event && <LiveEventCommandCentre key={revision} initialTab="teams" {...{ client, session, scopeId, event, go }}
          registrations={registrations.filter(row => row.event_id === event.id && ['alpha', 'teammate'].includes(row.id)).map(row => ({...row}))}
          divisions={tables.tournament_divisions.filter(row => row.event_id === event.id)} payments={[]} activity={[]}
          onRefresh={() => setRevision(value => value + 1)} />}</main></div>;
    }
    window.start = (role, route) => {
      window.fixtureRole=role;
      if (route.includes('tab=teams')) {
        const alpha = registrations.find(row => row.id === 'alpha');
        Object.assign(alpha, { partner_name: 'Team Mate', partner_email: 'teammate@example.invalid' });
        registrations.push(registration('teammate', 11, 'Team Mate', { partner_name: alpha.full_name, partner_email: alpha.email, whatsapp_added: true }),
          registration('alpha', 21, 'South Player with same record ID', { whatsapp_added: false }));
      }
      if (route.includes('registration=historical')) {
        registrations.push(registration('historical',11,'Historical Fixture',{status:'withdrawn',payment_status:'paid',payment_method:'eft'}));
        tables.payments.push({...receipt,id:'historical-receipt',reference:'MANUAL-ADMIN-historical',
          metadata:{registration_id:'historical',source:'manual_event_admin',collection_recipient:'4m',payment_note:'Previous note'}});
      }
      if (route.includes('registration=transfer-')) {
        const moved = registration('transfer-moved', 11, 'Transferred Fixture', {
          payment_status:'paid', payment_method:'paystack', division:'Advanced', division_id:52,
        });
        const current = registration('transfer-current', 11, 'Current Fixture', { email:moved.email, payment_status:'paid', payment_method:'paystack' });
        const partner = registration('transfer-partner', 11, 'Partner Fixture', { payment_status:'paid', payment_method:'paystack' });
        registrations.push(moved, current, partner);
        const covers = [current, partner].map(row=>({ type:'entry', email:row.email, division:row.division, division_id:row.division_id }));
        tables.payments.push(
          { ...receipt, id:'original-checkout', reference:'REGEV-TEAM', payment_method:'paystack', amount:1200,
            created_at:'2034-12-05', metadata:{ covers, division_entry_fees:{ Open:600 }, original_trx:{metadata:{covers}},
              verified_entry_transfers:[{ cover_position:1, registration_id:moved.id, event_id:11, email:moved.email,
                division:moved.division, division_id:moved.division_id }] } },
          { ...receipt, id:'new-checkout', reference:'REGEV-NEW', payment_method:'paystack', amount:650,
            created_at:'2034-12-08', metadata:{ covers:[covers[0]] } },
        );
      }
      createRoot(document.querySelector('#fixture')).render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>);
    };
    window.loadOutside = () => loadRegistrationWorkspace({client,expectedUserId:session.user.id,eventId:21,scopeId:'org:north',canReadLedger:true}).then(()=>true,error=>error.message);
  ` }, jsx: 'automatic', outfile: script, bundle: true, platform: 'browser', format: 'iife', define: { 'import.meta.env': '{}' },
  loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.woff2': 'dataurl' },
  plugins: [{ name: 'registration-synthetic-only', setup(plugin) {
    plugin.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'supabase', namespace: 'synthetic-only' }));
    plugin.onLoad({ filter: /.*/, namespace: 'synthetic-only' }, () => ({ contents: `export const supabase = new Proxy({}, { get: (_target,key) => window.supabaseFixture[key] }); export const isSupabaseConfigured = () => true;` }));
  } }], });
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'], protocolTimeout: 20000 });
});

after(async () => { await browser?.close(); await rm(directory, { recursive: true, force: true }); });

async function open(t, role = 'tenant', route = '/admin-preview/registrations?event=11') {
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.setViewport({ width: 1440, height: 1000 });
  page.setDefaultTimeout(6000);
  await page.setRequestInterception(true);
  page.on('request', request => request.url() === 'http://fixture.invalid/'
    ? request.respond({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="fixture"></div>' }) : request.abort());
  await page.goto('http://fixture.invalid/');
  await page.addStyleTag({ path: script.replace(/\.js$/, '.css') });
  await page.addScriptTag({ path: script });
  await page.evaluate((role, route) => window.start(role, route), role, route);
  return page;
}

async function clickText(page, scope, label) {
  try {
    await page.waitForFunction((scope, label) => Array.from(document.querySelectorAll(scope)).some(node => node.getClientRects().length && node.textContent.trim() === label), {}, scope, label);
    await page.evaluate((scope, label) => Array.from(document.querySelectorAll(scope)).find(node => node.getClientRects().length && node.textContent.trim() === label).click(), scope, label);
  } catch (error) { throw new Error('Could not click ' + label, { cause: error }); }
}

async function choose(page, label, option) {
  await click(page, `button[aria-label="${label}"]`);
  await clickText(page, '[role="option"] span:first-child', option);
}

const bodyText = (page, text) => page.waitForFunction(text => document.body.innerText.includes(text), {}, text).catch(async error => { throw new Error('Missing ' + text + ': ' + (await page.$eval('dialog[open]', node => node.innerText).catch(() => 'no dialog')), { cause: error }); });
const drawer = (page, name) => page.waitForFunction(name => document.querySelector('.ap-drawer h2')?.textContent === name, {}, name);
const routeTo = (page, route) => page.waitForFunction(route => document.querySelector('output')?.textContent === route, {}, route);

const click = (page, selector) => page.$eval(selector, node => node.click());
const input = (page, selector, value) => page.$eval(selector, (element, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}, value);

async function checkRows(page, expected) {
  await page.waitForFunction(expected => JSON.stringify(Array.from(document.querySelectorAll('.ap-person-cell b'), node => node.textContent)) === JSON.stringify(expected), {}, expected);
}

test('tenant filters, sorts, paginates, exports, selects and opens the original event workspaces', async t => {
  const page = await open(t);
  await bodyText(page, 'Showing 1–50 of 53');
  await clickText(page, 'nav button', 'Next');
  await bodyText(page, 'Showing 51–53 of 53');
  await page.waitForFunction(() => document.querySelectorAll('.ap-person-cell').length === 3);
  await clickText(page, 'nav button', 'Previous');
  await clickText(page, '.ap-filter-tabs button', 'Needs review');
  await checkRows(page, ['Beta Player']);
  await clickText(page, '.ap-filter-tabs button', 'Payment issues');
  await bodyText(page, 'of 51');
  await clickText(page, '.ap-filter-tabs button', 'Paid');
  await checkRows(page, ['Alpha Player']);
  await clickText(page, '.ap-filter-tabs button', 'All states');
  await choose(page, 'Filter by recorded payment', 'Withdrawn');
  await checkRows(page, ['Former Player']);
  await choose(page, 'Filter by recorded payment', 'All payment states');
  await choose(page, 'Filter by registration licence', 'Full licence');
  await checkRows(page, ['Alpha Player']);
  await choose(page, 'Filter by registration licence', 'All licences');
  await choose(page, 'Filter registration division', 'Advanced');
  await checkRows(page, ['Beta Player']);
  await choose(page, 'Filter registration division', 'All divisions');
  await choose(page, 'Sort registrations', 'Most recent');
  await page.waitForFunction(() => document.querySelector('.ap-person-cell b')?.textContent==='Zulu Player');
  await input(page, '.ap-filter-search input', 'alpha@example.invalid');
  await checkRows(page, ['Alpha Player']);
  await clickText(page, '.ap-heading-actions button', 'Export view');
  await click(page, '[aria-label="Select all registrations on this page"]');
  await bodyText(page, '1 selected');
  await clickText(page, '.ap-bulk-bar button', 'Export selected');
  assert.deepEqual(await page.evaluate(() => window.downloads), ['4m-registrations-11.csv','4m-registrations-11.csv']);
  await clickText(page, '.ap-bulk-bar button', 'Clear selection');
  await click(page, '[aria-label="Open Alpha Player registration"]');
  await drawer(page, 'Alpha Player');
  assert.equal(await page.$eval('.ap-drawer a[href^="tel:"]', link => link.getAttribute('href')), 'tel:+27123456789');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  await page.waitForSelector('.ap-drawer',{hidden:true});
  await input(page, '.ap-filter-search input', 'no matching name');
  await clickText(page, '.ap-empty button', 'Clear filters');
  await bodyText(page, 'Showing 1–50 of 53');
  await choose(page, 'Registration event', 'North RankedIn');
  await routeTo(page, '/admin-preview/registrations?event=12');
  await clickText(page, 'a.ap-primary', 'Open imported participants');
  await routeTo(page, '/admin-preview/event?event=12');
});

test('tenant group and replacement controls use exact event authority and preserve an unrelated tenant', async t => {
  const page = await open(t,'tenant','/admin-preview/registrations?event=11&registration=alpha');
  await drawer(page, 'Alpha Player');
  assert.doesNotMatch(await page.$eval('body', body => body.innerText), /South confidential|SOUTH-PRIVATE/);
  assert.equal(await page.evaluate(() => window.requests.some(call=>['payments','payment_refunds'].includes(call[1]))),false);
  assert.match(await page.evaluate(() => window.loadOutside()), /outside the selected workspace/);
  await clickText(page, '.ap-drawer button', 'Update group record');
  await clickText(page, 'dialog button', 'Cancel');
  assert.equal(await page.evaluate(() => window.requests.filter(call => call[0]==='write').length), 0);
  await clickText(page, '.ap-drawer button', 'Update group record');
  await clickText(page, 'dialog button', 'Save group record');
  await bodyText(page, 'WhatsApp group record updated for Alpha Player.');
  await clickText(page, 'dialog button', 'Done');
  await bodyText(page, 'Recorded on group');
  assert.deepEqual(await page.evaluate(() => window.requests.filter(call => call[0]==='write')), [[
    'write','event_registrations',[['event_id',11],['id','alpha'],['status','registered'],['whatsapp_added',null]],{whatsapp_added:true},
  ]]);
  await clickText(page, '.ap-drawer button', 'Replace player / Change profile');
  await input(page, 'dialog .ap-event-player-search input[type="search"]', 'Synthetic');
  await page.waitForSelector('dialog .ap-event-player-search ul button');
  assert.equal(await page.$eval('dialog .ap-event-player-search ul button b', node => node.textContent), 'Synthetic Replacement');
  await click(page, 'dialog .ap-event-player-search ul button');
  await clickText(page, 'dialog button', 'Confirm replacement');
  await page.waitForFunction(() => document.querySelector('dialog p[role="status"]')?.textContent === 'Synthetic Replacement has taken over this entry.', { polling: 'mutation' });
  await clickText(page, 'dialog button', 'Done');
  await drawer(page, 'Synthetic Replacement');
  assert.deepEqual(await page.evaluate(() => window.requests.find(call => call[1]==='replace_registration_player')?.[2]),
    {p_registration_id:'alpha',p_expected_email:'alpha@example.invalid',p_expected_partner_email:null,p_new_player_id:41});
  await clickText(page, '.ap-drawer a', 'Manage this entry');
  await routeTo(page, '/admin-preview/event?event=11&registration=alpha');
});

test('stale WhatsApp and unlisted events fail before a mutation; platform receipt details stay exact', async t => {
  const platform = await open(t,'platform','/admin-preview/registrations?event=11&registration=alpha');
  await drawer(platform, 'Alpha Player');
  await bodyText(platform, 'Bank transfer checked');
  await bodyText(platform, 'North Tennis');
  await bodyText(platform, 'admin removal');
  assert.doesNotMatch(await platform.$eval('.ap-drawer', item => item.innerText), /999|SOUTH-PRIVATE|Retry refund/);
  await click(platform, '.ap-drawer button.ap-linked-record');
  await routeTo(platform, '/admin-preview/player?event=11&registration=alpha');

  const stale = await open(t,'tenant','/admin-preview/registrations?event=11&registration=alpha');
  await drawer(stale, 'Alpha Player');
  await clickText(stale, '.ap-drawer button', 'Update group record');
  await stale.evaluate(() => window.setStale());
  await clickText(stale, 'dialog button', 'Save group record');
  await bodyText(stale, 'The registration changed.');
  assert.equal(await stale.evaluate(() => window.requests.filter(call => call[0]==='write').length), 0);

  const outside = await open(t, 'tenant', '/admin-preview/registrations?event=21&registration=south');
  await bodyText(outside, 'No event registrations are available');
  assert.equal(await outside.evaluate(() => window.requests.length), 0);
  const viewer = await open(t,'viewer','/admin-preview/registrations?event=11&registration=zulu');
  await drawer(viewer, 'Zulu Player');
  assert.doesNotMatch(await viewer.$eval('.ap-drawer', item => item.innerText), /Update group record|Replace player/);
  await clickText(viewer, '.ap-drawer button', 'Resolve payment');
  await routeTo(viewer, '/admin-preview/payment?event=11&registration=zulu');
});

const teamRoute = '/admin-preview/event?event=11&tab=teams';
const groupCheckbox = player => `input[aria-label$="WhatsApp for ${player}"]`;
const groupWrites = page => page.evaluate(() => window.requests.filter(call => call[0] === 'write'));

async function openTeamGroup(page) {
  await page.waitForSelector('.ap-team-division summary');
  await click(page, '.ap-team-division summary');
  await page.waitForSelector('.ap-team-member-entry', { visible: true });
}

test('Teams shows both saved WhatsApp states and changes one exact registration after its receipt', async t => {
  const page = await open(t, 'tenant', teamRoute);
  await openTeamGroup(page);
  const alpha = groupCheckbox('Alpha Player');
  const teammate = groupCheckbox('Team Mate');
  await page.waitForSelector(alpha, { visible: true });
  assert.equal(await page.$eval(alpha, box => box.checked), false);
  assert.equal(await page.$eval(teammate, box => box.checked), true);
  await page.evaluate(() => { window.delayTeamGroupReceipt = true; });
  await page.$eval(alpha, box => box.focus());
  await page.keyboard.press('Space');
  await page.waitForFunction(() => typeof window.finishTeamGroupWrite === 'function');
  const pending = await page.evaluate(({ alpha, teammate }) => {
    const box = document.querySelector(alpha);
    const state = { checked: box.checked, disabled: box.disabled, teammate: document.querySelector(teammate).checked };
    window.delayTeamGroupReceipt = false;
    window.finishTeamGroupWrite();
    return state;
  }, { alpha, teammate });
  assert.deepEqual(pending, { checked: false, disabled: true, teammate: true });
  await page.waitForFunction(selector => document.querySelector(selector)?.checked === true, { polling: 50 }, alpha).catch(async error => {
    const observed = await page.evaluate(selector => ({ records: window.groupRecords(), checkbox: document.querySelector(selector)?.outerHTML, status: [...document.querySelectorAll('.ap-team-group-status')].map(node => node.textContent) }), alpha);
    throw new Error('The verified Teams receipt was not reflected: ' + JSON.stringify(observed), { cause: error });
  });
  await bodyText(page, 'Group record saved.');
  assert.notEqual(await page.$('.ap-team-division[open]'), null);
  await click(page, teammate);
  await page.waitForFunction(selector => document.querySelector(selector)?.checked === false, { polling: 50 }, teammate);
  assert.deepEqual(await groupWrites(page), [
    ['write', 'event_registrations', [['event_id', 11], ['id', 'alpha'], ['status', 'registered'], ['whatsapp_added', null]], { whatsapp_added: true }],
    ['write', 'event_registrations', [['event_id', 11], ['id', 'teammate'], ['status', 'registered'], ['whatsapp_added', true]], { whatsapp_added: false }],
  ]);
  assert.deepEqual(await page.evaluate(() => window.groupRecords()), [[11, 'alpha', true], [11, 'teammate', false], [21, 'alpha', false]]);
  assert.equal(await page.evaluate(() => window.requests.some(call => call[0] === 'edge')), false);
  await clickText(page, '[role="tablist"] button', 'Overview');
  await clickText(page, '[role="tablist"] button', 'Teams1');
  await openTeamGroup(page);
  assert.equal(await page.$eval(alpha, box => box.checked), true);
  assert.equal(await page.$eval(teammate, box => box.checked), false);
});

test('Teams rejects stale and revoked changes and keeps read-only group status available', async t => {
  const page = await open(t, 'tenant', teamRoute);
  await openTeamGroup(page);
  const alpha = groupCheckbox('Alpha Player');
  const teammate = groupCheckbox('Team Mate');
  await page.waitForSelector(alpha, { visible: true });
  await page.evaluate(() => window.setStale());
  await click(page, alpha);
  await bodyText(page, 'The registration changed.');
  assert.equal(await page.$eval(alpha, box => box.checked), false);
  assert.deepEqual(await groupWrites(page), []);
  await page.evaluate(() => { window.fixtureEventGrantRevoked = true; });
  await click(page, teammate);
  await bodyText(page, 'Current Event Manager authority is required for this event.');
  assert.equal(await page.$eval(teammate, box => box.checked), true);
  assert.deepEqual(await groupWrites(page), []);
  await clickText(page, '.ap-team-group-error button', 'Reload entries');
  await openTeamGroup(page);
  assert.equal(await page.$(alpha), null);
  assert.deepEqual(await page.$$eval('.ap-team-group-status > span:first-child', nodes => nodes.map(node => node.textContent)), ['On WhatsApp', 'On WhatsApp']);
  assert.deepEqual(await groupWrites(page), []);
});


test('platform registration details show the original receipt share for a verified same-player division transfer', async t => {
  const money = value => new Intl.NumberFormat('en-ZA', { style:'currency', currency:'ZAR' }).format(value).replace(/\s/g, ' ');
  for (const [id, name, reference, amount, checkout] of [
    ['transfer-moved','Transferred Fixture','REGEV-TEAM',600,1200],
    ['transfer-current','Current Fixture','REGEV-NEW',650,null],
    ['transfer-partner','Partner Fixture','REGEV-TEAM',600,1200],
  ]) {
    const page = await open(t, 'platform', '/admin-preview/registrations?event=11&registration=' + id);
    await drawer(page, name);
    const fields = await page.$$eval('.ap-drawer section dl > div', rows => Object.fromEntries(rows.map(row => [
      row.querySelector('dt').textContent, row.querySelector('dd').textContent.replace(/\s/g, ' '),
    ])));
    assert.equal(fields.Reference, reference);
    assert.equal(fields['Amount for this entry'], money(amount));
    assert.equal(fields['Checkout total'], checkout === null ? undefined : money(checkout));
    assert.equal(await page.evaluate(() => window.requests.some(([method]) => method === 'write' || method === 'edge')), false);
  }
});

test('platform refund review holds an unconfirmed receipt, then checks its saved reference without retrying', async t => {
  const page = await open(t,'platform','/admin-preview/registrations?event=11&registration=zulu');
  await drawer(page, 'Zulu Player');
  await clickText(page, '.ap-drawer button', 'Retry failed refund');
  await clickText(page, 'dialog button', 'Cancel');
  assert.equal(await page.evaluate(() => window.requests.filter(call=>call[0]==='edge').length),0);
  await clickText(page, '.ap-drawer button', 'Retry failed refund');
  await clickText(page, 'dialog button', 'Confirm refund retry');
  await page.waitForSelector('dialog [role="alert"]');
  assert.match(await page.$eval('dialog [role="alert"]', node=>node.textContent), /refund remains held/);
  await clickText(page, 'dialog button', 'Close');
  await clickText(page, '.ap-drawer button', 'Check Paystack status');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.ap-drawer button')].some(button=>button.textContent==='Retry failed refund')),false);
  await clickText(page, 'dialog button', 'Check status');
  await page.waitForSelector('dialog [role="status"]');
  assert.match(await page.$eval('dialog [role="status"]', node=>node.textContent), /recorded as processed/);
  await clickText(page, 'dialog button', 'Done');
  assert.deepEqual(await page.evaluate(() => window.requests.filter(call=>call[0]==='edge')), [
    ['edge','paystack-refund',{action:'reviewed_retry_failed',event_id:11,reviewed_registration_id:'zulu',payment_refund_id:'zulu-refund'}],
    ['edge','paystack-refund',{action:'reconcile_retry',event_id:11,reviewed_registration_id:'zulu',payment_refund_id:'zulu-refund'}],
  ]);
});

test('the original drawer connects matching profile names and only eligible withdrawn receipts', async t => {
  const tenant = await open(t, 'tenant', '/admin-preview/registrations?event=11&registration=alpha');
  await drawer(tenant, 'Alpha Player');
  await clickText(tenant, '.ap-drawer button', 'Match profile name');
  await tenant.waitForSelector('dialog[open]');
  await clickText(tenant, 'dialog button', 'Confirm profile name');
  await bodyText(tenant, 'The registration now uses Alpha on file.');
  await clickText(tenant, 'dialog button', 'Done');
  await drawer(tenant, 'Alpha on file');
  const [nameCall] = await tenant.evaluate(() => window.requests.filter(([, name]) => name === 'admin_align_registration_profile_name'));
  assert.equal(nameCall[2].p_scope, 'org:north');
  assert.equal(nameCall[2].p_expected.profile_email, 'alpha@example.invalid');

  const platform = await open(t, 'platform', '/admin-preview/registrations?event=11&registration=historical');
  await drawer(platform, 'Historical Fixture');
  await clickText(platform, '.ap-drawer button', 'Correct withdrawn receipt');
  await platform.waitForSelector('dialog[open] textarea');
  await platform.$eval('dialog[open] textarea', textarea => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, 'Reviewed the historical bank receipt');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await clickText(platform, 'dialog button', 'Save payment');
  await bodyText(platform, 'Payment updated successfully.');
  const [receiptCall] = await platform.evaluate(() => window.requests.filter(([, name]) => name === 'admin_correct_withdrawn_registration_receipt'));
  assert.equal(receiptCall[2].p_event, 11);
  assert.equal(receiptCall[2].p_registration, 'historical');
  assert.equal(receiptCall[2].p_payment, 'historical-receipt');
  assert.equal(receiptCall[2].p_expected.reference, 'MANUAL-ADMIN-historical');

  const other = await open(t, 'tenant', '/admin-preview/registrations?event=11&registration=historical');
  await drawer(other, 'Historical Fixture');
  assert.doesNotMatch(await other.$eval('.ap-drawer', node=>node.textContent), /Correct withdrawn receipt|MANUAL-ADMIN-historical/);
});
