import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

let browser, directory, bundle;
const historyMessage = 'Court allocations have changed. Check the tournament schedule before leaving for the venue.\n'
  + 'Bring your player pass and arrive 20 minutes before your match.';
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter, Route, Routes } from 'react-router-dom';
  import MessagingWorkspace from './src/pages/admin-preview/MessagingWorkspace.jsx';
  import PushBroadcastWorkspace from './src/pages/admin-preview/PushBroadcastWorkspace.jsx';
  import EmailBroadcastWorkspace from './src/pages/admin-preview/EmailBroadcastWorkspace.jsx';
  const actor = { id: 'fixture-admin', email: 'authorised-operator@example.test' };
  const player = { id: 15, name: 'Fictional operator', email: actor.email };
  const fingerprint = '11111111111111111111111111111111';
  const result = data => ({ data, error: null });
  window.calls = [];
  window.emailCalls = [];
  window.emailReads = [];
  let requestSequence = 0;
  window.crypto.randomUUID ??= () => '12340000-0000-4000-8000-' + String(++requestSequence).padStart(12, '0');
  const client = {
    auth: { getUser: async () => result({ user: actor }) },
    from(table) {
      let offset = 0;
      let ids;
      let calendarDateOrder;
      window.emailReads.push(table);
      const query = {
        select() { return query; }, ilike() { return query; },
        order(column, options) {
          if (table === 'calendar' && column === 'start_date') calendarDateOrder = options;
          return query;
        },
        in(_column, values) { ids = values.map(String); return query; },
        range(first) { offset = first; return query; }, abortSignal() { return query; },
        then(resolve) {
          const tables = {
            admin_sidebar_permissions: [{ email: actor.email, allowed_tabs: window.emailFinance ? ['email-broadcast','finance'] : ['email-broadcast'],
              role: window.emailPlatform ? 'super_admin' : 'custom',
              module_permissions: window.emailFinance ? { finance:{ allowedEvents:[61] } } : {} }],
            calendar: [
              { id: 62, event_name: 'Synthetic inland open', start_date: '2029-01-15' },
              { id: 63, event_name: 'Synthetic undated open' },
              { id: 61, event_name: 'Synthetic coastal open', start_date: '2030-01-15' },
            ],
            event_registrations: [
              { id: 1, event_id: 61, email: 'paid@example.test', payment_status: 'paid', partner_name: 'Fixture partner' },
              { id: 2, event_id: 61, email: 'pending@example.test', payment_status: 'pending' },
              { id: 3, event_id: 61, email: 'withdrawn@example.test', payment_status: 'paid', status: 'withdrawn' },
              { id: 4, event_id: 62, email: 'other-event@example.test', payment_status: 'paid' },
              ...(window.emailLargeAudience ? Array.from({ length: 48 }, (_, index) => ({
                id: index + 10, event_id: 61, email: 'fixture-' + index + '@example.test', payment_status: 'paid',
              })) : []),
            ],
            tournament_participants: [{ id: 7, event_id: 61, email: 'PAID@example.test' }, { id: 8, event_id: 61, email: 'provider@example.test' }],
          };
          if (table === 'tournament_participants' && window.emailProviderReadFails) {
            resolve({ data:null, error:new Error('Fictional roster read failed') });
            return;
          }
          const rows = (tables[table] || []).filter(row => (!ids || ids.includes(String(row.event_id ?? row.id)))
            && !(table === 'event_registrations' && window.emailRemovePending && row.email === 'pending@example.test'));
          if (calendarDateOrder) rows.sort((a, b) => {
            const first = calendarDateOrder.nullsFirst ? -1 : 1;
            if (!a.start_date) return b.start_date ? first : 0;
            if (!b.start_date) return -first;
            return a.start_date.localeCompare(b.start_date) * (calendarDateOrder.ascending ? 1 : -1);
          });
          resolve(result(rows.slice(offset)));
        },
      };
      return query;
    },
    functions: {
      async invoke(name, { body }) {
        if (name !== 'send-email') throw new Error('Unexpected fixture function');
        window.emailCalls.push(body);
        if (body.action === 'broadcast_capability') return window.emailReady ? result({ version: 1, batchSize: 49 }) : { data: null, error: new Error('Fictional old backend') };
        if (body.template === 'broadcast' && body.bcc.length === 1 && window.failSecondEmail) {
          window.failSecondEmail = false;
          return { data: null, error: new Error('Fictional network interruption') };
        }
        if (body.template === 'broadcast' && window.emailAfterFirstBatch) {
          if (window.emailAfterFirstBatch === 'revoke') window.emailManagedEvent = '';
          if (window.emailAfterFirstBatch === 'remove') window.emailRemovePending = true;
          window.emailAfterFirstBatch = null;
        }
        return result({ success: true, messageId: 'fictional-receipt' });
      },
    },
    async rpc(name, args = {}) {
      window.calls.push({ name, args });
      if (name === 'account_is_active') return result(window.active !== false);
      if (name === 'is_super_admin') return result(window.emailPlatform === true);
      if (name === 'can_manage_event') return result(String(args.p_event_id) === window.emailManagedEvent);
      if (name === 'admin_push_broadcast_events') return window.denyPushCatalog
        ? { data: null, error: new Error('Push broadcast access is required.') }
        : result([
          { id: 61, event_name: 'Synthetic event', start_date: null },
          { id: 74, event_name: 'Fictional past open', start_date: '2024-03-16' },
        ]);
      if (name === 'admin_push_broadcast_players') return result([player]);
      if (name === 'preview_push_broadcast') {
        const ready = args.p_player_ids.includes(player.id) || args.p_event_ids.includes(74) ? 1 : 0;
        return result({ total: ready, ready, disabled: 0, no_device: 0, fingerprint, recipients: ready ? [{ ...player, availability: 'ready' }] : [] });
      }
      if (name === 'list_push_broadcasts_page') {
        if (window.pauseHistoryRefresh) await new Promise(resolve => { window.finishHistoryRefresh = resolve; });
        return result({
          items: [{ id: 'history-' + args.p_page, title: 'Campaign page ' + args.p_page, body: ${JSON.stringify(historyMessage)}, path: '/calendar',
            created_at: '2026-11-17T12:00:00Z', recipient_count: args.p_page === 1 ? 2 : 1,
            pending: args.p_page === 1 && !window.historyRefreshed ? 1 : 0,
            sent: args.p_page === 1 && window.historyRefreshed ? 2 : 1, skipped: 0, failed: 0 },
          { id: 'second-history-' + args.p_page, title: 'Saturday check-in', body: 'Check-in opens at 07:30 at the venue entrance.',
            path: '/calendar', created_at: '2026-11-16T10:00:00Z', recipient_count: 25, pending: 0, sent: 24, skipped: 0, failed: 1 }],
          page: args.p_page, pages: 2, total: 8,
        });
      }
      if (name === 'send_push_broadcast') {
        if (window.failFirstQueue) { window.failFirstQueue = false; throw new Error('Fictional network interruption.'); }
        return result({ id: args.p_request_id, total: 1, queued: 1 });
      }
      throw new Error('Unexpected fixture call ' + name);
    },
  };
  const session = { user: actor };
  createRoot(document.getElementById('root')).render(
    <MemoryRouter initialEntries={[window.broadcastFixtureRoute || '/admin-preview/push']}>
      <Routes>
        <Route path="/admin-preview/messaging" element={<MessagingWorkspace session={session} canOpenPushBroadcasts={!window.organiserMessaging} />} />
        <Route path="/admin-preview/push" element={window.useEmail
          ? <EmailBroadcastWorkspace client={client} session={session} scopeId="all" permissions={{ role: window.emailPlatform ? 'super_admin' : 'custom', allowed_tabs: ['email-broadcast'],
              orgs: window.emailTenant ? [{ id: 'own-only', member_role: 'admin' }] : [] }} />
          : <PushBroadcastWorkspace client={client} session={session} scopeId="all" />} />
      </Routes>
    </MemoryRouter>);
