import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { calendarCreationHost } from '../src/pages/admin-preview/calendarEditing.js';
import { previewScopes } from '../src/pages/admin-preview/access.js';
import { eventHelpApi, readHelpEvents } from '../src/pages/admin-preview/eventHelp.js';

const host = { id: 'north', status: 'approved', member_role: 'admin', name: 'North events' };
const club = { id: 'south', member_role: 'owner' };
const permissions = { role: 'org_owner', orgs: [host], clubs: [club], allowed_tabs: [] };
const [orgScope, clubScope] = previewScopes(permissions, 'help');
const calendar = [
  { id: 21, organisation_id: 'north', event_name: 'North Open' },
  { id: 22, club_id: 'south', event_name: 'South Open' },
  { id: 23, organisation_id: 'other', event_name: 'Other event' },
];
function database(rows) {
  return {
    from(table) {
      let values = table === 'calendar' ? rows : [];
      return {
        select() { return this; }, order() { return this; }, abortSignal() { return this; },
        eq(key, value) { values = values.filter(row => String(row[key]) === String(value)); return this; },
        in(key, ids) { values = values.filter(row => ids.includes(row[key])); return this; },
        range(a, b) { values = values.slice(a, b + 1); return this; },
        maybeSingle() { return { data: values[0] }; },
        then(resolve, reject) { return Promise.resolve({ data: values }).then(resolve, reject); },
      };
    },
  };
}

test('Calendar creation is bound to the selected, approved host and never implied by event assignments', () => {
  assert.equal(calendarCreationHost(permissions, 'org:north'), host);
  for (const scope of ['all', 'org:other', 'club:south']) assert.equal(calendarCreationHost(permissions, scope), null);
  for (const patch of [{ status: 'pending' }, { member_role: 'member' }]) {
    assert.equal(calendarCreationHost({ ...permissions, orgs: [{ ...host, ...patch }] }, 'org:north'), null);
  }
  const limited = { ...permissions, role: 'custom', allowed_tabs: ['calendar'], module_permissions: { 'event-mgmt': { allowedEvents: [21] } } };
  assert.equal(calendarCreationHost(limited, 'org:north'), null);
  assert.equal(calendarCreationHost({ ...limited, module_permissions: {}, allowed_tabs: ['event-mgmt'] }, 'org:north'), null);
});

test('Help filters by host, club and explicit event limits, without falling back to all events', async () => {
  const client = database(calendar);
  assert.deepEqual(await readHelpEvents(client, permissions, orgScope), [calendar[0]]);
  assert.deepEqual(await readHelpEvents(client, permissions, clubScope), [calendar[1]]);
  const restricted = { ...permissions, module_permissions: { 'event-mgmt': { allowedEvents: [22] } } };
  assert.deepEqual(await readHelpEvents(client, restricted, orgScope), []);
  assert.deepEqual(await readHelpEvents(client, restricted, clubScope), [calendar[1]]);
  assert.deepEqual(await readHelpEvents(client, { role: 'super_admin' }, { id: 'all' }), []);
  assert.deepEqual(await readHelpEvents(client, { role: 'custom', allowed_tabs: ['event-mgmt'] }, { id: 'all' }), []);
});

test('embedded Help verifies just the selected event even for platform staff', async () => {
  const client = database(calendar);
  const all = { id: 'all' };
  const admin = { role: 'super_admin' };
  const assigned = { role: 'custom', module_permissions: { 'event-mgmt': { allowedEvents: [21] } } };
  const fixed = { fixedEventId: '21' };
  const signal = new AbortController().signal;
  assert.deepEqual(await readHelpEvents(client, admin, all, signal, fixed), []);
  assert.deepEqual(await readHelpEvents(client, admin, all, signal, { ...fixed, platformAdmin: true }), [calendar[0]]);
  assert.deepEqual(await readHelpEvents(client, admin, all, signal, { platformAdmin: true }), []);
  assert.deepEqual(await readHelpEvents(client, assigned, all, signal, fixed), [calendar[0]]);
  assert.deepEqual(await readHelpEvents(client, assigned, all, signal, { fixedEventId: '23' }), []);
  assert.deepEqual(await readHelpEvents(client, permissions, clubScope, signal, fixed), []);
});

