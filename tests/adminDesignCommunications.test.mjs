import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const firstTicket = '20000000-0000-0000-0000-000000000001';
const secondTicket = '20000000-0000-0000-0000-000000000002';
const personalTicket = '20000000-0000-0000-0000-000000000003';
let directory, bundle, browser;

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
  import CurrentHelp from './src/pages/admin-preview/HelpRequestsWorkspace.jsx';
  import CurrentMessaging from './src/pages/admin-preview/MessagingWorkspace.jsx';
  import CurrentSecurity from './src/pages/admin-preview/AccountSecurityWorkspace.jsx';
  import { session } from './src/supabaseClient.js';

  window.crypto.randomUUID ??= () => 'fictional-request-key';

  function Workspace() {
    const location = useLocation();
    const navigate = useNavigate();
    const path = location.pathname.split('/').at(-1);
    return <>
      <button onClick={() => navigate('/admin-preview/help?ticket=${secondTicket}&source=fixture#queue', { state: { from: 'second' } })}>Open second link</button>
      <button onClick={() => navigate('/admin-preview/help?ticket=${personalTicket}')}>Open personal link</button>
      <button onClick={() => navigate('/admin-preview/messaging')}>Open messages</button>
      <button onClick={() => navigate('/admin-preview/messaging?event=101')}>Open authorised event</button>
      <button onClick={() => navigate('/admin-preview/messaging?event=202')}>Open other event</button>
      <button onClick={() => navigate('/admin-preview/help?event=101')}>Open event Help</button>
      <button onClick={() => navigate('/admin-preview/security')}>Open security</button>
      <button onClick={() => navigate('/admin-preview/security?view=other')}>Open delegated view</button>
      <output aria-label="Router location">{location.search}{location.hash} {location.state?.from}</output>
      {path === 'help' && <CurrentHelp session={session} />}
      {path === 'messaging' && <CurrentMessaging session={session} canPreviewOrganiserAccess={window.previewPlatform === true}
        canOpenPushBroadcasts={window.previewPlatform === true} canOpenEmailBroadcast={window.previewPlatform === true} />}
      {path === 'security' && <CurrentSecurity session={session} permissions={{ role: 'super_admin' }} targetEmail={location.search ? 'other@example.test' : session.user.email} />}
    </>;
  }

  createRoot(document.getElementById('root')).render(
    <MemoryRouter initialEntries={['/admin-preview/help?ticket=${firstTicket}&source=fixture#queue']}><Workspace /></MemoryRouter>,
  );
