import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixtureUrl = 'http://league-cancellation.fixture.invalid/';
const eventId = '563';
const organisationId = '00000000-0000-4000-8000-000000000063';
const reviewToken = 'b'.repeat(64);
const confirmMethod = 'confirm_native_league_cancellation';
const reviewMethod = 'review_native_league_cancellation';
const refundMethod = 'paystack-refund';
const dialog = 'dialog[open].ap-native-league-cancellation';

const fixture = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter } from 'react-router-dom';
  import { LiveEventCommandCentre } from './src/pages/AdminPreview.jsx';

  const mode = window.mode;
  const team = mode === 'team';
  const platform = team;
  const scopeId = platform ? 'all' : 'org:${organisationId}';
  const user = { id: 'signed-in-manager', email: 'manager@fixture.invalid' };
  const event = { id: ${eventId}, event_name: team ? 'Weekend Team League' : 'Weekend Club League',
    organisation_id: '${organisationId}', is_manual: true, is_league: true, is_visible: true,
    ...(team ? { rankedin_id: 714 } : {}),
    start_date: '2026-12-10', end_date: '2026-12-12' };
  const read = value => {
    const promise = Promise.resolve(value);
    return Object.assign(promise, { abortSignal: () => promise });
  };
  const rounds = [{ number: 1, state: 'completed', pools: [] }, { number: 2,
    state: mode === 'completed' ? 'completed' : 'published', pools: [] }];
  let saved;
  const review = { eventId: '${eventId}', eventName: event.event_name, kind: team ? 'team' : 'club', round: team ? null : 2,
    state: mode === 'completed' ? 'blocked' : 'ready', pendingEntries: 2, approvedEntries: 7,
    paidFees: team ? 0 : 6, startedFees: team ? 0 : 1, legacyEntries: 1,
    reason: mode === 'completed' ? 'The latest Club League round is complete.' : null,
    reviewToken: mode === 'completed' ? null : '${reviewToken}', cancelledAt: null };
  const client = {
    auth: { getUser: async () => ({ data: { user: window.revoked ? { ...user, id: 'changed-manager' } : user } }) },
    from(table) {
      const query = { select: () => query, eq: () => query, order: () => query, range: () => query, abortSignal: () => query,
        single: () => read({ data: table === 'calendar' ? event : null }), then: resolve => read({ data: [] }).then(resolve) };
      return query;
    },
    rpc(name, args) {
      window.calls.push([name, args]);
      if (name === 'can_manage_event' || name === 'account_is_active') return read({ data: true });
      if (name === 'admin_organisation_host_builder') return read({ data: { organisation: { id: '${organisationId}', status: 'approved' },
        event_id: ${eventId}, platform: false } });
      if (name === 'get_native_club_league') return read(team ? { error: { code: '42501' } }
        : { data: { source: 'native', eventId: '${eventId}', revision: 2, promoteCount: 1, rounds } });
      if (name === 'get_native_team_league') return read({ data: { eventId: ${eventId}, revision: 1, state: 'draft', teams: [], fixtures: [],
        rules: { gamesPerFixture: 4, winPoints: 2, drawPoints: 1, lossPoints: 0 } } });
      if (name === '${reviewMethod}' || name === '${confirmMethod}') {
        if (args.p_event !== '${eventId}' || (platform ? 'p_organisation' in args : args.p_organisation !== '${organisationId}')) throw Error('Wrong cancellation scope');
        if (name === '${reviewMethod}') return read({ data: saved || (mode === 'wrong-round' ? { ...review, round: 1 }
          : mode === 'wrong-event' ? { ...review, eventId: '564' } : review) });
        if (args.p_review_token !== '${reviewToken}' || window.stale) return read({ error: { code: '40001' } });
        saved = { ...review, state: 'cancelled', reviewToken: null, reason: args.p_reason, cancelledAt: '2026-12-03T08:30:00Z' };
        return read({ data: saved });
      }
      return read({ data: null });
    },
    functions: { async invoke(name, { body }) {
      window.calls.push([name, body]);
      if (!saved || name !== '${refundMethod}' || body.round_number !== 2 || body.event_id !== '${eventId}') throw Error('Unexpected refund request');
      if (window.refundFailure) return { error: { message: 'The Club League refund service did not respond.' } };
      const hasMore = (window.moreRefundBatches ?? 0) > 0;
      if (hasMore) window.moreRefundBatches--;
      return { data: { eventId: '${eventId}', roundNumber: 2, status: 'needs_attention', processed: 3, processing: 2,
        needsAttention: 1, pending: 1, hasMore } };
    } },
  };
  function Fixture() {
    const [shown, setShown] = useState(event);
    const onRefresh = () => {
      window.refreshed++;
      setShown(saved ? { ...event, event_status: 'cancelled' } : { ...event });
    };
    return <MemoryRouter><div className="ap-root"><div className="ap-app"><div className="ap-main">
      <LiveEventCommandCentre client={client} event={shown} session={{ user }} scopeId={scopeId}
        registrations={[]} divisions={[]} payments={[]} activity={[]} go={() => {}} canManageTeamLeague
        canManagePayments={platform} canCancelHostEvent={!platform && mode !== 'staff'} onRefresh={onRefresh} />
    </div></div></div></MemoryRouter>;
  }
  createRoot(document.getElementById('root')).render(<Fixture />);
