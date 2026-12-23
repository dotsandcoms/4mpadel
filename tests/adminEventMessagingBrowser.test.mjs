import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const eventSections = '[aria-label="Event record sections"]';
const eventMessagingSections = '[aria-label="Event messaging sections"]';
const selectedTab = '[role="tab"][aria-selected="true"]';

const database = `
export const isSupabaseConfigured = () => true;
export const session = { user: { id: 'staff', email: 'host@example.test' }, access_token: 'fixture' };
const event = { id: 77, event_name: 'Invitational Open', venue: 'Island Padel Arena', is_manual: true,
  organisation_id: 'north', is_visible: true, start_date: '2034-10-03', end_date: '2034-10-03' };
const snapshot = {
  event, capabilities: ['settings', 'players', 'seeds', 'draws', 'schedule', 'results', 'finance', 'access'],
  divisions: [{ id: 'open', name: 'Open doubles' }], confirmations: [], registrations: [], audit: [], players: [],
  draws: [{ id: 'draw', division_id: 'open', draw_kind: 'main', format: 'knockout', status: 'published' }],
  entries: [{ id: 'a', team_name: 'Pair A' }, { id: 'b', team_name: 'Pair B' }],
  matches: [{ id: 'final', draw_id: 'draw', status: 'pending', stage: 'knockout', round_number: 1,
    round_label: 'Final', bracket_position: 1, entry_one_id: 'a', entry_two_id: 'b' }],
  playDays: [{ play_date: event.start_date, start_time: '08:00', end_time: '22:00', courts_count: 2, is_active: true }],
  sourceFingerprint: 'test', schedule: { revision: 1, status: 'published', source_fingerprint: 'test', assignments: {
    final: { court_name: 'Court 1', scheduled_start: '2034-10-03T08:00:00Z', scheduled_end: '2034-10-03T09:00:00Z' },
  } },
};
if (!crypto.randomUUID) crypto.randomUUID = () => '00000000-0000-4000-8000-000000000001';
const ticket = {
  id: '00000000-0000-4000-8000-000000000077', reference: 'HELP-77', eventId: 77, eventName: event.event_name,
  requester: { name: 'Sam Hill', email: 'sam@example.test' }, canManage: true, team: 'organiser', recipient: 'Organiser',
  status: 'open', topic: 'entry', createdAt: '2034-10-01T09:00:00Z', updatedAt: '2034-10-01T09:30:00Z',
};
const messages = [{ id: 'first', role: 'player', body: 'When does check-in open?', createdAt: ticket.createdAt }];
const unread = { announcements: 1, discussions: 1, players: 1 };
const personal = { id: 'direct-77', scope: 'event:77', title: 'Sam Hill', participants: ['Sam Hill'], canSend: true };
window.calls = [];
export const supabase = {
  auth: {
    getUser: async () => ({ data: session }),
    getSession: async () => ({ data: { session } }),
    onAuthStateChange(callback) {
      queueMicrotask(() => callback('INITIAL_SESSION', session));
      window.switchAccount = () => callback('SIGNED_IN', { user: { id: 'other' } });
      return { data: { subscription: { unsubscribe() { delete window.switchAccount; } } } };
    },
  },
  from(table) {
    if (window.hostAgreement && table === 'calendar') {
      let rows = [{ ...event, sapa_status: 'Major', sapa_review_key: 'review',
        sapa_rules_status: window.agreementAccepted ? 'accepted' : 'pending' }];
      return {
        select() { return this; }, order() { return this; }, abortSignal() { return this; },
        eq(field, value) { rows = rows.filter(row => String(row[field]) === String(value)); return this; },
        in(field, values) { rows = rows.filter(row => values.includes(row[field])); return this; },
        range(start, end) { rows = rows.slice(start, end + 1); return this; },
        maybeSingle() { return { data: rows[0] || null }; },
        then(resolve) { return Promise.resolve({ data: rows }).then(resolve); },
      };
    }
    return {
      select() { return this; }, order() { return this; }, limit() { return this; }, eq() { return this; }, in() { return this; },
      range(start) { this.data = table === 'calendar' && !start ? [event] : []; return this; },
      ilike() { return this; }, maybeSingle() { this.data = table === 'calendar' ? event : null; return this; },
      abortSignal() { return this; },
      then(resolve, reject) { return Promise.resolve({ data: this.data }).then(resolve, reject); },
    };
  },
  rpc(name, args) {
    if (name.startsWith('host_') && name.endsWith('_available')) return { abortSignal: async () => ({ data: false }) };
    const action = args.p_action ?? name;
    const data = args.p_data ?? args;
    window.calls.push({ name, action, data });
    if (name === 'event_communication_counts') return { abortSignal: async () => ({ data: {
      eventId: window.wrongCounts ? 78 : 77, unread: { ...unread }, openRequests: ticket.status === 'open' ? 1 : 0,
    } }) };
    if (name === 'messaging_admin_inbox') return { data: { rows: [personal, { ...personal, id: 'outside', scope: 'event:78', title: 'Other event' }] } };
    if (action === 'admin_players') return { data: data.query === 'Sam' ? [
      { id: '26', name: 'Sam Hill', home_club: 'Island Padel' }, { id: '27', name: 'Sam West' },
    ] : [] };
    if (action === 'admin_send') return { data: [{ id: personal.id, status: window.waiting ? 'waiting' : 'sent' }] };
    if (action === 'read' && data.conversationId === personal.id) return { data: { conversation: personal, messages: [
      { id: 'response', seq: 2, body: 'See you on court' },
    ] } };
    if (action === 'mark_read' && data.conversationId) {
      const channel = { '77-event_announcements': 'announcements', '77-event_discussion': 'discussions', 'direct-77': 'players' }[data.conversationId];
      unread[channel] = 0;
    }
    if (name === 'admin_live_inbox') return { abortSignal: async () => ({ data: { items: [], counts: {} } }) };
    if (name === 'decide_sapa_event' && window.hostAgreement) {
      window.agreementAccepted = true;
      return { data: { event_id: args.p_event_id, action: args.p_action, status: 'accepted' } };
    }
    if (name === 'help_api') {
      if (action === 'list') return { data: { rows: [ticket,
        { ...ticket, id: '00000000-0000-4000-8000-000000000078', eventId: 78, reference: 'HELP-78' },
        { ...ticket, id: 'personal', canManage: false, reference: 'HELP-79' },
      ] } };
      if (data.id !== ticket.id) throw new Error('Unexpected ticket');
      if (action === 'read') return { data: { request: ticket, messages } };
      if (action === 'reply') messages.push({ id: 'second', role: 'organiser', mine: true, body: data.body, createdAt: ticket.updatedAt });
      if (action === 'status') ticket.status = data.status;
      if (action === 'escalate') { ticket.team = '4m'; ticket.recipient = '4M support'; }
      return { data: {} };
    }
    if (name === 'tm_snapshot') return { data: window.tournamentFixture || snapshot };
    if (name === 'tm_host_schedule') return { data: { ...snapshot, hostDrawPreparation: true,
      organisationId: 'north', hostSchedule: true, capabilities: ['draws', 'schedule'] } };
    if (action === 'status') return { data: window.staffOnly
      ? { enabled: true, eventStaffOnly: true, interactive: false, groupsEnabled: false, rulesAccepted: true, needsBirthDate: false }
      : { enabled: true, rulesAccepted: true, supportAllowed: true, groupsEnabled: true } };
    if (name === 'messaging_event_directory') return { data: [{ id: 77, title: event.event_name }] };
    if (name === 'messaging_event_analytics') return { data: {
      privateMessaging: window.privateMessaging,
      event: { id: window.wrongEvent ? 78 : 77, title: event.event_name, postingOpen: true },
      summary: { audience: 6, discussionMessages: 1 }, announcements: [],
    } };
    if (action === 'open_event') return { data: ['event_announcements', 'event_discussion'].map(kind => ({
      kind, id: data.eventId + '-' + kind, manager: !window.denied, canSend: true,
    })) };
    if (action === 'read') return { data: { messages: [{ id: 'question', seq: 1, body: 'Which court?' }] } };
    if (action === 'audience') return { data: { allCount: 6, selectedCount: 4,
      divisions: [{ id: 'open', name: 'Open doubles', count: 4 }] } };
    if (['send', 'mark_read'].includes(action)) return { data: {} };
    throw new Error('Unexpected call ' + action);
  },
};
`;