`;

const mockClient = `
  export const session = { user: { id: 'fictional-operator', email: 'operator@example.test' }, access_token: 'fake' };
  const factors = [{ id: 'fictional-factor', factor_type: 'totp', status: 'verified', friendly_name: 'Primary phone' }];
  const result = data => ({ data, error: null });
  const listeners = new Set();
  const statuses = new Map(), teams = new Map();
  let verified = false;
  window.helpCalls = [];
  window.messagingCalls = [];
  window.authenticatorChecks = 0;
  window.previewCalls = [];

  export const supabase = {
    realtime: { setAuth: async () => {} },
    channel() {
      const channel = { on: () => channel, subscribe: () => channel };
      return channel;
    },
    removeChannel: async () => {},
    auth: {
      getSession: async () => result({ session }),
      getUser: async () => result({ user: window.previewActorChanged ? { ...session.user, id: 'different-actor' } : session.user }),
      onAuthStateChange(listener) {
        listeners.add(listener);
        queueMicrotask(() => { if (listeners.has(listener)) listener('INITIAL_SESSION', session); });
        return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
      },
      mfa: {
        getAuthenticatorAssuranceLevel: async () => { window.authenticatorChecks++; return result({ currentLevel: verified ? 'aal2' : 'aal1' }); },
        listFactors: async () => { window.authenticatorChecks++; return result({ totp: factors, all: factors }); },
        challengeAndVerify: async () => { verified = true; return result({}); },
      },
    },
    rpc(name, params) {
      if (name === 'messaging_event_directory_preview') return {
        async abortSignal() {
          window.previewCalls.push({ name, params });
          if (window.previewDelay) await new Promise(resolve => setTimeout(resolve, window.previewDelay));
          if (window.previewRevoked) return { error: { code: '42501', message: 'Messaging access denied.' } };
          const known = params.p_email === 'assigned@example.test';
          const matches = !params.p_query || 'assigned tournament tennis hub'.includes(params.p_query.toLowerCase());
          return result(known && matches ? [{ id: 301, title: 'Assigned tournament', organisation: 'Tennis Hub', venue: 'Centre court',
            postingOpen: true, accessMode: 'event_team', date: '2026-12-15' }] : []);
        }
      };
      return this.standardRpc(name, params);
    },
    async standardRpc(name, { p_action: action, p_data: data, p_event: eventId, p_query: query }) {
      if (name === 'help_api') {
        window.helpCalls.push({ action, data });
        if (action === 'inbox') return result({ unread: 2, topics: [] });
        if (action === 'list') return result({ rows: [], next: null });
        if (action === 'status') statuses.set(data.id, data.status);
        if (action === 'escalate') teams.set(data.id, '4m');
        if (action === 'read') {
          const number = data.id === '${firstTicket}' ? 1 : data.id === '${secondTicket}' ? 2 : 3;
          const organisation = number === 1 ? 'North Court' : 'South Court';
          const canManage = !window.helpActorOrganisation || organisation === window.helpActorOrganisation || data.id === window.helpAssignedTicket;
          if (!canManage && number !== 3) return { error: { code: '42501', message: 'This help request is unavailable.' } };
          return result({ request: {
            id: data.id, reference: '4M-TEST-' + number, requester: { name: 'Fictional player' },
            canManage,
            topic: 'entry', eventId: number === 1 ? 101 : 202, eventName: organisation + ' event', status: statuses.get(data.id) || 'open',
            team: teams.get(data.id) || 'organiser', recipient: 'Fictional support', createdAt: '2026-11-16T07:10:00Z',
          }, messages: [{ id: 'fictional-message', role: 'player', body: 'Fictional question', createdAt: '2026-11-16T07:10:00Z' }] });
        }
        return result({});
      }
      window.messagingCalls.push({ name, action, data, eventId });
      const event = { id: 101, title: 'North Court event', organisation: 'North Court', postingOpen: !window.eventClosed };
      if (name === 'messaging_event_directory') {
        if (query === 'offline') return { error: { message: 'Could not reach the fixture.' } };
        return result(event.postingOpen && (!query || event.title.toLowerCase().includes(query.toLowerCase())) ? [event] : []);
      }
      if (name === 'messaging_event_analytics') return eventId === 101
        ? result({ event, summary: { audience: 4, announcements: window.deliveryRows?.length || 1, pushIssues: window.deliveryIssues || 0 },
          announcements: window.deliveryRows || [] })
        : { error: { code: '42501', message: 'Event messaging access denied.' } };
      if (action === 'open_event') return result([{ id: 'fixture-announcements', kind: 'event_announcements', manager: true, canSend: event.postingOpen }]);
      if (action === 'audience') return result({ allCount: 4, selectedCount: 2, divisions: [{ id: 'division-1', name: 'Open mixed', count: 2 }] });
      if (action === 'read') return result({ messages: [], next: null });
      if (action === 'send') return result({});
      if (action === 'admin_scopes') return result([]);
      if (name === 'messaging_admin_inbox') return result({ rows: [], next: null });
      if (action === 'status') return result({ enabled: true, rulesAccepted: true, groupsEnabled: true });
      throw new Error('Unexpected synthetic RPC: ' + name + ' ' + action);
    },
  };