`;

const visible = (page, scope, value) => page.waitForFunction((selector, text) =>
  [...document.querySelectorAll(selector)].some(node => node.getClientRects().length && node.textContent.includes(text)),
{ polling: 50 }, scope, value);
async function click(page, scope, label) {
  const button = await page.waitForFunction((selector, name) => [...document.querySelectorAll(selector)].find(node =>
    !node.disabled && node.getClientRects().length && (node.textContent.trim().startsWith(name) || node.getAttribute('aria-label') === name)),
  { polling: 50 }, scope, label);
  await button.asElement().click();
}
const calls = (page, name) => page.evaluate(method => window.calls.filter(call => call[0] === method).map(call => call[1]), name);
const openOptions = page => click(page, 'button', 'Event options');
const openReview = async (page, label = 'Review league cancellation') => {
  await openOptions(page);
  await click(page, '.ap-modal button', label);
};
const confirm = async (page, reason) => {
  if (reason) await page.type(`${dialog} textarea`, reason);
  await page.click(`${dialog} input[type=checkbox]`);
  await click(page, `${dialog} button`, 'Cancel league event');
};

test('Native league cancellation in Event Manager', async t => {
  const built = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false,
    format: 'iife', jsx: 'automatic', outfile: 'league-cancellation-fixture.js', define: { 'import.meta.env': '{}' },
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.svg': 'dataurl' },
    plugins: [{ name: 'local-fixture-client', setup(builder) {
      builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'no-client', namespace: 'fixture' }));
      builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  async function withPage(mode, width, assertions) {
    const page = await browser.newPage();
    const errors = [];
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.setViewport({ width, height: 850 });
      await page.setRequestInterception(true);
      page.on('request', request => request.url() === fixtureUrl
        ? request.respond({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>' })
        : request.abort());
      await page.goto(fixtureUrl);
      await page.evaluate(mode => Object.assign(window, { mode, calls: [], refreshed: 0 }), mode);
      await page.addStyleTag({ content: built.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: built.outputFiles.find(file => file.path.endsWith('.js')).text });
      await visible(page, 'h1', mode === 'team' ? 'Weekend Team League' : 'Weekend Club League');
      await assertions(page);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }

  await t.test('an exact host reviews the latest Club round and can recover a failed refund batch from the saved cancellation', () => withPage('club', 390, async page => {
    await openReview(page);
    await visible(page, dialog, 'Club League · Round 2');
    await visible(page, dialog, 'Paid Club League fees');
    assert.equal(await page.$eval(dialog, node => node.scrollWidth <= node.clientWidth), true);
    assert.deepEqual(await calls(page, confirmMethod), []);
    await page.evaluate(() => { window.refundFailure = true; });
    await confirm(page, 'Venue closed');
    await visible(page, dialog, 'League cancelled');
    await visible(page, `${dialog} [role=alert]`, 'refund service did not respond');
    const scopedRefund = { action: 'process_club_league_cancellation_refunds', event_id: eventId, round_number: 2,
      expected_organisation_id: organisationId };
    assert.deepEqual(await calls(page, confirmMethod), [{ p_event: eventId, p_organisation: organisationId,
      p_review_token: reviewToken, p_reason: 'Venue closed' }]);
    assert.deepEqual(await calls(page, refundMethod), [scopedRefund]);
    await click(page, `${dialog} button`, 'Done');
    assert.equal(await page.evaluate(() => window.refreshed), 1);
    await visible(page, '.ap-event-demo-meta', 'Cancelled');
    await page.evaluate(() => { window.refundFailure = false; window.moreRefundBatches = 1; });
    await openReview(page, 'View league cancellation');
    await visible(page, dialog, 'Venue closed');
    await click(page, `${dialog} button`, 'Process pending refunds');
    await visible(page, `${dialog} [role=status]`, 'Some refunds need Finance follow-up');
    assert.deepEqual(await calls(page, refundMethod), [scopedRefund, scopedRefund, scopedRefund]);
    assert.equal((await calls(page, confirmMethod)).length, 1);
    await click(page, `${dialog} button`, 'Done');
    assert.equal(await page.evaluate(() => window.refreshed), 2);
  }));

  await t.test('a platform administrator cancels the exact linked native Team event without a Club refund request', () => withPage('team', 1280, async page => {
    await openReview(page);
    await visible(page, dialog, 'Team league');
    await confirm(page, 'Weather');
    await visible(page, dialog, 'League cancelled');
    assert.deepEqual(await calls(page, reviewMethod), [{ p_event: eventId }]);
    assert.deepEqual(await calls(page, confirmMethod), [{ p_event: eventId, p_review_token: reviewToken, p_reason: 'Weather' }]);
    assert.deepEqual(await calls(page, refundMethod), []);
  }));

  await t.test('revoked identity and stale server reviews cannot issue a second cancellation or refund', async () => {
    await withPage('club', 1000, async page => {
      await openReview(page);
      await visible(page, dialog, 'Club League · Round 2');
      await page.evaluate(() => { window.revoked = true; });
      await confirm(page, null);
      await visible(page, `${dialog} [role=alert]`, 'Your signed-in account changed');
      assert.deepEqual(await calls(page, confirmMethod), []);
      await click(page, `${dialog} button`, 'Done');
      assert.equal(await page.evaluate(() => window.refreshed), 0);
    });
    await withPage('club', 1000, async page => {
      await openReview(page);
      await visible(page, dialog, 'Club League · Round 2');
      await page.evaluate(() => { window.stale = true; });
      await confirm(page, null);
      await visible(page, `${dialog} [role=alert]`, 'The league changed after review');
      assert.equal(await page.$eval(`${dialog} button[type=submit]`, button => button.disabled), true);
      assert.equal((await calls(page, confirmMethod)).length, 1);
      assert.deepEqual(await calls(page, refundMethod), []);
      await click(page, `${dialog} button`, 'Done');
      assert.equal(await page.evaluate(() => window.refreshed), 1);
    });
  });

  await t.test('mismatched identities, completed rounds and unrelated staff have no confirmation', async () => {
    for (const mode of ['wrong-event', 'wrong-round', 'completed']) await withPage(mode, 960, async page => {
      await openReview(page);
      await visible(page, dialog, mode === 'completed' ? 'The latest Club League round is complete' : 'exact league and round');
      assert.equal(await page.$(`${dialog} button[type=submit]`), null);
      assert.deepEqual(await calls(page, confirmMethod), []);
    });
    await withPage('staff', 960, async page => {
      await visible(page, 'button', 'Manage Club League');
      await openOptions(page);
      await visible(page, '.ap-modal', 'Event options');
      assert.doesNotMatch(await page.$eval('.ap-modal', node => node.textContent), /Review league cancellation|Cancel division|Cancel event/);
      assert.deepEqual(await calls(page, reviewMethod), []);
    });
  });
});
