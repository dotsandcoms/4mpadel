import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const events = [
  { id: 51, event_name: 'Exact fixture event', slug: 'exact-fixture-event', start_date: '2035-02-01',
    end_date: '2035-02-02', event_status: 'scheduled', is_manual: true, is_weekly: false,
    series_id: null, is_visible: true, finance_managed: true, allow_payments: true, entry_fee: 450, sapa_status: 'Silver' },
  { id: 52, event_name: 'Other fixture event', slug: 'other-fixture-event', start_date: '2035-02-10',
    is_visible: true, finance_managed: true, sapa_status: 'Gold' },
];

const browserFixture = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter } from 'react-router-dom';
  import CalendarWorkspace from './src/pages/admin-preview/CalendarWorkspace.jsx';
  import EventManagerDashboard from './src/pages/admin-preview/EventManagerDashboard.jsx';

  const records = ${JSON.stringify(events)};
  const session = { user: { id: 'fixture-super-admin', email: 'fixture-admin@example.invalid' } };
  const scope = { id: window.fixtureMode === 'tenant' ? 'org:fixture' : 'all' };
  const permissions = { role: 'super_admin' };
  window.records = records;
  window.writes = [];
  window.refreshes = 0;
  const client = {
    auth: { getUser: async () => ({ data: { user: session.user } }) },
    async rpc(name) {
      return { data: name === 'account_is_active' || (name === 'is_super_admin' && !window.revoked) };
    },
    from(table) {
      let patch, start = 0, end, filters = [];
      const read = () => {
        const found = (table === 'calendar' ? records : []).filter(row => filters.every(([field, value]) =>
          Array.isArray(value) ? value.includes(row[field]) : row[field] === value));
        if (patch) {
          window.writes.push({ table, patch, filters });
          found.forEach(row => Object.assign(row, patch));
        }
        return found.slice(start, end);
      };
      const query = {
        select: () => query, order: () => query, abortSignal: () => query,
        range: (from, to) => { start = from; end = to + 1; return query; },
        eq: (key, value) => { filters.push([key, value]); return query; },
        in: (key, value) => { filters.push([key, value]); return query; },
        update: value => { patch = value; return query; },
        single: async () => {
          const record = read()[0];
          return { data: window.stale && record ? { ...record, finance_managed: false } : record };
        },
        then: resolve => resolve({ data: read() }),
      };
      return query;
    },
  };
  function Fixture() {
    const [page, go] = useState('events');
    const [rows, setRows] = useState(records.slice());
    return page === 'calendar' ? <MemoryRouter initialEntries={['/admin-preview/calendar?calView=list&calendarEvent=51']}>
      <CalendarWorkspace client={client} session={session} permissions={permissions} scope={scope} scopeId={scope.id} canManageEvents />
    </MemoryRouter> : <EventManagerDashboard client={client} session={session} scopeId={scope.id} events={rows} registrations={[]}
      canReadSnapshots canOpenCalendar canRemoveEvents={window.fixtureMode !== 'reader'} go={go}
      onRefresh={() => { window.refreshes++; setRows(records.slice()); }} />;
  }
  createRoot(document.getElementById('root')).render(<Fixture />);
`;

const remove = 'button[aria-label="Remove Exact fixture event from Event Manager"]';
const confirm = 'dialog[open] button[type=submit]';
const openEvent = 'button[aria-label="Open Exact fixture event"]';

async function clickButton(page, label, selector = 'button') {
  await page.waitForFunction((label, selector) => [...document.querySelectorAll(selector)]
    .find(button => button.textContent.trim() === label && !button.disabled), { polling: 50 }, label, selector);
  await page.evaluate((label, selector) => [...document.querySelectorAll(selector)]
    .find(button => button.textContent.trim() === label && !button.disabled).click(), label, selector);
}

test('Event Manager removal verifies the exact Calendar flag and preserves the Calendar event', async t => {
  const output = await build({ stdin: { contents: browserFixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, format: 'iife', jsx: 'automatic', outfile: 'fixture.js', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'fixture-client', setup(builder) {
      builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'client', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  async function open(mode) {
    const page = await browser.newPage();
    t.after(() => page.isClosed() || page.close());
    page.setDefaultTimeout(8000);
    await page.setRequestInterception(true);
    page.on('request', request => request.abort());
    await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><main id="root" class="ap-root"></main>');
    await page.evaluate(mode => { window.fixtureMode = mode; }, mode);
    await page.addScriptTag({ content: output.outputFiles.find(file => file.path.endsWith('.js')).text });
    await page.waitForSelector(openEvent);
    return page;
  }

  const admin = await open('admin');
  await admin.focus(remove);
  await admin.keyboard.press('Enter');
  await admin.waitForSelector(confirm);
  assert.match(await admin.$eval('dialog[open]', dialog => dialog.innerText), /The event and its records stay on the calendar/);
  await admin.keyboard.press('Escape');
  await admin.waitForSelector('dialog[open]', { hidden: true });
  assert.equal(await admin.$eval(remove, node => node === document.activeElement), true);
  assert.deepEqual(await admin.evaluate(() => window.writes), []);
  await admin.click(remove);
  await admin.waitForSelector(confirm);
  await admin.click(confirm);
  await admin.waitForFunction(() => document.querySelector('dialog[open] [role=status]')?.textContent === 'Removed from Event Manager.');
  await clickButton(admin, 'Done', 'dialog button');
  await admin.waitForSelector(openEvent, { hidden: true });
  await admin.waitForSelector('button[aria-label="Open Other fixture event"]');
  assert.deepEqual(await admin.evaluate(() => window.writes), [
    { table: 'calendar', patch: { finance_managed: false }, filters: [['id', 51], ['finance_managed', true]] },
  ]);
  assert.deepEqual(await admin.evaluate(() => window.records), [{ ...events[0], finance_managed: false }, events[1]]);
  assert.equal(await admin.evaluate(() => window.refreshes), 1);
  await clickButton(admin, 'Calendar & setup');
  await clickButton(admin, 'More actions');
  await clickButton(admin, 'Add to Event Manager');
  assert.match(await admin.$eval('dialog[open]', dialog => dialog.innerText), /Exact fixture event/);

  for (const mode of ['reader', 'tenant']) {
    const denied = await open(mode);
    assert.equal(await denied.$(remove), null);
    assert.deepEqual(await denied.evaluate(() => window.writes), []);
  }

  for (const [reason, message] of [['revoked', 'verified super-admin account'], ['stale', 'This event changed']]) {
    const stale = await open('admin');
    await stale.click(remove);
    await stale.waitForSelector(confirm);
    await stale.evaluate(reason => { window[reason] = true; }, reason);
    await stale.click(confirm);
    await stale.waitForFunction(message => document.querySelector('dialog[open] [role=alert]')?.textContent.includes(message), {}, message);
    assert.deepEqual(await stale.evaluate(() => window.writes), []);
  }
});
