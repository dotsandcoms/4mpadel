import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const compatibility = new Set(JSON.parse(await readFile(new URL('../admin-review-compat/paths.json', import.meta.url), 'utf8')));
const uuid = number => `40000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const organisation = uuid(1), source = uuid(2), target = uuid(3), closed = uuid(4);
const player = uuid(11), partner = uuid(12), solo = uuid(13), reserved = uuid(14);
const token = 'c'.repeat(64);
const availabilityAction = 'host_division_moves_available';
const reviewAction = 'review_host_division_move', confirmAction = 'confirm_host_division_move';
const url = 'http://host-division-move.fixture.invalid/';
const dialog = 'dialog[open].ap-host-division-move';
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter } from 'react-router-dom';
  import { LiveEventCommandCentre } from './src/pages/AdminPreview.jsx';

  const mode = window.mode;
  const org = '${organisation}';
  const scopeId = 'org:' + (mode === 'foreign-host' ? '${uuid(99)}' : org);
  const event = { id: 742, event_name: 'Reviewed tournament', organisation_id: org, is_manual: true,
    is_league: mode === 'league', is_quick_event: mode.startsWith('quick'), is_weekly: mode === 'weekly',
    is_visible: true, start_date: '2026-12-10', end_date: '2026-12-12' };
  const user = { id: 'signed-in-operator', email: 'operator@fixture.invalid' };
  const divisions = [
    { id: '${source}', name: 'Open', entry_fee: 400, is_active: true },
    { id: '${target}', name: 'Premier', entry_fee: 500, is_active: true },
    { id: '${closed}', name: 'Closed', entry_fee: 100, is_active: false },
  ].filter(division => mode !== 'quick-single' || division.id === '${source}').map(division => ({ ...division, event_id: event.id }));
  const entry = (id, name, email, partnerName, partnerEmail, paymentStatus) => ({
    id, event_id: event.id, division_id: '${source}', division: 'Open', full_name: name,
    email, partner_name: partnerName, partner_email: partnerEmail, payment_status: paymentStatus, status: 'registered',
  });
  const registrations = [
    entry('${player}', 'Player Alpha', 'a@fixture.invalid', 'Player Bravo', 'b@fixture.invalid', 'paid'),
    entry('${partner}', 'Player Bravo', 'b@fixture.invalid', 'Player Alpha', 'a@fixture.invalid', 'pending'),
    entry('${solo}', 'Solo Entrant', 's@fixture.invalid', null, null, 'pending'),
    entry('${reserved}', 'Reserved Partner', 'r@fixture.invalid', 'Vacant Partner', 'vacant@fixture.invalid', 'pending'),
  ];
  const read = value => {
    const promise = Promise.resolve(value);
    return Object.assign(promise, { abortSignal: () => promise });
  };
  let reviewed, moved = false;
  const client = {
    auth: { getUser: async () => ({ data: { user: window.revoke ? { ...user, id: 'changed-user' } : user } }) },
    from(table) {
      if (table === 'payments' || table === 'payment_refunds' || table === 'admin_sidebar_permissions') {
        window.forbidden.push(table); throw Error('A host requested private Finance data');
      }
      const query = {
        select: () => query, eq: () => query, in: () => query, order: () => query, range: () => query, abortSignal: () => query,
        single: () => read({ data: table === 'calendar' ? event : null }), then: resolve => read({ data: [] }).then(resolve),
      };
      return query;
    },
    rpc(name, args) {
      window.calls.push([name, args]);
      if (name === 'can_manage_event' || name === 'account_is_active') return read({ data: true });
      if (name === 'admin_organisation_host_builder') return read({ data: { organisation: { id: org, status: 'approved' }, event_id: 742, platform: false } });
      if (name === '${availabilityAction}') {
        if (args.p_event !== '742' || args.p_organisation !== org || Object.keys(args).length !== 2) throw Error('Wrong capability scope');
        return read({ data: !['staff', 'foreign-host', 'league', 'no-capability'].includes(mode) });
      }
      if (name !== '${reviewAction}' && name !== '${confirmAction}') return read({ data: null });
      if (args.p_event !== '742' || args.p_organisation !== org || args.p_target !== '${target}') throw Error('Wrong event scope');
      if (name === '${reviewAction}') {
        reviewed = args;
        return read({ data: {
          eventId: '742', organisationId: org,
          source: { id: '${source}', name: 'Open', feeCents: 40000 },
          target: { id: window.foreign ? '${closed}' : '${target}', name: 'Premier', feeCents: 50000 },
          entries: args.p_entries.map(id => {
            const row = registrations.find(entry => entry.id === id);
            return { id, name: row.full_name, status: row.status, paymentStatus: row.payment_status, nextPaymentStatus: 'pending' };
          }), reviewToken: '${token}',
        } });
      }
      if (args.p_review_token !== '${token}' || window.stale) return read({ error: { code: '40001' } });
      if (JSON.stringify(reviewed.p_entries) !== JSON.stringify(args.p_entries)) throw Error('Wrong entry move');
      if (!moved) {
        moved = true;
        window.commits++;
        if (window.ambiguous) return read({ status: 0, error: { code: '', message: 'Connection interrupted' } });
      }
      return read({ data: {
        eventId: '742', organisationId: org,
        source: { id: '${source}', name: 'Open', feeCents: 40000 }, target: { id: '${target}', name: 'Premier', feeCents: 50000 },
        entries: args.p_entries.map(id => {
          const row = registrations.find(entry => entry.id === id);
          return { id, name: row.full_name, status: row.status, paymentStatus: row.payment_status, nextPaymentStatus: 'pending' };
        }), reviewToken: '${token}', moved: true,
      } });
    },
    functions: { async invoke(name, { body }) {
      window.calls.push([name, body]);
      if (!moved || name !== 'send-email' || body.action !== 'host_division_move_notices' || body.eventId !== '742'
          || body.organisationId !== org || body.reviewToken !== '${token}') throw Error('Wrong email handoff');
      const counts = window.deliveryDisabled ? { accepted: 0, pending: 2, deliveryDisabled: true }
        : window.retry ? { accepted: 2, pending: 0 } : { accepted: 1, pending: 1 };
      return { data: { eventId: '742', organisationId: org, ...counts } };
    } },
  };
  createRoot(document.getElementById('root')).render(<MemoryRouter><main className="ap-root"><div className="ap-app"><div className="ap-main">
    <LiveEventCommandCentre client={client} event={event} session={{ user }} scopeId={scopeId} financeRestricted
      registrations={registrations} divisions={divisions} payments={[]} activity={[]} go={() => {}}
      draws={mode === 'published' ? [{ id: '${uuid(20)}', event_id: event.id, division_id: '${source}', status: 'published' }] : []}
      canCancelHostEvent={mode !== 'staff'} onRefresh={() => window.refreshed++}
      initialRegistrationId={mode === 'drawer' ? '${solo}' : null} />
  </div></div></main></MemoryRouter>);
`;

