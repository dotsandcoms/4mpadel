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
const club = {
  id: 'f4444444-4444-4444-8444-444444444444', name: 'Fictional Padel Club', slug: 'fictional-padel-club', status: 'draft',
  city: 'Cape Town', province: 'Western Cape', country: 'South Africa', club_type: 'Indoor club',
  contact_email: 'club@fixture.invalid', about: 'Fictional community padel venue.', verified: false,
};
const foreignClub = { id:'f5555555-5555-4555-8555-555555555555', name:'Other Fixture Club', status:'published' };
const coaches = [
  { id:'f6666666-6666-4666-8666-666666666666', full_name:'Fictional Coach', status:'pending',
    email:'coach@fixture.invalid', city:'Cape Town', coaching_location:club.name, bio:'Fictional technique programme.' },
  { id:'f7777777-7777-4777-8777-777777777777', full_name:'Approved Fixture Coach', status:'approved',
    email:'approved@fixture.invalid', city:'George', coaching_location:foreignClub.name },
];
const divisions = [{ id: 'one', event_id:77, name: 'Open doubles', is_active: true }];
const event = {
  id: 77, event_name: 'Fictional Organiser Open', organisation_id: organisationId,
  is_manual: true, is_visible: true, event_status: 'active', registration_access:'public',
  sanction_status: 'approved', start_date:'2034-10-03', end_date:'2034-10-04',
  registration_closes_at:'2034-10-01T12:00:00Z', venue:'Fictional Courts', sapa_status:'Silver', finance_managed:true,
};
const recordedPayout = { id:'payout-fixture', note:'Fictional interim payout', amount:125, paid_at:'2034-10-05' };
const paidEvent = { ...event, organiser_interim_payments:[recordedPayout] };
const receiptReference = 'EVREG-FIXTURE-77';
const receipt = { id:'fixture-payment', player_id:501, event_id:event.id, amount:600, is_test:false,
  status:'success', payment_method:'paystack', payment_type:'event_entry_fee', reference:receiptReference, currency:'ZAR',
  created_at:'2034-10-02T08:00:00Z', players:{ id:501, name:'Fictional payer' }, calendar:paidEvent };
const draw = { id:'draw-one', event_id:77, division_id:'one', draw_kind:'main', format:'knockout',
  status:'published', scoring_rules:{ sets_to_win:2 }, updated_at:'2034-10-03T10:00:00Z' };
const entries = [{ id:'entry-a', draw_id:draw.id, team_name:'Pair A' },{ id:'entry-b', draw_id:draw.id, team_name:'Pair B' }];
const match = { id:'match-one', draw_id:draw.id, status:'pending', stage:'knockout', round_number:1,
  round_label:'Final', bracket_position:1, updated_at:'2034-10-03T10:01:00Z',
  entry_one_id:entries[0].id,entry_two_id:entries[1].id };
const snapshot = { event, divisions, draws:[draw], matches:[match], entries, sets:[], standings:[],
  confirmations:[], registrations:[], players:[], playDays:[], settings:{}, audit:[], access:[], finalisations:[],
  tournamentFinish:{ finishedAt:null } };
const sourceFingerprint = 'a'.repeat(32);
const scheduledSnapshot = {
  ...snapshot, sourceFingerprint, settingsRevision:1,
  playDays:[{ play_date:event.start_date, start_time:'08:00', end_time:'18:00', courts_count:2, is_active:true }],
};
const savedSchedule = {
  revision:4, source_fingerprint:sourceFingerprint, settings:{ duration:60, rest:10 },
  assignments:{ [match.id]: { scheduled_start:'2034-10-03T08:00:00Z', scheduled_end:'2034-10-03T09:00:00Z', court_name:'Court 1' } },
};
const messageEvent = { id:event.id, title:event.event_name, postingOpen:true, organisation:'Fictional Organisation' };
const eventChannel = { id:'f8888888-8888-4888-8888-888888888888', kind:'event_announcements', manager:true, canSend:true };
const contentTypes = {
  '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.svg':'image/svg+xml',
  '.jpg':'image/jpeg', '.webp':'image/webp', '.woff2':'font/woff2',
};
const user = { id:userId, email:'operator@fixture.invalid', aud:'authenticated',
  role:'authenticated', app_metadata:{provider:'email',providers:['email']}, user_metadata:{}, created_at:'2034-10-01T00:00:00Z' };
const future = Math.floor(Date.now()/1000)+3_600;
const to64 = data => Buffer.from(JSON.stringify(data)).toString('base64url');
function sessionFor(actor) {
  const token = to64({ alg:'HS256', typ:'JWT' }) + '.' + to64({ sub:actor.id, session_id:sessionId, role:'authenticated', exp:future }) + '.c2lnbmF0dXJl';
  return { user:actor, access_token:token, refresh_token:'fictional-refresh-token', token_type:'bearer', expires_at:future, expires_in:3600 };
}
const localSession = sessionFor(user);

const cors = { 'access-control-allow-origin':'*',
  'access-control-allow-methods':'GET,HEAD,POST,OPTIONS',
  'access-control-expose-headers':'content-range',
  'access-control-allow-headers':'apikey,authorization,content-type,x-client-info,x-supabase-api-version,range,range-unit,prefer', 'content-range':'0-9/10' };

