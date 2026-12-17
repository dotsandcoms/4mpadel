import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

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
window.calls = [];
export const supabase = {
  auth: {
    getUser: async () => ({ data: session }),
    getSession: async () => ({ data: { session: null } }),
    onAuthStateChange(callback) {
      window.switchAccount = () => callback('SIGNED_IN', { user: { id: 'other' } });
      return { data: { subscription: { unsubscribe() { delete window.switchAccount; } } } };
    },
  },
  from(table) {
    return {
      select() { return this; }, order() { return this; }, eq() { return this; }, in() { return this; },
      range(start) { this.data = table === 'calendar' && !start ? [event] : []; return this; },
      ilike() { return this; }, maybeSingle() { return this; },
      abortSignal() { return Promise.resolve({ data: this.data }); },
    };
  },
  rpc(name, args) {
    if (name.startsWith('host_') && name.endsWith('_available')) return { abortSignal: async () => ({ data: false }) };
    const action = args.p_action ?? name;
    const data = args.p_data ?? args;
    window.calls.push({ name, action, data });
    if (name === 'tm_snapshot') return { data: snapshot };
    if (name === 'tm_host_schedule') return { data: { ...snapshot, hostDrawPreparation: true,
      organisationId: 'north', hostSchedule: true, capabilities: ['draws', 'schedule'] } };
    if (action === 'status') return { data: { enabled: true, rulesAccepted: true, supportAllowed: true, groupsEnabled: true } };
    if (name === 'messaging_event_directory') return { data: [{ id: 77, title: event.event_name }] };
    if (name === 'messaging_event_analytics') return { data: {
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
const permissions = {
  manager: { role: 'custom', allowed_tabs: ['event-mgmt'], tournamentAssignments: [{ id: 77 }] },
  organiser: { role: 'org_owner', orgs: [{ id: 'north', name: 'North', member_role: 'owner', status: 'approved' }] },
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

test('Messaging stays on the authorised event in tournament and organiser workspaces', async t => {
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
  await page.waitForSelector('[aria-label="Event record sections"]');
  await page.locator('[role="tab"]::-p-text(Messaging)').click();
  await waitForText('6 eligible app accounts');
  await page.locator('[role="tab"]::-p-text(Overview)').click();
  await page.waitForSelector('#em-message', { hidden: true });
  await page.click('[aria-label="Event options"]');
  await click('Event messages');
  await waitForText('6 eligible app accounts');
  assert.equal(await page.evaluate(() => window.route), '/admin/event?event=77');
  assert.equal(await page.$eval('[role="tab"][aria-selected="true"]', el => el.textContent), 'Messaging');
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
