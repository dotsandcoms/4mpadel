import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter, useLocation } from 'react-router-dom';
  import { ReviewNotifications } from './src/pages/admin-preview/ReviewNavigationDialogs.jsx';

  const root = createRoot(document.getElementById('root'));
  function Screen({ adminAccountId, allowed }) {
    const [open, setOpen] = useState(true);
    const location = useLocation();
    return <>
      <output id="location">{location.pathname}{location.search}</output>
      {open && <ReviewNotifications adminAccountId={adminAccountId}
        canOpen={destination => allowed.includes(destination)}
        go={destination => window.destinations.push(destination)} onClose={() => setOpen(false)} />}
    </>;
  }
  let opening = 0;
  window.openNotifications = (adminAccountId, allowed) => root.render(
    <MemoryRouter key={++opening} initialEntries={['/admin-preview/events']}>
      <Screen adminAccountId={adminAccountId} allowed={allowed} />
    </MemoryRouter>
  );
`;

const database = `
  export const supabase = {
    from(table) {
      const predicates = [];
      const query = {};
      for (const name of ['select', 'eq', 'not', 'or', 'order', 'limit', 'in']) {
        query[name] = (...args) => { predicates.push([name, ...args]); return query; };
      }
      query.abortSignal = () => query;
      query.then = (resolve, reject) => {
        window.reads.push({ table, predicates });
        const date = '2026-12-05T10:00:00Z';
        const records = {
          calendar: window.pendingEvents,
          events: [{ id: 91, title: 'Fixture event feed', created_at: date }],
          payments: [{ id: 177, amount: 500, created_at: date }],
          players: [],
        };
        const data = records[table] || [];
        return Promise.resolve({ data, count: data.length }).then(resolve, reject);
      };
      return query;
    },
  };
`;

test('the platform feed opens exact approval links and keeps permitted activity destinations', async t => {
  const { outputFiles } = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() },
    bundle: true, write: false, jsx: 'automatic',
    plugins: [{
      name: 'local-approval-feed',
      setup(builder) {
        builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'db', namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: database }));
      },
    }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setRequestInterception(true);
  page.on('request', request => { void request.abort(); });
  await page.setContent('<div id="root"></div>');
  await page.evaluate(() => {
    window.reads = [];
    window.destinations = [];
    window.pendingEvents = [{ id: 741, event_name: 'Fixture pending approval', organisations: { name: 'Fixture host' } }];
  });
  await page.addScriptTag({ content: outputFiles[0].text });

  await page.evaluate(() => window.openNotifications(null, ['organisations', 'calendar']));
  await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('No recent notifications.'), { polling: 50 });
  assert.deepEqual(await page.evaluate(() => window.reads), []);

  await page.evaluate(() => window.openNotifications('platform-fixture', ['organisations', 'calendar']));
  const approvalLink = 'dialog[open] a[href="/admin-preview/calendar?calView=approvals&reviewEvent=741"]';
  await page.waitForSelector(approvalLink);
  const feed = await page.$eval('dialog[open]', node => node.textContent);
  assert.match(feed, /Event pending approval/);
  assert.match(feed, /Fixture pending approval · Fixture host/);
  assert.match(feed, /Fixture event feed/);
  assert.doesNotMatch(feed, /New Payment Received/);
  const queue = await page.evaluate(() => window.reads.find(read => read.table === 'calendar'));
  assert.ok(queue.predicates.some(predicate => predicate.join('|') === 'eq|sanction_status|pending'));
  assert.ok(queue.predicates.some(predicate => predicate.join('|') === 'not|organisation_id|is|'));
  assert.ok(queue.predicates.some(predicate => predicate.join('|') === 'or|event_status.is.null,event_status.neq.cancelled'));

  await page.evaluate(() => {
    window.pendingEvents = [];
    window.dispatchEvent(new Event('organisation-event-reviewed'));
  });
  await page.waitForSelector('dialog[open] a', { hidden: true });
  await page.evaluate(() => [...document.querySelectorAll('dialog[open] button')]
    .find(button => button.textContent.trim() === 'Open calendar').click());
  assert.deepEqual(await page.evaluate(() => window.destinations), ['calendar']);
  await page.evaluate(() => {
    window.pendingEvents = [{ id: 741, event_name: 'Fixture pending approval' }];
    window.openNotifications('platform-fixture', ['calendar']);
  });
  await page.waitForSelector(approvalLink);
  await page.focus(approvalLink);
  await page.keyboard.press('Enter');
  await page.waitForSelector('dialog[open]', { hidden: true });
  await page.waitForFunction(() => document.querySelector('#location')?.textContent
    === '/admin-preview/calendar?calView=approvals&reviewEvent=741', { polling: 50 });
  assert.deepEqual(errors, []);
});