`;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), '4m-current-communications-'));
  bundle = join(directory, 'fixture.js');
  await build({
    stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'jsx' },
    outfile: bundle,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    define: { 'import.meta.env': '{}' },
    plugins: [{
      name: 'synthetic-communications-client',
      setup(builder) {
        builder.onResolve({ filter: /supabaseClient(?:\.js)?$/ }, () => ({ path: 'client', namespace: 'synthetic' }));
        builder.onLoad({ filter: /.*/, namespace: 'synthetic' }, () => ({ contents: mockClient, loader: 'js' }));
      },
    }],
  });
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
});

test('an organiser can open its own Help queue and explicitly assigned events while other staff tickets stay private', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => { window.helpActorOrganisation = 'North Court'; });
    await page.addScriptTag({ path: bundle });
    await waitForTicket(page, 'North Court event');
    await page.waitForFunction(id => window.helpCalls.some(call => call.action === 'mark_read' && call.data.id === id), {}, firstTicket);
    await click(page, 'Open second link');
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent === 'This help request is unavailable.');
    await click(page, 'Open personal link');
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent.includes('unavailable for your staff access'));
    assert.doesNotMatch(await page.$eval('body', body => body.textContent), /South Court event|Fictional question|Send reply|Send to 4M support/);
    assert.equal(await page.evaluate(id => window.helpCalls.some(call => call.data.id !== id && ['mark_read', 'reply', 'status', 'escalate'].includes(call.action)), firstTicket), false);
    assert.equal(await page.evaluate(() => window.helpCalls.filter(call => call.action === 'list').every(call => call.data.staff === true)), true);

    await page.evaluate(id => { window.helpAssignedTicket = id; }, secondTicket);
    await click(page, 'Open second link');
    await page.waitForFunction(() => document.body.textContent.includes('South Court event'));
    await page.evaluate(() => { window.helpAssignedTicket = null; });
    await click(page, 'Refresh');
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent === 'This help request is unavailable.');
    assert.doesNotMatch(await page.$eval('body', body => body.textContent), /South Court event|Fictional question|Send reply/);
  } finally {
    await page.close();
  }
});

after(async () => {
  await browser?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function click(page, text) {
  await page.waitForFunction(label => [...document.querySelectorAll('button')].some(button => !button.disabled && button.textContent.trim() === label), { polling: 50 }, text);
  await page.evaluate(label => [...document.querySelectorAll('button')].find(button => !button.disabled && button.textContent.trim() === label).click(), text);
}

async function waitForTicket(page, text) {
  try {
    await page.waitForFunction(expected => document.body.textContent.includes(expected), { polling: 50 }, text);
  } catch (error) {
    const state = await page.evaluate(() => ({ visible: document.body.textContent, calls: window.helpCalls }));
    throw new Error('Synthetic Help fixture did not display ' + text + ': ' + JSON.stringify(state), { cause: error });
  }
}

test('new Admin opens Help and messages on sign-in while preserving account security and ticket navigation', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ path: bundle });
    await waitForTicket(page, '4M-TEST-1');
    await page.type('#help-reply', 'Synthetic reply');
    await click(page, 'Send reply');
    await page.waitForFunction(() => window.helpCalls.some(call => call.action === 'reply'));
    await click(page, 'Mark resolved');
    await click(page, 'Reopen request');
    await click(page, 'Send to 4M support');
    await page.waitForFunction(() => window.helpCalls.some(call => call.action === 'escalate'));

    await click(page, 'Open second link');
    await page.waitForFunction(() => document.body.textContent.includes('4M-TEST-2'));
    assert.doesNotMatch(await page.$eval('body', body => body.textContent), /4M-TEST-1/);
    await click(page, 'All requests');
    await page.waitForSelector('table');
    assert.equal(await page.$eval('output', output => output.textContent), '?source=fixture#queue second');

    await click(page, 'Open messages');
    await click(page, 'Player messages');
    await page.waitForSelector('[aria-label="Player conversations"]');
    assert.equal(await page.evaluate(() => window.authenticatorChecks), 0);
    await click(page, 'Open security');
    await page.waitForFunction(() => document.body.textContent.includes('Verify to recover another account'));
    await click(page, 'Open delegated view');
    await page.waitForFunction(() => !document.body.textContent.includes('Verify to recover another account'));
    assert.match(await page.$eval('[aria-label="Account security"]', panel => panel.textContent), /operator@example.test.*Primary phone/s);
  } finally {
    await page.close();
  }
});

test('event shortcuts open managed messaging and scope Help to the originating event', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ path: bundle });
    await waitForTicket(page, 'North Court event');

    await click(page, 'Open event Help');
    await page.waitForFunction(() => window.helpCalls.some(call => call.action === 'list' && call.data.eventId === '101' && call.data.staff), { polling: 50 });
    await click(page, 'All events');
    assert.equal(await page.$eval('output', output => output.textContent.trim()), '');

    await click(page, 'Open authorised event');
    await page.waitForFunction(() => document.querySelector('#em-message') && window.messagingCalls.some(call => call.action === 'audience'), { polling: 50 });
    await page.type('#em-message', 'Fictional fixture announcement');
    await click(page, 'Review message');
    assert.equal(await page.evaluate(() => window.messagingCalls.some(call => call.action === 'send')), false);
    await click(page, 'Publish announcement');
    await page.waitForFunction(() => window.messagingCalls.some(call => call.action === 'send' && call.data.conversationId === 'fixture-announcements'), { polling: 50 });

    await click(page, 'Open other event');
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent.includes('Event messaging access denied.'), { polling: 50 });
    assert.equal(await page.evaluate(() => window.messagingCalls.some(call => call.action === 'open_event' && call.data.eventId === 202)), false);
    assert.doesNotMatch(await page.$eval('body', body => body.textContent), /Fictional fixture announcement/);
  } finally {
    await page.close();
  }
});

test('an empty event search explains the announcement cutoff and links to the allowed broadcast workspaces', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => { window.previewPlatform = true; });
    await page.addScriptTag({ path: bundle });
    await click(page, 'Open messages');
    const search = '[aria-label="Event selection"] input[type="search"]';
    await page.waitForSelector(search);
    await page.type(search, 'sa grand');
    await page.waitForFunction(() => document.querySelector('[aria-label="Event selection"] .ap-comms-notice [role="status"]')?.textContent.includes('“sa grand”'));
    assert.equal(await page.$eval('[aria-label="Event selection"] select', node => node.disabled), true);
    const links = await page.$$eval('[aria-label="Event selection"] .ap-comms-notice a', rows => rows.map(row => [row.textContent, row.getAttribute('href')]));
    assert.deepEqual(links, [['Open Push broadcasts', '/admin-preview/push'], ['Open Email broadcast', '/admin-preview/email']]);
    assert.match(await page.$eval('[aria-label="Event selection"] .ap-comms-notice', node => node.textContent), /through the final event day, South Africa time/);

    const setSearch = value => page.$eval(search, (input, text) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await setSearch('offline');
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent.includes('Messaging could not complete'));
    assert.equal(await page.$('[aria-label="Event selection"] .ap-comms-notice'), null);
    await setSearch('North');
    await page.waitForFunction(() => document.querySelector('select option[value="101"]'));
    assert.equal(await page.$eval('[aria-label="Event selection"] select', node => node.disabled), false);
    assert.equal(await page.$('[role="alert"]'), null);
    assert.equal(await page.evaluate(() => window.messagingCalls.some(call => call.action === 'send')), false);
  } finally {
    await page.close();
  }
});

test('a closed event remains read-only and staff without broadcast authority see no broadcast links', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => { window.eventClosed = true; });
    await page.addScriptTag({ path: bundle });
    await click(page, 'Open authorised event');
    await page.waitForFunction(() => document.querySelector('[aria-label="Event selection"] .ap-status')?.textContent === 'Read only');
    assert.match(await page.$eval('[aria-label="Event selection"] .ap-comms-notice', node => node.textContent), /through the final event day/);
    assert.equal(await page.$('[aria-label="Event selection"] .ap-comms-notice a'), null);
    await page.type('#em-message', 'Fictional draft only');
    assert.equal(await page.$eval('.ap-comms-panel[aria-label="Compose event message"] .ap-primary', button => button.disabled), true);
    assert.equal(await page.evaluate(() => window.messagingCalls.some(call => call.action === 'send')), false);
  } finally {
    await page.close();
  }
});

test('event announcement history separates push acceptance, confirmation and incomplete receipts before opening details', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.setViewport({ width: 390, height: 844 });
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => {
      const sender = { name: 'Fictional organiser' };
      const createdAt = '2026-11-16T07:10:00Z';
      window.deliveryRows = [
        { id: 'mixed', body: 'Court change', sender, createdAt, audience: 12, read: 3, pushJobs: 15,
          pushFailed: 1, pushQueued: 2, pushAccepted: 3, pushConfirmed: 4, pushSkipped: 5 },
        { id: 'none', body: 'Welcome', sender, createdAt, pushJobs: 0 },
        { id: 'partial', body: 'Gate information', sender, createdAt, pushJobs: 2, pushAccepted: 1 },
        { id: 'missing', body: 'Old notice', sender, createdAt },
      ];
      window.deliveryIssues = 1;
    });
    await page.addScriptTag({ path: bundle });
    await page.addStyleTag({ path: bundle.replace(/\.js$/, '.css') });
    await click(page, 'Open authorised event');
    await page.waitForSelector('.ap-comms-announcement');
    const visible = () => page.$$eval('.ap-comms-delivery-status', nodes => nodes.map(node => [...node.querySelectorAll('.ap-status')].map(badge => badge.innerText)));
    assert.deepEqual(await visible(), [
      ['1 failed', '2 queued', '3 accepted by Expo', '4 provider confirmed', '5 skipped'],
      ['No push jobs'],
      ['1 accepted by Expo', '1 status unavailable'],
      ['Push status unavailable'],
    ]);
    assert.equal(await page.$$eval('.ap-comms-announcement details[open]', nodes => nodes.length), 0);
    assert.match(await page.$eval('.ap-comms-announcement header', node => node.innerText), /3 read · 12 eligible/);
    assert.match(await page.$eval('[aria-label="Event selection"] dl', node => node.innerText), /Push delivery\s+1 failed/);
    assert.equal(await page.$$eval('.ap-comms-delivery-status', nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1)), true);
    assert.match(await page.$eval('[aria-label="Event message activity"]', node => node.innerText), /Expo acceptance comes before provider confirmation/);

    await page.$eval('.ap-comms-announcement summary', summary => summary.click());
    assert.match(await page.$eval('.ap-comms-announcement details[open]', node => node.innerText), /3 accepted by Expo · 4 provider confirmed/);
    assert.equal(await page.$$eval('.ap-comms-announcement details[open]', nodes => nodes.length), 1);

    await page.evaluate(() => {
      Object.assign(window.deliveryRows[0], { pushAccepted: 2, pushConfirmed: 5 });
    });
    await click(page, 'Refresh messages');
    await page.waitForFunction(() => document.querySelector('.ap-comms-delivery-status')?.textContent.includes('5 provider confirmed'), { polling: 50 });
    assert.deepEqual((await visible())[0], ['1 failed', '2 queued', '2 accepted by Expo', '5 provider confirmed', '5 skipped']);

    await click(page, 'Open other event');
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent.includes('Event messaging access denied.'), { polling: 50 });
    assert.equal(await page.$('.ap-comms-delivery-status'), null);
    assert.equal(await page.evaluate(() => window.messagingCalls.some(call => ['send', 'pin', 'remove'].includes(call.action)
      || (call.action === 'open_event' && call.data.eventId === 202))), false);
  } finally {
    await page.close();
  }
});

test('platform organiser access preview shows only the reviewed directory and preserves the active event', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.setViewport({ width: 390, height: 844 });
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => { window.previewPlatform = true; });
    await page.addScriptTag({ path: bundle });
    await page.addStyleTag({ path: bundle.replace(/\.js$/, '.css') });
    await click(page, 'Open authorised event');
    await page.waitForSelector('#em-message');
    await page.type('#em-message', 'Existing draft');
    await click(page, 'Preview organiser messaging access');
    const dialog = 'dialog[open][aria-label="Preview organiser messaging access"]';
    await page.waitForSelector(dialog);
    await page.type(dialog + ' input[type=email]', 'Assigned@Example.Test');
    await page.type(dialog + ' input[type=search]', 'Tennis');
    assert.deepEqual(await page.evaluate(() => window.previewCalls), []);
    await click(page, 'Check messaging access');
    await page.waitForSelector(dialog + ' [aria-label="Events open for messaging"] li');
    assert.deepEqual(await page.evaluate(() => window.previewCalls), [{ name: 'messaging_event_directory_preview',
      params: { p_email: 'assigned@example.test', p_query: 'Tennis' } }]);
    assert.match(await page.$eval(dialog, node => node.textContent), /1 event open for messaging for assigned@example.test.*Assigned tournament.*Tennis Hub/s);
    assert.equal(await page.$eval(dialog, node => node.scrollWidth <= node.clientWidth + 1), true);
    assert.equal(await page.$(dialog + ' a'), null);
    assert.equal(await page.evaluate(() => window.messagingCalls.some(call => call.action === 'send' || call.data?.eventId === 301 || call.eventId === 301)), false);
    await page.click(dialog + ' input[type=email]', { clickCount: 3 });
    await page.keyboard.type('unassigned@example.test');
    assert.equal(await page.$(dialog + ' [aria-label="Events open for messaging"]'), null);
    await click(page, 'Check messaging access');
    await page.waitForFunction(selector => document.querySelector(selector + ' [role="status"]')?.textContent.includes('No assigned events open for messaging for unassigned@example.test'), {}, dialog);
    await page.focus(dialog + ' header button');
    await page.keyboard.press('Escape');
    await page.waitForSelector(dialog, { hidden: true });
    assert.equal(await page.$eval('#em-message', input => input.value), 'Existing draft');
    assert.equal(await page.$eval('output', output => output.textContent.trim()), '?event=101');
  } finally {
    await page.close();
  }
});

test('organiser access preview stays absent for delegates and fails closed on role or actor changes', async () => {
  const delegate = await browser.newPage();
  const platform = await browser.newPage();
  delegate.setDefaultTimeout(5000);
  platform.setDefaultTimeout(5000);
  try {
    await delegate.bringToFront();
    await delegate.setContent('<div id="root"></div>');
    await delegate.addScriptTag({ path: bundle });
    await click(delegate, 'Open authorised event');
    await delegate.waitForSelector('#em-message');
    assert.doesNotMatch(await delegate.$eval('[aria-label="Messaging"]', node => node.textContent), /Preview organiser messaging access/);
    assert.deepEqual(await delegate.evaluate(() => window.previewCalls), []);

    await platform.bringToFront();
    await platform.setContent('<div id="root"></div>');
    await platform.evaluate(() => { window.previewPlatform = true; });
    await platform.addScriptTag({ path: bundle });
    await click(platform, 'Open messages');
    await click(platform, 'Preview organiser messaging access');
    const dialog = 'dialog[open][aria-label="Preview organiser messaging access"]';
    await platform.type(dialog + ' input[type=email]', 'assigned@example.test');
    await platform.evaluate(() => { window.previewRevoked = true; });
    await click(platform, 'Check messaging access');
    await platform.waitForFunction(selector => document.querySelector(selector + ' [role="alert"]')?.textContent.includes('Current platform messaging access'), {}, dialog);
    assert.equal(await platform.$(dialog + ' [aria-label="Events open for messaging"]'), null);
    await platform.evaluate(() => {
      window.previewRevoked = false; window.previewDelay = 300;
    });
    await click(platform, 'Check messaging access');
    await platform.waitForFunction(() => window.previewCalls.length === 2);
    await platform.evaluate(() => { window.previewActorChanged = true; });
    await platform.waitForFunction(selector => document.querySelector(selector + ' [role="alert"]')?.textContent.includes('signed-in account changed'), {}, dialog);
    assert.equal(await platform.$(dialog + ' [aria-label="Events open for messaging"]'), null);
  } finally {
    await Promise.all([delegate.close(), platform.close()]);
  }
});
