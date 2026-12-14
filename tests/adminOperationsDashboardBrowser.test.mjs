import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const player = { id: '9223372036854775806', name: 'Exact Fixture Player', created_at: '2026-12-08T08:00:00Z' };
const upcoming = { id: 81, event_name: 'Upcoming Fixture Open', start_date: '2035-05-11', is_visible: true, featured_event: true };
const past = { ...upcoming, id: 82, event_name: 'Past Fixture Open', start_date: '2010-05-11' };
const cancelled = { ...upcoming, id: 83, event_name: 'Cancelled Fixture Open', event_status: 'cancelled' };
const rows = [
  { id: 51, event_id: upcoming.id, full_name: 'Failed payment fixture', division: 'Open', status: 'needs_review',
    payment_status: 'failed', created_at: '2026-12-09T08:00:00Z' },
  { id: 52, event_id: upcoming.id, full_name: 'Recorded paid fixture', status: 'registered', payment_status: 'paid',
    created_at: '2026-12-08T08:00:00Z' },
  { id: 53, event_id: past.id, full_name: 'Past registration fixture', status: 'registered', payment_status: 'paid' },
  { id: 54, event_id: cancelled.id, full_name: 'Cancelled registration fixture', status: 'registered', payment_status: 'paid' },
];

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
  import OperationsDashboard from './src/pages/admin-preview/OperationsDashboard.jsx';

  const user = { id: 'dashboard-fixture-operator', email: 'dashboard@example.invalid' };
  const registrations = ${JSON.stringify(rows)};
  const data = { events: ${JSON.stringify([past, cancelled, upcoming])}, registrations: [] };
  const scope = window.platform ? { id: 'all', label: 'All 4M Padel' } : { id: 'org:fixture', label: 'Fixture organisation' };
  const waitForRegistrations = new Promise(resolve => { window.finishRegistrations = resolve; });
  const counts = { players: 3, clubs: 4, organisations: 5, coach_applications: 6 };
  window.reads = [];
  window.actions = [];

  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    async rpc(name) {
      return { data: name === 'account_is_active' || (name === 'is_super_admin' && window.platform) };
    },
    from(table) {
      let fields, options, from = 0, to, status;
      const filters = {};
      const query = {
        select(value, config) { fields = value; options = config; return query; },
        eq(key, value) { status = [key, value]; return query; },
        in(key, values) { filters[key] = values; return query; },
        range(start, end) { from = start; to = end + 1; return query; },
        order: () => query, not: () => query, limit: () => query, abortSignal: () => query,
        then(resolve, reject) {
          const response = async () => {
            window.reads.push({ table, fields, options, status, filters });
            if (table !== 'event_registrations') {
              return options?.head ? { count: status ? 2 : counts[table] } : { data: [${JSON.stringify(player)}] };
            }
            await waitForRegistrations;
            const matches = registrations.filter(registration => Object.entries(filters).every(([key, values]) => values.includes(registration[key])));
            const data = matches.slice(from, to).map(registration => Object.fromEntries(fields.split(',').map(key => [key, registration[key]])));
            return { data };
          };
          return response().then(resolve, reject);
        },
      };
      return query;
    },
  };

  function Fixture() {
    const location = useLocation();
    const navigate = useNavigate();
    if (location.pathname !== '/admin-preview/home') return <output>{location.pathname + location.search}</output>;
    return <OperationsDashboard client={client} data={data} userName="Fixture" scope={scope} userId={user.id}
      canReadEvents canOpen={page => window.platform || page === 'calendar'} platform={window.platform}
      go={(target, payload) => {
        if (target !== 'payment') throw Error('Unexpected navigation');
        window.actions.push({ target, event: payload.event.id, registration: payload.registration.id });
        navigate('/admin-preview/payment?event=' + payload.event.id + '&registration=' + payload.registration.id);
      }} />;
  }
  createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={['/admin-preview/home']}><Fixture /></MemoryRouter>);
`;

const upcomingSection = 'section[aria-labelledby="dashboard-events-title"]';

test('Operations Dashboard loads upcoming events before registration summaries and scopes network reads', async t => {
  const built = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, format: 'iife', jsx: 'automatic', outfile: 'operations-fixture.js', define: { 'import.meta.env': '{}' } });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  async function open(platform) {
    const page = await browser.newPage();
    t.after(() => page.isClosed() || page.close());
    page.setDefaultTimeout(6500);
    await page.setRequestInterception(true);
    page.on('request', request => request.abort());
    await page.setContent('<main id="root"></main>');
    await page.evaluate(platform => { window.platform = platform; }, platform);
    await page.addScriptTag({ content: built.outputFiles[0].text });
    await page.waitForSelector(`${upcomingSection} li button`);
    return page;
  }

  const admin = await open(true);
  const metricValues = page => page.$$eval('[aria-label="Operations summary"] strong', values => values.map(node => node.textContent));
  const events = await admin.$eval(upcomingSection, section => section.innerText);
  assert.match(events, /Upcoming Fixture Open/);
  assert.doesNotMatch(events, /Past Fixture Open|Cancelled Fixture Open/);
  assert.deepEqual(await metricValues(admin), ['1', '—', '—', '—']);
  assert.match(await admin.$eval('.ap-attention [role="status"]', node => node.textContent), /Checking registrations/);
  const playerRoute = `/admin-preview/players?view=directory&player=${player.id}`;
  const playerLink = `.ap-dashboard-network a[href="${playerRoute}"]`;
  await admin.waitForSelector(playerLink);
  assert.equal(await admin.$eval(playerLink, node => node.textContent), player.name);
  assert.match(await admin.$eval('.ap-dashboard-network', node => node.textContent), /4M network/);

  await admin.evaluate(() => window.finishRegistrations());
  await admin.waitForSelector('.ap-attention-row');
  assert.deepEqual(await metricValues(admin), ['1', '2', '1', '1']);
  assert.match(await admin.$eval('.ap-attention-row', node => node.textContent), /Review payment issue.*Failed payment fixture/);
  const registrationReads = await admin.evaluate(() => window.reads.filter(read => read.table === 'event_registrations'));
  assert.equal(registrationReads.length, 3);
  assert.deepEqual(registrationReads[0].filters, { event_id: [upcoming.id] });
  assert.doesNotMatch(registrationReads[0].fields, /full_name|email/);
  assert.deepEqual(registrationReads.at(-1).filters, { id: [51], event_id: [upcoming.id] });
  await admin.click('.ap-attention-row');
  await admin.waitForSelector('output');
  assert.equal(await admin.$eval('output', node => node.textContent), '/admin-preview/payment?event=81&registration=51');

  const directory = await open(true);
  await directory.waitForSelector(playerLink);
  await directory.click(playerLink);
  await directory.waitForSelector('output');
  assert.equal(await directory.$eval('output', node => node.textContent), playerRoute);

  const scoped = await open(false);
  await scoped.evaluate(() => window.finishRegistrations());
  await scoped.waitForSelector('.ap-attention-row');
  assert.equal(await scoped.$('.ap-dashboard-network'), null);
  assert.deepEqual(await scoped.evaluate(() => [...new Set(window.reads.map(read => read.table))]), ['event_registrations']);
});
