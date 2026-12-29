import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { STANDARD_DIVISIONS } from '../src/components/admin/eventDivisions.js';

const event = {
  id: 81, is_manual: true, is_quick_event: true, is_weekly: false,
  event_name: 'Club Quick Event', slug: 'club-quick-event', organiser_name: 'Fixture host',
  start_date: '2027-04-21', end_date: '2027-04-21', start_time: '09:00', end_time: '14:00',
  registration_closes_at: '2027-04-20T12:00:00Z', venue: 'Fixture courts', max_players: 24,
  payment_method: 'platform', allow_payments: true, entry_fee: 125, default_match_format: 'Americano',
};
const existing = [
  { id: 'archive', event_id: event.id, name: 'Cancelled Open', is_active: false, cancelled_at: '2027-03-11T10:00:00Z', sort_order: 1 },
  { id: 'ladies', event_id: event.id, name: 'Ladies Open', is_active: true, entry_fee: 150, format: 'Round Robin', sort_order: 5 },
  { id: 'mixed', event_id: event.id, name: 'Mixed Open', is_active: true, entry_fee: 125, format: 'Americano', sort_order: 2 },
];

test('the platform Quick Event editor saves divisions separately from event details', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'fixture-database', setup(builder) {
      builder.onLoad({ filter: /\/supabaseClient\.[jt]s$/ }, () => ({
        contents: 'export const supabase = window.client, isSupabaseConfigured = () => true;',
      }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import EventEditingDialog from './src/pages/admin-preview/EventEditingDialog.jsx';
      function App() {
        const [open, setOpen] = useState(true);
        return open && <EventEditingDialog event={window.eventRecord} session={{ user: window.actor }}
          onClose={result => { window.closeResult = result; setOpen(false); }} />;
      }
      createRoot(document.getElementById('app')).render(<App />);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());

  async function open(t, eventRecord, divisions) {
    const page = await browser.newPage();
    t.after(() => page.close());
    page.setDefaultTimeout(6500);
    await page.setViewport({ width: 390, height: 740 });
    await page.setContent('<!doctype html><div id="app" class="ap-root"></div>');
    await page.evaluate((record, rows) => {
      window.eventRecord = record;
      window.actor = { id: 'staff', email: 'staff@example.test' };
      window.divisions = rows;
      window.writes = [];
      window.client = {
        auth: { getUser: async () => ({ data: { user: window.actor } }) },
        from(table) {
          let records = table === 'calendar' ? [window.eventRecord]
            : table === 'tournament_divisions' ? window.divisions
            : table === 'admin_sidebar_permissions' ? [{ email: window.actor.email, role: 'super_admin' }] : [];
          const data = () => ({ data: structuredClone(records) });
          return {
            select() { return this; },
            eq(key, value) { records = records.filter(row => row[key] === value); return this; },
            not() { return this; },
            order() { return this; },
            limit() { return this; },
            abortSignal() { return this; },
            range(start, end) { return { data: structuredClone(records.slice(start, end + 1)) }; },
            single() { return { data: structuredClone(records[0]) }; },
            maybeSingle() { return this.single(); },
            then(resolve, reject) { return Promise.resolve(data()).then(resolve, reject); },
            update(changes) {
              window.writes.push({ table, operation: 'update', changes });
              return this;
            },
            insert(value) {
              const inserted = Array.isArray(value) ? value : [value];
              window.writes.push({ table, operation: 'insert', inserted });
              const added = inserted.map(row => ({ id: 'new-division', ...row }));
              window.divisions.push(...added);
              records = added;
              return this;
            },
          };
        },
      };
    }, eventRecord, divisions);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    t.after(() => assert.deepEqual(pageErrors, []));
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.waitForFunction(name => document.querySelector('#quick-event-event-name')?.value === name, {}, eventRecord.event_name);
    return page;
  }

  async function selectDivision(page, selector, name) {
    await page.click(selector + ' + .ap-select-trigger');
    await page.type('.ap-select-popover.is-open input', name);
    await page.keyboard.press('Enter');
    await page.waitForFunction((selector, name) => document.querySelector(selector).value === name, {}, selector, name);
  }

  await t.test('the primary division keeps its custom name until a different division is chosen', async t => {
    const page = await open(t, event, [existing[2], { ...existing[1], name: '  LADIES OPEN  ' }]);
    await page.click('[data-tour-tab="Event setup"]');
    const field = '#quick-event-division';
    assert.equal(await page.$eval(field, node => node.value), 'Mixed Open');
    assert.ok(await page.$eval(field, node => [...node.options].find(o => o.value === 'Ladies Open').disabled));
    await selectDivision(page, field, 'Boys U16');
    await selectDivision(page, field, 'Mixed Open');
    await page.click('[data-tour-tab="Review & save"]');
    await page.click('[data-tour="quick-save"]');
    await page.waitForSelector('#quick-event-success-title');
    const changes = await page.evaluate(() => window.writes.find(w => w.table === 'tournament_divisions').changes);
    assert.equal(changes.name, 'Mixed Open');
    assert.ok(!('gender' in changes) && !('age_category' in changes));
  });

  await t.test('changing the primary division saves the selected division and its age group', async t => {
    const page = await open(t, event, [{ ...existing[2], name: 'Open' }]);
    await page.click('[data-tour-tab="Event setup"]');
    assert.equal(await page.$eval('#quick-event-division', node => node.value), 'Open');
    await selectDivision(page, '#quick-event-division', 'Girls U18');
    await page.click('[data-tour-tab="Review & save"]');
    await page.click('[data-tour="quick-save"]');
    await page.waitForSelector('#quick-event-success-title');
    const changes = await page.evaluate(() => window.writes.find(w => w.table === 'tournament_divisions').changes);
    assert.deepEqual([changes.name, changes.gender, changes.age_category], ['Girls U18', 'Ladies', 'Junior']);
  });

  await t.test('adding to a paid event preserves the stored event and divisions', async t => {
    const page = await open(t, event, existing);
    await page.type('#quick-event-event-name', ' draft rename');
    assert.match(await page.$eval('#quick-event-event-name', node => node.value), /draft rename$/);
    await page.locator('::-p-aria(Add division)').click();
    for (const name of ['Cancelled Open', 'Ladies Open', 'Mixed Open']) {
      await page.waitForFunction(name => [...document.querySelectorAll('li')].some(row => row.textContent.includes(name)), {}, name);
    }
    const field = '#quick-add-division-name';
    assert.equal(await page.$eval(field, node => node.value), '');
    assert.ok(await page.$eval(field, node => [...node.options].find(o => o.value === 'Ladies Open').disabled));
    await page.locator('::-p-aria(Save division)').click();
    await page.waitForSelector('#quick-add-division-name + [aria-invalid="true"]');
    assert.deepEqual(await page.evaluate(() => window.writes), []);

    await selectDivision(page, field, "Men's Open");
    await page.select('#quick-add-division-format', 'Knockout');
    await page.locator('#quick-add-division-fee').fill('180.50');
    await page.locator('::-p-aria(Save division)').click();
    await page.waitForFunction(() => window.closeResult?.refresh === true);

    const [writes, divisions, savedEvent] = await page.evaluate(() => [window.writes, window.divisions, window.eventRecord]);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].table, 'tournament_divisions');
    assert.equal(writes[0].operation, 'insert');
    assert.equal(writes[0].inserted.length, 1);
    const [added] = writes[0].inserted;
    assert.deepEqual([added.event_id, added.name, added.format, added.entry_fee, added.sort_order, added.is_active],
      [event.id, "Men's Open", 'Knockout', 180.5, 6, true]);
    assert.deepEqual([added.gender, added.age_category], ['Men', 'Open']);
    assert.deepEqual(divisions.slice(0, -1), existing);
    assert.deepEqual(savedEvent, event);
  });

  await t.test('a free event can add its first division', async t => {
    const page = await open(t, { ...event, payment_method: 'free', allow_payments: false }, []);
    await page.locator('::-p-aria(Add division)').click();
    assert.match(await page.$eval('main', node => node.textContent), /No divisions yet/);
    assert.equal(await page.$('#quick-add-division-fee'), null);
    assert.deepEqual(await page.$eval('#quick-add-division-name', node => [...node.options].map(o => o.value)), ['', ...STANDARD_DIVISIONS]);
    await selectDivision(page, '#quick-add-division-name', 'Ladies Advanced');
    await page.locator('::-p-aria(Save division)').click();
    await page.waitForFunction(() => window.closeResult?.refresh === true);
    const divisions = await page.evaluate(() => window.divisions);
    assert.equal(divisions.length, 1);
    assert.deepEqual([divisions[0].name, divisions[0].entry_fee, divisions[0].sort_order], ['Ladies Advanced', 0, 0]);
  });

  await t.test('a division change after opening blocks the stale add', async t => {
    const page = await open(t, event, existing);
    await page.locator('::-p-aria(Add division)').click();
    await page.evaluate(() => { window.divisions[1].entry_fee = 175; });
    await selectDivision(page, '#quick-add-division-name', "Men's Open");
    await page.locator('::-p-aria(Save division)').click();
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent.includes('Divisions changed since opening'));
    assert.deepEqual(await page.evaluate(() => window.writes), []);
  });
});