test('unlinked, other-event and revoked tickets cannot open, mark read or receive replies in event Help', async () => {
  const rows = [{ id: 'north', eventId: 21, canManage: true }, { id: 'other', eventId: 22, canManage: true },
    { id: 'general', eventId: null, canManage: true }, { id: 'personal', eventId: 21, canManage: false }];
  const calls = [], events = [...calendar];
  let revoked = false;
  const api = eventHelpApi({ client: database(events), permissions, scope: orgScope, eventId: '21',
    checkPlayerAccess: async () => { if (revoked) throw new Error('Access changed'); },
    signal: new AbortController().signal, request: async (action, data) => {
      calls.push([action, data]);
      return action === 'list' ? { rows } : { request: rows[0] };
    } });
  assert.deepEqual((await api('list', { eventId: 22 })).rows, [rows[0]]);
  for (const id of ['other', 'general', 'personal']) {
    for (const action of ['read', 'reply', 'status', 'mark_read', 'escalate']) {
      await assert.rejects(api(action, { id }), { code: '42501' });
    }
  }
  assert.ok(calls.every(([action, data]) => action === 'list' && data.staff && data.eventId === '21'));
  assert.deepEqual((await api('read', { id: 'north' })).request, rows[0]);
  revoked = true;
  await assert.rejects(api('list', {}), /Access changed/);
  await assert.rejects(api('reply', { id: 'north' }), /Access changed/);
  revoked = false;
  events.shift();
  await assert.rejects(api('reply', { id: 'north' }), { code: '42501' });
  assert.equal(calls.at(-1)[0], 'read');
});