const fixture = `
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import AdminPreview from './src/pages/AdminPreview.jsx';
import { session } from './src/supabaseClient.js';
const root = createRoot(document.getElementById('root'));
const hostOrganisations = [
  { id: 'west', name: 'West', member_role: 'admin', status: 'approved' },
  { id: 'north', name: 'North', member_role: 'owner', status: 'approved' },
];
const permissions = {
  admin: { role: 'super_admin' },
  platformHost: { role: 'super_admin', orgs: hostOrganisations },
  multiHost: { role: 'org_owner', orgs: hostOrganisations },
  assigned: { role: 'custom', module_permissions: { 'event-mgmt': { allowedEvents: [77] } }, tournamentAssignments: [{ id: 77 }] },
  manager: { role: 'custom', allowed_tabs: ['event-mgmt'], tournamentAssignments: [{ id: 77 }] },
  organiser: { role: 'org_owner', orgs: [{ id: 'north', name: 'North', member_role: 'owner', status: 'approved' }] },
  clubManager: { role: 'club_admin', clubs: [
    { id: 'east', name: 'East Club', member_role: 'admin' },
    { id: 'west', name: 'West Club', member_role: 'admin' },
  ] },
  scorer: { role: 'custom', allowed_tabs: [], tournamentAssignments: [{ id: 77 }] },
};
function Workspace({ role }) {
  const { pathname, search } = useLocation();
  window.route = pathname + search;
  return <AdminPreview session={session} permissions={permissions[role]} />;
}
window.visit = (role, url) => root.render(<MemoryRouter key={role + url} initialEntries={[url]}>
  <Workspace role={role} />
</MemoryRouter>);
`;