`;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), '4m-design-broadcast-'));
  bundle = join(directory, 'fixture.js');
  await build({ stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'jsx' },
    outfile: bundle, bundle: true, format: 'iife', platform: 'browser', jsx: 'automatic', define: { 'import.meta.env': '{}' },
    plugins: [{
      name: 'no-real-broadcasts',
      setup(builder) {
        builder.onResolve({ filter: /supabaseClient(?:\.js)?$/ }, () => ({ path: 'no-network', namespace: 'fixture' }));
        builder.onResolve({ filter: /useEventMessaging(?:\.js)?$/ }, () => ({ path: 'messaging', namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
          contents: path === 'messaging' ? `
            export function useEventMessaging({ initialEventId }) {
              const selected = initialEventId ? { id: initialEventId, title: 'Fictional past open', postingOpen: false } : null;
              return { status: { enabled: true, rulesAccepted: true }, workspace: 'events',
                eventPanel: { events: [], selected, eventQuery: '', channels: [], kind: 'event_announcements',
                  body: '', reports: [], entrants: [] } };
            }` : 'export const supabase = null;',
        }));
      },
    }],
  });
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

async function click(page, label) {
  await page.waitForFunction(text => [...document.querySelectorAll('button')].some(button => !button.disabled && button.textContent.trim() === text), {}, label);
  await page.evaluate(text => [...document.querySelectorAll('button')].find(button => !button.disabled && button.textContent.trim() === text).click(), label);
}
async function enter(page, selector, text) {
  await page.$eval(selector, (field, value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
}
test('Broadcast history and messages collapse independently with visible delivery statuses and keyboard access', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  try {
    await page.setViewport({ width: 320, height: 840 });
    await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><div class="ap-root"><div class="ap-app"><main class="ap-main" id="root"></main></div></div>');
    await page.addStyleTag({ path: join(process.cwd(), 'src/pages/AdminPreview.css') });
    await page.addStyleTag({ path: join(directory, 'fixture.css') });
    await page.addScriptTag({ path: bundle });
    const history = '.ap-push-history-panel > details';
    const row = '.ap-push-history > li:first-child summary';
    const secondRow = '.ap-push-history > li:nth-child(2) summary';
    const detail = '.ap-push-history > li:first-child .ap-push-history-detail';
    const preview = row + ' .ap-push-history-preview';
    await page.waitForSelector(history + ' .ap-push-history-count', { visible: true });
    assert.equal(await page.$eval(history + ' .ap-push-history-count', count => count.textContent.trim()), '8 broadcasts');
    await page.waitForSelector(history + ' .ap-push-history-show', { visible: true });
    await page.waitForSelector(row, { hidden: true });
    assert.equal(await page.$eval(history, node => node.open), false);
    await page.focus(history + ' > summary');
    await page.keyboard.press('Enter');
    await page.waitForSelector(row, { visible: true });
    await page.waitForSelector(history + ' .ap-push-history-hide', { visible: true });
    assert.equal(await page.$eval(row + ' strong', title => title.textContent), 'Campaign page 1');
    await page.waitForSelector(preview, { visible: true });
    assert.equal(await page.$eval(preview, message => message.textContent), historyMessage);
    assert.equal(await page.$eval(preview, message => message.scrollWidth > message.clientWidth), true);
    assert.match(await page.$eval(row + ' time', time => time.textContent), /14:00 SAST/);
    assert.deepEqual(await page.$$eval(row + ' .ap-push-history-status', nodes => nodes.map(node => node.textContent)),
      ['1 pending', '1 provider accepted']);
    await page.waitForSelector(detail, { hidden: true });
    await page.focus(row);
    await page.keyboard.press('Enter');
    await page.waitForSelector(detail, { visible: true });
    await page.waitForSelector(preview, { hidden: true });
    assert.equal(await page.$eval(detail + ' p', body => body.textContent), historyMessage);
    assert.deepEqual(await page.$$eval(detail + ' dl > div', rows => rows.map(node => [...node.children].map(item => item.textContent))),
      [['Pending', '1'], ['Provider accepted', '1'], ['Skipped', '0'], ['Failed', '0']]);
    await page.waitForSelector(secondRow + ' .ap-push-history-preview', { visible: true });
    assert.equal(await page.$eval(secondRow + ' .is-failed', status => status.textContent), '1 failed');
    assert.equal(await page.$eval(history, node => node.scrollWidth <= node.clientWidth), true);
    if (process.env.FOURM_BROADCAST_HISTORY_SHOT) {
      await page.setViewport({ width: 1180, height: 840 });
      await page.$eval(row, summary => summary.blur());
      await (await page.$('.ap-push-history-panel')).screenshot({ path: process.env.FOURM_BROADCAST_HISTORY_SHOT });
    }
    await page.focus(history + ' > summary');
    await page.keyboard.press('Enter');
    await page.waitForSelector(row, { hidden: true });
    await page.waitForSelector(history + ' .ap-push-history-show', { visible: true });
    assert.equal(await page.$eval(history, node => node.open), false);
    await page.keyboard.press('Enter');
    await page.waitForSelector(detail, { visible: true });
    await page.focus(row);
    await page.keyboard.press('Space');
    await page.waitForSelector(detail, { hidden: true });
    await page.waitForSelector(preview, { visible: true });
    await page.keyboard.press('Space');
    await page.waitForSelector(detail, { visible: true });
    await page.evaluate(() => { window.pauseHistoryRefresh = true; });
    await click(page, 'Refresh history');
    await page.waitForFunction(() => typeof window.finishHistoryRefresh === 'function'
      && [...document.querySelectorAll('.ap-push-history-panel nav button:disabled')]
        .some(button => button.textContent.trim() === 'Refreshing history…'), { polling: 50 });
    await page.waitForSelector(detail, { visible: true });
    await page.evaluate(() => { window.historyRefreshed = true; window.finishHistoryRefresh(); });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent === '2 provider accepted', { polling: 50 }, row + ' .is-sent');
    await page.waitForSelector(detail, { visible: true });
    assert.equal(await page.$eval(history, node => node.open), true);
    assert.equal(await page.evaluate(() => window.calls.some(call => call.name === 'send_push_broadcast')), false);
  } finally { await page.close(); }
});

async function openPushHandoff(t, path, flags = {}) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(7000);
  await page.setRequestInterception(true);
  page.on('request', request => /^https?:/.test(request.url()) ? request.abort() : request.continue());
  await page.setContent('<div id="root"></div>');
  await page.evaluate(options => Object.assign(window, options), { broadcastFixtureRoute: path, ...flags });
  await page.addScriptTag({ path: bundle });
  return page;
}

test('Messaging carries the exact past event into a reviewed Push audience', async t => {
  const page = await openPushHandoff(t, '/admin-preview/messaging?event=74');
  const link = await page.waitForSelector('a[href="/admin-preview/push?event=74"]');
  assert.equal(await link.evaluate(anchor => anchor.textContent), 'Open Push broadcasts');
  await link.click();
  await page.waitForSelector('button[aria-label="Remove event 74"]');
  await page.waitForFunction(() => window.calls.some(call => call.name === 'preview_push_broadcast'));
  assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call.name === 'preview_push_broadcast').map(call => call.args.p_event_ids)), [[74]]);
  await enter(page, 'input[maxlength="80"]', 'Fictional tournament notice');
  await enter(page, 'textarea[maxlength="500"]', 'Fictional announcement');
  await click(page, 'Review broadcast');
  await page.waitForSelector('dialog[open]');
  assert.equal(await page.evaluate(() => window.calls.some(call => call.name === 'send_push_broadcast')), false);
  await click(page, 'Back to draft');
  await page.click('button[aria-label="Remove event 74"]');
  await page.waitForFunction(() => window.calls.some(call => call.name === 'preview_push_broadcast' && call.args.p_event_ids.length === 0));
  await click(page, 'Refresh');
  await page.waitForFunction(() => window.calls.filter(call => call.name === 'admin_push_broadcast_events').length === 2);
  assert.equal(await page.$('button[aria-label="Remove event 74"]'), null);
});

test('organiser messaging access does not expose the platform Push handoff', async t => {
  const page = await openPushHandoff(t, '/admin-preview/messaging?event=74', { organiserMessaging: true });
  await page.waitForSelector('[aria-label="Event selection"]');
  assert.equal(await page.$('a[href*="/admin-preview/push"]'), null);
});

for (const [label, search, flags] of [
  ['an unknown event', '?event=999', {}],
  ['duplicate event parameters', '?event=74&event=61', {}],
  ['a denied event catalogue', '?event=74', { denyPushCatalog: true }],
]) {
  test('Push blocks the linked audience for ' + label, async t => {
    const page = await openPushHandoff(t, '/admin-preview/push' + search, flags);
    await page.waitForFunction(() => document.body.textContent.includes('The linked event is unavailable for push broadcasts.'));
    await enter(page, 'input[autocomplete="off"]', 'fictional');
    await click(page, 'Add');
    assert.deepEqual(await page.evaluate(() => window.calls.filter(call => ['preview_push_broadcast', 'send_push_broadcast'].includes(call.name))), []);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Review broadcast').disabled), true);
    await click(page, 'Choose other recipients');
    await page.waitForFunction(() => window.calls.some(call => call.name === 'preview_push_broadcast'));
    assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call.name === 'preview_push_broadcast').map(call => call.args.p_event_ids)), [[]]);
    assert.equal(await page.evaluate(() => window.calls.some(call => call.name === 'send_push_broadcast')), false);
  });
}

test('New Admin Push retains history paging, self-test confirmation and idempotent broadcast retry', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ path: bundle });
    await page.waitForFunction(() => document.body.textContent.includes('Campaign page 1'));
    await page.click('.ap-push-history-heading');
    await click(page, 'Next');
    await page.waitForFunction(() => document.body.textContent.includes('Campaign page 2'));
    await enter(page, 'input[maxlength="80"]', 'Fictional push title');
    await enter(page, 'textarea[maxlength="500"]', 'Fictional push body');
    await click(page, 'Review test to me');
    await page.waitForSelector('dialog[open]');
    assert.equal(await page.evaluate(() => window.calls.some(call => call.name === 'send_push_broadcast')), false);
    await click(page, 'Send test to me');
    await page.waitForFunction(() => document.body.textContent.includes('Test notification queued for your account.'));
    const testPayload = await page.evaluate(() => window.calls.find(call => call.name === 'send_push_broadcast').args);
    assert.match(testPayload.p_title, /^Test:/);
    assert.deepEqual(testPayload.p_player_ids, [15]);

    await enter(page, 'input[autocomplete="off"]', 'fictional');
    await click(page, 'Add');
    const selectByLabel = (label, value) => page.evaluate((caption, choice) => {
      const field = [...document.querySelectorAll('label')].find(node => node.firstChild.textContent === caption)?.querySelector('select');
      field.value = choice;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }, label, value);
    await selectByLabel('Open when tapped', '/events/61');
    await page.waitForFunction(() => document.body.textContent.includes('Open event section'), { polling: 50 });
    await selectByLabel('Open event section', 'Results');
    await click(page, 'Review broadcast');
    await page.waitForSelector('dialog[open]');
    assert.match(await page.$eval('dialog[open]', node => node.textContent), /\/events\/61\?tab=Results/);
    await page.evaluate(() => { window.failFirstQueue = true; });
    await click(page, 'Send push notification');
    await page.waitForFunction(() => document.body.textContent.includes('Fictional network interruption'));
    await click(page, 'Send push notification');
    await page.waitForFunction(() => document.body.textContent.includes('Broadcast queued for 1 player.'));
    const payloads = await page.evaluate(() => window.calls.filter(call => call.name === 'send_push_broadcast').slice(-2).map(call => call.args));
    assert.deepEqual(payloads[0], payloads[1]);
    assert.equal(payloads[0].p_path, '/events/61?tab=Results');
  } finally { await page.close(); }
});

test('revoked account cannot confirm its reviewed Push notification', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ path: bundle });
    await page.waitForFunction(() => document.body.textContent.includes('Campaign page 1'));
    await enter(page, 'input[maxlength="80"]', 'Fictional test');
    await enter(page, 'textarea[maxlength="500"]', 'Fictional body');
    await click(page, 'Review test to me');
    await page.waitForSelector('dialog[open]');
    await page.evaluate(() => { window.active = false; });
    await click(page, 'Send test to me');
    await page.waitForFunction(() => document.body.textContent.includes('An active account is required.'));
    assert.equal(await page.evaluate(() => window.calls.some(call => call.name === 'send_push_broadcast')), false);
  } finally { await page.close(); }
});

test('Email requires server capability and resumes an interrupted reviewed BCC delivery', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => { window.useEmail = true; });
    await page.addScriptTag({ path: bundle });
    await page.waitForSelector('input[placeholder="Your announcement…"]');
    await enter(page, 'input[placeholder="Your announcement…"]', 'Fictional reviewed announcement');
    await page.$eval('[aria-label="Broadcast message"]', editor => {
      editor.innerHTML = '<p>Fictional announcement body</p>';
      editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });
    await enter(page, 'textarea[rows="2"]', 'test-reader@example.test');
    await click(page, 'Review test');
    await page.waitForFunction(() => document.body.textContent.includes('Secure email delivery is unavailable.'));
    assert.equal(await page.evaluate(() => window.emailCalls.some(call => call.template === 'broadcast')), false);
    await page.evaluate(() => { window.emailReady = true; });
    await click(page, 'Check delivery access');
    await click(page, 'Send test email');
    await page.waitForFunction(() => document.body.textContent.includes('Email accepted by the provider for 1 recipient.'));
    assert.deepEqual(await page.evaluate(() => window.emailCalls.find(call => call.template === 'broadcast').bcc), ['test-reader@example.test']);

    await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.textContent.trim() === 'Include a manual email list').querySelector('input').click());
    await page.waitForSelector('textarea[rows="3"]');
    await enter(page, 'textarea[rows="3"]', Array.from({ length: 50 }, (_, index) => 'reader' + index + '@example.test').join(','));
    await click(page, 'Review broadcast');
    await page.evaluate(() => { window.failSecondEmail = true; });
    await click(page, 'Send broadcast');
    await page.waitForFunction(() => document.body.textContent.includes('The provider accepted 1 earlier batch.'));
    await click(page, 'Send broadcast');
    await page.waitForFunction(() => document.body.textContent.includes('Email accepted by the provider for 50 recipients.'));
    const deliveries = await page.evaluate(() => window.emailCalls.filter(call => call.template === 'broadcast').slice(1));
    assert.deepEqual(deliveries.map(delivery => delivery.bcc.length), [49, 1, 1]);
    assert.equal(deliveries[1].broadcastRequestId, deliveries[2].broadcastRequestId);
  } finally { await page.close(); }
});

test('a browser reload retains retry IDs and guards changed audiences without saving content', async () => {
  const page = await browser.newPage();
  const fixtureUrl = 'https://broadcast-fixture.test/';
  const recipients = Array.from({ length: 50 }, (_, index) => 'retry-reader' + index + '@example.test');
  page.setDefaultTimeout(7000);
  try {
    await page.setRequestInterception(true);
    page.on('request', request => request.url() === fixtureUrl
      ? request.respond({ status: 200, contentType: 'text/html', body: '<div id="root"></div>' })
      : request.abort());
    page.on('dialog', dialog => void dialog.accept());
    const reconstruct = async addresses => {
      await page.evaluate(() => { window.useEmail = true; window.emailReady = true; });
      await page.addScriptTag({ path: bundle });
      await page.waitForSelector('input[placeholder="Your announcement…"]');
      await enter(page, 'input[placeholder="Your announcement…"]', 'Fictional retry subject');
      await page.$eval('[aria-label="Broadcast message"]', editor => {
        editor.innerHTML = '<p>Fictional retry content</p>';
        editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
      await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.textContent.trim() === 'Include a manual email list').querySelector('input').click());
      await page.waitForSelector('textarea[rows="3"]');
      await enter(page, 'textarea[rows="3"]', addresses.join(','));
      await click(page, 'Review broadcast');
    };

    await page.goto(fixtureUrl);
    await reconstruct(recipients);
    await page.evaluate(() => { window.failSecondEmail = true; });
    await click(page, 'Send broadcast');
    await page.waitForFunction(() => document.body.textContent.includes('The provider accepted 1 earlier batch.'));
    const first = await page.evaluate(() => window.emailCalls.filter(call => call.template === 'broadcast'));
    assert.equal(first.length, 2);
    assert.notEqual(first[0].broadcastRequestId, first[1].broadcastRequestId);
    const saved = await page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith('4m-admin:email-review:')));
    assert.equal(saved.length, 1);
    assert.match(saved[0][0], /^4m-admin:email-review:[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(JSON.parse(saved[0][1])).sort(), ['batchIds', 'startedAt']);
    assert.doesNotMatch(JSON.stringify(saved), /retry-reader|Fictional retry/);
    const interrupted = await page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith('4m-admin:email-interrupted:')));
    assert.equal(interrupted.length, 1);
    assert.match(interrupted[0][0], /^4m-admin:email-interrupted:[a-f0-9]{64}$/);
    assert.equal(interrupted[0][1], saved[0][0]);

    await page.reload();
    await reconstruct([...recipients.slice(1), 'new-reader@example.test']);
    await page.waitForSelector('section[aria-label="Broadcast review"] button.ap-primary:disabled');
    assert.deepEqual(await page.evaluate(() => window.emailCalls.filter(call => call.template === 'broadcast')), []);

    await page.reload();
    await reconstruct([...recipients].reverse());
    await click(page, 'Send broadcast');
    await page.waitForFunction(() => document.body.textContent.includes('Email accepted by the provider for 50 recipients.'));
    const retried = await page.evaluate(() => window.emailCalls.filter(call => call.template === 'broadcast'));
    assert.deepEqual(retried, first);
    assert.equal(await page.evaluate(() => Object.keys(sessionStorage).some(key => key.startsWith('4m-admin:email-'))), false);
  } finally { await page.close(); }
});

test('Email audience controls select, filter, remove, restore and reset reviewed event recipients', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const names = () => page.$$eval('.email-broadcast-recipient-list li > span', rows => rows.map(row => row.textContent));
  const count = value => page.waitForFunction(total => document.querySelector('.email-broadcast-count')?.textContent === total, {}, String(value));
  try {
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => { window.useEmail = true; window.emailManagedEvent = '61'; });
    await page.addScriptTag({ path: bundle });
    await page.waitForSelector('.email-broadcast-events input');
    assert.deepEqual(await page.$$eval('.email-broadcast-events label > span', labels => labels.map(label => label.firstChild.textContent)),
      ['Synthetic coastal open', 'Synthetic inland open', 'Synthetic undated open']);
    await enter(page, 'input[placeholder="Event name…"]', 'nonexistent');
    await page.waitForFunction(() => document.querySelector('section [role=status]')?.textContent === 'No events match your search.');
    await enter(page, 'input[placeholder="Event name…"]', 'coastal');
    assert.equal(await page.$$eval('.email-broadcast-events label', rows => rows.length), 1);
    await page.click('.email-broadcast-events input');
    await count(3);
    await click(page, 'Review recipients');
    assert.deepEqual(await names(), ['paid@example.test','pending@example.test','provider@example.test']);
    await page.click('[aria-label="Remove pending@example.test"]');
    await count(2);
    await click(page, 'Restore removed recipients');
    await count(3);
    await page.select('.email-broadcast-filters label:first-child select', 'paid');
    await count(1);
    assert.deepEqual(await names(), ['paid@example.test']);
    await page.select('.email-broadcast-filters label:last-child select', 'solo');
    await count(0);
    await click(page, 'Reload events and audience');
    await count(0);
    await click(page, 'Reset draft');
    await click(page, 'Keep draft');
    assert.ok(await page.$eval('.email-broadcast-events input', input => input.checked));
    await click(page, 'Reset draft');
    await click(page, 'Discard draft');
    await count(0);
    assert.equal(await page.$$eval('.email-broadcast-events input', inputs => inputs.some(input => input.checked)), false);
    assert.equal(await page.evaluate(() => window.emailCalls.length), 0);
  } finally { await page.close(); }
});

async function openBroadcast(t, options = {}) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(7000);
  await page.setRequestInterception(true);
  page.on('request', request => /^https?:/.test(request.url()) ? request.abort() : request.continue());
  await page.setContent('<div id="root"></div>');
  await page.evaluate(flags => Object.assign(window, { useEmail: true, emailReady: true, ...flags }), options);
  await page.addScriptTag({ path: bundle });
  await page.waitForSelector('.email-broadcast-events input');
  return page;
}
const audienceCount = (page, count) => page.waitForFunction(count => document.querySelector('.email-broadcast-count')?.textContent === String(count), {}, count);
const rowReads = page => page.evaluate(() => window.emailReads.filter(table => ['event_registrations','tournament_participants'].includes(table)));
const deliveries = page => page.evaluate(() => window.emailCalls.filter(call => call.template === 'broadcast'));
async function enterMessage(page) {
  await enter(page, 'input[placeholder="Your announcement…"]', 'Fictional campaign');
  await page.$eval('[aria-label="Broadcast message"]', editor => {
    editor.innerHTML = '<p>Fictional campaign content</p>';
    editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
}

test('a standalone broadcast grant cannot substitute a partial event audience for manual recipients', async t => {
  const page = await openBroadcast(t);
  await enterMessage(page);
  await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.textContent.trim() === 'Include a manual email list').querySelector('input').click());
  await enter(page, 'textarea[rows="3"]', 'manual@example.test');
  await page.click('.email-broadcast-events input');
  await audienceCount(page,'Unavailable');
  assert.deepEqual(await rowReads(page),[]);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Review broadcast').disabled),true);
  await enter(page, 'textarea[rows="2"]', 'test-reader@example.test');
  await click(page,'Review test');
  await click(page,'Send test email');
  await audienceCount(page,'Unavailable');
  await click(page,'Clear selected events');
  await audienceCount(page,1);
  await click(page,'Review broadcast');
  await click(page,'Send broadcast');
  await page.waitForFunction(() => window.emailCalls.filter(call => call.template === 'broadcast').length === 2);
  assert.deepEqual((await deliveries(page)).map(call => call.bcc),[['test-reader@example.test'],['manual@example.test']]);
  assert.deepEqual(await rowReads(page),[]);
});

test('a Finance event grant permits only registration-filtered event audiences', async t => {
  const page = await openBroadcast(t, { emailFinance: true });
  await page.click('.email-broadcast-events input');
  await audienceCount(page,'Unavailable');
  assert.deepEqual(await rowReads(page),[]);
  await page.select('.email-broadcast-filters label:first-child select','paid');
  await audienceCount(page,1);
  assert.ok((await rowReads(page)).includes('event_registrations'));
  assert.equal((await rowReads(page)).includes('tournament_participants'),false);
  await page.evaluate(() => { window.emailReads = []; });
  await page.click('.email-broadcast-events label:nth-child(2) input');
  await audienceCount(page,'Unavailable');
  assert.deepEqual(await rowReads(page),[]);
});

test('platform confirmation stops when the exact event recipients change after review', async t => {
  const page = await openBroadcast(t, { emailPlatform: true });
  await enterMessage(page);
  await page.click('.email-broadcast-events input');
  await audienceCount(page,3);
  await click(page,'Review broadcast');
  await page.waitForSelector('section[aria-label="Broadcast review"]');
  await page.evaluate(() => { window.emailRemovePending = true; });
  await click(page,'Send broadcast');
  await page.waitForFunction(() => document.body.textContent.includes('The event audience changed.'));
  assert.deepEqual(await deliveries(page),[]);
  await audienceCount(page,2);
  assert.equal(await page.$('section[aria-label="Broadcast review"]'),null);
});

test('revoked event access clears the confirmed audience before any delivery', async t => {
  const page = await openBroadcast(t, { emailManagedEvent:'61' });
  await enterMessage(page);
  await page.click('.email-broadcast-events input');
  await audienceCount(page,3);
  await click(page,'Review recipients');
  await click(page,'Review broadcast');
  await page.waitForSelector('section[aria-label="Broadcast review"]');
  await page.evaluate(() => { window.emailManagedEvent = ''; window.emailReads = []; });
  await click(page,'Send broadcast');
  await audienceCount(page,'Unavailable');
  assert.equal(await page.$('.email-broadcast-recipient-list'),null);
  assert.deepEqual(await deliveries(page),[]);
  assert.deepEqual(await rowReads(page),[]);
});

test('revoking event access after an accepted batch stops delivery until the same audience is reviewed again', async t => {
  const page = await openBroadcast(t, { emailManagedEvent: '61', emailLargeAudience: true, emailAfterFirstBatch: 'revoke' });
  await enterMessage(page);
  await page.click('.email-broadcast-events input');
  await audienceCount(page, 51);
  await click(page, 'Review broadcast');
  await click(page, 'Send broadcast');
  await audienceCount(page, 'Unavailable');
  await page.waitForFunction(() => document.body.textContent.includes('The provider accepted 1 earlier batch.'));
  assert.equal(await page.$('section[aria-label="Broadcast review"]'), null);
  const accepted = await deliveries(page);
  assert.deepEqual(accepted.map(batch => batch.bcc.length), [49]);

  await page.evaluate(() => { window.emailManagedEvent = '61'; });
  await click(page, 'Reload events and audience');
  await audienceCount(page, 51);
  await click(page, 'Review broadcast');
  await click(page, 'Send broadcast');
  await page.waitForFunction(() => document.body.textContent.includes('Email accepted by the provider for 51 recipients.'));
  const complete = await deliveries(page);
  assert.deepEqual(complete.map(batch => batch.bcc.length), [49, 2]);
  assert.deepEqual(complete[0], accepted[0]);
  assert.equal(new Set(complete.flatMap(batch => batch.bcc)).size, 51);
});

test('an event roster change after an accepted batch requires acknowledgement before sending to the new audience', async t => {
  const page = await openBroadcast(t, { emailManagedEvent: '61', emailLargeAudience: true, emailAfterFirstBatch: 'remove' });
  await enterMessage(page);
  await page.click('.email-broadcast-events input');
  await audienceCount(page, 51);
  await click(page, 'Review broadcast');
  await click(page, 'Send broadcast');
  await page.waitForFunction(() => document.body.textContent.includes('The event audience changed.'));
  await audienceCount(page, 50);
  assert.equal(await page.$('section[aria-label="Broadcast review"]'), null);
  const accepted = await deliveries(page);
  assert.deepEqual(accepted.map(batch => batch.bcc.length), [49]);

  await click(page, 'Review broadcast');
  await page.waitForSelector('section[aria-label="Broadcast review"] button.ap-primary:disabled');
  assert.deepEqual(await deliveries(page), accepted);
  await page.click('section[aria-label="Broadcast review"] input[type="checkbox"]');
  await click(page, 'Send broadcast');
  await page.waitForFunction(() => document.body.textContent.includes('Email accepted by the provider for 50 recipients.'));
  const complete = await deliveries(page);
  assert.deepEqual(complete.map(batch => batch.bcc.length), [49, 49, 1]);
  assert.notEqual(complete[0].broadcastRequestId, complete[1].broadcastRequestId);
});

test('a provider roster read failure discards the event recipient list as a whole', async t => {
  const page = await openBroadcast(t, { emailPlatform:true, emailProviderReadFails:true });
  await page.click('.email-broadcast-events input');
  await audienceCount(page,'Unavailable');
  assert.equal(await page.$('.email-broadcast-recipient-list'),null);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Review broadcast').disabled),true);
  assert.deepEqual(await deliveries(page),[]);
});

test('an organisation with a stale broadcast tab cannot load the email audience or use a send button', async () => {
  const page = await browser.newPage();
  try {
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => { window.useEmail = true; window.emailTenant = true; });
    await page.addScriptTag({ path: bundle });
    await page.waitForSelector('[role=alert]');
    assert.match(await page.$eval('[role=alert]', node => node.textContent), /Platform Email Broadcast access is required/);
    assert.equal(await page.$('.email-broadcast button'), null);
    assert.deepEqual(await page.evaluate(() => [window.emailReads, window.emailCalls]), [[], []]);
  } finally { await page.close(); }
});

test('Email links selected words in the existing message and keeps appending a separate link available', async t => {
  const page = await openBroadcast(t);
  const editor = '[aria-label="Broadcast message"]';
  const sentence = 'Visit the course notes before play.';
  await enter(page, 'input[placeholder="Your announcement…"]', 'Fixture announcement');
  await page.click(editor);
  await page.keyboard.type(sentence);
  await page.keyboard.press('Home');
  for (let index = 0; index < 'Visit the '.length; index++) await page.keyboard.press('ArrowRight');
  await page.keyboard.down('Shift');
  for (let index = 0; index < 'course notes'.length; index++) await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Shift');
  assert.equal(await page.evaluate(() => document.getSelection().toString()), 'course notes');

  const input = 'input[type="url"]';
  await page.click(input);
  await enter(page, input, 'javascript:alert(1)');
  await click(page, 'Link selected text');
  await page.waitForFunction(() => document.body.textContent.includes('Enter a web address, a mailto link or a tel link.'));
  assert.equal(await page.$(editor+' a'), null);

  await enter(page, input, 'https://example.test/course');
  await click(page, 'Link selected text');
  await page.waitForSelector(editor+' a[href="https://example.test/course"]');
  assert.equal(await page.$eval(editor, node => node.textContent), sentence);
  assert.equal(await page.$eval(editor+' a', node => node.textContent), 'course notes');

  await enter(page, input, 'https://example.test/fixtures');
  await click(page, 'Add link');
  await page.waitForSelector(editor+' a[href="https://example.test/fixtures"]');
  assert.deepEqual(await page.$$eval(editor+' a', anchors => anchors.map(anchor => anchor.textContent)),
    ['course notes', 'https://example.test/fixtures']);

  await enter(page, input, 'mailto:events@example.test?subject=Fixture%20question');
  await click(page, 'Add image preview');
  await page.waitForFunction(() => document.body.textContent.includes('Enter a valid http or https image URL.'));
  assert.equal(await page.$(editor+' img'), null);
  await click(page, 'Add link');
  await page.waitForSelector(editor+' a[href="mailto:events@example.test?subject=Fixture%20question"]');
  await enter(page, input, 'tel:+27111234567');
  await click(page, 'Add link');
  await page.waitForSelector(editor+' a[href="tel:+27111234567"]');

  await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.textContent.trim() === 'Include a manual email list').querySelector('input').click());
  await enter(page, 'label textarea[rows="3"]', 'manual@example.test');
  await click(page, 'Review broadcast');
  await page.waitForSelector('.email-broadcast-preview a[href="https://example.test/course"]');
  assert.equal(await page.$eval('.email-broadcast-preview a', anchor => anchor.textContent), 'course notes');
  assert.deepEqual(await page.$$eval('.email-broadcast-preview a', anchors => anchors.map(anchor => anchor.getAttribute('href'))), [
    'https://example.test/course', 'https://example.test/fixtures',
    'mailto:events@example.test?subject=Fixture%20question', 'tel:+27111234567',
  ]);
  assert.deepEqual(await deliveries(page), []);
});
