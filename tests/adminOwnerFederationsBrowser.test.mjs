import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { build } from 'vite';
import { adminReviewTarget, rehearsalHostingConfig, verifyReviewArtifacts } from '../scripts/build-admin-review.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'http://federations-admin.fixture.invalid';
const project = 'abcdefghijklmnopqrst';
const database = 'https://' + project + '.supabase.co';
const key = 'sb_publishable_fixtureFederationsOnly00000000';
const identity = { id:'10000000-0000-4000-8000-000000000001', email:'operator@fixture.invalid',
  aud:'authenticated', role:'authenticated', app_metadata:{provider:'email'}, user_metadata:{} };
const federation = { id:'20000000-0000-4000-8000-000000000001', name:'Fictional Padel Federation',
  slug:'fictional-padel-federation', status:'published', verified:true, about:'Fictional national tournament programmes.' };
const foreignFederation = { ...federation, id:'20000000-0000-4000-8000-000000000002', name:'Other Federation' };
const membership = { id:'30000000-0000-4000-8000-000000000001', federation_id:federation.id,
  role:'owner', user_email:identity.email, player_id:'17', players:{name:'Fictional Owner'}, federations:federation };
const candidate = { id:'9007199254740995', email:'exact@fixture.invalid', name:'Fictional Candidate' };
const addedMemberId = '30000000-0000-4000-8000-000000000002';
const edition = { category:'men', edition:'2034-10-01', revision:3,
  reference:'Fictional approved rankings', sourceCount:2, publishedAt:'2034-10-01T12:00:00Z' };
const reviewKey = 'a'.repeat(64);
const rpc = name => '/rest/v1/rpc/' + name;
const federationMemberLookup = rpc('find_admin_federation_member_player');
const federationMemberAction = rpc('admin_federation_member_action');
const publicReview = rpc('review_native_sapa_public_edition');
const publicActivation = rpc('activate_native_sapa_public_edition');
const circuitReview = rpc('review_native_circuit_ranking_edition');
const circuitPublish = rpc('publish_native_circuit_ranking_edition');
const circuitFile = { category:'broll-men', edition:'2026-12-01', sourceReference:'Approved Broll fixture standings',
  sourceCount:2, rows:[{playerId:'9007199254740995', rank:1, points:'120.5'}, {playerId:'102', rank:2, points:'88'}] };
const circuitPayload = { p_category:circuitFile.category, p_edition:circuitFile.edition,
  p_source_reference:circuitFile.sourceReference, p_source_count:circuitFile.sourceCount,
  p_rows:circuitFile.rows.map(row => ({...row,points:Number(row.points)})) };
const reviewScope = { p_category:edition.category, p_revision:edition.revision };
const types = { '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.svg':'image/svg+xml' };
const cors = { 'access-control-allow-origin':'*', 'access-control-allow-methods':'GET, HEAD, POST, OPTIONS' };

function fixtureSession() {
  const expires_at = Math.floor(Date.now()/1000) + 3600;
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { sub:identity.id, role:'authenticated', session_id:'40000000-0000-4000-8000-000000000001', exp:expires_at };
  return { user:identity, access_token:[encode({alg:'HS256',typ:'JWT'}),encode(claims),'c2lnbmF0dXJl'].join('.'),
    refresh_token:'fixture-refresh', token_type:'bearer', expires_at, expires_in:3600 };
}

async function click(page, label, selector = 'button') {
  await page.waitForFunction((label, selector) => [...document.querySelectorAll(selector)]
    .some(item => !item.disabled && item.textContent.trim() === label), {}, label, selector);
  await page.$$eval(selector, (items, label) => items.find(item => !item.disabled && item.textContent.trim() === label).click(), label);
}
const contains = (page, text, selector = 'main') => page.waitForFunction((text, selector) =>
  [...document.querySelectorAll(selector)].some(item => item.innerText.toLowerCase().includes(text.toLowerCase())), {}, text, selector);