test('the Calendar buttons use the host builders and Help never opens the operator inbox', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', outdir: 'out',
    loader: { '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'host-fixture', setup(builder) {
      builder.onLoad({ filter: /\/supabaseClient\.[jt]s$/ }, () => ({ contents: 'export const supabase = window.client, isSupabaseConfigured = () => true;' }));
      builder.onLoad({ filter: /\/(Quick)?EventBuilder\.admin\.jsx$/ }, args => ({
        loader: 'jsx', contents: `export default function Builder({organisation, initialDate, onClose}) {
          return <button id="editor" onClick={onClose}>{organisation.name} ${args.path.includes('Quick') ? 'quick' : 'full'} {initialDate}</button>;
        }`,
      }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
      import './src/pages/AdminPreview.css';
      import Calendar from './src/pages/admin-preview/CalendarWorkspace.jsx';
      import Help from './src/pages/admin-preview/HelpRequestsWorkspace.jsx';
      const props = { session: { user: window.actor }, scope: window.scope, scopeId: window.scope.id,
        permissions: window.permissions };
      createRoot(document.getElementById('app')).render(<MemoryRouter initialEntries={['/calendar?day=2027-03-24']}>
        <Link to="/calendar?calendarEvent=21" id="invitation">Review host agreement</Link>
        <Link to="/calendar?calView=month&month=2027-03" id="month">Month</Link>
        <Link to="/help" id="help">Queue</Link><Link to="/help?event=23" id="outside">Other event</Link>
        <Routes><Route path="/calendar" element={<Calendar {...props} />} /><Route path="/help" element={<Help {...props} checkPlayerAccess={async () => {}} />} /></Routes>
      </MemoryRouter>);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setContent('<!doctype html><div id="app" class="ap-root"></div>');
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.addScriptTag({ content: 'window.database = ' + database.toString() });
  await page.evaluate(({ permissions, calendar, orgScope }) => {
    window.permissions = permissions;
    window.scope = orgScope;
    window.actor = { id: 'operator', email: 'operator@example.test' };
    window.calls = [];
    window.client = {
      ...window.database(calendar.map(row => ({ ...row, start_date: '2027-03-24', end_date: '2027-03-25',
        sapa_rules_status: 'pending', sapa_review_key: 'offer', sapa_status: 'Super Gold', sanction_status: 'draft', is_visible: false }))),
      auth: {
        getUser: async () => ({ data: { user: window.actor } }),
        getSession: async () => ({ data: { session: { user: window.actor } } }),
        onAuthStateChange(listener) {
          queueMicrotask(() => listener('INITIAL_SESSION', { user: window.actor }));
          return { data: { subscription: { unsubscribe() {} } } };
        },
      },
      async rpc(name, params) {
        window.calls.push([name, params]);
        if (name === 'admin_organisation_host_builder') return { data: { organisation: permissions.orgs[0], clubs: [] } };
        if (name !== 'help_api' || params.p_action !== 'list') throw Error('Unexpected request');
        return { data: { rows: [{ id: 'test', eventId: 21, canManage: true, reference: 'LOCAL-1', requester: { name: 'Sample' },
          status: 'open', updatedAt: '2026-11-01T00:00:00Z' }, { id: 'other', eventId: null, canManage: true, reference: 'GENERAL' }] } };
      },
    };
  }, { permissions, calendar, orgScope });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  await page.waitForSelector('.cw-workspace');
  assert.doesNotMatch(await page.$eval('body', el => el.innerText), /preview|demo|event approvals|weekly drafts/i);
  for (const [label, kind] of [['Create event', 'full'], ['Create quick event', 'quick']]) {
    await page.evaluate(text => [...document.querySelectorAll('.cw-workspace button')].find(b => b.innerText.trim() === text).click(), label);
    await page.waitForSelector('#editor');
    assert.equal(await page.$eval('#editor', el => el.innerText), 'North events ' + kind + ' 2027-03-24');
    await page.click('#editor');
  }
  await page.setViewport({ width: 320, height: 740 });
  await page.click('#month');
  await page.waitForSelector('.cw-day-count', { visible: true });
  assert.equal(await page.$eval('.cw-month-scroll', el => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await page.$$eval('.cw-day-count', badges => badges.length), 2);
  await page.click('.cw-day-number:has(.cw-day-count)');
  await page.waitForSelector('.cw-day-list');
  assert.match(await page.$eval('.cw-day-list', el => el.innerText), /North Open/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.cw-day-list', { hidden: true });
  await page.click('#invitation');
  const checkbox = '.cw-record-body details[open] .ap-sapa-confirm input';
  await page.waitForSelector(checkbox);
  await page.click(checkbox);
  assert.equal(await page.$eval('.cw-record-body .ap-sapa-review .ap-primary', button => button.disabled), false);
  assert.equal(await page.$eval(checkbox, input => {
    const body = input.closest('.cw-record-body');
    const rect = input.getBoundingClientRect();
    return body.scrollTop > 0 && rect.top >= body.getBoundingClientRect().top && rect.bottom <= body.getBoundingClientRect().bottom;
  }), true);
  await page.keyboard.press('Escape');
  await page.waitForSelector(checkbox, { hidden: true });
  await page.click('#help');
  await page.waitForSelector('.ap-comms-row-button');
  assert.deepEqual(await page.$$eval('.ap-comms-row-button', nodes => nodes.map(n => n.innerText)), ['LOCAL-1']);
  await page.click('#outside');
  await page.waitForFunction(() => document.body.innerText.includes('That event is unavailable'));
  assert.equal(await page.$('.ap-comms-row-button'), null);
  const calls = await page.evaluate(() => window.calls);
  assert.equal(calls.filter(([name]) => name === 'admin_organisation_host_builder').length, 2);
  assert.ok(calls.every(([name, params]) => name === 'help_api'
    ? params.p_action === 'list' && params.p_data.eventId === '21'
    : name === 'admin_organisation_host_builder' && params.p_organisation_id === 'north'));
  assert.deepEqual(errors, []);
});