const waitText = (page, selector, text) => page.waitForFunction((selector, text) =>
  [...document.querySelectorAll(selector)].some(node => node.getClientRects().length && node.textContent.includes(text)),
{ polling: 50 }, selector, text);
async function click(page, selector, title) {
  const button = await page.waitForFunction((selector, title) => [...document.querySelectorAll(selector)].find(node =>
    !node.disabled && node.getClientRects().length && (node.textContent.trim().startsWith(title) || node.getAttribute('aria-label') === title)),
  { polling: 50 }, selector, title);
  await button.asElement().click();
}
const calls = (page, method) => page.evaluate(method => window.calls.filter(([name]) => method === name).map(([, args]) => args), method);

test('reviewed host division moves use exact entries without Finance access', async t => {
  const built = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false,
    format: 'iife', jsx: 'automatic', outfile: 'host-move-fixture.js', define: { 'import.meta.env': '{}' },
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.svg': 'dataurl' },
    plugins: [{ name: 'local-fixture', setup(builder) {
      builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'none', namespace: 'fixture' }));
      builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;' }));
      builder.onLoad({ filter: /\.[jt]sx?$/, namespace: 'file' }, async ({ path }) => {
        const source = relative(process.cwd(), path).split(sep).join('/');
        if (!compatibility.has(source)) return;
        return {
          contents: await readFile(new URL('../admin-review-compat/' + source, import.meta.url), 'utf8'),
          loader: source.endsWith('.jsx') ? 'jsx' : 'js',
        };
      });
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  async function withPage(mode, assertions) {
    const page = await browser.newPage(), errors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.setViewport({ width: mode === 'host' ? 390 : 1080, height: 830 });
      await page.setRequestInterception(true);
      page.on('request', request => request.url() === url
        ? request.respond({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>' })
        : request.abort());
      await page.goto(url);
      await page.evaluate(mode => Object.assign(window, { mode, calls: [], refreshed: 0, commits: 0, forbidden: [] }), mode);
      await page.addStyleTag({ content: built.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: built.outputFiles.find(file => file.path.endsWith('.js')).text });
      await waitText(page, 'h1', 'Reviewed tournament');
      await assertions(page);
      assert.deepEqual(errors, []);
      assert.deepEqual(await page.evaluate(() => window.forbidden), []);
    } catch (error) {
      const diagnostic = await page.evaluate(() => ({ dialogs: [...document.querySelectorAll('dialog')].map(node => ({
        open: node.open, classes: node.className, text: node.textContent.slice(0, 240),
      })), focus: document.activeElement?.textContent?.trim().slice(0, 120) }));
      throw new Error(`${error.message} ${JSON.stringify({ errors, ...diagnostic })}`, { cause: error });
    } finally { await page.close(); }
  }
  const review = async page => {
    await page.select(`${dialog} select`, target);
    await click(page, `${dialog} button`, 'Review move');
  };
  const pairMove = async page => {
    await click(page, '[role=tab]', 'Teams');
    await click(page, '.ap-team-division summary', 'Open');
    await waitText(page, '.ap-team-row', 'Reserved Partner');
    assert.equal(await page.$$eval('.ap-team-row', rows => rows.find(row => row.textContent.includes('Reserved Partner'))
      .querySelector('.ap-row-actions').textContent.includes('Move')), false);
    const move = await page.waitForFunction(() => [...document.querySelectorAll('.ap-team-row')]
      .find(row => row.textContent.includes('Player Alpha') && row.textContent.includes('Player Bravo'))
      ?.querySelector('.ap-row-actions button'), { polling: 50 });
    await move.asElement().evaluate(button => { button.focus(); button.click(); });
    await waitText(page, dialog, 'Player Alpha');
    await waitText(page, dialog, 'Player Bravo');
  };

  await t.test('reviewed whole-team fee changes survive an email retry without repeating the committed move', () => withPage('host', async page => {
    await pairMove(page);
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'SELECT');
    assert.deepEqual(await page.$$eval(`${dialog} option`, options => options.map(option => option.value)), ['', target]);
    assert.deepEqual(await calls(page, reviewAction), []);
    await review(page);
    await waitText(page, dialog, 'Paid → Pending');
    await waitText(page, dialog, 'Verified payments carry over as entry credit');
    await waitText(page, dialog, 'Both players stay paired');
    const rendered = await page.$eval(dialog, node => node.innerText);
    assert.doesNotMatch(rendered, /@fixture\.invalid|original receipt|provider reference/i);
    assert.deepEqual(await calls(page, confirmAction), []);
    assert.equal(await page.$eval(dialog, node => node.clientWidth >= node.scrollWidth), true);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Review division and fees');
    const args = { p_event: '742', p_organisation: organisation, p_entries: [player, partner], p_target: target };
    assert.deepEqual(await calls(page, reviewAction), [args]);
    await click(page, `${dialog} button`, 'Confirm move');
    await waitText(page, dialog, 'Team moved to Premier');
    await waitText(page, dialog, '1 email is pending');
    await page.evaluate(() => { window.retry = true; });
    await click(page, `${dialog} button`, 'Retry email');
    await waitText(page, dialog, '2 division-change emails accepted by the provider');
    assert.deepEqual(await calls(page, confirmAction), [{ ...args, p_review_token: token }]);
    assert.deepEqual(await calls(page, 'send-email'), Array(2).fill({ action: 'host_division_move_notices', eventId: '742', organisationId: organisation, reviewToken: token }));
    await click(page, `${dialog} button`, 'Done');
    assert.equal(await page.evaluate(() => window.refreshed), 1);
  }));

  await t.test('an ambiguous confirmation retries only the reviewed move and queues preview notices without delivery', () => withPage('host', async page => {
    await pairMove(page);
    await review(page);
    await waitText(page, dialog, 'Review division and fees');
    await page.evaluate(() => { window.ambiguous = true; window.deliveryDisabled = true; });
    await click(page, `${dialog} button`, 'Confirm move');
    await waitText(page, `${dialog} [role=alert]`, 'could not confirm whether the move was saved');
    assert.deepEqual(await calls(page, 'send-email'), []);
    await click(page, `${dialog} button`, 'Retry same move');
    await waitText(page, dialog, 'Team moved to Premier');
    await waitText(page, dialog, 'Email delivery is disabled in this preview');
    const attempts = await calls(page, confirmAction);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(await page.evaluate(() => window.commits), 1);
    assert.equal((await calls(page, 'send-email')).length, 1);
    assert.equal(await page.$$eval(`${dialog} button`, buttons => buttons.some(button => button.textContent === 'Retry email')), false);
  }));

  await t.test('direct solo rows and exact registration drawers both open a single-player preview', async () => {
    await withPage('solo', async page => {
      await click(page, '[role=tab]', 'Solo entries');
      await click(page, '.ap-attention-list button', 'Move Solo Entrant to another division');
      await review(page);
      await waitText(page, dialog, 'Review division and fees');
      assert.deepEqual((await calls(page, reviewAction))[0].p_entries, [solo]);
      await click(page, `${dialog} button`, 'Cancel');
      assert.equal(await page.evaluate(() => window.refreshed), 0);
    });
    await withPage('drawer', async page => {
      await click(page, '.ap-team-modal button', 'Move');
      await review(page);
      await waitText(page, dialog, 'Review division and fees');
      assert.deepEqual((await calls(page, reviewAction))[0].p_entries, [solo]);
    });
  });

  await t.test('wrong receipts, stale reviews and changed users cannot send notices or repeat a move', async () => {
    for (const fault of ['foreign', 'stale', 'revoke']) await withPage('host', async page => {
      await pairMove(page);
      if (fault === 'foreign') await page.evaluate(() => { window.foreign = true; });
      await review(page);
      if (fault === 'foreign') await waitText(page, `${dialog} [role=alert]`, 'did not verify');
      else {
        await waitText(page, dialog, 'Review division and fees');
        await page.evaluate(fault => { window[fault] = true; }, fault);
        await click(page, `${dialog} button`, 'Confirm move');
        await waitText(page, `${dialog} [role=alert]`, fault === 'stale' ? 'reviewed players, fees or draw changed' : 'signed-in account changed');
      }
      assert.equal((await calls(page, confirmAction)).length, Number(fault === 'stale'));
      assert.deepEqual(await calls(page, 'send-email'), []);
      assert.equal(await page.$$eval(`${dialog} button`, buttons => buttons.some(button => button.textContent === 'Retry same move')), false);
    });
  });

  await t.test('quick and weekly manual events with a second active division can be reviewed', async () => {
    for (const mode of ['quick', 'weekly']) await withPage(mode, async page => {
      await pairMove(page);
      await review(page);
      await waitText(page, dialog, 'Review division and fees');
      assert.deepEqual((await calls(page, reviewAction))[0].p_entries, [player, partner]);
      assert.deepEqual(await calls(page, confirmAction), []);
    });
  });

  await t.test('unrelated, non-tournament and published draw contexts do not expose host moves', async () => {
    for (const mode of ['staff', 'foreign-host', 'league', 'published', 'quick-single', 'no-capability']) await withPage(mode, async page => {
      await click(page, '[role=tab]', 'Teams');
      await waitText(page, '.ap-team-row', 'Player Alpha');
      assert.equal(await page.$$eval('.ap-team-row button', buttons => buttons.some(button => button.textContent.trim() === 'Move')), false);
      assert.deepEqual(await calls(page, reviewAction), []);
    });
  });
});