const callsFor = (calls, endpoint) => calls.filter(call => call.endpoint === endpoint).map(call => call.args);

test('compiled Admin Preview preserves federation and ranking authority', async t => {
  const output = await mkdtemp(join(tmpdir(), 'fourm-federations-browser-'));
  t.after(() => rm(output, { recursive:true, force:true }));
  delete process.env.SENTRY_AUTH_TOKEN;
  const env = { VITE_SUPABASE_URL:database, VITE_SUPABASE_ANON_KEY:key, VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN:'https://public.fixture.invalid' };
  const target = adminReviewTarget(['--rehearsal', project], env);
  await build({ root, configFile:join(root, 'vite.admin-review.config.js'), envDir:false, logLevel:'error',
    build:{outDir:output,sourcemap:false}, define:{
      'import.meta.env.VITE_ADMIN_REHEARSAL':'true',
      'import.meta.env.VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN':JSON.stringify(target.publicOrigin),
      'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(target.url),
      'import.meta.env.VITE_SUPABASE_ANON_KEY':JSON.stringify(target.key),
      'import.meta.env.VITE_SUPABASE_KEY':'""',
    } });
  assert.equal(await verifyReviewArtifacts(output, target, env), true);
  const { policy } = rehearsalHostingConfig(target.url);
  const browser = await puppeteer.launch({ headless:true, args:['--no-sandbox'] });
  t.after(() => browser.close());

  async function withPage(role, run, route = '/admin-preview/federations', licenceFixture) {
    const page = await browser.newPage();
    const calls = [], failures = [];
    let coverageAvailable = false;
    let circuitRevision = 0;
    const platform = role === 'platform' || role === 'older-platform';
    try {
      await page.setViewport({width:390,height:844});
      page.setDefaultTimeout(8_000);
      await page.evaluateOnNewDocument((storage, session) => localStorage.setItem(storage, JSON.stringify(session)),
        'sb-' + project + '-auth-token', fixtureSession());
      page.on('pageerror', error => failures.push(error.message));
      await page.setRequestInterception(true);
      page.on('request', async request => {
        try {
          const url = new URL(request.url());
          if (url.origin === origin) {
            if (url.pathname === '/favicon.ico') return request.respond({status:404});
            if (url.pathname.startsWith('/assets/')) {
              return request.respond({ contentType:types[extname(url.pathname)], body:await readFile(join(output, url.pathname)) });
            }
            return request.respond({ contentType:'text/html', headers:{'content-security-policy':policy},
              body:await readFile(join(output,'admin-review.html')) });
          }
          if (url.protocol === 'data:') return request.continue();
          assert.equal(url.origin, database, 'Only the fictional database is reachable');
          if (request.method() === 'OPTIONS') {
            return request.respond({status:204, headers:{...cors,
              'access-control-allow-headers':request.headers()['access-control-request-headers'] ?? ''}});
          }
          const args = request.postData() ? JSON.parse(request.postData()) : null;
          const endpoint = url.pathname;
          const query = url.searchParams;
          const method = request.method();
          calls.push({ endpoint, method, args });
          if (method === 'HEAD' && ['/rest/v1/calendar','/rest/v1/organisations','/rest/v1/clubs','/rest/v1/club_claim_requests'].includes(endpoint)) {
            assert(platform);
            assert.equal(query.get('select'),'id');
            assert.equal(request.headers().prefer,'count=exact');
            if (endpoint === '/rest/v1/calendar') {
              assert.equal(query.get('sanction_status'),'eq.pending');
              assert.equal(query.get('organisation_id'),'not.is.null');
              assert.equal(query.get('cancelled_at'),'is.null');
              assert.equal(query.get('or'),'(event_status.is.null,event_status.neq.cancelled)');
            } else assert.equal(query.get('status'), endpoint === '/rest/v1/clubs' ? 'in.(in_review,pending)' : 'eq.pending');
            return request.respond({status:200,headers:{...cors,'content-range':'*/0','access-control-expose-headers':'content-range'}});
          }
          if (method === 'HEAD') {
            assert.equal(endpoint, '/rest/v1/coach_applications');
            assert(platform);
            assert.equal(query.get('status'), 'eq.pending');
            return request.respond({status:200,headers:{...cors,'content-range':'*/0','access-control-expose-headers':'content-range'}});
          }
          assert(['GET','POST'].includes(method), 'The fixture supports only reads and reviewed RPC actions');
          let data = [];
          switch (endpoint) {
            case '/auth/v1/user': data = identity; break;
            case rpc('account_is_active'): data = true; break;
            case rpc('is_super_admin'): data = platform; break;
            case '/rest/v1/organisation_members':
              if (role === 'organiser') data = [{role:'owner',user_email:identity.email,
                organisations:{id:'50000000-0000-4000-8000-000000000001',name:'Fictional Organiser',status:'approved'}}];
              break;
            case '/rest/v1/federation_members':
              if (role === 'federation-owner') {
                if (query.has('federation_id')) assert.equal(query.get('federation_id'), 'eq.' + federation.id);
                data = [membership];
              }
              break;
            case '/rest/v1/federations':
              if (!platform) assert.equal(query.get('id'), 'in.(' + federation.id + ')');
              data = platform ? [federation, foreignFederation] : [federation];
              break;
            case '/rest/v1/players':
              if (licenceFixture?.profile && query.has('id')) {
                assert.equal(query.get('id'),'eq.501');
                data = [{ id:501, name:'Fictional Licence Player', email:'player@example.test', rank_label:'Rank #1',
                  points:2860, paid_registration:true, approved:true, license_type:'full', temporary_licenses:[] }];
              }
              if (role === 'federation-owner') assert.equal(query.get('email'), 'ilike.' + identity.email);
              break;
            case federationMemberLookup:
              assert.equal(role, 'federation-owner');
              assert.deepEqual(args, { p_federation_id:federation.id, p_email:candidate.email });
              data = { federationId:federation.id, player:candidate };
              break;
            case federationMemberAction:
              assert.equal(role, 'federation-owner');
              assert.deepEqual(args, { p_federation_id:federation.id, p_action:'add_member',
                p_expected:{ playerId:candidate.id, email:candidate.email }, p_role:'admin' });
              data = { action:'add_member', federationId:federation.id, memberId:addedMemberId,
                playerId:candidate.id, email:candidate.email, role:'admin' };
              break;
            case '/rest/v1/calendar':
              if (role === 'federation-owner') assert.equal(query.get('federation_id'), 'eq.' + federation.id);
              if (licenceFixture) {
                assert(platform);
                assert.equal(query.get('limit'), '250');
                data = [{ id:91, event_name:'Fictional Temporary Licence Open', start_date:'2034-11-02' }];
              }
              break;
            case rpc('get_admin_native_sapa_main_status'):
              assert(platform);
              data = { men:edition, women:null };
              break;
            case circuitReview:
              assert(platform);
              assert.deepEqual(args, circuitPayload);
              data = { category:circuitFile.category, edition:circuitFile.edition, sourceCount:circuitFile.sourceCount,
                reference:circuitFile.sourceReference, previousRevision:circuitRevision, reviewKey,
                rows:circuitPayload.p_rows.map((row, index) => ({...row,name:'Circuit Player ' + (index + 1),change:null})) };
              break;
            case circuitPublish:
              assert(platform);
              assert.deepEqual(args, {...circuitPayload,p_confirmed:true,p_review_key:reviewKey});
              if (!circuitRevision) {
                circuitRevision = 1;
                return request.respond({status:409,contentType:'application/json',headers:cors,
                  body:JSON.stringify({code:'40001',message:'The standings changed.'})});
              }
              data = { category:circuitFile.category, edition:circuitFile.edition, sourceCount:circuitFile.sourceCount,
                revision:2, publishedAt:'2026-12-01T14:00:00Z' };
              break;
            case publicReview:
              assert(platform);
              assert.deepEqual(args, reviewScope);
              if (role === 'older-platform') return request.respond({status:404, contentType:'application/json',headers:cors,
                body:JSON.stringify({code:'PGRST202',message:'The review function is unavailable in this fixture.'})});
              data = { category:edition.category, edition:edition.edition, revision:edition.revision, breakdownRevision:2,
                publicRevision:null, coverage:coverageAvailable
                  ? {status:'verified',edition:'2034-09-01',playerCount:2,hiddenCount:0,unmatchedCount:0,changedCount:0}
                  : {status:'missing'},
                changes:{publicCount:2,added:2,removed:0,pointsChanged:0}, reviewKey };
              break;
            case publicActivation:
              assert(platform && coverageAvailable);
              assert.deepEqual(args, { ...reviewScope, p_review_key:reviewKey, p_confirm_coverage:true });
              data = {category:edition.category,revision:edition.revision,breakdownRevision:2};
              break;
            case rpc('can_manage_licenses'):
              data = platform;
              break;
            case '/rest/v1/license_seasons':
              assert(platform);
              if (licenceFixture) {
                await licenceFixture.waitForSeasons;
                data = [{ year:2035, price:650, renewal_price:500, sales_open:true }];
              }
              break;
            case '/rest/v1/commerce_config':
              data = {temp_license_price:123,temp_license_enabled:true};
              break;
            case rpc('manage_license'):
              assert(platform);
              assert.equal(args.p_action,'list');
              if (args.p_input.search === 'slow name' && licenceFixture) {
                licenceFixture.onSearchRequest();
                await licenceFixture.waitForSearch;
              }
              data = {rows:[],total:0,current_counts:{total:0,full:0,temporary:0,renewals:0}};
              if (licenceFixture) {
                data.rows = [{ id:'fixture-licence', player_id:501, name:args.p_input.search || 'Fictional Licence Player',
                  license_type:'full', season_year:2035, status:'active', source:'manual', license_number:'FIXTURE-2035' }];
                data.total = 1;
              }
              break;
            case rpc('get_player_licenses'):
              assert(platform && licenceFixture);
              assert.deepEqual(args, { p_player_id:501 });
              data = { player_id:licenceFixture.wrongPlayer ? 502 : 501, name:'Fictional Licence Player',
                licenses:licenceFixture.profile ? [{ id:31, license_type:'full', season_year:2035, ends_on:'2035-12-31', status:'active' }] : [],
                payments:[], history:[] };
              break;
            case rpc('license_sales_overview'):
              assert(platform && licenceFixture?.overview);
              data = licenceFixture.overview;
              break;
            case rpc('temporary_license_sales_report'):
              assert(platform && licenceFixture);
              data = { series:licenceFixture.series || [] };
              break;
          }
          if (query.has('offset') && Array.isArray(data)) data = data.slice(Number(query.get('offset')));
          await request.respond({contentType:'application/json',headers:cors,body:JSON.stringify(data)});
        } catch (error) {
          failures.push(error.message);
          if (!request.isInterceptResolutionHandled()) await request.abort();
        }
      });
      await page.goto(origin + route);
      await run(page, calls, () => { coverageAvailable = true; });
      assert.deepEqual(failures, []);
    } catch (error) {
      const current = await page.evaluate(() => document.body.innerText.slice(0,1800));
      throw new Error([error.message, ...failures, current].join('\n'), { cause:error });
    } finally { await page.close(); }
  }

  await t.test('an organisation-only account cannot load federation or licence records', () =>
    withPage('organiser', async (page,calls) => {
      await contains(page,'Workspace unavailable');
      assert.deepEqual(callsFor(calls, '/rest/v1/federations'), []);
      assert.deepEqual(callsFor(calls, rpc('can_manage_licenses')), []);
    }));

  await t.test('a federation owner opens their exact profile and members with no platform ranking or licence access', () =>
    withPage('federation-owner', async (page,calls) => {
      await contains(page, federation.name);
      assert.doesNotMatch(await page.$eval('main', main => main.innerText), /Other Federation|Ranking editions|Create federation/);
      await click(page,'View profile');
      await contains(page,'Read-only profile','dialog[open]');
      assert.match(await page.$eval('dialog[open] [aria-label="Profile status"]', badges => badges.textContent), /Verified/);
      assert.doesNotMatch(await page.$eval('dialog[open]', dialog => dialog.innerText), /Edit profile/);
      await click(page,'Manage members','dialog[open] button');
      await contains(page,'Fictional Owner','dialog[open]');
      await contains(page,'Find an existing player by full email','dialog[open]');
      assert.deepEqual(callsFor(calls, publicReview), []);
      assert.deepEqual(callsFor(calls, rpc('can_manage_licenses')), []);
      await page.goto(origin + '/admin-preview/licenses');
      await contains(page,'Workspace unavailable');
      assert.deepEqual(callsFor(calls, rpc('can_manage_licenses')), []);
    }));

  await t.test('an owner can find an exact player and confirm membership in their federation', () =>
    withPage('federation-owner', async (page,calls) => {
      await click(page,'View profile');
      await click(page,'Manage members','dialog[open] button');
      const search = 'dialog[open] input[type=search]';
      await page.waitForSelector(search);
      await page.type(search, candidate.email);
      await click(page,'Select ' + candidate.name + ' (' + candidate.email + ')','dialog[open] button');
      await click(page,'Review member addition','dialog[open] button');
      await contains(page,'Grant admin access for ' + federation.name,'dialog[open]');
      assert.deepEqual(callsFor(calls, federationMemberAction), []);
      await click(page,'Confirm add member','dialog[open] button');
      await contains(page,'Member added.','dialog[open]');
      assert.equal(callsFor(calls, federationMemberAction).length, 1);
      assert.deepEqual(callsFor(calls, federationMemberLookup), [{ p_federation_id:federation.id, p_email:candidate.email }]);
    }));

  await t.test('platform profile review keeps edits private until its existing confirmation', () =>
    withPage('platform', async (page,calls) => {
      await page.waitForSelector('.of-table');
      const row = await page.waitForFunction(name => [...document.querySelectorAll('.of-table tbody tr')]
        .find(row => row.innerText.includes(name)), {}, federation.name);
      await row.evaluate(element => element.querySelector('button').click());
      await click(page,'Edit profile','dialog[open] button');
      await page.$eval('dialog[open] input[name=name]', input => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Fictional Updated Federation');
        input.dispatchEvent(new Event('input',{bubbles:true}));
      });
      await click(page,'Review changes','dialog[open] button');
      await contains(page,'Fictional Updated Federation','.of-profile-review');
      assert(calls.every(call => ['GET','HEAD','POST'].includes(call.method)));
      assert.deepEqual(callsFor(calls, publicActivation), []);
    }));

  await t.test('platform public rankings require verified coverage and an explicit confirmation', () =>
    withPage('platform', async (page,calls,verifyCoverage) => {
      await click(page,'Ranking editions');
      await contains(page,edition.reference);
      await click(page,'Review public standings');
      await contains(page,'A verified saved SAPA edition is required');
      assert.doesNotMatch(await page.$eval('main', main => main.innerText), /Publish public standings/);
      await click(page,'Back to ranking editions');
      verifyCoverage();
      await click(page,'Review public standings');
      await contains(page,'Historical coverage verified');
      assert.equal(await page.$eval('.ap-sapa-panel button[type=submit]', button => button.disabled), true);
      assert.deepEqual(callsFor(calls, publicActivation), []);
      await page.$eval('.ap-sapa-confirm-edition input', checkbox => checkbox.click());
      await click(page,'Publish public standings');
      await contains(page,'This edition and its points breakdown are now public on 4M.');
      assert.deepEqual(callsFor(calls, publicReview), [reviewScope,reviewScope]);
      assert.deepEqual(callsFor(calls, publicActivation), [{...reviewScope,p_review_key:reviewKey,p_confirm_coverage:true}]);
    }));

  await t.test('circuit standings validate local files and require exact review after a stale publication', () =>
    withPage('platform', async (page,calls) => {
      await click(page,'Ranking editions');
      await click(page,'Circuit standings');
      const upload = payload => page.$eval('input[type=file]', (input, draft) => {
        const list = new DataTransfer();
        list.items.add(new File([JSON.stringify(draft)], 'broll-approved.json', { type:'application/json' }));
        input.files = list.files;
        input.dispatchEvent(new Event('change', { bubbles:true }));
      }, payload);
      await upload({...circuitFile,sourceCount:3});
      await contains(page,'The official player count must match');
      assert.deepEqual(callsFor(calls, circuitReview), []);
      await upload(circuitFile);
      await contains(page,circuitFile.sourceReference);
      await click(page,'Review uploaded standings');
      await contains(page,'Circuit Player 1');
      assert.equal(await page.$eval('.ap-sapa-confirm-edition button[type=submit]', button => button.disabled), true);
      await click(page,'Back to file');
      await contains(page,'broll-approved.json');
      assert.deepEqual(callsFor(calls, circuitPublish), []);
      await click(page,'Review uploaded standings');
      await contains(page,'Circuit Player 1');
      await page.$eval('.ap-sapa-confirm-edition input', checkbox => checkbox.click());
      await click(page,'Publish circuit standings');
      await contains(page,'Review the uploaded file again');
      await contains(page,'broll-approved.json');
      await click(page,'Review uploaded standings');
      await contains(page,'Current public revision 1');
      assert.equal(await page.$eval('.ap-sapa-confirm-edition button[type=submit]', button => button.disabled), true);
      await page.$eval('.ap-sapa-confirm-edition input', checkbox => checkbox.click());
      await click(page,'Publish circuit standings');
      await contains(page,'published for 2 players');
      assert.deepEqual(callsFor(calls, circuitReview), [circuitPayload,circuitPayload,circuitPayload]);
      assert.deepEqual(callsFor(calls, circuitPublish), Array(2).fill({...circuitPayload,p_confirmed:true,p_review_key:reviewKey}));
      assert.deepEqual(callsFor(calls, publicActivation), []);
      await click(page,'Back to ranking editions');
      await contains(page,edition.reference);
    }));

  await t.test('the existing platform licence register rechecks authority from the same shell', () =>
    withPage('platform', async (page,calls) => {
      await page.waitForSelector('.of-table');
      await click(page,'Licences','a, button');
      await contains(page,'No licences match these filters.');
      assert(callsFor(calls, rpc('can_manage_licenses')).length > 0);
      assert(callsFor(calls, rpc('manage_license')).every(request => request.p_action === 'list'));
    }));

  await t.test('licence overview aligns monthly totals with the breakdown and exports the original columns', () =>
    withPage('platform', async (page,calls) => {
      await click(page,'Overview','.lw-tabs button');
      const table = 'table[aria-label="Monthly licence purchases"]';
      await page.waitForSelector(table + ' tbody tr');
      assert.equal(await page.$('.lw-sales-overview meter'),null);
      assert.deepEqual(await page.$$eval(table + ' tbody strong', cells => cells.map(cell => cell.textContent)), ['0','34','68']);
      assert.deepEqual(await page.$$eval(table + ' time', cells => cells.map(cell => cell.dateTime)), ['2035-01','2035-02','2035-03']);
      for (const width of [320,390,768,1280]) {
        await page.setViewport({width,height:844});
        const layout = await page.$eval(table, el => {
          const bars = [...el.querySelectorAll('tbody svg')];
          return {
            fits: el.scrollWidth <= el.clientWidth && el.clientWidth <= el.parentElement.clientWidth,
            ratios: bars.map(bar => bar.querySelector('rect').getBoundingClientRect().width / bar.getBoundingClientRect().width),
            barWidth: bars[0].getBoundingClientRect().width,
          };
        });
        assert(layout.fits, 'Monthly purchases must fit at ' + width);
        assert(layout.ratios.every((ratio,index) => Math.abs(ratio - index / 2) < 0.01));
        assert(layout.barWidth > (width === 1280 ? 180 : 40));
      }
      await page.evaluate(() => {
        URL.createObjectURL = blob => { window.monthlyCsv = blob.text(); return 'blob:fixture'; };
        HTMLAnchorElement.prototype.click = () => {};
      });
      await click(page,'Export monthly sales');
      const lines = (await page.evaluate(() => window.monthlyCsv)).split('\r\n');
      assert.equal(lines[0],'"Purchase month","New Full","Full renewals","Temporary","Total paid","Completed refunds"');
      assert.equal(lines[2],'"2035-02-01","10","4","20","34","2"');
      assert.equal(callsFor(calls,rpc('license_sales_overview')).length,1);
    },'/admin-preview/licenses',{ overview:{
      total_sold:102, new_full:30, renewals:12, temporary:60, refunded:2, series:[
        { month:'2035-01-01', new_full:0, renewals:0, temporary:0, total:0, refunded:0 },
        { month:'2035-02-01', new_full:10, renewals:4, temporary:20, total:34, refunded:2 },
        { month:'2035-03-01', new_full:20, renewals:8, temporary:40, total:68, refunded:0 },
      ],
    }}));

  await t.test('temporary sales compares both measures in place without fetching again', () =>
    withPage('platform',async (page,calls) => {
      await click(page,'Temporary sales history');
      const table = 'table[aria-label="Monthly temporary sales"]';
      await page.waitForSelector(table + ' tbody tr');
      const values = () => page.$$eval(table + ' tbody strong', cells => cells.map(cell => cell.textContent));
      assert.deepEqual(await values(), ['11','4']);
      await click(page,'Cumulative');
      assert.deepEqual(await values(), ['11','15']);
      assert.equal(await page.$eval(table, el => el.scrollWidth <= el.clientWidth),true);
      await click(page,'Monthly');
      assert.deepEqual(await values(), ['11','4']);
      assert.equal(callsFor(calls,rpc('temporary_license_sales_report')).length,1);
    },'/admin-preview/licenses',{series:[
      { month:'2035-01-01',sold:11,cumulative:11,refunded:2,complimentary:0 },
      { month:'2035-02-01',sold:4,cumulative:15,refunded:0,complimentary:1 },
    ]}));

  await t.test('licence names open the selected season in a profile drawer and preserve register actions', async () => {
    await withPage('platform', async (page, calls) => {
      await click(page, 'Fictional Licence Player', 'button.lw-player');
      const drawer = 'dialog.pp-player-drawer[open]';
      await contains(page, 'Annual coverage runs through 31 December 2035.', drawer);
      assert.equal(await page.$eval(drawer + ' [aria-current]', el => el.textContent), 'Licences');
      assert.match(await page.$eval(drawer, el => el.innerText), /Rank #1/);
      assert.equal(await page.$eval(drawer, el => el.scrollWidth <= el.clientWidth), true);
      assert(await page.$eval(drawer + ' .pp-drawer-body', el => parseFloat(getComputedStyle(el).paddingLeft) >= 16));
      await click(page, 'Profile', drawer + ' button');
      await contains(page, 'Contact & identity', drawer);
      await click(page, 'Licences', drawer + ' button');
      await contains(page, '2035 coverage', drawer);
      await click(page, 'Close', drawer + ' button');
      await page.waitForSelector(drawer, { hidden:true });
      assert.equal(new URL(page.url()).pathname, '/admin-preview/licenses');
      assert(await page.$('table[aria-label="Licence register"]'));
      await page.click('a.lw-manage');
      await contains(page,'Add licence — review');
      assert.equal(new URL(page.url()).searchParams.get('license_player'), '501');
      assert(callsFor(calls,rpc('get_player_licenses')).every(args => args.p_player_id === 501));
    }, '/admin-preview/licenses', { profile:true });
  });

  await t.test('a mismatched licence response cannot be shown in the player drawer', async () => {
    await withPage('platform', async page => {
      await click(page, 'Fictional Licence Player', 'button.lw-player');
      await contains(page, 'could not be verified', 'dialog[open]');
      assert.doesNotMatch(await page.$eval('dialog[open]', el => el.innerText), /31 December 2035/);
    }, '/admin-preview/licenses', { profile:true, wrongPlayer:true });
  });

  await t.test('the licence register and player details load while settings are pending', async () => {
    const seasons = Promise.withResolvers();
    const search = Promise.withResolvers();
    const searchStarted = Promise.withResolvers();
    try {
      await withPage('platform', async (page, calls) => {
        const table = 'table[aria-label="Licence register"]';
        await contains(page,'Fictional Licence Player',table);
        assert.equal(callsFor(calls,'/rest/v1/commerce_config').length,0);
        assert.equal(callsFor(calls,'/rest/v1/calendar').length,0);

        await page.$eval('input[placeholder="Name, email or licence number…"]', input => input.focus());
        await page.keyboard.type('slow name');
        const deadline = setTimeout(() => searchStarted.reject(new Error('The register search never reached the fixture')), 8000);
        try { await searchStarted.promise; } finally { clearTimeout(deadline); }
        await click(page,'Temporary sales history');
        await contains(page,'Temporary licence sales over time');
        search.resolve();
        await page.waitForSelector('table[aria-label="Monthly temporary sales"]');
        assert.equal(await page.$(table),null);
        const listCalls = callsFor(calls,rpc('manage_license')).length;
        await click(page,'Sales and prices');
        await contains(page,'Loading licence settings');
        assert.equal(callsFor(calls,rpc('manage_license')).length,listCalls);
        assert.equal(callsFor(calls,'/rest/v1/calendar').length,0);

        await page.goto(origin + '/admin-preview/licenses?license_player=501');
        await contains(page,'Fictional Licence Player');
        assert.equal(await page.$eval('.lw-root header button.ap-primary', button => button.disabled),true);
        seasons.resolve();
        await click(page,'Add licence — review');
        assert.equal(callsFor(calls,'/rest/v1/calendar').length,0);
        const type = await page.$eval('.lw-editor .ap-select-trigger', button => button.textContent.trim());
        await click(page,type,'.lw-editor .ap-select-trigger');
        await click(page,'Temporary event','[role="option"]');
        await contains(page,'Select event','.lw-editor');
        await click(page,'Select event','.lw-editor .ap-select-trigger');
        await click(page,'Fictional Temporary Licence Open','[role="option"]');
        assert.equal(await page.$eval('.lw-editor input[type="number"]', input => input.value),'123');
        assert.equal(callsFor(calls,'/rest/v1/calendar').length,1);
        assert(callsFor(calls,rpc('manage_license')).every(request => request.p_action === 'list'));
      }, '/admin-preview/licenses', { waitForSeasons:seasons.promise, waitForSearch:search.promise, onSearchRequest:searchStarted.resolve });
    } finally {
      seasons.resolve();
      search.resolve();
    }
  });

  await t.test('an earlier ranking connection can still display the federation and prepare editions', () =>
    withPage('older-platform', async (page,calls) => {
      await click(page,'Ranking editions');
      await contains(page,edition.reference);
      await click(page,'Review public standings');
      await contains(page,'Public standings review is unavailable on this connection.');
      assert.deepEqual(callsFor(calls, publicActivation), []);
      await click(page,'Back to ranking editions');
      await contains(page,'Prepare an edition');
    }));
});
