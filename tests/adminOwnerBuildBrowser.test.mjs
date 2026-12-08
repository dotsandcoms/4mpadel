import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import puppeteer from 'puppeteer';

const fixture = 'http://owner-admin-fixture.invalid';
const db = 'https://abcdefghijklmnopqrst.supabase.co';
const userId = 'f1111111-1111-4111-8111-111111111111';
const sessionId = 'f2222222-2222-4222-8222-222222222222';
const organisationId = 'f3333333-3333-4333-8333-333333333333';
const divisions = [{ id: 'one', event_id:77, name: 'Open doubles', is_active: true }];
const event = {
  id: 77, event_name: 'Fictional Organiser Open', organisation_id: organisationId,
  is_manual: true, is_visible: true, event_status: 'active', registration_access:'public',
  sanction_status: 'approved', start_date:'2034-10-03', end_date:'2034-10-04',
  registration_closes_at:'2034-10-01T12:00:00Z', venue:'Fictional Courts', sapa_status:'Silver', finance_managed:true,
};
const draw = { id:'draw-one', event_id:77, division_id:'one', draw_kind:'main', format:'knockout',
  status:'published', scoring_rules:{ sets_to_win:2 }, updated_at:'2034-10-03T10:00:00Z' };
const entries = [{ id:'entry-a', draw_id:draw.id, team_name:'Pair A' },{ id:'entry-b', draw_id:draw.id, team_name:'Pair B' }];
const match = { id:'match-one', draw_id:draw.id, status:'pending', stage:'knockout', round_number:1,
  round_label:'Final', bracket_position:1, updated_at:'2034-10-03T10:01:00Z',
  entry_one_id:entries[0].id,entry_two_id:entries[1].id };
const snapshot = { event, divisions, draws:[draw], matches:[match], entries, sets:[], standings:[],
  confirmations:[], registrations:[], players:[], playDays:[], settings:{}, audit:[], access:[], finalisations:[],
  tournamentFinish:{ finishedAt:null } };
const contentTypes = {
  '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.svg':'image/svg+xml',
  '.jpg':'image/jpeg', '.webp':'image/webp', '.woff2':'font/woff2',
};
const user = { id:userId, email:'operator@fixture.invalid', aud:'authenticated',
  role:'authenticated', app_metadata:{provider:'email',providers:['email']}, user_metadata:{}, created_at:'2034-10-01T00:00:00Z' };
const future = Math.floor(Date.now()/1000)+3_600;
const to64 = data => Buffer.from(JSON.stringify(data)).toString('base64url');
const token = to64({ alg:'HS256', typ:'JWT' }) + '.' + to64({ sub:userId, session_id:sessionId, role:'authenticated', exp:future }) + '.c2lnbmF0dXJl';
const localSession = { user, access_token:token, refresh_token:'fictional-refresh-token', token_type:'bearer', expires_at:future, expires_in:3600 };

const cors = { 'access-control-allow-origin':'*',
  'access-control-allow-methods':'GET,POST,OPTIONS',
  'access-control-allow-headers':'apikey,authorization,content-type,x-client-info,x-supabase-api-version,range,range-unit,prefer', 'content-range':'0-9/10' };