async function openAdmin(t) {
  const { outputFiles } = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, jsx: 'automatic',
    bundle: true, write: false, platform: 'browser', outdir: 'out',
    loader: { '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty', '.woff2': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'event-messaging-fixture', setup(builder) {
      builder.onLoad({ filter: /\/supabaseClient\.[jt]s$/ }, () => ({ contents: database }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.setViewport({ width: 1512, height: 980 });
  await page.setContent('<!doctype html><style>body { margin: 0 }</style><div id="root"></div>');
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  const visit = (role, url) => page.evaluate((role, url) => window.visit(role, url), role, url);
  const waitForText = text => page.waitForFunction(text => document.body.innerText.includes(text), {}, text);
  const click = text => page.locator('button::-p-text(' + text + ')').click();
  const calls = action => page.evaluate(action => window.calls.filter(row => row.action === action).map(row => row.data), action);
  return { page, visit, waitForText, click, calls, errors };
}

test('a club dashboard link keeps Event Manager on the selected club and rejects stale links', async t => {
  const { page, visit, errors } = await openAdmin(t);
  await visit('clubManager', '/admin/clubs?club=west');
  await page.waitForSelector('.ap-scope-trigger b');
  assert.equal(await page.$eval('.ap-scope-trigger b', el => el.textContent), 'West Club');
  assert.equal(await page.$('a[href="/legacy-admin"]'), null);
  await page.click('[data-tour-page="events"]');
  await page.waitForFunction(() => window.route === '/admin/events');
  assert.equal(await page.$eval('.ap-scope-trigger b', el => el.textContent), 'West Club');

  await visit('clubManager', '/admin/clubs?club=expired');
  await page.waitForSelector('.ap-recovery');
  assert.equal(await page.$('main table'), null);
  assert.deepEqual(errors, []);
});

test('existing invitation links open the authorised host agreement and keep normal platform event navigation', async t => {
  const { page, visit, waitForText, click, calls, errors } = await openAdmin(t);
  await page.evaluate(() => { window.hostAgreement = true; });
  const invitation = '/admin/calendar?calendarEvent=77';
  const hostLink = invitation + '&org=north';
  const confirmation = '.cw-record-body details[open] .ap-sapa-confirm input';

  for (const role of ['platformHost', 'multiHost']) {
    await visit(role, invitation);
    await page.waitForSelector(confirmation);
    assert.equal(await page.evaluate(() => window.route), hostLink);
    assert.equal(await page.$eval('.ap-scope-trigger b', el => el.textContent), 'North');
  }

  await visit('admin', invitation);
  await waitForText('Sign in as an owner or admin of the host organisation');
  assert.equal(await page.$(confirmation), null);
  await visit('multiHost', invitation + '&org=unrelated');
  await page.waitForSelector('.ap-recovery');
  assert.equal(await page.$(confirmation), null);

  await visit('platformHost', '/admin/calendar');
  const agendaRow = await page.waitForSelector('.cw-agenda-row');
  await agendaRow.evaluate(row => row.click());
  await page.waitForFunction(() => window.route === '/admin/calendar?calendarEvent=77');
  await page.waitForSelector('.cw-record-body');
  assert.equal(await page.evaluate(() => window.route), invitation);
  assert.equal(await page.$eval('.ap-scope-trigger b', el => el.textContent), 'All 4M Padel');
  await page.click('.cw-record-body a[href="' + hostLink + '"]');
  await page.waitForSelector(confirmation);
  assert.equal((await calls('accept')).length, 0);
  await page.click(confirmation);
  await click('Accept agreement');
  await waitForText('Host agreement accepted.');
  const [decision] = await calls('accept');
  assert.equal(decision.p_event_id, 77);
  assert.equal(decision.p_review_key, 'review');
  assert.equal(decision.p_confirmed, true);
  assert.deepEqual(errors, []);
});

test('Messaging stays on the authorised event in tournament and organiser workspaces', async t => {
  const { page, visit, waitForText, click, calls, errors } = await openAdmin(t);
  const active = '.tm-tabs [aria-current="page"][href*="workspace=messaging"]';
  const tournament = '/admin/tournaments?event=77&division=open&workspace=';
  await visit('manager', tournament + 'schedule');
  await waitForText('Message players');
  assert.deepEqual(await calls('status'), []);
  await page.click('.tm-tabs [href*="workspace=messaging"]');
  await page.waitForSelector(active);
  await waitForText('6 eligible app accounts');
  await page.setViewport({ width: 320, height: 800 });
  await page.waitForFunction(selector => {
    const link = document.querySelector(selector);
    const tab = link.getBoundingClientRect();
    const nav = link.parentElement.getBoundingClientRect();
    return tab.left >= nav.left && tab.right <= nav.right;
  }, {}, active);
  assert.ok(await page.$eval('.ap-communications', node => node.scrollWidth <= node.clientWidth));
  await page.setViewport({ width: 1512, height: 980 });
  assert.equal(await page.evaluate(() => window.route), tournament + 'messaging');
  assert.equal(await page.$('.ap-comms-event-picker, [aria-label="Messaging workspace"], .ap-communications h1'), null);
  assert.equal(await page.$('details.ap-comms-panel'), null);
  assert.ok(await page.$('[aria-label="Event moderation"]'));
  await page.click('.ap-comms-fields input[type="radio"]:not(:checked)');
  await page.waitForSelector('.ap-comms-fields input[type="checkbox"]');
  await page.click('.ap-comms-fields input[type="checkbox"]');
  await waitForText('4 eligible app accounts');
  await page.type('#em-message', 'Play starts at 10.');
  await click('Review message');
  await waitForText('Review · Invitational Open');
  assert.deepEqual(await calls('send'), []);
  await click('Publish announcement');
  await waitForText('Announcement published.');
  const [sent] = await calls('send');
  assert.equal(sent.conversationId, '77-event_announcements');
  assert.deepEqual(sent.divisionIds, ['open']);
  await click('Discussions');
  await waitForText('Which court?');
  await click('Reply');
  await page.type('#em-message', 'Court 1');
  await click('Review message');
  await click('Send message');
  await waitForText('Message sent.');
  const [, reply] = await calls('send');
  assert.equal(reply.conversationId, '77-event_discussion');
  assert.equal(reply.replyId, 'question');
  await page.click('.tm-tabs [href*="workspace=schedule"]');
  await click('Message players');
  await page.waitForSelector(active);
  assert.equal(await page.evaluate(() => window.route), tournament + 'messaging');

  await visit('organiser', tournament + 'messaging');
  await page.waitForSelector('.tm-back[href*="tab=draws"]');
  await page.waitForSelector(active);
  await waitForText('6 eligible app accounts');
  assert.match(await page.evaluate(() => window.route), /^\/admin\/event\?event=77&action=host-draw&tab=draws&workspace=messaging&division=open$/);
  await visit('organiser', '/admin/event?event=77');
  await page.waitForSelector(eventSections);
  await page.locator(eventSections + ' [role="tab"]::-p-text(Messaging)').click();
  await waitForText('6 eligible app accounts');
  await page.locator(eventSections + ' [role="tab"]::-p-text(Overview)').click();
  await page.waitForSelector('#em-message', { hidden: true });
  await page.click('[aria-label="Event options"]');
  await click('Event messages');
  await waitForText('6 eligible app accounts');
  assert.equal(await page.evaluate(() => window.route), '/admin/event?event=77');
  assert.equal(await page.$eval(eventSections + ' > ' + selectedTab, el => el.firstChild.textContent), 'Messaging');
  assert.equal(await page.$eval(eventMessagingSections + ' > ' + selectedTab, el => el.firstChild.textContent), 'Event messages');
  assert.deepEqual(await calls('messaging_event_directory'), []);
  assert.ok((await calls('messaging_event_analytics')).every(row => row.p_event === 77));
  await page.evaluate(() => window.switchAccount());
  await waitForText('Your account changed.');
  assert.equal(await page.$('#em-message'), null);

  const checks = (await calls('status')).length;
  await visit('scorer', tournament + 'messaging');
  await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=overview"]');
  assert.equal(await page.$('.tm-tabs [href*="workspace=messaging"], .ap-communications'), null);
  assert.equal((await calls('status')).length, checks);

  await page.evaluate(() => { window.denied = true; });
  await visit('manager', tournament + 'messaging');
  await waitForText('Event messaging access denied.');
  assert.equal(await page.$('#em-message'), null);
  await page.evaluate(() => { window.denied = false; });
  await click('Retry messaging');
  await waitForText('6 eligible app accounts');
  const opens = (await calls('open_event')).length;
  await page.evaluate(() => { window.wrongEvent = true; });
  await click('Refresh messages');
  await waitForText('This event is unavailable for messaging.');
  assert.equal((await calls('open_event')).length, opens);
  assert.equal(await page.$('#em-message'), null);
  await page.evaluate(() => { window.wrongEvent = false; });

  await visit('manager', '/admin/messaging?event=77');
  await page.waitForSelector('.ap-comms-event-picker');
  await page.waitForSelector('[aria-label="Messaging workspace"]');
  await page.waitForFunction(() => window.calls.some(row => row.name === 'messaging_event_directory'));
  assert.deepEqual(errors, []);
});

test('event messaging includes Help requests and only manages tickets for the current event', async t => {
  const { page, visit, waitForText, click, calls, errors } = await openAdmin(t);
  const tournament = '/admin/tournaments?event=77&division=open&workspace=';
  const ticket = '00000000-0000-4000-8000-000000000077';
  const help = '.tm-tabs [href*="workspace=help"]';
  const queue = '.ap-comms-table .ap-comms-row-button';
  await visit('assigned', tournament + 'schedule');
  await page.waitForSelector(help);
  assert.equal(await page.$eval(help, el => el.previousElementSibling.firstChild.textContent), 'Messaging');
  await page.waitForSelector(help + ' [title="1 open help request"]');
  await page.waitForSelector('.tm-tabs [title="3 unread messages"]');
  assert.deepEqual(await calls('open_event'), []);
  assert.deepEqual(await calls('list'), []);
  await page.click(help);
  await page.waitForSelector(queue);
  assert.equal(await page.evaluate(() => window.route), tournament + 'help');
  assert.deepEqual(await page.$$eval(queue, els => els.map(el => el.textContent)), ['HELP-77']);
  assert.equal(await page.$('.ap-communications h1, .ap-communications > .ap-comms-field'), null);
  assert.ok(!await page.$eval('.ap-communications', el => el.textContent.includes('All events')));
  await page.type('.ap-comms-filter input[type="search"]', 'Sam');
  await page.waitForFunction(() => window.calls.some(row => row.action === 'list' && row.data.query === 'Sam'));
  await page.waitForSelector(queue);
  await page.click(queue);
  await waitForText('When does check-in open?');
  await page.type('#help-reply', 'At 8 am.');
  await click('Send reply');
  await waitForText('At 8 am.');
  assert.equal((await calls('reply'))[0].body, 'At 8 am.');
  await click('Mark resolved');
  await waitForText('This request is resolved.');
  await page.waitForSelector(help + ' [title="0 open help requests"]');
  assert.equal(await page.$('#help-reply'), null);
  await click('Reopen request');
  await page.waitForSelector(help + ' [title="1 open help request"]');
  await page.waitForSelector('#help-reply');
  await click('Send to 4M support');
  await waitForText('4M support');
  assert.equal((await calls('escalate'))[0].id, ticket);
  await click('All requests');
  await page.waitForSelector(queue);
  assert.equal(await page.evaluate(() => window.route), tournament + 'help');

  await visit('organiser', tournament + 'help&ticket=' + ticket);
  await page.waitForSelector('.tm-back[href*="tab=draws"]');
  await page.waitForSelector('#help-reply');
  assert.equal(await page.$eval('.tm-tabs [aria-current="page"]', el => el.firstChild.textContent), 'Help requests');
  await click('All requests');
  await page.waitForSelector(queue);
  await page.waitForFunction(() => !window.route.includes('ticket='));
  assert.equal(await page.evaluate(() => window.route), '/admin/event?event=77&action=host-draw&tab=draws&workspace=help&division=open');
  await page.setViewport({ width: 320, height: 800 });
  await page.waitForFunction(selector => {
    const el = document.querySelector(selector);
    const tab = el.getBoundingClientRect();
    const row = el.parentElement.getBoundingClientRect();
    return tab.left >= row.left && tab.right <= row.right;
  }, {}, help);
  assert.ok(await page.$eval('.ap-communications', el => el.scrollWidth <= el.clientWidth));
  await page.setViewport({ width: 1512, height: 980 });
  await visit('organiser', '/admin/event?event=77');
  await page.waitForSelector(eventSections);
  await page.locator(eventSections + ' [role="tab"]::-p-text(Messaging)').click();
  await page.locator(eventMessagingSections + ' [role="tab"]::-p-text(Help requests)').click();
  await page.waitForSelector(queue);
  assert.equal(await page.$eval(eventSections + ' > ' + selectedTab, el => el.firstChild.textContent), 'Messaging');
  assert.equal(await page.$eval(eventMessagingSections + ' > ' + selectedTab, el => el.firstChild.textContent), 'Help requests');
  await page.locator(eventSections + ' [role="tab"]::-p-text(Overview)').click();
  await page.waitForSelector(queue, { hidden: true });
  await page.click('[aria-label="Event options"]');
  await page.locator('[role="dialog"] button::-p-text(Help requests)').click();
  await page.waitForSelector(queue);
  assert.equal(await page.evaluate(() => window.route), '/admin/event?event=77');
  assert.equal(await page.$eval(eventSections + ' > ' + selectedTab, el => el.firstChild.textContent), 'Messaging');
  assert.equal(await page.$eval(eventMessagingSections + ' > ' + selectedTab, el => el.firstChild.textContent), 'Help requests');

  await visit('organiser', '/admin/event?event=77&tab=help&ticket=00000000-0000-4000-8000-000000000078');
  await waitForText('This help request is unavailable for this event.');
  assert.equal(await page.$('#help-reply'), null);
  await visit('admin', tournament + 'help');
  await page.waitForSelector(queue);
  assert.deepEqual(await page.$$eval(queue, els => els.map(el => el.textContent)), ['HELP-77']);
  assert.deepEqual(await calls('inbox'), []);
  assert.ok((await calls('list')).every(data => data.staff && data.eventId === '77'));
  const helpReads = await page.evaluate(() => window.calls
    .filter(row => row.name === 'help_api' && row.action === 'read')
    .map(row => row.data.id));
  assert.ok(helpReads.length > 0 && helpReads.every(id => id === ticket));
  const checks = (await calls('list')).length;
  for (const role of ['manager', 'scorer']) {
    await visit(role, tournament + 'help');
    await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=overview"]');
    assert.equal(await page.$(help + ', .ap-communications'), null);
  }
  assert.equal((await calls('list')).length, checks);
  assert.deepEqual(errors, []);
});

test('organisers can search for one event player, send privately and read replies from the same event', async t => {
  const { page, visit, waitForText, click, calls, errors } = await openAdmin(t);
  await page.evaluate(() => { window.staffOnly = true; window.privateMessaging = true; });
  const badgeSelector = label => '[role="tab"] [title="' + label + '"]';
  const badge = label => page.waitForSelector(eventMessagingSections + ' ' + badgeSelector(label));
  const parentMessaging = eventSections + ' > [data-tour-tab="Messaging"]';
  const parentBadges = parentMessaging + ' > .ap-tab-count';
  const expectParentBadge = async (label, count) => {
    await page.waitForSelector(parentBadges + '[title="' + label + '"]');
    assert.deepEqual(await page.$$eval(parentBadges, nodes => nodes.map(node => [
      node.querySelector('[aria-hidden="true"]').textContent, node.querySelector('.ap-visually-hidden').textContent,
    ])), [[count, label]]);
  };
  await visit('organiser', '/admin/event?event=77');
  await expectParentBadge('3 unread messages and 1 open help request', '4');
  assert.deepEqual(await calls('mark_read'), []);
  await page.locator(eventSections + ' [role="tab"]::-p-text(Messaging)').click();
  await badge('2 unread messages');
  await waitForText('6 eligible app accounts');
  await waitForText('Player messages');
  assert.equal(await page.$('[aria-label="Messaging workspace"]'), null);
  await page.locator('label::-p-text(Individual player)').click();
  await waitForText('straight to the selected player’s inbox');
  assert.equal(await page.$eval('#em-message', el => el.maxLength), 4000);
  const search = '[aria-label="Compose event message"] input[type="search"]';
  await page.type(search, 'No match');
  await waitForText('No eligible players found for this event.');
  await page.type('#em-message', 'Your court is ready');
  assert.ok(await page.$eval('[aria-label="Compose event message"] .ap-primary', button => button.disabled));
  await page.locator(search).fill('Sam');
  await waitForText('Sam West');
  await page.setViewport({ width: 320, height: 800 });
  assert.ok(await page.$eval('[aria-label="Event channel"]', el => el.scrollWidth <= el.clientWidth));
  assert.ok(await page.$eval('[aria-label="Compose event message"]', el => el.scrollWidth <= el.clientWidth));
  await expectParentBadge('2 unread messages and 1 open help request', '3');
  assert.ok(await page.$eval(parentBadges, el => {
    const badge = el.getBoundingClientRect();
    const tab = el.parentElement.getBoundingClientRect();
    return badge.left >= tab.left && badge.right <= tab.right && badge.right <= innerWidth;
  }));
  await page.setViewport({ width: 1512, height: 980 });
  assert.ok((await calls('admin_players')).every(row => row.scope === 'event:77'));
  await click('Sam West');
  await click('Review message');
  await waitForText('Private message to Sam West');
  await click('Change player');
  await page.type(search, 'Sam');
  await click('Sam Hill');
  assert.deepEqual(await calls('admin_send'), []);
  await click('Review message');
  await waitForText('Private message to Sam Hill');
  await click('Send private message');
  await waitForText('Private message sent to Sam Hill.');
  const [sent] = await calls('admin_send');
  assert.deepEqual(sent.playerIds, [26]);
  assert.equal(sent.scope, 'event:77');
  assert.equal(sent.mode, 'private');
  assert.equal(sent.body, 'Your court is ready');
  assert.ok(sent.clientId);
  assert.deepEqual(await calls('send'), []);
  await page.evaluate(() => { window.waiting = true; });
  await page.type(search, 'Sam');
  await click('Sam Hill');
  await page.type('#em-message', 'Private follow-up');
  await click('Review message');
  await click('Send private message');
  await waitForText('Delivery could not be confirmed.');
  assert.equal(await page.$eval('#em-message', el => el.value), 'Private follow-up');
  await page.locator('label::-p-text(All registered players)').click();
  assert.equal(await page.$eval('#em-message', el => el.value), '');
  assert.equal(await page.$(search), null);
  await click('Discussions');
  await badge('1 unread message');
  await click('Player messages');
  await waitForText('Sam Hill');
  assert.ok(!await page.$eval('[aria-label="Player conversations"]', el => el.innerText.includes('Other event')));
  assert.ok((await calls('messaging_admin_inbox')).every(row => row.scope === 'event:77'));
  await click('Sam Hill');
  await waitForText('See you on court');
  await badge('0 unread messages');
  await expectParentBadge('1 open help request', '1');
  assert.deepEqual(await calls('admin_scopes'), []);
  assert.deepEqual(await calls('send'), []);
  assert.ok((await calls('event_communication_counts')).every(row => row.p_event === 77));
  await page.locator(eventMessagingSections + ' [role="tab"]::-p-text(Help requests)').click();
  await page.locator('.ap-comms-table .ap-comms-row-button').click();
  await click('Mark resolved');
  await waitForText('This request is resolved.');
  await badge('0 open help requests');
  await badge('0 unread messages');
  assert.equal(await page.$(parentBadges), null);
  await page.evaluate(() => { window.wrongCounts = true; window.dispatchEvent(new Event('focus')); });
  await page.waitForSelector(eventMessagingSections + ' ' + badgeSelector('0 unread messages'), { hidden: true });
  await page.evaluate(() => { window.privateMessaging = false; });
  await visit('admin', '/admin/tournaments?event=77&workspace=messaging');
  await waitForText('Private messaging is unavailable for this event.');
  assert.ok(await page.$eval('[aria-label="Compose event message"]', el =>
    [...el.querySelectorAll('label')].find(label => label.textContent === 'Individual player').querySelector('input').disabled));
  assert.doesNotMatch(await page.$eval('[aria-label="Event channel"]', el => el.textContent), /Player messages/);
  assert.deepEqual(errors, []);
});

test('phone tournament navigation fits all workspaces with unread badges, long teams and a match tiebreak', async t => {
  const { page, visit, waitForText, errors } = await openAdmin(t);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setViewport({ width: 320, height: 740 });
  await page.evaluate(() => {
    const entries = Array.from({ length: 4 }, (_, i) => ({
      id: 'team' + i, draw_id: 'draw', seed_number: i + 1,
      team_name: 'Alexander van der Merwe / Charlotte Richardson ' + (i + 1),
    }));
    const matches = [0, 1, 2].map(i => ({
      id: 'm' + i, draw_id: 'draw', status: 'pending', stage: 'knockout',
      round_number: i === 2 ? 2 : 1, round_label: i === 2 ? 'Final' : 'Semi-finals',
      bracket_position: i === 2 ? 1 : i + 1, court_name: 'Court ' + (i + 1),
      scheduled_start: '2034-10-03T08:00:00Z', scheduled_end: '2034-10-03T09:00:00Z',
      ...(i < 2 && { entry_one_id: entries[2 * i].id, entry_two_id: entries[2 * i + 1].id,
        winner_to_match_id: 'm2', winner_to_slot: i + 1 }),
    }));
    matches[0].status = 'in_progress';
    Object.assign(matches[1], { status: 'completed', result_type: 'played', result_summary: [1, 2], winner_entry_id: 'team3' });
    window.tournamentFixture = {
      event: { id: 77, event_name: 'Johannesburg Invitational Padel Championship', venue: 'Island Padel Arena',
        is_visible: true, is_manual: true, start_date: '2034-10-03', end_date: '2034-10-03' },
      capabilities: ['settings', 'players', 'seeds', 'draws', 'schedule', 'results', 'finance', 'access'],
      divisions: [{ id: 'open', name: 'Open doubles championship' }], confirmations: [], registrations: [], audit: [], players: [],
      access: [{ user_id: 'staff', email: 'longtournamentorganiser@example.test', capabilities: ['settings'] }],
      draws: [{ id: 'draw', division_id: 'open', draw_kind: 'main', format: 'knockout', status: 'published', scoring_rules: { sets_to_win: 2 } }],
      entries, matches, standings: [], sets: [[6, 2], [4, 6], [8, 10]].map(([entry_one_games, entry_two_games], i) =>
        ({ match_id: 'm1', set_number: i + 1, entry_one_games, entry_two_games })),
      playDays: [{ play_date: '2034-10-03', start_time: '08:00', end_time: '22:00', courts_count: 6, is_active: true }],
      sourceFingerprint: 'test', schedule: { revision: 1, status: 'published', source_fingerprint: 'test',
        assignments: Object.fromEntries(matches.map(m => [m.id, m])) },
    };
  });
  await visit('admin', '/admin/tournaments?event=77&division=open&workspace=overview');
  await page.waitForSelector('.tm-tabs [title="3 unread messages"]');
  await page.waitForSelector('.tm-tabs [title="1 open help request"]');
  const tabs = await page.$$eval('.tm-tabs a', links => links.map(link => new URL(link.getAttribute('href'), 'https://fixture.test').searchParams.get('workspace')));
  assert.equal(tabs.length, 12);
  const fits = el => el.scrollWidth <= el.clientWidth + 1;
  for (const width of [320, 390, 768]) {
    await page.setViewport({ width, height: 740 });
    await page.waitForFunction(() => {
      const nav = document.querySelector('.tm-tabs');
      return nav.offsetHeight <= 250 && [...nav.children].every(link => {
        const box = link.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && box.height >= 44;
      });
    });
    assert.ok(await page.$eval('.tm-phases', fits));
  }
  await page.setViewport({ width: 320, height: 740 });
  for (const tab of tabs) {
    const link = '.tm-tabs [href*="workspace=' + tab + '"]';
    await page.click(link);
    await page.waitForSelector(link + '[aria-current=page]');
    assert.ok(await page.$eval('.tm-body', fits), tab);
    if (tab === 'draws') {
      await page.waitForSelector('.tm-bracket-mobile');
      assert.match(await page.$eval('.tm-bracket-mobile', e => e.innerText), /Charlotte Richardson 4/);
      assert.deepEqual(await page.$$eval('.tm-bracket-mobile .tm-bracket-label span', labels => labels.map(el => el.innerText)), ['Live', 'Complete']);
      await page.click('button[aria-label="Next round"]');
      await waitForText('Winner of M1');
      assert.ok(await page.$eval('.tm-bracket-mobile', fits));
      await page.select('select[aria-label="Draw round"]', '0');
      await waitForText('Charlotte Richardson 4');
    }
    if (tab === 'results') {
      assert.ok(await page.$eval('.tm-court-list > div', fits));
      await page.click('.tm-court-list button:first-child');
      await page.locator('.tm-court-detail button::-p-text(Enter result)').click();
      await page.waitForSelector('.ap-native-match-score');
      assert.ok(await page.$eval('dialog[open]', fits));
      assert.ok(await page.$eval('dialog[open] header button', el => el.offsetHeight <= 48));
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog[open]', { hidden: true });
      await page.locator('.tm-result-switch button:nth-child(2)').click();
      await page.waitForSelector('.tm-set-total');
      assert.ok(await page.$$eval('.tm-set-score', scores => scores.some(score =>
        score.textContent.endsWith('10') && getComputedStyle(score).whiteSpace === 'nowrap' && score.scrollWidth <= score.clientWidth)));
      await page.click('.tm-result-switch button:last-child');
      await waitForText('Search matches');
    }
  }
  assert.deepEqual(errors, []);
});

test('each module offers its own tour once, with replay after Skip or Escape even without storage', async t => {
  const { page, visit, errors } = await openAdmin(t);
  const title = name => page.waitForFunction(name => document.querySelector('.ap-tour[open] h2')?.innerText === name, {}, name);
  const go = async module => {
    await page.click('[data-tour-page="' + module + '"]');
    await page.waitForFunction(module => window.route === '/admin/' + module, {}, module);
  };
  await visit('admin', '/admin/events');
  await title('Event manager');
  await page.click('.ap-tour-skip');
  await page.click('[data-tour="players"]');
  await title('Players');
  assert.equal(await page.evaluate(() => window.route), '/admin/players?view=directory');
  await page.click('.ap-tour-next');
  await title('Dashboard');
  assert.equal(await page.$eval('.ap-tour-caption', el => el.innerText.toLowerCase()), 'player views');
  await page.keyboard.press('Escape');
  for (const module of ['events', 'players']) {
    await go(module);
    await page.waitForSelector('main [data-tour-tab="Dashboard"]', { visible: true });
    assert.equal(await page.$('.ap-tour[open]'), null);
    await page.click('.ap-tour-launch');
    await title('Welcome to Admin');
    await page.click('.ap-tour .ap-secondary');
    await title('Dashboard');
    assert.equal(await page.$eval('.ap-tour-caption', el => el.innerText.toLowerCase()),
      module === 'events' ? 'event manager views' : 'player views');
    await page.click('.ap-tour-skip');
  }
  assert.deepEqual(errors, []);
});

test('tours follow authorised tournament tabs and continue into another module only by request', async t => {
  const { page, visit, waitForText, errors, calls } = await openAdmin(t);
  const start = '/admin/tournaments?event=77&division=open&workspace=schedule';
  await visit('manager', start);
  await waitForText('Message players');
  await page.setViewport({ width: 375, height: 740 });
  await page.click('.ap-tour-launch');
  const labels = () => page.$$eval('.ap-tour-jump option', nodes => nodes.map(node => node.textContent));
  const jump = async text => {
    const index = (await labels()).indexOf(text);
    assert.ok(index > 0, text);
    await page.select('.ap-tour-jump', String(index - 1));
  };
  const section = await page.$$('.ap-tour-sections button');
  const tabs = await page.evaluateHandle(() => [...document.querySelectorAll('.ap-tour-sections button')]
    .find(item => item.textContent === 'Tournament tabs'));
  assert.ok(section.length > 1);
  await tabs.asElement().click();
  const names = await labels();
  assert.ok(names.includes('Schedule') && names.includes('Messaging') && !names.includes('Notifications'));
  assert.ok(!names.includes('Help requests') && !names.includes('Check a booking'));
  await jump('Messaging');
  assert.equal(await page.evaluate(() => window.route), start);
  await page.click('.ap-tour-explore');
  await page.waitForFunction(() => window.route.endsWith('workspace=messaging'));
  await page.waitForFunction(() => document.querySelector('.ap-tour-jump')?.innerText.includes('Write the message'));
  assert.ok(!(await labels()).includes('Schedule'));
  await jump('Write the message');
  await page.click('.ap-tour-next');
  assert.deepEqual(await calls('send'), []);
  assert.equal(await page.$eval('#em-message', el => el.value), '');
  await page.select('.ap-tour-jump', '-1');
  await jump('Event manager');
  await page.click('.ap-tour-explore');
  await page.waitForFunction(() => window.route === '/admin/events' && document.querySelector('.ap-tour h2')?.innerText === 'Open events');
  assert.ok((await labels()).includes('Show Bronze events'));
  assert.ok(!(await labels()).includes('Financial view'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.ap-tour', { hidden: true });
  assert.deepEqual(errors, []);
});

test('both event editors tour the chosen step and leave the draft open on Escape', async t => {
  const { page, visit, errors } = await openAdmin(t);
  for (const [kind, tab, expected] of [
    ['quick', 'Event setup', ['Division name', 'Playing format', 'Entry option', 'Payment method']],
    ['full', 'Registration', ['Registration window', 'Entries and payment', 'Partners and capacity']],
  ]) {
    await visit('admin', '/admin/events?builder=' + kind);
    await page.waitForSelector('.ap-create');
    await page.click('.ap-create');
    const choice = '.ap-create-choices button:' + (kind === 'quick' ? 'last' : 'first') + '-child';
    await page.waitForSelector(choice, { visible: true });
    await page.click(choice);
    const launch = '.ap-live-event-editor .ap-tour-record';
    await page.waitForSelector(launch, { visible: true });
    await page.locator(launch).click();
    await page.waitForSelector('.ap-tour[open]');
    const selected = await page.$$eval('.ap-tour-jump option', (items, title) =>
      items.find(item => item.textContent === title)?.value, tab);
    assert.ok(selected);
    await page.select('.ap-tour-jump', selected);
    await page.click('.ap-tour-explore');
    await page.waitForFunction(labels => {
      const options = document.querySelector('.ap-tour-jump')?.innerText;
      return labels.every(label => options?.includes(label));
    }, {}, expected);
    await page.click('.ap-tour-next');
    assert.equal(await page.$eval('.ap-tour h2', el => el.textContent), expected[0]);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ap-tour', { hidden: true });
    assert.equal(await page.$eval(launch, el => document.activeElement === el), true);
    assert.equal(await page.$eval('.ap-live-event-editor [aria-current="step"]', el => el.dataset.tourTab), tab);
    if (kind === 'full') {
      await page.click('.ap-live-event-editor [data-tour-tab="Federation"]');
      await page.locator(launch).click();
      const licence = await page.$$eval('.ap-tour-jump option', items =>
        items.find(item => item.textContent === 'Licence defaults')?.value);
      assert.ok(licence);
      await page.select('.ap-tour-jump', licence);
      assert.equal(await page.$eval('.ap-tour-caption', el => el.textContent), 'Competition setup');
      await page.keyboard.press('Escape');
    }
  }
  assert.deepEqual(errors, []);
});
