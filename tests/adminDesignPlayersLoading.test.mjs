import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import ExcelJS from 'exceljs';
import puppeteer from 'puppeteer';

test('Players opens before membership receipts, reads linked records on demand and exports all filtered rows', async t => {
  const { outputFiles } = await build({
    stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import PlayersWorkspace from './src/pages/admin-preview/PlayersWorkspace.jsx';

      const players = Array.from({ length: 1206 }, (_, index) => ({
        id: index + 1, name: index === 0 ? 'Fixture Player' : 'Directory Fixture ' + (index + 1),
        email: 'player-' + (index + 1) + '@example.invalid', approved: true,
        created_at: new Date(Date.UTC(2033, 0, 1 - index)).toISOString(),
      }));
      const paymentRows = players.flatMap(({ id }) => [
        { id: 4 * id, player_id: id, payment_type: 'membership', status: 'success', created_at: '2031-01-01' },
        { id: 4 * id + 1, player_id: id, payment_type: 'full_license', status: 'success', created_at: '2032-01-01' },
        { id: 4 * id + 2, player_id: id, payment_type: 'full_license', status: 'failed', created_at: '2033-01-01' },
      ]);
      paymentRows.push({ id: 1, player_id: 1, event_id: 202, payment_type: 'event_entry_fee',
        status: 'success', amount: 500, created_at: '2032-01-01', reference: 'FIXTURE-OWN-TX' });
      const records = {
        players, payments: paymentRows, clubs: [],
        event_registrations: [{ id: 30, email: players[0].email, event_id: 101, status: 'registered', division: 'Open' }],
        calendar: [{ id: 101, event_name: 'Fixture open' }, { id: 202, event_name: 'Payment-only event' }, { id: 303, event_name: 'Unrelated event' }],
      };
      const fixture = window.fixture = { reads: [], downloads: [] };
      let holdMembership = new Promise(resolve => { fixture.releaseMembership = resolve; });
      const client = { from(table) {
        let rows = records[table], fields;
        const where = {};
        const query = {
          select(value) { fields = value; return query; },
          range(from, to) { rows = rows.slice(from, Math.min(to + 1, from + 100)); return query; },
          order() { return query; },
          abortSignal() { return query; },
          eq(key, value) { where[key] = value; rows = rows.filter(row => row[key] === value); return query; },
          ilike(key, value) { return query.eq(key, value); },
          in(key, values) {
            where[key] = values;
            const allowed = new Set(values.map(String));
            rows = rows.filter(row => allowed.has(String(row[key])));
            return query;
          },
          then(resolve, reject) {
            fixture.reads.push({ table, fields, where, returned: rows.length });
            return (fields === 'player_id,created_at' ? holdMembership : Promise.resolve())
              .then(() => ({ data: rows, error: null })).then(resolve, reject);
          },
        };
        return query;
      } };
      const blobs = new Map();
      const makeUrl = URL.createObjectURL;
      URL.createObjectURL = blob => {
        const url = makeUrl.call(URL, blob);
        blobs.set(url, blob);
        return url;
      };
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) fixture.downloads.push({ filename: this.download, blob: blobs.get(this.href) });
      };
      createRoot(document.getElementById('root')).render(<MemoryRouter>
        <PlayersWorkspace client={client} scopeId="all" session={{ user: { id: 'fixture-admin' } }}
          permissions={{ role: 'super_admin' }} canManageLicences />
      </MemoryRouter>);
    ` },
    bundle: true, jsx: 'automatic', platform: 'browser', format: 'iife', write: false,
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl' },
    define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'synthetic-player-data', setup(builder) {
      builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'supabase', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: 'export const supabase = null; export const isSupabaseConfigured = () => true;',
      }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const url = 'http://localhost/players-loading';
  await page.setRequestInterception(true);
  page.on('request', request => request.url() === url
    ? request.respond({ contentType: 'text/html', body: '<main id="root"></main>' }) : request.abort());
  await page.goto(url);
  await page.addScriptTag({ content: outputFiles[0].text });
  const click = async (selector, label) => {
    await page.waitForFunction((selector, label) => [...document.querySelectorAll(selector)].some(node => node.textContent.trim() === label), {}, selector, label);
    await page.$$eval(selector, (nodes, label) => nodes.find(node => node.textContent.trim() === label).click(), label);
  };
  const reads = () => page.evaluate(() => window.fixture.reads);
  const paymentDates = read => read.fields === 'player_id,created_at';
  const linkedRecords = read => read.table === 'event_registrations' || read.table === 'calendar'
    || (read.table === 'payments' && !paymentDates(read));

  await page.waitForSelector('.pp-player-row');
  await page.waitForFunction(() => window.fixture.reads.some(read => read.fields === 'player_id,created_at'));
  assert.equal(await page.$$eval('.pp-player-row', rows => rows.length), 6);
  assert.match(await page.$eval('.pp-load-status', node => node.textContent), /1,206 accessible profiles/);
  const firstReceipts = (await reads()).filter(paymentDates);
  assert.equal(firstReceipts.length, 1);
  assert.deepEqual(firstReceipts[0].where.player_id, ['1', '2', '3', '4', '5', '6']);
  assert.equal(firstReceipts[0].returned, 12);
  await page.click('button[aria-label="View Fixture Player"]');
  await click('dialog nav button', 'Licences');
  await click('dialog nav button', 'Manage');
  assert.equal((await reads()).filter(linkedRecords).length, 0);

  await page.evaluate(() => window.fixture.releaseMembership());
  await page.waitForFunction(() => document.querySelector('.pp-player-row').textContent.includes('Paid 01 Jan 2032'));
  await click('dialog nav button', 'Payments');
  await page.waitForFunction(() => document.querySelector('dialog .pp-payment-record a')?.textContent.includes('Payment-only event'));
  const afterPayments = (await reads()).filter(linkedRecords);
  assert.deepEqual(afterPayments.filter(read => read.table === 'calendar' && read.returned > 0).map(read => read.where.id), [['101', '202']]);
  await click('dialog nav button', 'Events & teams');
  await page.waitForFunction(() => document.querySelector('dialog .pp-team')?.textContent.includes('Fixture open'));
  assert.equal((await reads()).filter(linkedRecords).length, afterPayments.length);
  await page.click('button[aria-label="Close Player record"]');

  await click('.pp-workspace-tabs button', 'Player directory');
  const search = '.pp-search input';
  await page.waitForSelector(search);
  await page.$eval(search, (input, query) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, 'Directory Fixture');
  await page.waitForFunction(() => document.querySelector('.ap-pagination')?.textContent.includes('1,205 players'));
  assert.equal(await page.$$eval('.pp-player-row', rows => rows.length), 50);
  assert.ok((await reads()).filter(paymentDates).every(read => read.where.player_id.length <= 50));

  await click('.pp-heading button', 'Export Excel');
  await page.waitForFunction(() => window.fixture.downloads.length === 1);
  const workbookBytes = await page.evaluate(async () => [...new Uint8Array(await window.fixture.downloads[0].blob.arrayBuffer())]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(workbookBytes));
  const sheet = workbook.getWorksheet('Players');
  assert.equal(sheet.rowCount, 1206);
  assert.equal(sheet.getRow(1206).getCell(1).value, '1206');
  assert.match(sheet.getRow(1206).getCell(22).value, /01 Jan 2032/);
  const exportReads = (await reads()).filter(paymentDates);
  assert.ok(exportReads.some(read => read.where.player_id.length === 100));
  assert.ok(exportReads.every(read => read.where.player_id));
});