const projectRef = 'abcdefghijklmnopqrst';
const root = fileURLToPath(new URL('../', import.meta.url));
const artifactRoot = new URL('../.tmp/admin-rehearsal/', import.meta.url);
let browser;
async function withPage(role, route, run, schedule = null, eventList = null) {
  // Each page owns its fixture so a confirmed publication cannot alter another case.
  let timetable = schedule;
  const roundPlanning = eventList?.roundPlanning;
  let currentSnapshot = roundPlanning ?? scheduledSnapshot;
  if (eventList?.publishedBookingControls) {
    const booking = schedule.assignments[match.id];
    currentSnapshot = { ...scheduledSnapshot, matches:[{ ...match, ...booking, status:'scheduled', match_duration_minutes:60 }] };
  }
  const tournamentSnapshot = () => timetable ? { ...currentSnapshot, schedule:timetable } : roundPlanning ?? eventList?.tournament ?? snapshot;
  const page = await browser.newPage();
  const isPlatform = role === 'platform';
  const isOwner = ['owner', 'owner-with-transactions', 'owner-revoked'].includes(role);
  const imported = eventList?.imported;
  const profileReview = eventList?.profileReview;
  let registration = profileReview?.registration;
  const workspaceFixture = eventList?.workspace;
  const hostEvent = workspaceFixture?.event ?? event;
  const organisations = () => workspaceFixture?.organisations ?? [{ id:organisationId,status:'approved',name:'Fictional Organisation' }];
  const allowedOrganisation = id => organisations().some(organisation => organisation.id === id);
  const eventMessages = imported ? { ...messageEvent, id:imported.id, title:imported.event_name } : messageEvent;
  const audienceCount = imported ? 2 : 4;
  const canReadTestMessages = () => (isOwner && timetable?.status === 'published')
    || (imported && (isOwner || isPlatform) && role !== 'owner-revoked');
  const finances = route.startsWith('/admin-preview/reports') || route.startsWith('/admin-preview/payouts');
  const calls = [], issues = [], unexpected = [];
  try {
    await page.setViewport({ width:390, height:844 });
    page.setDefaultTimeout(8_000);
    page.on('pageerror', error => issues.push(error.message));
    if (role !== 'signed-out') await page.evaluateOnNewDocument((key, value, allowActorChange) => {
      const override = allowActorChange ? sessionStorage.getItem('owner-admin-test-session') : null;
      localStorage.setItem(key, override ?? JSON.stringify(value));
    }, 'sb-abcdefghijklmnopqrst-auth-token', localSession, Boolean(workspaceFixture));
    await page.setRequestInterception(true);
    if (timetable || imported || roundPlanning) {
      const connection = await page.createCDPSession();
      await connection.send('Network.enable');
      await connection.send('Network.setBlockedURLs', { urls:['wss://*'] });
    }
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
        const table = pathname.split('/').at(-1);
        if (request.method() === 'HEAD' && ['calendar','organisations','clubs','club_claim_requests'].includes(table)) {
          assert.equal(role,'platform');
          assert.equal(searchParams.get('select'),'id');
          assert.equal(request.headers().prefer,'count=exact');
          if (table === 'calendar') {
            assert.equal(searchParams.get('sanction_status'),'eq.pending');
            assert.equal(searchParams.get('organisation_id'),'not.is.null');
            assert.equal(searchParams.get('cancelled_at'),'is.null');
            assert.equal(searchParams.get('or'),'(event_status.is.null,event_status.neq.cancelled)');
          } else assert.equal(searchParams.get('status'), table === 'clubs' ? 'in.(in_review,pending)' : 'eq.pending');
          const total = eventList?.reviewCounts?.[table] ?? 0;
          if (total === 'denied') return request.respond({ status:403,headers:cors });
          return request.respond({ status:200,headers:{ ...cors,'content-range':'*/' + total } });
        }
        let data;
        switch (pathname) {
          case '/auth/v1/user': data = workspaceFixture?.session?.user ?? user; break;
          case '/rest/v1/rpc/account_is_active': data = true; break;
          case '/rest/v1/rpc/is_super_admin': data = isPlatform; break;
          case '/rest/v1/admin_sidebar_permissions':
            if (['transactions', 'owner-with-transactions'].includes(role)) {
              data = { email:user.email, role:'custom', allowed_tabs:['finance'],
                module_permissions:{ finance:{ allowedTabs:['transactions'] } } };
            } else if (role === 'assigned-finance') {
              data = { email:user.email, role:'custom', allowed_tabs:['finance'],
                module_permissions:{ finance:{ allowedEvents:[event.id] } } };
            } else if (role === 'coach-staff' || isPlatform) {
              data = [{ email:user.email, role:isPlatform ? 'super_admin' : 'custom',
                allowed_tabs:isPlatform ? [] : ['coaches'], module_permissions:{} }];
            } else data = [];
            break;
          case '/rest/v1/club_members':
            data = role === 'club-manager' && searchParams.has('user_email')
              ? [{ role:'owner', user_email:user.email, clubs:club }] : []; break;
          case '/rest/v1/rpc/can_manage_club':
            assert.equal(role,'club-manager');
            assert.equal(args.p_club_id,club.id);
            data = true; break;
          case '/rest/v1/club_groups':
            assert(isPlatform && eventList?.group);
            data = [eventList.group]; break;
          case '/rest/v1/clubs': {
            if (eventList?.group && isPlatform) {
              data = [{...club, group_id:eventList.group.id}]; break;
            }
            const id = searchParams.get('id');
            if (role === 'club-manager') assert.equal(id, 'eq.' + club.id);
            assert(['platform','club-manager','coach-staff'].includes(role));
            data = [club,foreignClub].filter(row => !id || id === 'eq.' + row.id);
            break;
          }
          case '/rest/v1/coach_applications': {
            assert(['platform','coach-staff'].includes(role));
            const id = searchParams.get('id');
            const status = searchParams.get('status');
            data = coaches.filter(row => (!id || id === 'eq.' + row.id) && (!status || status === 'eq.' + row.status));
            if (request.method() === 'HEAD') return request.respond({ status:200, headers:{...cors, 'content-range':'0-0/1'} });
            break;
          }
          case '/rest/v1/organisation_members':
            data = isOwner || (isPlatform && workspaceFixture)
              ? organisations().map(organisation => ({ role:eventList?.organisationRole ?? 'owner',user_email:workspaceFixture?.session?.user.email ?? user.email,organisations:organisation }))
              : [];
            break;
          case '/rest/v1/rpc/tm_list_events':
            data = role === 'scorer' ? [{ ...event, capabilities:['results'] }]
              : role === 'scheduler' ? [{ ...event, capabilities:['schedule'] }] : [];
            break;
          case '/rest/v1/calendar': {
            const requestedOrg = searchParams.get('organisation_id')?.slice(3);
            if (!searchParams.has('id')) await eventList?.waitForIndex?.(requestedOrg);
            if (!isPlatform) {
              if (role === 'assigned-finance') assert.equal(searchParams.get('id'), 'in.(77)');
              else {
                assert.equal(isOwner,true);
                assert(allowedOrganisation(requestedOrg));
                assert.equal(searchParams.get('organisation_id'),'eq.' + requestedOrg);
              }
            }
            data = eventList ? eventList.events.filter(row =>
              (!requestedOrg || row.organisation_id === requestedOrg)
              && (!searchParams.has('id') || searchParams.get('id') === 'eq.' + row.id))
              : searchParams.get('id') === 'eq.999' ? [] : [finances ? paidEvent : event];
            break;
          }
          case '/rest/v1/rpc/can_manage_event':
            if (profileReview) {
              assert(isOwner);
              assert.deepEqual(args, { p_event_id:event.id });
              data = role !== 'owner-revoked';
              break;
            }
            if (!imported) { data = []; break; }
            assert(isOwner || isPlatform);
            assert.deepEqual(args,{ p_event_id:imported.id });
            data = role !== 'owner-revoked'; break;
          case '/rest/v1/event_registrations':
            if (!profileReview) { data = []; break; }
            assert.equal(searchParams.get('event_id'), 'in.(77)');
            data = [registration];
            break;
          case '/rest/v1/players':
            data = eventList?.ledgerReference && !searchParams.has('email') ? [receipt.players]
              : profileReview ? [profileReview.player] : [];
            break;
          case '/rest/v1/rpc/event_license_status':
            assert(profileReview);
            assert.deepEqual(args,{ p_event_id:event.id,p_player_ids:[profileReview.player.id] });
            data = [{ player_id:profileReview.player.id,eligibility:{ full:true,temporary:false } }];
            break;
          case '/rest/v1/rpc/admin_align_registration_profile_name':
            assert(profileReview && role === 'owner');
            assert.deepEqual(args,{
              p_event:event.id,p_registration:registration.id,p_player:profileReview.player.id,p_scope:'org:' + organisationId,
              p_expected:{ entry_name:registration.full_name,entry_email:registration.email,profile_name:profileReview.player.name,
                profile_email:profileReview.player.email,division:registration.division,division_id:registration.division_id },
            });
            registration = { ...registration,full_name:profileReview.player.name };
            data = { event_id:event.id,registration_id:registration.id,player_id:profileReview.player.id,full_name:registration.full_name };
            break;
          case '/rest/v1/tournament_participants':
            assert(canReadTestMessages());
            assert.equal(searchParams.get('event_id'),'eq.' + imported.id);
            data = Array.from({ length:audienceCount }, (_, index) => ({
              id:301 + index,event_id:imported.id,full_name:'Fictional imported player ' + (index + 1),
              email:'imported-player-' + index + '@fixture.invalid',profile_id:501 + index,class_name:'Open doubles',is_paid:true,
            }));
            break;
          case '/rest/v1/event_management_completion':
            data = eventList?.completions.filter(row => searchParams.get('event_id')?.slice(4,-1).split(',').includes(String(row.event_id))) || [];
            break;
          case '/rest/v1/payments':
            assert(isPlatform || role === 'transactions');
            if (role === 'transactions') assert(searchParams.has('is_test') && searchParams.has('payment_method'));
            data = eventList?.ledgerReference ? [{...receipt, reference:eventList.ledgerReference}] : [receipt]; break;
          case '/rest/v1/payment_refunds':
            assert(isPlatform);
            data = []; break;
          case '/rest/v1/rpc/is_organisation_admin':
            assert(isOwner);
            assert.deepEqual(args, { p_organisation_id:organisationId });
            data = true; break;
          case '/rest/v1/rpc/organisation_banking':
            assert(isOwner);
            assert.equal(args.p_org_id,organisationId);
            assert.deepEqual(args.p_data,{});
            assert(['summary','list'].includes(args.p_action));
            data = args.p_action === 'summary' ? { saved:true, bank_name:'Fixture Bank', last_four:'5512', version:1 }
              : { requests:[], can_process:false };
            break;
          case '/functions/v1/paystack-transactions': {
            assert(isPlatform || role === 'transactions');
            const mode = searchParams.get('mode');
            assert.equal(mode,'live');
            data = { mode, transactions:[{ id:'FAKE-GATEWAY-77', amount:'R 600.00', status:'success', is_test:false,
              user:'gateway-fixture@example.invalid', rawDate:'2034-10-02T08:00:00Z', channel:'card' }] };
            break;
          }
          case '/functions/v1/admin-paystack-backfill':
            assert(isPlatform);
            assert.deepEqual(args, { action:'review', scopeId:'all', reference:'FAKE-GATEWAY-77' });
            return request.respond({ status:404, contentType:'application/json', headers:cors,
              body:JSON.stringify({ code:'NOT_FOUND', message:'Requested function was not found' }) });
          case '/functions/v1/paystack-organisation-settlement':
            assert(isPlatform);
            assert.deepEqual(args, { action:'organisations' });
            data = { settings:{ mode:'test', canEnable:false }, organisations:[] }; break;
          case '/rest/v1/rpc/event_finance_overview_source':
            assert(isPlatform || isOwner || role === 'assigned-finance');
            assert.deepEqual(args, { p_event_ids:[imported?.id ?? 77] });
            data = { events:[imported ?? paidEvent], participants:[], payments:[], registrations:[], refunds:[], divisions:imported ? [] : divisions };
            break;
          case '/functions/v1/event-cash-receipts':
            assert(isOwner);
            assert.equal(args.event_id,77);
            data = { receipts:[], unresolved:[], next_offset:null }; break;
          case '/rest/v1/tournament_divisions': data = divisions; break;
          case '/rest/v1/draws': data = profileReview ? [] : [draw]; break;
          case '/rest/v1/blogs':
            assert.equal(role, 'platform');
            data = [{ id:88, title:'Fictional club news', slug:'fictional-club-news', status:'Draft', date:'2034-10-03' }];
            break;
          case '/functions/v1/event-finance-summary':
            if (eventList?.summaryDenied) return request.respond({ status:403, contentType:'application/json', headers:cors,
              body:JSON.stringify({ error:'Event finance access has changed.' }) });
            if (eventList) assert(args.event_ids.every(id => eventList.events.some(row =>
              row.id === id && (isPlatform || allowedOrganisation(row.organisation_id)))));
            else assert.deepEqual(args, { event_ids:[77] });
            data = { summaries:args.event_ids.map(id => ({ id, stats:{ entries:5, billed:750, collected:600, outstanding:150,
              paidCount:eventList?.paidCount ?? 4, compedCount:0, uniquePlayersCount:10, licenses:{ full:8,temp:2,none:0 } },
              settlement:{ basis:'current_registrations_v1', activeEntries:5, grossEntryFees:750, totalAmountBilled:750,
                pendingAmount:150, paid4M:4, paidClub:0, compedEntries:0, commission:20, interimPaid:0,
                organiserRetained:0, entryFeesRefunded:0, dueToOrg:580, issues:[] } })) }; break;
          case '/rest/v1/rpc/native_can_remove_reviewed_match_booking':
            data = false;
            if (eventList?.publishedBookingControls && isOwner && timetable?.status === 'published') {
              assert.deepEqual(args,{ p_event_id:77,p_organisation_id:organisationId });
              data = true;
            }
            break;
          case '/rest/v1/rpc/native_remove_reviewed_match_booking':
          case '/rest/v1/rpc/native_rebook_reviewed_match_booking': {
            assert(isOwner && eventList?.publishedBookingControls);
            const removing = pathname.endsWith('remove_reviewed_match_booking');
            const [prior] = currentSnapshot.matches;
            assert.deepEqual(args,{ p_event_id:77,p_organisation_id:organisationId,p_draw_id:draw.id,
              p_expected_draw:draw.updated_at,p_match_id:match.id,p_expected_match:prior.updated_at,
              p_expected_schedule:timetable.revision,...(removing ? {} : { p_booking:{
                court_name:'Court 2',scheduled_start:'2034-10-03T06:00:00.000Z',scheduled_end:'2034-10-03T07:00:00.000Z',
              } }) });
            const timings = args.p_booking || { court_name:null,scheduled_start:null,scheduled_end:null };
            const updatedAt = removing ? '2034-10-03T10:02:00Z' : '2034-10-03T10:03:00Z';
            const assignments = removing ? {} : { [match.id]:args.p_booking };
            timetable = { ...timetable, revision:timetable.revision+1, published_revision:timetable.revision+1,
              assignments, published_assignments:assignments };
            currentSnapshot = { ...currentSnapshot, matches:[{ ...prior,...timings,updated_at:updatedAt,status:removing ? 'pending' : 'scheduled' }] };
            data = { eventId:'77',drawId:draw.id,matchId:match.id,updatedAt,scheduleRevision:timetable.revision,
              publishedRevision:timetable.published_revision,status:removing ? 'removed' : 'rebooked' };
            break;
          }
          case '/rest/v1/rpc/tm_host_schedule':
            assert.equal(role,'owner');
            assert(allowedOrganisation(args.p_organisation));
            assert.equal(args.p_organisation,hostEvent.organisation_id);
            assert.equal(String(args.p_event),String(hostEvent.id));
            if (args.p_action === 'publish_schedule') {
              assert.equal(timetable?.status,'draft');
              assert.deepEqual(args.p_payload,{ p_expected:timetable.revision,p_source:currentSnapshot.sourceFingerprint });
              const publishedFingerprint = 'c'.repeat(32);
              timetable = { ...timetable, status:'published', source_fingerprint:publishedFingerprint,
                published_assignments:timetable.assignments, published_revision:timetable.revision };
              currentSnapshot = { ...currentSnapshot, sourceFingerprint:publishedFingerprint,
                matches:currentSnapshot.matches.map(row => ({ ...row, ...timetable.assignments[row.id], status:'scheduled' })) };
              data = { organisationId,eventId:event.id,action:'publish_schedule',status:'published',revision:timetable.revision };
            } else if (roundPlanning && args.p_action === 'save_schedule') {
              const { p_expected, p_source, p_assignments, p_settings } = args.p_payload;
              assert.equal(p_expected,timetable?.revision ?? 0);
              assert.equal(p_source,currentSnapshot.sourceFingerprint);
              timetable = { status:'draft', revision:p_expected+1, source_fingerprint:p_source,
                assignments:p_assignments, settings:p_settings, published_assignments:{}, published_revision:null };
              data = { organisationId,eventId:event.id,action:'save_schedule',status:'draft',revision:timetable.revision };
            } else {
              assert.equal(args.p_action,'snapshot');
              data = { ...tournamentSnapshot(), event:hostEvent, organisationId:hostEvent.organisation_id, hostDrawPreparation:true, hostSchedule:true,
                capabilities:['host_players_review','draws','seeds','schedule','host_schedule_settings'] };
            }
            break;
          case '/rest/v1/rpc/tm_host_draw_preparation':
            assert(eventList?.tournament);
            assert.equal(role, 'owner');
            assert.deepEqual(args, { p_organisation:hostEvent.organisation_id, p_event:hostEvent.id, p_action:'confirm',
              p_payload:{ p_kind:'players', p_division:'one', p_expected:0,
                p_payload:{ excluded:[], exceptions:{}, seeds:[] } } });
            eventList.tournament = { ...eventList.tournament, confirmations:[{ division_id:'one', revision:1,
              players_confirmed_at:'2034-10-03T10:00:00Z', players_valid:true, review:args.p_payload.p_payload }] };
            data = { organisationId:hostEvent.organisation_id, eventId:hostEvent.id, action:'confirm', divisionId:'one' };
            break;
          case '/rest/v1/rpc/tm_snapshot':
            assert(['scorer','scheduler','platform'].includes(role));
            assert.equal(String(args.p_event),'77');
            data = { ...tournamentSnapshot(), capabilities:role === 'scorer' ? ['results'] : ['schedule'] }; break;
          case '/rest/v1/rpc/messaging_event_directory':
            data = canReadTestMessages() ? [eventMessages] : []; break;
          case '/rest/v1/rpc/messaging_event_analytics':
            assert(canReadTestMessages());
            assert.deepEqual(args,{ p_event:eventMessages.id });
            data = { event:eventMessages,summary:{ audience:audienceCount },announcements:[] }; break;
          case '/rest/v1/rpc/help_api':
            if (args.p_action === 'inbox') { data = { unread:0,topics:[] }; break; }
            assert(imported && canReadTestMessages());
            assert.equal(args.p_action,'list');
            assert.deepEqual(args.p_data,{ staff:true,status:'',team:'',query:'',eventId:String(imported.id) });
            data = { rows:[{ id:'f1234567-1111-4111-8111-111111111111', reference:'HELP-FIXTURE-91', requester:{ name:'Fictional requester' },
              eventId:imported.id,eventName:imported.event_name,topic:'entry',status:'open',recipient:'Fictional Organisation',updatedAt:match.updated_at }],next:null };
            break;
          case '/rest/v1/rpc/messaging_api':
            if (args.p_action === 'events') { data = []; break; }
            assert(canReadTestMessages());
            switch (args.p_action) {
              case 'status': data = { enabled:true,eventStaffOnly:true,rulesAccepted:true }; break;
              case 'open_event':
                assert.deepEqual(args.p_data,{ eventId:eventMessages.id });
                data = [eventChannel]; break;
              case 'read':
                assert.deepEqual(args.p_data,{ conversationId:eventChannel.id });
                data = { messages:[] }; break;
              case 'audience':
                assert.deepEqual(args.p_data,{ conversationId:eventChannel.id,divisionIds:null });
                data = { allCount:audienceCount,divisions:[{ id:divisions[0].id,name:divisions[0].name,count:audienceCount }] }; break;
              default: assert.fail('Unexpected messaging action ' + args.p_action);
            }
            break;
          default: data = [];
        }
        if (searchParams.has('offset') && Array.isArray(data)) data = data.slice(Number(searchParams.get('offset')));
        const single = request.headers().accept?.includes('application/vnd.pgrst.object+json');
        return request.respond({ contentType:'application/json',headers:cors,body:JSON.stringify(single && Array.isArray(data) ? data[0] || null : data) });
      } catch (error) {
        issues.push(error.message);
        if (!request.isInterceptResolutionHandled()) return request.abort();
      }
    });
    await page.goto(fixture+route);
    await run(page,calls);
    assert.deepEqual(issues,[]);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(calls.filter(call => !['GET','HEAD','POST'].includes(call.method)),[]);
    const mockedReads = ['/functions/v1/event-finance-summary','/functions/v1/event-cash-receipts',
      '/functions/v1/paystack-organisation-settlement','/functions/v1/admin-paystack-backfill'];
    assert(calls.filter(call => call.method === 'POST').every(({pathname}) => pathname.includes('/rpc/') || mockedReads.includes(pathname)));
  } catch (issue) {
    console.error('Fixture diagnostics', role, issues, unexpected, calls.slice(-30), await page.evaluate(() => document.body.innerText.slice(0,3500)));
    throw issue;
  } finally { await page.close(); }
}
async function click(page, label, selector='button') {
  await page.waitForFunction((selector,label) => [...document.querySelectorAll(selector)]
    .some(node => !node.disabled && node.textContent.trim()===label), { polling:100 }, selector,label);
  await page.$$eval(selector, (items,label) => items.find(node=>!node.disabled&&node.textContent.trim()===label).click(),label);
}
async function clickSelector(page, selector) {
  await page.waitForFunction(selector => {
    const button = document.querySelector(selector);
    return Boolean(button && !button.disabled);
  }, { polling:100 }, selector);
  await page.$eval(selector, button => button.click());
}
const contains = (page, text) => page.waitForFunction(text => document.body.innerText.includes(text),{polling:100},text);
test('isolated owner Admin preserves scoped event and finance operations in the compiled build', async t => {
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
  browser = await puppeteer.launch({ headless:true, args:['--no-sandbox', '--disable-frame-rate-limit'] });
  t.after(() => browser.close());

  await t.test('the hosted rehearsal policy allows the offline draw frame to start', async () => {
    const framePath = '/private-draw-rehearsal/index.html';
    const config = JSON.parse(await readFile(new URL('vercel.json', artifactRoot), 'utf8'));
    const [adminRule, frameRule] = config.headers;
    const adminPattern = new RegExp('^' + adminRule.source + '$');
    assert(adminPattern.test('/admin-preview/events'));
    assert(!adminPattern.test(framePath));
    assert.equal(frameRule.source, '/private-draw-rehearsal/:path*');
    const frameHeaders = Object.fromEntries(frameRule.headers.map(({ key, value }) => [key, value]));
    const frameHtml = await readFile(new URL(framePath.slice(1), artifactRoot), 'utf8');
    assert.match(frameHtml, /connect-src 'none'/);

    const page = await browser.newPage();
    try {
      await page.evaluateOnNewDocument(fixtureSnapshot => {
        if (window !== window.top) return;
        window.addEventListener('message', message => {
          const frame = document.querySelector('iframe');
          if (message.source === frame?.contentWindow && message.origin === 'null' && message.data?.type === '4m-rehearsal-ready') {
            frame.contentWindow.postMessage({ type:'4m-rehearsal-init', snapshot:fixtureSnapshot }, '*');
          }
        });
      }, { version:1, owner_id:userId, copied_at:'2034-10-03T08:00:00Z', event, divisions,
        registrations:[], players:[], play_days:[], ranking_tiers:[], ranking_points_table:[] });
      await page.setRequestInterception(true);
      const requests = [];
      page.on('request', request => {
        const { origin, pathname } = new URL(request.url());
        if (origin !== fixture) {
          requests.push(request.url());
          return request.abort();
        }
        if (pathname === framePath) return request.respond({ contentType:'text/html', headers:frameHeaders, body:frameHtml });
        return request.respond({ contentType:'text/html',
          body:`<iframe src="${framePath}" sandbox="allow-scripts allow-downloads"></iframe>` });
      });
      await page.goto(fixture + '/frame-fixture');
      const frame = await page.waitForFrame(candidate => candidate.url() === fixture + framePath);
      await frame.waitForFunction(() => document.body.innerText.includes('Your tournament at a glance'), { polling:100, timeout:8_000 });
      assert.deepEqual(requests, []);
    } finally {
      await page.close();
    }
  });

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
  await t.test('an organiser opens the Dashboard with only their current events', async () => {
    const past = { ...event,id:81,event_name:'Finished fixture event',start_date:'2010-10-01',end_date:'2010-10-02' };
    const foreign = { ...event,id:82,event_name:'Another organisation’s upcoming event',organisation_id:'another-organisation' };
    await withPage('owner','/admin-preview/home',async (page,calls) => {
      await contains(page,'No issues found in current events.');
      const text = await page.$eval('.ap-main', content => content.innerText);
      assert.match(text,/Upcoming events/);
      assert.match(text,/Fictional Organiser Open/);
      assert.doesNotMatch(text,/Finished fixture event|Another organisation|4M network/);
      const calendar = calls.filter(call => call.pathname === '/rest/v1/calendar');
      assert(calendar.length > 0 && calendar.every(read => read.query.organisation_id === 'eq.' + organisationId));
      assert.match(calendar[0].query.or,/end_date.gte/);
      assert(calls.filter(call => call.pathname === '/rest/v1/event_registrations')
        .every(read => read.query.event_id === 'in.(77)' && !read.query.select.includes('full_name')));
      for (const width of [390, 1024, 1440]) {
        await page.setViewport({ width, height:900 });
        assert(await page.$eval('.ap-home-grid', grid => grid.scrollWidth <= grid.clientWidth + 1), 'Dashboard fits at ' + width);
      }
    },null,{ events:[past,foreign,event] });
  });

  await t.test('Event Manager restores same-workspace totals and replaces them after revalidation', async () => {
    const firstOrg = { id:organisationId, name:'First fixture organisation', status:'approved' };
    const secondOrg = { id:'f9876543-1111-4111-8111-111111111111', name:'Second fixture organisation', status:'approved' };
    const secondEvent = { ...event, id:78, organisation_id:secondOrg.id, event_name:'Second fixture tournament' };
    const listing = { events:[event,secondEvent], completions:[], workspace:{ organisations:[firstOrg,secondOrg], event, session:localSession } };
    const holdIndex = org => {
      const { promise, resolve } = Promise.withResolvers();
      listing.waitForIndex = id => id === org ? promise : null;
      return resolve;
    };
    await withPage('owner','/admin-preview/events',async page => {
      const open = async title => {
        await click(page,title,'.em-table button');
        await page.waitForSelector('.ap-event-title h1');
      };
      await contains(page,'4 paid');
      await open(event.event_name);
      listing.events[0] = { ...event, event_name:'Updated fixture tournament' };
      listing.paidCount = 5;
      const warm = holdIndex(firstOrg.id);
      try {
        await click(page,'Events','.ap-back-button');
        await contains(page,'Refreshing event records');
        assert.equal(await page.$eval('.em-table tbody td:first-child button', button => button.textContent),event.event_name);
        assert.equal(await page.$eval('.em-table .em-paid', label => label.textContent),'4 paid');
      } finally { warm(); }
      await contains(page,'Updated fixture tournament');
      await contains(page,'5 paid');

      const other = holdIndex(secondOrg.id);
      try {
        await clickSelector(page,'.ap-scope-trigger');
        await click(page,secondOrg.name + 'Organisation','.ap-scope-menu [role="option"]');
        await contains(page,'Loading Event Manager records');
        assert.equal(await page.$('.em-table'),null);
      } finally { other(); }
      await contains(page,secondEvent.event_name);
      await contains(page,'5 paid');
      await open(secondEvent.event_name);
      listing.summaryDenied = true;
      await click(page,'Events','.ap-back-button');
      await contains(page,'Event finance access has changed.');
      assert.equal(await page.$('.em-table .em-paid'),null);
    },null,listing);
  });
  await t.test('Event Manager opens on live, upcoming and ended events with unfinished operations', async () => {
    const date = offset => new Intl.DateTimeFormat('en-CA', { timeZone:'Africa/Johannesburg' })
      .format(new Date(Date.now() + offset * 86_400_000));
    const stagedEvent = (id, name, start, end = start) => ({
      ...event, id,event_name:name,start_date:date(start),end_date:date(end),
    });
    const active = stagedEvent(event.id,'Fixture tournament in progress',-1,1);
    const next = { ...stagedEvent(78,'Fixture next tournament',3), is_manual:false, rankedin_id:'74440001' };
    const pending = stagedEvent(79,'Fixture latest tournament awaiting completion',-3,-2);
    const older = { ...stagedEvent(80,'Fixture older tournament awaiting completion',-7,-6),
      is_manual:false, rankedin_id:'74440002' };
    const completed = stagedEvent(81,'Fixture explicitly completed tournament',4);
    const foreign = { ...stagedEvent(82,'Fixture other organisation tournament',8), organisation_id:'f9999999-9999-4999-8999-999999999999' };
    const listing = { events:[older,completed,next,foreign,pending,active],
      completions:[{ event_id:completed.id,completed_at:new Date().toISOString() }] };
    const rows = page => page.$$eval('.em-table tbody tr td:first-child button', buttons => buttons.map(button => button.textContent));
    const waitForList = page => page.waitForFunction(() => !document.body.innerText.includes('Checking event status…')
      && Boolean(document.querySelector('.em-table .em-paid')), { polling:100 });
    for (const role of ['owner','platform']) {
      await withPage(role,'/admin-preview/events',async (page,calls) => {
        await waitForList(page);
        const upcoming = role === 'owner' ? [next.event_name] : [next.event_name,foreign.event_name];
        assert.deepEqual(await rows(page),[active.event_name,...upcoming,pending.event_name,older.event_name]);
        assert.equal(await page.$eval('.em-status-filter .ap-select-trigger span', item => item.textContent),'Open events');

        await clickSelector(page,'.em-stats [data-state="In progress"]');
        assert.deepEqual(await rows(page),[active.event_name]);
        await clickSelector(page,'.em-stats [data-state="Upcoming"]');
        assert.deepEqual(await rows(page),upcoming);
        await clickSelector(page,'.em-stats [data-state="Completed"]');
        assert.deepEqual(await rows(page),[completed.event_name]);
        await clickSelector(page,'.em-stats [data-state="Open events"]');
        assert.deepEqual(await rows(page),[active.event_name,...upcoming,pending.event_name,older.event_name]);
        assert(!calls.some(call => call.pathname.includes('set_event_management_completed')));

        if (role === 'owner') {
          await click(page,active.event_name);
          await page.waitForSelector('.ap-event-title h1');
          assert.equal(await page.$eval('.ap-event-title h1', heading => heading.textContent),active.event_name);
          assert(calls.some(call => call.pathname === '/rest/v1/calendar' && call.query.id === 'eq.' + active.id
            && call.query.organisation_id === 'eq.' + organisationId));
        } else {
          const reviewTargets = async expected => {
            await click(page,'Bulk sync RankedIn rosters');
            await page.waitForSelector('dialog[open] fieldset');
            assert.deepEqual(await page.$$eval('dialog[open] fieldset label', labels => labels.map(label => label.textContent.trim())), expected);
            await click(page,'Cancel','dialog[open] button');
            await page.waitForSelector('dialog[open]',{ hidden:true });
          };
          await reviewTargets([next.event_name]);
          await clickSelector(page,'.em-status-filter .ap-select-trigger');
          await click(page,'Awaiting completion','[role="option"]');
          await reviewTargets([older.event_name]);
        }
      },null,listing);
    }
  });
  await t.test('organiser tournament links use Event Manager without granting platform access', async () => {
    await withPage('owner','/admin-preview/tournaments', async (page,calls) => {
      for (const query of ['', '?event=77&workspace=finances', '?event=77&event=88', '?event=not-an-id']) {
        if (query) await page.goto(fixture + '/admin-preview/tournaments' + query);
        await contains(page,event.event_name);
        assert.equal(page.url(),fixture + '/admin-preview/events');
        assert(!await page.$('.ap-recovery'));
      }
      assert(!calls.some(call => /\/(tm_snapshot|tm_host_schedule)$/.test(call.pathname)));
      const reads = calls.filter(call => call.pathname.endsWith('/calendar'));
      assert(reads.length && reads.every(call => call.query.organisation_id === 'eq.' + organisationId && !call.query.id));
    });
    await withPage('owner','/admin-preview/tournaments?event=77&workspace=draws&division=one&action=delete&organisation=foreign', async (page,calls) => {
      await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=draws"][href*="division=one"]');
      const route = new URL(page.url());
      assert.equal(route.pathname,'/admin-preview/event');
      assert.deepEqual(Object.fromEntries(route.searchParams),{event:'77', action:'host-draw', tab:'draws', workspace:'draws', division:'one'});
      const reads = calls.filter(call => call.pathname.endsWith('/calendar'));
      assert(reads.length && reads.every(call => call.query.organisation_id === 'eq.' + organisationId && call.query.id === 'eq.77'));
      assert(calls.some(call => call.pathname.endsWith('/tm_host_schedule') && call.args.p_action === 'snapshot'));
      assert(!calls.some(call => call.pathname.endsWith('/tm_snapshot')));
    },null,{events:[event],organisationRole:'admin'});
  });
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
  await t.test('organiser Players respects each division licence policy before confirming', () => {
    const reviewDivisions = [{ ...divisions[0], name:'Optional doubles', license_required:false },
      { ...divisions[0], id:'two', name:'Required doubles', license_required:true }];
    const pair = { full_name:'Fictional licence test entrant', email:'entrant@fixture.invalid',
      status:'registered', payment_status:'paid' };
    const tournament = { ...snapshot, divisions:reviewDivisions, draws:[], matches:[], entries:[],
      registrations:reviewDivisions.map(division => ({...pair,id:'entry-' + division.id,division_id:division.id})),
      players:[{ email:pair.email, event_license:{ event_id:event.id, full:false, temporary:false } }] };
    const record = '/admin-preview/event?event=77&action=host-draw&workspace=players&division=';
    const seedReview = '/admin-preview/event?event=77&action=host-draw&workspace=divisions&division=one';
    return withPage('owner',seedReview,async (page,calls) => {
      await contains(page,'Player list required');
      const canConfirmSeeds = () => page.$$eval('button', buttons => !buttons.find(button => button.textContent.trim() === 'Confirm seeds').disabled);
      assert.equal(await canConfirmSeeds(),false);
      await click(page,'Review player list');
      await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=players"][href*="division=one"]');
      await contains(page,'Optional doubles');
      await contains(page,'Not required');
      await contains(page,'0 need review');
      assert.equal(await page.$('input[aria-label^="Exception reason"]'), null);
      await click(page,'Confirm player list');
      await contains(page,'Player list confirmed');
      assert.equal(calls.filter(call => call.pathname.endsWith('/tm_host_draw_preparation')).length,1);
      await click(page,'Review format and seeds');
      await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=divisions"][href*="division=one"]');
      await contains(page,'Confirm seeds');
      assert.equal(await canConfirmSeeds(),true);

      await page.goto(fixture + record + 'two');
      await contains(page,'Required doubles');
      await contains(page,'Fictional licence test entrant: licence not verified');
      await contains(page,'1 need review');
      assert(await page.$('input[aria-label^="Exception reason"]'));
    },null,{ events:[event], completions:[], tournament });
  });
  await t.test('refresh restores the selected tournament workspace only while the account can use it', async () => {
    const firstOrg = { id:organisationId,name:'First fixture organisation',status:'approved' };
    const nextOrg = { id:'f9876543-1111-4111-8111-111111111111',name:'Second fixture organisation',status:'approved' };
    const firstEvent = { ...event,id:78,event_name:'First organisation tournament' };
    const nextEvent = { ...event,organisation_id:nextOrg.id,event_name:'Second organisation tournament' };
    const currentScope = page => page.$eval('.ap-scope-trigger b', name => name.textContent);
    const selectNextOrg = async page => {
      await clickSelector(page,'.ap-scope-trigger');
      await page.waitForSelector('.ap-scope-menu [role="option"]');
      await page.$$eval('.ap-scope-menu [role="option"]', (options, name) =>
        options.find(option => option.querySelector('b')?.textContent === name).click(),nextOrg.name);
    };
    const workspace = { organisations:[firstOrg,nextOrg],event:nextEvent,session:localSession };
    const listing = { events:[firstEvent,nextEvent],completions:[],workspace };
    await withPage('owner','/admin-preview/events',async (page,calls) => {
      await contains(page,firstEvent.event_name);
      await selectNextOrg(page);
      await click(page,nextEvent.event_name);
      await page.waitForSelector('.ap-event-title h1');
      await click(page,'Draws','[role="tab"]');
      await click(page,'Draw generator');
      await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=draws"]');
      const beforeRefresh = calls.length;
      await page.reload();
      await page.waitForFunction(() => document.querySelector('.tm-tabs') || document.body.innerText.includes('This event is not available in your admin scope.'));
      assert.equal(await currentScope(page),nextOrg.name);
      await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=draws"]');
      const calendarReads = calls.slice(beforeRefresh).filter(call => call.pathname.endsWith('/calendar'));
      assert(calendarReads.length > 0);
      assert(calendarReads.every(call => call.query.organisation_id === 'eq.' + nextOrg.id
        && call.query.id === 'eq.' + nextEvent.id));
      assert(calls.slice(beforeRefresh).some(call => call.pathname.endsWith('/tm_host_schedule')
        && call.args.p_organisation === nextOrg.id && String(call.args.p_event) === String(nextEvent.id)));

      const changeActor = async value => {
        workspace.session = value;
        await page.evaluate(session => sessionStorage.setItem('owner-admin-test-session', JSON.stringify(session)),value);
      };
      const expectDenial = async () => {
        const before = calls.length;
        await page.reload();
        await contains(page,'This event is not available in your admin scope.');
        assert.equal(await currentScope(page),firstOrg.name);
        assert(calls.slice(before).every(call => !call.pathname.endsWith('/tm_host_schedule')
          && call.query.organisation_id !== 'eq.' + nextOrg.id));
      };
      const otherSession = sessionFor({ ...user,id:'f1234567-1111-4111-8111-111111111111',email:'second-actor@fixture.invalid' });
      await changeActor(otherSession);
      await expectDenial();

      await changeActor(localSession);
      workspace.organisations = [firstOrg];
      await expectDenial();
    },null,listing);

    workspace.organisations = [firstOrg,nextOrg];
    await withPage('platform','/admin-preview/events',async page => {
      await contains(page,firstEvent.event_name);
      assert.equal(await currentScope(page),'All 4M Padel');
      await page.setViewport({ width:1280,height:900 });
      await page.waitForSelector('.ap-nav-destination[aria-label="Coaches"] .ap-nav-badge');
      await selectNextOrg(page);
      await page.waitForFunction(name => document.querySelector('.ap-scope-trigger b')?.textContent === name,{},nextOrg.name);
      assert.equal(await page.$('.ap-nav-destination[aria-describedby]'), null);
      await page.goto(fixture + '/admin-preview/tournaments');
      await contains(page,'Tournament Manager');
      assert.equal(await currentScope(page),'All 4M Padel');
      await page.goto(fixture + '/admin-preview/events');
      await contains(page,nextEvent.event_name);
      assert.equal(await currentScope(page),nextOrg.name);
    },null,listing);
  });
  await t.test('an organiser can open the published event’s announcement with its eligible audience', async () => {
    const scheduleRoute = '/admin-preview/event?event=77&action=host-draw&workspace=schedule&division=one';
    await withPage('owner',scheduleRoute,async (page,calls) => {
      await contains(page,'Private draft');
      assert(!await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim()==='Message players')));
      await click(page,'Publish schedule');
      await contains(page,'1 booking across 1 playing day.');
      await click(page,'Publish timetable','dialog button');
      await contains(page,'Schedule published to the public court calendar');
      assert.deepEqual(calls.filter(call => call.args?.p_action === 'publish_schedule').map(call => String(call.args.p_event)), ['77']);
      assert(!calls.some(call => call.args?.p_action === 'open_event'));

      await click(page,'Message players');
      await contains(page,'4 eligible app accounts · one copy per player');
      const url = new URL(page.url());
      assert.equal(url.pathname + url.search,'/admin-preview/messaging?event=77');
      assert.equal(await page.$eval('[aria-label="Event selection"] h2', heading => heading.textContent),event.event_name);
      assert.equal(await page.$eval('#em-message', input => input.value),'');
      await page.type('#em-message','Court 1 opens at 10:00 SAST.');
      await click(page,'Review message');
      await contains(page,'All registered players · 4 eligible app accounts');
      assert(calls.every(call => !['send','publish'].includes(call.args?.p_action)));
    },{ ...savedSchedule,status:'draft' });
  });
  await t.test('an organiser can schedule one division’s round on a specific day before separately reviewing publication', async () => {
    const otherDivision = { ...divisions[0], id:'two', name:'Second doubles' };
    const otherDraw = { ...draw, id:'draw-two', division_id:otherDivision.id };
    const brackets = [draw, otherDraw].map((main, index) => {
      const teams = Array.from({ length:4 }, (_, i) => ({
        id:main.id+'-pair-'+(i+1), draw_id:main.id, team_name:'Division '+(index+1)+' Pair '+(i+1),
        player_one_id:100*index+2*i+1, player_two_id:100*index+2*i+2,
      }));
      const final = { ...match, id:main.id+'-final', draw_id:main.id, round_number:2, round_code:'final',
        entry_one_id:null, entry_two_id:null };
      const semifinals = [1,2].map(slot => ({
        ...match, id:main.id+'-semi-'+slot, draw_id:main.id, round_label:'Semifinals', round_code:'semifinals',
        entry_one_id:teams[(slot-1)*2].id, entry_two_id:teams[(slot-1)*2+1].id, bracket_position:slot,
        winner_to_match_id:final.id, winner_to_slot:slot,
      }));
      return { teams, matches:[...semifinals,final] };
    });
    const matches = brackets.flatMap(bracket => bracket.matches);
    const roundPlanning = { ...scheduledSnapshot, divisions:[...divisions,otherDivision], draws:[draw,otherDraw],
      matches, entries:brackets.flatMap(bracket => bracket.teams),
      playDays:[scheduledSnapshot.playDays[0],{ ...scheduledSnapshot.playDays[0],play_date:event.end_date }],
    };
    const scheduleWrites = calls => calls.filter(({ pathname,args }) =>
      pathname.endsWith('/tm_host_schedule') && args?.p_action !== 'snapshot');
    const route = '/admin-preview/event?event=77&action=host-draw&workspace=schedule&division=one';

    await withPage('owner',route,async (page,calls) => {
      await click(page,'Round planning','summary');
      const round = await page.waitForFunction(name => [...document.querySelectorAll('fieldset')]
        .find(group => group.querySelector('legend')?.textContent.trim() === name),{},'Open doubles · Semifinals');
      const playingDay = await round.asElement().$('select');
      await playingDay.select(event.end_date);
      await round.asElement().$eval('input[type="time"]', input => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'10:30');
        input.dispatchEvent(new Event('input',{ bubbles:true }));
        input.dispatchEvent(new Event('change',{ bubbles:true }));
      });
      assert.deepEqual(scheduleWrites(calls),[]);

      await click(page,'Generate private schedule');
      await contains(page,'Private draft');
      const [save] = scheduleWrites(calls);
      const { p_expected, p_source, p_fixtures, p_assignments } = save.args.p_payload;
      assert.deepEqual(scheduleWrites(calls).map(write => write.args.p_action),['save_schedule']);
      assert.equal(save.args.p_event,event.id);
      assert.equal(save.args.p_organisation,organisationId);
      assert.equal(p_expected,0);
      assert.equal(p_source,sourceFingerprint);
      assert.deepEqual(p_fixtures.map(({ id,draw_id }) => [id,draw_id]),matches.map(({ id,draw_id }) => [id,draw_id]));
      for (const [main,date,start,end] of [[draw,event.end_date,'08:30','09:30'],[otherDraw,event.start_date,'06:00','07:00']]) {
        assert.deepEqual([1,2].map(slot => p_assignments[main.id+'-semi-'+slot]),[1,2].map(court => ({
          court_name:'Court '+court, scheduled_start:date+'T'+start+':00.000Z', scheduled_end:date+'T'+end+':00.000Z',
        })));
      }
      assert.equal(p_assignments[draw.id+'-final'].scheduled_start,event.end_date+'T09:40:00.000Z');
      assert.equal(new URL(page.url()).searchParams.get('division'),draw.division_id);
      assert(!await page.$('dialog[open]'));

      await click(page,'Publish schedule');
      await contains(page,'6 bookings across 2 playing days.');
      assert.deepEqual(scheduleWrites(calls).map(write => write.args.p_action),['save_schedule']);
      await click(page,'Keep private','dialog button');
      await page.waitForSelector('dialog[open]',{ hidden:true });
      assert.deepEqual(scheduleWrites(calls).map(write => write.args.p_action),['save_schedule']);

      await click(page,'Publish schedule');
      await click(page,'Publish timetable','dialog button');
      await contains(page,'Schedule published to the public court calendar');
      const [,publish] = scheduleWrites(calls);
      assert.deepEqual(scheduleWrites(calls).map(write => write.args.p_action),['save_schedule','publish_schedule']);
      assert.deepEqual(publish.args,{ p_organisation:organisationId,p_event:event.id,p_action:'publish_schedule',
        p_payload:{ p_expected:1,p_source:sourceFingerprint } });
    },null,{ events:[event],completions:[],roundPlanning });
  });
  await t.test('an organiser can review, remove and rebook one published match', async () => {
    const route = '/admin-preview/event?event=77&action=host-draw&workspace=schedule&division=one';
    const schedule = { ...savedSchedule,status:'published',published_revision:savedSchedule.revision,
      published_assignments:savedSchedule.assignments };
    const writes = calls => calls.filter(call => /native_(remove|rebook)_reviewed_match_booking$/.test(call.pathname));
    await withPage('owner',route,async (page,calls) => {
      await contains(page,'Find a match');
      await clickSelector(page,'.tm-match-card');
      await click(page,'Remove published booking');
      await contains(page,'The match stays in the draw.');
      assert.equal(writes(calls).length,0);
      await click(page,'Cancel','dialog button');
      assert.equal(writes(calls).length,0);
      await click(page,'Remove published booking');
      await click(page,'Remove booking','dialog button');
      await contains(page,'Booking removed from the public timetable');
      assert.equal(writes(calls).length,1);
      assert.equal(await page.$('.tm-match-card'),null);

      await clickSelector(page,'section[aria-label="Court booking"] .ap-select-trigger');
      await click(page,'Pair A vs Pair B · Open doubles · Court and time pending','[role="option"]');
      await contains(page,'Court and time to be confirmed');
      await page.select('section[aria-label="Court booking"] form label:nth-child(2) select','Court 2');
      await click(page,'Review new booking');
      await contains(page,'The new court and time will be published immediately.');
      assert.equal(writes(calls).length,1);
      await click(page,'Publish new booking','dialog button');
      await contains(page,'New court booking published');
      assert.equal(writes(calls).length,2);
      assert.match(await page.$eval('.tm-match-card',card=>card.getAttribute('aria-label')),/08:00/);
    },schedule,{ events:[event],completions:[],publishedBookingControls:true });
  });
  await t.test('the schedule shortcut requires fresh publication and existing event messaging access', async () => {
    for (const [role,route,schedule] of [
      ['owner','/admin-preview/event?event=77&action=host-draw&workspace=schedule',{ ...savedSchedule,status:'published',source_fingerprint:'b'.repeat(32) }],
      ['scheduler','/admin-preview/tournaments?event=77&workspace=schedule',{ ...savedSchedule,status:'published' }],
    ]) {
      await withPage(role,route,async (page,calls) => {
        await contains(page,'Tournament schedule');
        await contains(page,'Published');
        assert(!await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim()==='Message players')));
        assert(!calls.some(call => call.args?.p_action === 'open_event'));
      },schedule);
    }
    await withPage('platform','/admin-preview/tournaments?event=77&workspace=schedule',async page => {
      await contains(page,'Published');
      await contains(page,'Message players');
    },{ ...savedSchedule,status:'published' });
  });
  await withPage('owner','/admin-preview/event?event=999&action=host-draw&workspace=draws',async (page,calls) => {
    await contains(page,'This event is not available in your admin scope.');
    assert(!calls.some(call => call.pathname.endsWith('/tm_host_schedule')));
  });
  console.log('A foreign event cannot trigger a tournament snapshot.');
  await t.test('inaccessible links show a usable, scoped way back on mobile and desktop', async () => {
    for (const [role,link,heading,buttonPath] of [
      ['owner','tournaments?event=999&workspace=schedule','Host tournament access is required','events'],
      ['owner','team-access','Workspace unavailable','events'],
      ['scorer','settings','Workspace unavailable','tournaments'],
    ]) {
      await withPage(role, '/admin-preview/' + link, async (page,calls) => {
        await contains(page,heading);
        const selector = '.ap-recovery .ap-primary';
        assert.equal(await page.$eval(selector,button => button.pathname),'/admin-preview/' + buttonPath);
        assert(!calls.some(call => /\/(tm_snapshot|tm_host_schedule)$/.test(call.pathname)));
        for (const width of [320, 360, 1280]) {
          await page.setViewport({width,height:840});
          assert(await page.$eval('.ap-recovery', card => {
            const button = card.querySelector('.ap-primary');
            const link = button.getBoundingClientRect();
            const frame = card.getBoundingClientRect();
            return frame.left >= 0 && frame.right <= window.innerWidth && card.scrollWidth <= card.clientWidth + 1
              // The page slides in vertically. Its transformed height can read 43.99997 for a 44px link.
              && button.offsetHeight >= 44 && link.left >= frame.left && link.right <= frame.right;
          }), 'Recovery panel fits at ' + width);
        }
        if (role === 'owner') {
          await clickSelector(page,selector);
          await contains(page,event.event_name);
          assert.equal(page.url(),fixture + '/admin-preview/events');
        }
      });
    }
  });
  await t.test('Event Manager reviews and saves an exact player name match for its organiser', async () => {
    const player = { id:501,name:'Fictional Padel Player',email:'player@fixture.invalid' };
    const registration = { id:'f1234567-1111-4111-8111-111111111111',event_id:event.id,division:'Open doubles',division_id:'one',
      full_name:'Fictional Booking Name',email:player.email,status:'registered',payment_status:'paid',created_at:'2034-10-01T09:00:00Z',
    };
    const listing = { events:[event],completions:[],profileReview:{ player,registration } };
    const route = '/admin-preview/event?event=77&tab=registrations';
    const button = 'button[aria-label="Match profile name for Fictional Booking Name"]';
    const openRegistration = async page => {
      await contains(page,'Registrations list');
      await clickSelector(page,'button.ap-registration-demo-row');
      await contains(page,'Team details');
    };
    await withPage('owner',route,async (page,calls) => {
      const saves = () => calls.filter(call => call.pathname.endsWith('/admin_align_registration_profile_name'));
      await openRegistration(page);
      await page.waitForSelector(button);
      await page.focus(button);
      await page.keyboard.press('Enter');
      await page.waitForSelector('dialog[open]');
      assert.match(await page.$eval('dialog[open]', dialog => dialog.innerText), /Fictional Booking Name.*Fictional Padel Player/s);
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog[open]',{ hidden:true });
      await page.waitForFunction(selector => document.activeElement?.matches(selector),{},button);
      assert.equal(saves().length,0);
      await page.keyboard.press('Enter');
      await click(page,'Confirm profile name','dialog[open] button');
      await contains(page,'The registration now uses Fictional Padel Player.');
      await click(page,'Done','dialog[open] button');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('button.ap-registration-demo-row'))
        .some(row => row.innerText.includes('Fictional Padel Player')));
      assert.equal(saves().length,1);
    },null,listing);
    await withPage('owner-revoked',route,async (page,calls) => {
      await openRegistration(page);
      assert.equal(await page.$(button),null);
      assert(!calls.some(call => call.pathname.endsWith('/admin_align_registration_profile_name')));
    },null,listing);
  });
  await t.test('imported Event Manager records open messaging and help for the same authorised event', async () => {
    const imported = { ...event, id:91,event_name:'Fictional imported tournament',is_manual:false,rankedin_id:'74440003' };
    const foreign = { ...imported, id:92,organisation_id:'f9999999-9999-4999-8999-999999999999' };
    const listing = { events:[imported,foreign],completions:[],imported };
    const record = '/admin-preview/event?event=' + imported.id;
    for (const role of ['owner','platform']) {
      await withPage(role,record,async (page,calls) => {
        await contains(page,'Fictional imported player');
        await click(page,'Event messages','.ap-imported-actions button');
        await contains(page,'2 eligible app accounts · one copy per player');
        const messagingUrl = new URL(page.url());
        assert.equal(messagingUrl.pathname + messagingUrl.search,'/admin-preview/messaging?event=91');
        assert.equal(await page.$eval('[aria-label="Event selection"] h2', heading => heading.textContent),imported.event_name);

        await page.goBack();
        await contains(page,'Fictional imported player');
        await click(page,'Help requests','.ap-imported-actions button');
        await contains(page,'HELP-FIXTURE-91');
        const helpUrl = new URL(page.url());
        assert.equal(helpUrl.pathname + helpUrl.search,'/admin-preview/help?event=91');
        assert(calls.some(call => call.pathname.endsWith('/tournament_participants') && call.query.event_id === 'eq.91'));
        assert(calls.every(call => !['send','publish','reply'].includes(call.args?.p_action)));
      },null,listing);
    }
    for (const [role,route,notice] of [
      ['owner','/admin-preview/event?event=92','This event is not available in your admin scope.'],
      ['owner-revoked',record,'Current Event Manager authority is required for this event.'],
    ]) {
      await withPage(role,route,async (page,calls) => {
        await contains(page,notice);
        const buttons = await page.$$eval('.ap-imported-actions button', items => items.map(button => button.textContent.trim()));
        assert(!buttons.includes('Event messages') && !buttons.includes('Help requests'));
        assert(!calls.some(call => call.pathname.endsWith('/tournament_participants') || call.pathname.endsWith('/messaging_event_analytics')
          || ['open_event','list','read'].includes(call.args?.p_action)));
      },null,listing);
    }
  });
  await t.test('Court control follows bookings, saved scores and idle courts in full screen', async () => {
    const live = { ...match, status:'in_progress', court_name:'Court 1', actual_start:new Date(Date.now() - 35 * 60000).toISOString() };
    const booked = { ...match, id:'next', status:'scheduled', court_name:'Court 2', scheduled_start:'2034-10-03T09:30:00Z' };
    const finished = { ...match, id:'prior', status:'completed', court_name:'Court 3', result_summary:[2,0], winner_entry_id:entries[0].id };
    const tournament = { ...scheduledSnapshot, matches:[live, booked, finished],
      playDays:[{ ...scheduledSnapshot.playDays[0], courts_count:4 }],
      sets:[{ match_id:match.id, set_number:1, entry_one_games:6, entry_two_games:4 },
        { match_id:match.id, set_number:2, entry_one_games:3, entry_two_games:2 }] };
    await withPage('owner','/admin-preview/event?event=77&action=host-draw&workspace=results&division=one',async page => {
      await contains(page,'35 min played');
      const rail = '.tm-court-list button';
      assert.equal(await page.$$eval(rail, rows => rows.length),4);
      assert.match(await page.$eval('.tm-court-progress', el => el.textContent), /1 \/ 3/);
      assert.deepEqual(await page.$$eval('.tm-court-scores b', cells => cells.map(cell => cell.childNodes[1].textContent)), ['6','3','4','2']);
      await click(page,'Full screen');
      const screen = 'dialog.tm-control-screen[open]';
      await page.waitForSelector(screen);
      for (const width of [320,390,768,1440]) {
        await page.setViewport({width,height:800});
        assert(await page.$eval(screen, node => {
          const board = node.querySelector('.tm-court-board');
          const controls = board.querySelector('.tm-court-detail .tm-live-card > :last-child');
          return node.scrollWidth <= node.clientWidth + 1 && controls.getBoundingClientRect().bottom <= board.getBoundingClientRect().bottom + 1;
        }));
      }
      await click(page,'Update live score');
      await page.waitForSelector('dialog.ap-payment-dialog[open]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog.ap-payment-dialog[open]', { hidden:true });
      assert(await page.$(screen));
      await clickSelector(page,rail + ':nth-child(2)');
      await contains(page,'11:30 SAST');
      await page.waitForSelector('.tm-court-detail button');
      await clickSelector(page,rail + ':nth-child(3)');
      await contains(page,'2–0 sets');
      await clickSelector(page,rail + ':nth-child(4)');
      await contains(page,'No match listed for this court');
      for (const width of [320,768,1440]) {
        await page.setViewport({width,height:844});
        assert(await page.$eval(screen, node => node.scrollWidth <= node.clientWidth + 1));
      }
      await page.keyboard.press('Escape');
      await page.waitForSelector(screen, { hidden:true });
      assert.equal(await page.$eval(rail + ':nth-child(4)', el => el.getAttribute('aria-pressed')), 'true');
      await click(page,'Schedule','.tm-control-heading button');
      await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=schedule"][href*="division=one"]');
    },null,{tournament,events:[event],completions:[]});
  });
  await withPage('scorer','/admin-preview/tournaments?event=77&workspace=results',async (page,calls) => {
    await contains(page,'Tournament live & results');
    assert(calls.some(call => call.pathname.endsWith('/tm_snapshot')));
    assert(!calls.some(call => call.pathname.endsWith('/tm_host_schedule')));
    assert(!await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim()==='Finish tournament')));
  });
  console.log('An assigned scorer opens the exact Results workspace with no finish authority.');
  await t.test('the ledger keeps references and review controls available on a phone', async () => {
    const reference = 'FIXTURE-PAYMENT-0011-2233-4455-6677';
    await withPage('platform','/admin-preview/reports',async (page,calls) => {
      await click(page,'User ledger');
      await click(page,'View ledger');
      await contains(page,'Event entry fee');
      await contains(page,'Paystack');
      await clickSelector(page,'.fl-reference summary');
      await contains(page,reference);
      await click(page,'Delete record');
      await contains(page,'Delete payment record?');
      await click(page,'Cancel','.fl-review button');
      assert.equal(await page.$('.fl-review'),null);
      assert.equal(await page.$eval('.fl-panel', el => el.scrollWidth <= el.clientWidth),true);
      await click(page,'Back to users');
      await contains(page,'View ledger');
      assert(!calls.some(call => call.method === 'DELETE'));
    },null,{ ledgerReference:reference });
  });

  await t.test('group search includes linked venues and keeps relationship actions', async () => {
    const group = { id:'a4444444-4444-4444-8444-444444444444',name:'Fixture Group',status:'published' };
    await withPage('platform','/admin-preview/clubs',async page => {
      await click(page,'Club groups');
      await contains(page,group.name);
      await page.type('input[aria-label="Search club groups"]','Fictional Padel');
      await clickSelector(page,'.clubs-group summary');
      await contains(page,'1 venue');
      await contains(page,'Unlink venue');
      await contains(page,'Edit club group');
      await page.type('input[aria-label="Search club groups"]',' xyz');
      await contains(page,'No matching groups or venues.');
      await click(page,'Clear search','.clubs-groups button');
      await contains(page,group.name);
      assert.equal(await page.$eval('.clubs-groups', el => el.scrollWidth <= el.clientWidth),true);
    },null,{ group });
  });

  await t.test('platform Finance and full recorded Payments launch from the Money group', async () => {
    await withPage('platform','/admin-preview/reports',async (page,calls) => {
      await contains(page,'Finance overview');
      await contains(page,'1 successful payments');
      await click(page,'Payments','.ap-nav-destination');
      await contains(page,receiptReference);
      await click(page,receiptReference);
      await contains(page,'Payment details');
      assert(calls.some(call => call.pathname === '/rest/v1/payments' && call.query.payment_method === 'eq.paystack'));
      assert(!calls.some(call => call.pathname.startsWith('/functions/v1/paystack-')));
    });
  });
  await t.test('a delegated Transactions grant reads synthetic gateway data without broad ledger access', async () => {
    await withPage('transactions','/admin-preview/payments',async (page,calls) => {
      await contains(page,'FAKE-GATEWAY-77');
      assert(calls.some(call => call.pathname === '/functions/v1/paystack-transactions' && call.query.mode === 'live'));
      assert(!calls.some(call => call.pathname === '/rest/v1/payment_refunds'));
      assert(!await page.$$eval('button', buttons => buttons.some(button => ['Recorded payments','Review missing receipt'].includes(button.textContent.trim()))));
    });
  });
  await t.test('a missing receipt recovery service leaves the receipt read-only', async () => {
    await withPage('platform','/admin-preview/payments',async (page,calls) => {
      await click(page,'Paystack gateway');
      await contains(page,'FAKE-GATEWAY-77');
      await click(page,'Review missing receipt');
      await contains(page,'The receipt operation could not be confirmed. Refresh and review it before retrying.');
      assert(!await page.$$eval('button', buttons => buttons.some(button =>
        button.textContent.trim()==='Confirm receipt recording' && !button.disabled)));
      assert.deepEqual(calls.filter(call => call.pathname === '/functions/v1/admin-paystack-backfill')
        .map(call => call.args.action), ['review']);
      assert(!calls.some(call => call.pathname === '/functions/v1/confirm-manual-payment'));
    });
  });
  await t.test('organisation Finance reports read only the approved organisation events', async () => {
    await withPage('owner','/admin-preview/reports',async (page,calls) => {
      await contains(page,'Event settlements');
      await contains(page,'Fictional Organiser Open');
      await contains(page,'580,00');
      assert(calls.some(call => call.pathname === '/rest/v1/rpc/is_organisation_admin'));
      assert(calls.some(call => call.pathname === '/functions/v1/event-finance-summary'));
      assert(!calls.some(call => call.pathname === '/rest/v1/payments' || call.pathname === '/functions/v1/paystack-transactions'));
    });
  });
  await t.test('platform recorded payouts and organiser payout requests use their separate scopes', async () => {
    await withPage('platform','/admin-preview/payouts',async (page,calls) => {
      await contains(page,recordedPayout.note);
      assert(!calls.some(call => call.pathname === '/rest/v1/rpc/organisation_banking'));
    });
    const foreign = 'f5555555-5555-4555-8555-555555555555';
    await withPage('owner','/admin-preview/payouts?event=999&organisation='+foreign,async (page,calls) => {
      await contains(page,'Fixture Bank · Account ending 5512');
      await contains(page,'Payout requests');
      assert.deepEqual(calls.filter(call => call.pathname === '/rest/v1/rpc/organisation_banking')
        .map(call => [call.args.p_action,call.args.p_org_id]), [['summary',organisationId],['list',organisationId]]);
      assert(!calls.some(call => JSON.stringify(call).includes(foreign) || call.query.id === 'eq.999'));
      assert(!await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim()==='Recorded payouts')));
    });
  });
  await t.test('tenant and event-assigned users cannot load global gateway or payout records by deep link', async () => {
    for (const [role,route] of [['owner-with-transactions','payments'], ['assigned-finance','payments'], ['assigned-finance','payouts'], ['scorer','reports']]) {
      await withPage(role,'/admin-preview/'+route,async (page,calls) => {
        await contains(page,'Workspace unavailable');
        assert(!calls.some(call => /payments|payout|\/functions\/|calendar/.test(call.pathname)));
      });
    }
  });
  const reviewCounts = { clubs:2,club_claim_requests:3,organisations:4,calendar:1 };
  await withPage('platform','/admin-preview/clubs',async (page,calls) => {
    await contains(page,'Club directory');
    assert(!calls.some(call => call.method === 'HEAD'));
    await clickSelector(page,'[aria-label="Open navigation"]');
    const badge = name => '.ap-nav-destination[aria-label="' + name + '"] .ap-nav-badge';
    for (const [name,expected,title] of [
      ['Calendar','1','1 pending event approval'], ['Clubs','5','5 pending club applications and claims'],
      ['Organisations','4','4 pending applications'], ['Coaches','1','1 pending application'],
    ]) {
      await page.waitForSelector(badge(name));
      assert.deepEqual(await page.$eval(badge(name), el => [el.textContent,el.title]),[expected,title]);
    }
    reviewCounts.calendar = 0;
    await page.evaluate(() => window.dispatchEvent(new Event('organisation-event-reviewed')));
    await page.waitForSelector(badge('Calendar'),{ hidden:true });
    assert.equal(calls.filter(call => call.method === 'HEAD' && call.pathname.endsWith('/clubs')).length,1);
    reviewCounts.club_claim_requests = 'denied';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForSelector(badge('Clubs'),{ hidden:true });
    assert(await page.$(badge('Organisations')));
    await page.setViewport({ width:1280,height:900 });
    await clickSelector(page,'.ap-nav-destination[aria-label="Clubs"]');
    await contains(page,club.name);
    await clickSelector(page,`[aria-label="View club details for ${club.name}"]`);
    await page.waitForSelector('dialog[open] .clubs-fields');
    await contains(page,club.about);
    await clickSelector(page,'[aria-label="Close club details"]');
    await page.waitForSelector('dialog[open]', { hidden:true });
    assert(calls.some(call => call.pathname === '/rest/v1/clubs' && call.query.id === 'eq.' + club.id));
    await page.waitForSelector('[aria-label="Coaches"] .ap-nav-badge');
    await clickSelector(page,'.ap-nav-destination[aria-label="Coaches"]');
    await contains(page,'Coach applications');
    assert(new URL(page.url()).pathname.endsWith('/coaches'));
  },null,{ reviewCounts });
  await withPage('club-manager','/admin-preview/clubs',async (page,calls) => {
    await contains(page,club.name);
    assert(!await page.$('nav[aria-label="Club views"]'));
    assert(!await page.$('.ap-nav-destination[aria-label="Coaches"]'));
    assert(!(await page.evaluate(() => document.body.innerText)).includes(foreignClub.name));
    await clickSelector(page,`[aria-label="View club details for ${club.name}"]`);
    await contains(page,club.about);
    assert(calls.some(call => call.pathname.endsWith('/can_manage_club')));
    assert(calls.filter(call => call.pathname === '/rest/v1/clubs').every(call => call.query.id === 'eq.' + club.id));
    assert(!calls.some(call => call.pathname === '/rest/v1/coach_applications'));
  });
  await withPage('coach-staff','/admin-preview/coaches?coach_status=pending',async (page,calls) => {
    await page.waitForSelector('.co-person');
    await page.setViewport({ width:1280,height:900 });
    await page.waitForSelector('.ap-nav-destination[aria-label="Coaches"] .ap-nav-badge');
    assert(calls.filter(call => call.method === 'HEAD').every(call => call.pathname.endsWith('/coach_applications')));
    assert.deepEqual(await page.$$eval('.co-person b', rows => rows.map(row => row.textContent)), [coaches[0].full_name]);
    await clickSelector(page,'.co-person');
    await contains(page,coaches[0].bio);
    await click(page,'Approve application','dialog[open] button');
    await contains(page,'Approve Fictional Coach?');
    await click(page,'Back','dialog[open] button');
    await click(page,'Edit coach profile','dialog[open] button');
    await page.waitForSelector('.pp-coach-photo-picker svg');
    await page.waitForSelector('input[name="city"]');
    await page.$eval('input[name="city"]', input => { input.focus(); input.select(); });
    await page.keyboard.type('Stellenbosch');
    await click(page,'Review changes','dialog[open] button');
    await contains(page,'Cape Town → Stellenbosch');
    assert(!calls.some(call => call.pathname.startsWith('/storage/') || call.pathname.startsWith('/functions/')));
  });
  await withPage('owner','/admin-preview/coaches?coach=' + coaches[0].id,async (page,calls) => {
    await contains(page,'Workspace unavailable');
    assert(!calls.some(call => call.pathname === '/rest/v1/coach_applications'));
  });
  console.log('Clubs and Coaches navigate in the compiled build, enforce separate roles, and review exact fictional profiles without writes.');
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
  await t.test('Court Control keeps desktop and mobile workspaces and actions available', async () => {
    await withPage('platform', '/admin-preview/events', async page => {
      await contains(page, event.event_name);
      const readMenu = () => page.$$eval('.ap-nav-destination', buttons =>
        buttons.map(button => button.getAttribute('aria-label')));
      const desktop = { width:1440, height:900 };
      await page.setViewport(desktop);
      const destinations = await readMenu();
      for (const name of ['Dashboard', 'Event manager', 'Tournament Manager', 'Registrations', 'Calendar',
        'Messaging', 'Help requests', 'Federations', 'Organisations', 'Clubs', 'Players', 'Coaches',
        'Payments', 'Licences', 'Payouts', 'Finance reports', 'Gallery', 'Email broadcast', 'Push broadcasts',
        'Blog', 'Access & permissions', 'Integrations', 'Settings', 'Audit log', 'Account security']) {
        assert(destinations.includes(name), 'Missing platform workspace ' + name);
      }
      await page.click('[aria-label="Collapse navigation"]');
      await page.waitForSelector('.ap-sidebar', {hidden:true});
      await page.click('[aria-label="Expand navigation"]');
      await page.waitForSelector('.ap-sidebar', {visible:true});
      assert.deepEqual(await readMenu(),destinations);
      for (const width of [1024, 768, 390, 320]) {
        await page.setViewport({width, height:844});
        assert(await page.evaluate(() => {
          const inside = node => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth;
          };
          return document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll('.ap-scope-trigger,.ap-search-button,.ap-top-actions button')].every(inside);
        }), 'Workspace controls should fit at ' + width + 'px');
      }
      await page.click('[aria-label="Open navigation"]');
      await page.waitForSelector('.ap-sidebar.is-open', {visible:true});
      assert.deepEqual(await readMenu(),destinations);
    });
  });
});