const projectRef = 'abcdefghijklmnopqrst';
const root = fileURLToPath(new URL('../', import.meta.url));
const artifactRoot = new URL('../.tmp/admin-rehearsal/', import.meta.url);
let browser;
async function withPage(role, route, run) {
  const page = await browser.newPage();
  const calls = [], issues = [], unexpected = [];
  try {
    await page.setViewport({ width:390, height:844 });
    page.setDefaultTimeout(8_000);
    page.on('pageerror', error => issues.push(error.message));
    if (role !== 'signed-out') await page.evaluateOnNewDocument((key, value) => localStorage.setItem(key, JSON.stringify(value)),
      'sb-abcdefghijklmnopqrst-auth-token', localSession);
    await page.setRequestInterception(true);
    page.on('request', async request => {
      try {
        const { origin, pathname, searchParams } = new URL(request.url());
        if (origin === fixture) {
          if (pathname === '/favicon.ico') return request.respond({ status:404 });
          const path = pathname.startsWith('/assets/') ? pathname.slice(1) : 'admin-rehearsal.html';
          return request.respond({ contentType:contentTypes[extname(path)] ?? 'text/html',
            body: await readFile(new URL(path, artifactRoot)) });
        }
        if (origin !== db) {
          if (!request.url().startsWith('data:')) unexpected.push(request.url());
          return request.abort();
        }
        if (request.method() === 'OPTIONS') return request.respond({ status:204, headers:{...cors,
          'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? cors['access-control-allow-headers'],
        } });
        const args = request.postData() ? JSON.parse(request.postData()) : null;
        calls.push({ method:request.method(), pathname, query:Object.fromEntries(searchParams), args });
        let data;
        switch (pathname) {
          case '/auth/v1/user': data = user; break;
          case '/rest/v1/rpc/account_is_active': data = true; break;
          case '/rest/v1/rpc/is_super_admin': data = role === 'platform'; break;
          case '/rest/v1/admin_sidebar_permissions':
            data = role === 'platform' ? [{ email:user.email, role:'super_admin', allowed_tabs:[], module_permissions:{} }] : [];
            break;
          case '/rest/v1/organisation_members': data = role === 'owner'
            ? [{ role:'owner', user_email:user.email, organisations:{ id:organisationId, status:'approved', name:'Fictional Organisation' } }]
            : []; break;
          case '/rest/v1/rpc/tm_list_events': data = role === 'scorer' ? [{ ...event, capabilities:['results'] }] : []; break;
          case '/rest/v1/calendar':
            if (role === 'platform') { data = [event]; break; }
            assert.equal(role,'owner');
            assert.equal(searchParams.get('organisation_id'), 'eq.' + organisationId);
            data = searchParams.get('id') === 'eq.999' ? [] : [event]; break;
          case '/rest/v1/tournament_divisions': data = divisions; break;
          case '/rest/v1/draws': data = [draw]; break;
          case '/rest/v1/blogs':
            assert.equal(role, 'platform');
            data = [{ id:88, title:'Fictional club news', slug:'fictional-club-news', status:'Draft', date:'2034-10-03' }];
            break;
          case '/functions/v1/event-finance-summary':
            assert.deepEqual(args, { event_ids:[77] });
            data = { summaries:[{ id:77, stats:{ entries:5, billed:750, collected:600, outstanding:150,
              paidCount:4, compedCount:0, uniquePlayersCount:10, licenses:{ full:8,temp:2,none:0 } },
              settlement:{ basis:'current_registrations_v1', activeEntries:5, grossEntryFees:750, totalAmountBilled:750,
                pendingAmount:150, paid4M:4, paidClub:0, compedEntries:0, commission:20, interimPaid:0,
                organiserRetained:0, entryFeesRefunded:0, dueToOrg:580, issues:[] } }] }; break;
          case '/rest/v1/rpc/tm_host_schedule':
            assert.equal(role,'owner');
            assert.equal(args.p_organisation,organisationId);
            assert.equal(String(args.p_event),'77');
            assert.equal(args.p_action,'snapshot');
            data = { ...snapshot, organisationId, hostDrawPreparation:true, hostSchedule:true,
              capabilities:['host_players_review','draws','seeds','schedule','host_schedule_settings'] }; break;
          case '/rest/v1/rpc/tm_snapshot':
            assert.equal(role,'scorer');
            assert.equal(String(args.p_event),'77');
            data = { ...snapshot, capabilities:['results'] }; break;
          default: data = [];
        }
        if (searchParams.has('offset') && Array.isArray(data)) data = data.slice(Number(searchParams.get('offset')));
        return request.respond({ contentType:'application/json',headers:cors,body:JSON.stringify(data) });
      } catch (error) {
        issues.push(error.message);
        if (!request.isInterceptResolutionHandled()) return request.abort();
      }
    });
    await page.goto(fixture+route);
    await run(page,calls);
    assert.deepEqual(issues,[]);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(calls.filter(call => !['GET','POST'].includes(call.method)),[]);
    assert(calls.filter(call => call.method === 'POST').every(({pathname}) => pathname.includes('/rpc/') || pathname === '/functions/v1/event-finance-summary'));
  } catch (issue) {
    console.error('Fixture diagnostics', role, issues, unexpected, calls.slice(-30), await page.evaluate(() => document.body.innerText.slice(0,3500)));
    throw issue;
  } finally { await page.close(); }
}
async function click(page, label, selector='button') {
  await page.waitForFunction((selector,label) => [...document.querySelectorAll(selector)]
    .some(node => !node.disabled && node.textContent.trim()===label), {}, selector,label);
  await page.$$eval(selector, (items,label) => items.find(node=>!node.disabled&&node.textContent.trim()===label).click(),label);
}
const contains = (page, text) => page.waitForFunction(text => document.body.innerText.includes(text),{},text);
test('isolated owner Admin preserves scoped event operations in the compiled build', async t => {
  const env = {
    ...process.env, VITE_SUPABASE_URL:db,
    VITE_SUPABASE_ANON_KEY:'sb_publishable_fixtureOnlyDataOnly00000000000',
    VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN:'https://fictional-public.invalid',
  };
  delete env.SENTRY_AUTH_TOKEN;
  await promisify(execFile)(process.execPath, ['scripts/build-admin-review.mjs', '--rehearsal', projectRef], {
    cwd:root, env, maxBuffer:1024 * 1024,
  });
  const html = await readFile(new URL('admin-rehearsal.html', artifactRoot), 'utf8');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /noindex, nofollow, noarchive/);
  browser = await puppeteer.launch({ headless:true, args:['--no-sandbox'] });
  t.after(() => browser.close());

  await withPage('signed-out','/admin-preview/events',async (page,calls) => {
    await page.waitForSelector('input[type=password]');
    assert.deepEqual(calls,[]);
  });
  console.log('Signed-out route shows the existing sign-in gate without reading tournament data.');
  await withPage('owner','/admin-preview/events',async (page,calls) => {
    await contains(page,'Fictional Organiser Open');
    await contains(page,'4 paid');
    assert.deepEqual(await page.$$eval('.em-table th', cells => cells.slice(3, 5).map(cell => cell.textContent)), ['Registration closes in', 'Entries']);
    await page.waitForSelector('.em-bronze-filter input');
    assert(calls.some(call => call.pathname === '/functions/v1/event-finance-summary'));
    await click(page,'Fictional Organiser Open');
    await page.waitForSelector('.ap-event-title h1');
    assert.equal(await page.$eval('.ap-event-title h1', title => title.textContent), event.event_name);
  });
  console.log('Event Manager retains the Bronze filter, closing and entry columns, progressive totals and scoped record link.');
  await withPage('owner','/admin-preview/event?event=77&action=host-draw&workspace=draws&division=one',async (page,calls) => {
    await contains(page,'Fictional Organiser Open');
    await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=draws"]');
    await click(page,'Schedule','.tm-tabs a');
    await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=schedule"][href*="division=one"]');
    await click(page,'Results','.tm-tabs a');
    await click(page,'Results & standings');
    await contains(page,'Tournament completion');
    assert(calls.some(call => call.pathname.endsWith('/tm_host_schedule')));
    assert(!calls.some(call => call.pathname.endsWith('/tm_snapshot')));
  });
  console.log('Organiser membership admits the exact event and preserves division scope across Draws, Schedule and Results.');
  await withPage('owner','/admin-preview/event?event=999&action=host-draw&workspace=draws',async (page,calls) => {
    await contains(page,'This event is not available in your admin scope.');
    assert(!calls.some(call => call.pathname.endsWith('/tm_host_schedule')));
  });
  console.log('A foreign event cannot trigger a tournament snapshot.');
  await withPage('scorer','/admin-preview/tournaments?event=77&workspace=results',async (page,calls) => {
    await contains(page,'Tournament live & results');
    assert(calls.some(call => call.pathname.endsWith('/tm_snapshot')));
    assert(!calls.some(call => call.pathname.endsWith('/tm_host_schedule')));
    assert(!await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim()==='Finish tournament')));
  });
  console.log('An assigned scorer opens the exact Results workspace with no finish authority.');
  await t.test('platform settings, publishing and access mount through the signed-in shell', async () => {
    for (const [route, title] of [
      ['settings', 'Checkout fees'], ['blog', 'Fictional club news'], ['gallery', 'Gallery albums'],
      ['team-access', 'Give the right people the right access.'], ['integrations', 'Integrations'], ['audit-log', 'Audit log'],
    ]) {
      await withPage('platform', '/admin-preview/' + route, async page => contains(page, title));
    }
  });
  await t.test('organisers cannot deep-link into platform publishing or direct access management', async () => {
    for (const route of ['gallery', 'team-access']) {
      await withPage('owner', '/admin-preview/' + route, async (page, calls) => {
        await contains(page, 'Workspace unavailable');
        assert(!calls.some(call => ['/rest/v1/gallery_albums', '/rest/v1/gallery_photos', '/rest/v1/blogs'].includes(call.pathname)));
        assert(!calls.some(call => call.pathname === '/rest/v1/admin_sidebar_permissions' && !call.query.email));
      });
    }
  });
});
