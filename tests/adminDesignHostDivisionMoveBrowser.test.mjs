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
const reviewPayment = 'review_host_manual_payment', confirmPayment = 'record_host_manual_payment';
const reviewPaymentChange = 'review_host_manual_payment_change', confirmPaymentChange = 'confirm_host_manual_payment_change';
const paymentChangeToken = 'e'.repeat(64);
const paymentDialog = 'dialog[open].ap-payment-dialog';
const invitationDialog = 'dialog[open].ap-pair-dialog';
const invitationToken = 'd'.repeat(64);
const invitationReview = 'review_host_directory_invite';
const invitationConfirm = 'confirm_host_directory_invite';
const invitationId = uuid(28);
const url = 'http://host-division-move.fixture.invalid/';
const dialog = 'dialog[open].ap-host-division-move';
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { useState } from 'react';
  import { MemoryRouter } from 'react-router-dom';
  import { LiveEventCommandCentre } from './src/pages/AdminPreview.jsx';

  const mode = window.mode;
  const org = '${organisation}';
  const assigned = mode.startsWith('assigned-');
  const scopeId = assigned ? 'all' : 'org:' + (mode === 'foreign-host' ? '${uuid(99)}' : org);
  const event = { id: 742, event_name: 'Reviewed tournament', organisation_id: org, is_manual: true,
    is_league: mode === 'league', is_quick_event: mode.startsWith('quick'), is_weekly: mode === 'weekly',
    is_visible: true, start_date: '2026-12-10', end_date: '2026-12-12',
    registration_closes_at: ['invite-closed', 'invite-saved-and-closed'].includes(mode) ? '2000-01-01' : null };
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
  let reviewed, moved = false, paymentSaved = null, invitationSaved = null, invitationEmailState = 'pending';
  const paymentChangeMode = mode.startsWith('payment-change') || mode.startsWith('payment-remove');
  const originalPaymentMethod = mode.startsWith('payment-remove') ? 'comp' : 'eft';
  let paymentChanged = false;
  if (paymentChangeMode) {
    registrations.find(row => row.id === '${solo}').payment_status = 'paid';
    paymentSaved = { registrationId: '${solo}', method: originalPaymentMethod };
  }

  if (mode === 'invite-saved-and-closed') {
    Object.assign(registrations.find(row => row.id === '${solo}'), { partner_name: 'Amina Tester', partner_email: 'amina@fixture.invalid' });
    registrations.push(entry('${invitationId}', 'Amina Tester', 'amina@fixture.invalid', 'Solo Entrant', 's@fixture.invalid', 'pending'));
    invitationSaved = { eventId: '742', organisationId: org, registrationId: '${solo}', playerId: '72',
      playerName: 'Solo Entrant', invitedPlayerName: 'Amina Tester', divisionId: '${source}', division: 'Open',
      amountCents: 40000, reviewToken: '${invitationToken}', invitedRegistrationId: '${invitationId}', invited: true };
    invitationEmailState = 'sent';
  }
  const assignedDraw = { id: '${uuid(20)}', event_id: 742, division_id: '${source}', draw_kind: 'main', format: 'knockout',
    status: 'published', updated_at: '2026-12-10T08:30:00Z', tournament_divisions: { name: 'Open', is_active: true } };
  const assignedMatch = { id: '${uuid(21)}', draw_id: assignedDraw.id, round_label: 'Semifinal', stage: 'knockout',
    entry_one_id: '${player}', entry_two_id: '${partner}', status: 'scheduled', court_name: 'Court 1',
    scheduled_start: '2026-12-10T11:00:00Z', scheduled_end: '2026-12-10T11:45:00Z', updated_at: '2026-12-10T08:31:00Z' };
  const assignedEntries = [{ id: '${player}', team_name: 'Pair Alpha' }, { id: '${partner}', team_name: 'Pair Bravo' }];
  const assignedPins = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: window.revoke ? { ...user, id: 'changed-user' } : user } }) },
    from(table) {
      if (table === 'payments' || table === 'payment_refunds' || table === 'admin_sidebar_permissions') {
        window.forbidden.push(table); throw Error('A host requested private Finance data');
      }
      const assignedRows = assigned && { draws: [assignedDraw], draw_matches: [assignedMatch], draw_entries: assignedEntries }[table];
      if (assigned && ['event_play_days', 'native_draw_announcements'].includes(table)) {
        window.forbidden.push(table); throw Error('Assigned staff requested direct admin reads');
      }
      let page = assignedRows || [];
      const query = {
        select: () => query, eq: () => query, in: () => query, order: () => query, abortSignal: () => query,
        range: (start, end) => { page = (assignedRows || []).slice(start, end + 1); return query; },
        single: () => read({ data: table === 'calendar' ? event : assignedRows?.[0] ?? null }),
        then: resolve => read({ data: page }).then(resolve),
      };
      return query;
    },
    rpc(name, args) {
      window.calls.push([name, args]);
      if (name === 'can_manage_event' || name === 'account_is_active') return read({ data: true });
      if (name === 'can_record_assigned_draw_result') return read({ data: mode === 'assigned-court' });
      if (name === 'native_assigned_match_play_days') {
        if (args.p_event_id !== 742 || args.p_draw_id !== assignedDraw.id) throw Error('Wrong assigned court read');
        return read({ data: { eventId: '742', drawId: assignedDraw.id, pinnedBookings: assignedPins, playDays: [
          { play_date: '2026-12-10', start_time: '08:00', end_time: '18:00', courts_count: 2, match_duration_minutes: 45, is_active: true },
        ] } });
      }
      if (name === 'native_save_assigned_match_schedule') {
        if (args.p_event_id !== 742 || args.p_draw_id !== assignedDraw.id || args.p_match_id !== assignedMatch.id
          || args.p_expected_draw !== assignedDraw.updated_at || args.p_expected_match !== assignedMatch.updated_at
          || Object.keys(args.p_changes).join(',') !== 'court_name' || args.p_changes.court_name !== 'Court 2') throw Error('Wrong reviewed booking');
        assignedPins.push({ match_id: assignedMatch.id, court_name: 'Court 2', scheduled_start: assignedMatch.scheduled_start,
          scheduled_end: assignedMatch.scheduled_end });
        assignedMatch.updated_at = '2026-12-10T08:35:00Z';
        return read({ data: { eventId: '742', drawId: assignedDraw.id, matchId: assignedMatch.id, updatedAt: assignedMatch.updated_at, needsSchedulePublication: true } });
      }
      if (name === 'admin_organisation_host_builder') return read({ data: { organisation: { id: org, status: 'approved' }, event_id: 742, platform: false } });
      if (name === 'host_directory_invites_available') {
        return read({ data: mode.startsWith('invite-') && !['invite-denied', 'invite-saved-and-closed'].includes(mode) });
      }
      if (['search_host_directory_invite_players', '${invitationReview}', '${invitationConfirm}',
        'read_host_directory_invite_for_entry', 'read_host_directory_invite_status'].includes(name)) {
        if (args.p_event !== '742' || args.p_organisation !== org) throw Error('Wrong invitation event scope');
        if (name === 'search_host_directory_invite_players') {
          if (args.p_search !== 'Amina' || args.p_registration !== '${solo}') throw Error('Wrong exact directory search');
          return read({ data: [{ id: '72', name: 'Amina Tester', displayDetail: 'Cape Town', email: 'fixture-contact@example.invalid' }] });
        }
        if (name === 'read_host_directory_invite_for_entry') return read({ data: invitationSaved });
        if (name === 'read_host_directory_invite_status') return read({ data: {
          eventId: '742', organisationId: org, reviewToken: '${invitationToken}', state: invitationEmailState,
        } });
        if (args.p_registration !== '${solo}' || args.p_player !== '72') throw Error('Wrong reviewed player');
        const receipt = { eventId: '742', organisationId: org, registrationId: '${solo}', playerId: '72',
          playerName: 'Solo Entrant', invitedPlayerName: 'Amina Tester', divisionId: '${source}', division: 'Open',
          amountCents: mode === 'invite-free' ? 0 : 40000, reviewToken: '${invitationToken}' };
        if (name === '${invitationReview}') {
          if (window.wrongInvitePlayer) receipt.playerId = '73';
          return read({ data: receipt });
        }
        if (args.p_review_token !== '${invitationToken}') throw Error('Wrong reviewed invitation token');
        if (window.staleInvitation) return read({ error: { code: '40001', message: 'The entry changed. Review it again.' } });
        if (!invitationSaved) {
          invitationSaved = { ...receipt, invitedRegistrationId: '${invitationId}', invited: true };
          window.commits++;
          if (window.ambiguous) return read({ status: 0, error: { code: '', message: 'Connection went away' } });
        }
        return read({ data: invitationSaved });
      }
      if (name === 'host_registration_withdrawal_available') {
        return read({ data: ['withdrawal-available', 'payment-published'].includes(mode) });
      }
      if (name === 'host_recorded_manual_entry_payment_statuses') {
        return read({ data: paymentSaved ? [paymentSaved] : [] });
      }
      if (name === 'host_manual_payment_changes_available') {
        return read({ data: paymentChangeMode && !mode.endsWith('disabled') });
      }
      if (name === '${reviewPaymentChange}' || name === '${confirmPaymentChange}') {
        if (args.p_event !== '742' || args.p_organisation !== org || args.p_registration !== '${solo}'
          || args.p_method !== (originalPaymentMethod === 'comp' ? 'remove_comp' : 'cash')) throw Error('Wrong payment change');
        const response = { eventId: '742', organisationId: org, registrationId: '${solo}', playerName: 'Solo Entrant',
          divisionId: '${source}', division: 'Open', method: args.p_method, previousMethod: originalPaymentMethod,
          amountCents: originalPaymentMethod === 'comp' ? 0 : 40000, reviewToken: '${paymentChangeToken}' };
        if (name === '${reviewPaymentChange}') {
          return read({ data: window.wrongPreviousMethod ? { ...response, previousMethod: 'cash' } : response });
        }
        if (args.p_review_token !== '${paymentChangeToken}' || args.p_note !== 'Correct the desk record') {
          throw Error('Payment change was not reviewed');
        }
        if (!paymentChanged) {
          paymentChanged = true;
          paymentSaved = args.p_method === 'remove_comp' ? null : { registrationId: '${solo}', method: args.p_method };
          window.commits++;
          if (window.ambiguous) return read({ error: { message: 'Connection lost', code: '' }, status: 0 });
        }
        return read({ data: { ...response, recorded: true } });
      }
      if (name === 'host_manual_payments_available') {
        if (args.p_event !== '742' || args.p_organisation !== org || Object.keys(args).length !== 2) throw Error('Wrong payment capability scope');
        return read({ data: mode.startsWith('payment-') && mode !== 'payment-denied' });
      }
      if (name === '${reviewPayment}' || name === '${confirmPayment}') {
        if (args.p_event !== '742' || args.p_organisation !== org || args.p_registration !== '${solo}') throw Error('Wrong payment entry');
        const receipt = { eventId: '742', organisationId: org, registrationId: '${solo}', playerName: 'Solo Entrant',
          divisionId: '${source}', division: 'Open', method: args.p_method,
          amountCents: args.p_method === 'comp' ? 0 : 40000, reviewToken: '${token}' };
        if (name === '${reviewPayment}') return read({ data: { ...receipt, divisionId: window.wrongDivision ? '${closed}' : '${source}' } });
        if (args.p_review_token !== '${token}' || !args.p_note.trim()) throw Error('Payment was not reviewed');
        if (window.paymentStale) return read({ error: { code: '40001' } });
        if (!paymentSaved) {
          paymentSaved = { registrationId: args.p_registration, method: args.p_method };
          window.commits++;
          if (window.ambiguous) return read({ error: { message: 'Connection lost', code: '' }, status: 0 });
        }
        return read({ data: { ...receipt, recorded: true } });
      }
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
      if (name === 'send-email' && body.action === 'host_directory_partner_invite') {
        if (Object.keys(body).sort().join(',') !== 'action,eventId,organisationId,reviewToken'
          || body.eventId !== '742' || body.organisationId !== org || body.reviewToken !== '${invitationToken}' || !invitationSaved) throw Error('Unverified email attempt');
        invitationEmailState = mode === 'invite-free' ? 'simulated' : window.retryInviteEmail ? 'sent' : 'pending';
        return { data: { eventId: body.eventId, organisationId: org, reviewToken: body.reviewToken, state: invitationEmailState } };
      }
      if (!moved || name !== 'send-email' || body.action !== 'host_division_move_notices' || body.eventId !== '742'
          || body.organisationId !== org || body.reviewToken !== '${token}') throw Error('Wrong email handoff');
      const counts = window.deliveryDisabled ? { accepted: 0, pending: 2, deliveryDisabled: true }
        : window.retry ? { accepted: 2, pending: 0 } : { accepted: 1, pending: 1 };
      return { data: { eventId: '742', organisationId: org, ...counts } };
    } },
  };
  function Fixture() {
    const [currentEntries, setCurrentEntries] = useState(registrations);
    function refresh() {
      window.refreshed++;
      if (paymentSaved || paymentChanged) setCurrentEntries(registrations.map(entry => entry.id === '${solo}'
        ? { ...entry, payment_status: paymentSaved ? 'paid' : 'pending' } : entry));
      if (invitationSaved) setCurrentEntries([
        ...registrations.map(row => row.id === '${solo}' ? { ...row, partner_name: 'Amina Tester', partner_email: 'amina@fixture.invalid' } : row),
        entry('${invitationId}', 'Amina Tester', 'amina@fixture.invalid', 'Solo Entrant', 's@fixture.invalid', 'pending'),
      ]);
    }
    return <MemoryRouter><main className="ap-root"><div className="ap-app"><div className="ap-main">
    <LiveEventCommandCentre client={client} event={event} session={{ user }} scopeId={scopeId} financeRestricted
      registrations={currentEntries} divisions={divisions} payments={[]} activity={[]} go={() => {}}
      draws={assigned ? [assignedDraw] : ['published', 'payment-published', 'invite-published'].includes(mode) ? [{ id: '${uuid(20)}', event_id: event.id, division_id: '${source}', status: 'published' }] : []}
      canCancelHostEvent={!assigned && mode !== 'staff'} onRefresh={refresh}
      assignedDrawScoring={assigned} canOperateHostDraw={!assigned} canEditHostEvent={!assigned} onOpenTournament={assigned ? undefined : (division, workspace) => { window.returnedTo = [division.id, workspace]; }}
      initialTab={assigned ? 'draws' : mode.startsWith('payment-') || mode.startsWith('invite-') ? 'registrations' : null}
      initialAction={mode.startsWith('payment-') || mode.startsWith('invite-') ? 'manage-tournament-entry' : null}
      initialDivisionId={mode.startsWith('payment-') || mode.startsWith('invite-') ? (mode === 'payment-wrong-route' ? '${target}' : '${source}') : null}
      initialRegistrationId={mode.startsWith('payment-') || mode.startsWith('invite-') || mode === 'drawer' ? '${solo}' : null} />
  </div></div></main></MemoryRouter>;
  }
  createRoot(document.getElementById('root')).render(<Fixture />);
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
      await page.setViewport({ width: ['host', 'payment-published', 'payment-change', 'payment-remove', 'invite-paid', 'assigned-court'].includes(mode) ? 390 : 1080, height: 830 });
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

  const openInvitation = async page => {
    await click(page, '.ap-team-modal button', 'Invite from directory');
    await page.type(invitationDialog + ' input[type=search]', 'Amina');
    await waitText(page, invitationDialog, 'Cape Town');
    assert.doesNotMatch(await page.$eval(invitationDialog, el => el.innerText), /fixture-contact/);
    await click(page, invitationDialog + ' li button', 'Select Amina Tester, Cape Town');
  };
  await t.test('the organiser reviews an exact pair and resumes its saved email without adding a second entry', () => withPage('invite-paid', async page => {
    await openInvitation(page);
    await click(page, invitationDialog + ' button', 'Review invitation');
    await waitText(page, invitationDialog, 'Review partner invitation');
    await waitText(page, invitationDialog, '400,00');
    assert.equal(await page.$eval(invitationDialog, el => el.clientWidth >= el.scrollWidth), true);
    assert.deepEqual(await calls(page, invitationConfirm), []);
    assert.deepEqual(await calls(page, 'send-email'), []);
    await page.evaluate(() => { window.ambiguous = true; });
    await click(page, invitationDialog + ' button', 'Confirm invitation');
    await waitText(page, invitationDialog + ' [role=alert]', 'could not confirm');
    await click(page, invitationDialog + ' button', 'Check and retry invitation');
    await waitText(page, invitationDialog, 'The invitation email is pending.');
    const expected = { p_event: '742', p_organisation: organisation, p_registration: solo, p_player: '72' };
    assert.deepEqual(await calls(page, invitationReview), [expected]);
    assert.deepEqual(await calls(page, invitationConfirm), Array(2).fill({ ...expected, p_review_token: invitationToken }));
    await click(page, invitationDialog + ' button', 'Done');
    const savedRow = await page.waitForFunction(() => [...document.querySelectorAll('button.ap-registration-demo-row')]
      .find(row => row.querySelector('.ap-registration-person b')?.textContent === 'Solo Entrant'));
    await savedRow.asElement().click();
    await click(page, '.ap-team-modal button', 'View partner invitation');
    await waitText(page, invitationDialog, 'The invitation email is pending.');
    assert.equal((await calls(page, 'send-email')).length, 1);
    await page.evaluate(() => { window.retryInviteEmail = true; });
    await click(page, invitationDialog + ' button', 'Check and retry email');
    await waitText(page, invitationDialog, 'accepted by the provider');
    assert.equal(await page.evaluate(() => window.commits), 1);
    assert.deepEqual(await calls(page, 'send-email'), Array(2).fill({
      action: 'host_directory_partner_invite', eventId: '742', organisationId: organisation, reviewToken: invitationToken,
    }));
  }));

  await t.test('free invitations and identity, deadline or published-draw failures have explicit outcomes', async () => {
    await withPage('invite-free', async page => {
      await openInvitation(page);
      await click(page, invitationDialog + ' button', 'Review invitation');
      await waitText(page, invitationDialog, 'Free entry');
      await click(page, invitationDialog + ' button', 'Confirm invitation');
      await waitText(page, invitationDialog, 'Email delivery is disabled here.');
    });
    await withPage('invite-paid', async page => {
      await openInvitation(page);
      await page.evaluate(() => { window.wrongInvitePlayer = true; });
      await click(page, invitationDialog + ' button', 'Review invitation');
      await waitText(page, invitationDialog + ' [role=alert]', 'player or division changed');
      assert.deepEqual(await calls(page, invitationConfirm), []);
      assert.deepEqual(await calls(page, 'send-email'), []);
    });
    for (const mode of ['invite-denied', 'invite-published', 'invite-closed']) await withPage(mode, async page => {
      await waitText(page, '.ap-team-modal', 'Solo Entrant');
      assert.equal(await page.$$eval('.ap-team-modal button', buttons => buttons.some(button => button.textContent.includes('Invite from directory'))), false);
      assert.deepEqual(await calls(page, invitationReview), []);
    });
  });

  await t.test('an organiser can check a saved invitation after registration closes', () => withPage('invite-saved-and-closed', async page => {
    await click(page, '.ap-team-modal button', 'View partner invitation');
    await waitText(page, invitationDialog, 'accepted by the provider');
    assert.deepEqual(await calls(page, invitationConfirm), []);
    assert.deepEqual(await calls(page, 'send-email'), []);
  }));

  const openPayment = async (page, label = 'Record payment', note = 'Desk receipt no. 22') => {
    await click(page, '.ap-team-modal button', label);
    await page.type(paymentDialog + ' textarea', note);
  };
  await t.test('an organiser corrects an EFT receipt to cash and checks the same saved change after connection loss', () => withPage('payment-change', async page => {
    await openPayment(page, 'Edit payment method', 'Correct the desk record');
    await click(page, paymentDialog + ' button', 'Review');
    await waitText(page, paymentDialog, 'EFT → Cash');
    await waitText(page, paymentDialog, '400,00');
    assert.deepEqual(await calls(page, confirmPaymentChange), []);
    await page.evaluate(() => { window.ambiguous = true; });
    await click(page, paymentDialog + ' button', 'Confirm method change');
    await waitText(page, paymentDialog + ' [role=alert]', 'could not verify whether');
    await click(page, paymentDialog + ' button', 'Check and retry');
    await waitText(page, paymentDialog, 'Payment change saved');
    const args = { p_event: '742', p_organisation: organisation, p_registration: solo, p_method: 'cash' };
    assert.deepEqual(await calls(page, reviewPaymentChange), [args]);
    assert.deepEqual(await calls(page, confirmPaymentChange), Array(2).fill({ ...args,
      p_review_token: paymentChangeToken, p_note: 'Correct the desk record' }));
    assert.equal(await page.evaluate(() => window.commits), 1);
    await click(page, paymentDialog + ' button', 'Done');
    await waitText(page, '.ap-registration-demo-row', 'Cash to organiser');
  }));

  await t.test('an organiser removes an exact comp and the roster returns to pending', () => withPage('payment-remove', async page => {
    await openPayment(page, 'Remove complimentary entry', 'Correct the desk record');
    await click(page, paymentDialog + ' button', 'Review');
    await waitText(page, paymentDialog, 'Complimentary ·');
    await waitText(page, paymentDialog, 'returns the player’s payment status to pending');
    await click(page, paymentDialog + ' button', 'Confirm removal');
    await waitText(page, paymentDialog, 'The player’s payment status is pending.');
    await click(page, paymentDialog + ' button', 'Done');
    const row = await page.waitForFunction(() => [...document.querySelectorAll('button.ap-registration-demo-row')]
      .find(row => row.querySelector('.ap-registration-person b')?.textContent === 'Solo Entrant'
        && row.querySelector('.ap-payment-cell')?.textContent.includes('Pending')), { polling: 50 });
    assert.ok(row.asElement());
    assert.equal(await page.evaluate(() => window.refreshed), 1);
  }));

  await t.test('payment changes need both exact receipt readback and host capability', async () => {
    await withPage('payment-change-disabled', async page => {
      await waitText(page, '.ap-team-modal', 'EFT to organiser');
      assert.ok(!(await page.$eval('.ap-team-modal', content => content.textContent.includes('Edit payment method'))));
    });
    await withPage('payment-change', async page => {
      await openPayment(page, 'Edit payment method', 'Correct the desk record');
      await page.evaluate(() => { window.wrongPreviousMethod = true; });
      await click(page, paymentDialog + ' button', 'Review');
      await waitText(page, paymentDialog + ' [role=alert]', 'could not verify');
      assert.deepEqual(await calls(page, confirmPaymentChange), []);
    });
  });

  await t.test('an organiser records cash from Tournament Players after the draw is published', () => withPage('payment-published', async page => {
    await waitText(page, '.ap-team-modal', 'Solo Entrant');
    assert.equal(await page.$$eval('.ap-team-modal button', buttons => buttons.some(button => button.textContent.includes('Withdraw'))), false);
    await openPayment(page);
    await page.select(paymentDialog + ' select', 'cash');
    assert.deepEqual(await calls(page, confirmPayment), []);
    await click(page, paymentDialog + ' button', 'Review');
    await waitText(page, paymentDialog, 'Cash ·');
    await waitText(page, paymentDialog, '400,00');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Review payment record');
    const args = { p_event: '742', p_organisation: organisation, p_registration: solo, p_method: 'cash' };
    assert.deepEqual(await calls(page, reviewPayment), [args]);
    await click(page, paymentDialog + ' button', 'Confirm payment');
    await waitText(page, paymentDialog, 'The entry is marked as paid to the organiser.');
    assert.deepEqual(await calls(page, confirmPayment), [{ ...args, p_review_token: token, p_note: 'Desk receipt no. 22' }]);
    await click(page, paymentDialog + ' button', 'Done');
    assert.equal(await page.evaluate(() => window.refreshed), 1);
    await waitText(page, '.ap-registration-demo-row', 'Cash to organiser');
    await click(page, '.ap-tab-heading button', 'Back to tournament players');
    assert.deepEqual(await page.evaluate(() => window.returnedTo), [source, 'players']);
  }));

  await t.test('the organiser can open a whole-team withdrawal before publication', () => withPage('withdrawal-available', async page => {
    await click(page, '[role=tab]', 'Teams');
    await click(page, '.ap-team-division summary', 'Open');
    const open = await page.waitForFunction(() => [...document.querySelectorAll('.ap-team-row')]
      .find(row => row.textContent.includes('Player Alpha') && row.textContent.includes('Player Bravo'))
      ?.querySelector('.ap-row-actions .is-danger'), { polling: 50 });
    await open.asElement().click();
    await waitText(page, paymentDialog, 'Withdraw');
    await waitText(page, paymentDialog, 'Player Alpha');
    await waitText(page, paymentDialog, 'Player Bravo');
    assert.deepEqual(await calls(page, 'review_host_registration_withdrawal'), []);
  }));

  await t.test('complimentary confirmation safely retries the original reviewed R0 request', () => withPage('payment-linked', async page => {
    await openPayment(page, 'Complimentary entry', 'Sponsor guest');
    assert.equal(await page.$(paymentDialog + ' select'), null);
    await click(page, paymentDialog + ' button', 'Review');
    await waitText(page, paymentDialog, '0,00');
    await page.evaluate(() => { window.ambiguous = true; });
    await click(page, paymentDialog + ' button', 'Confirm complimentary entry');
    await waitText(page, paymentDialog + ' [role=alert]', 'could not verify whether');
    await click(page, paymentDialog + ' button', 'Check and retry');
    await waitText(page, paymentDialog, 'entry is now complimentary');
    const attempts = await calls(page, confirmPayment);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(attempts[0].p_method, 'comp');
    assert.equal(await page.evaluate(() => window.commits), 1);
    await click(page, paymentDialog + ' button', 'Done');
    await waitText(page, '.ap-registration-demo-row', 'Comped');
  }));

  await t.test('foreign division, stale fee and lost authority never leave a payment falsely confirmed', async () => {
    for (const failure of ['wrongDivision', 'paymentStale', 'revoke']) await withPage('payment-linked', async page => {
      await openPayment(page);
      if (failure === 'wrongDivision') await page.evaluate(() => { window.wrongDivision = true; });
      await click(page, paymentDialog + ' button', 'Review');
      if (failure === 'wrongDivision') await waitText(page, paymentDialog + ' [role=alert]', 'could not verify the selected player');
      else {
        await waitText(page, paymentDialog, 'Review payment record');
        await page.evaluate(failure => { window[failure] = true; }, failure);
        await click(page, paymentDialog + ' button', 'Confirm payment');
        await waitText(page, paymentDialog + ' [role=alert]', failure === 'revoke' ? 'signed-in account changed' : 'entry or fee changed');
      }
      assert.equal(await page.evaluate(() => window.commits), 0);
      assert.equal((await calls(page, confirmPayment)).length, Number(failure === 'paymentStale'));
    });
    await withPage('payment-denied', async page => {
      await waitText(page, '.ap-team-modal', 'Solo Entrant');
      assert.equal(await page.$$eval('.ap-team-modal button', buttons => buttons.some(button => button.textContent === 'Record payment')), false);
    });
    await withPage('payment-wrong-route', async page => {
      await waitText(page, '.ap-tab-heading', 'Registrations');
      assert.equal(await page.$('.ap-team-modal'), null);
    });
  });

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

  await t.test('staff with an exact tournament assignment can review and save a single court booking on a phone', async () => {
    await withPage('assigned-court', async page => {
      await click(page, '.ap-heading-actions button', 'Manage matches');
      await waitText(page, paymentDialog, 'Match');
      await click(page, `${paymentDialog} button`, 'Choose a match');
      await click(page, '[role=option]', 'Semifinal');
      await click(page, `${paymentDialog} button`, 'Match court setup');
      const court = `${paymentDialog} input[placeholder="Court 1"]`;
      await page.$eval(court, input => input.select());
      await page.type(court, 'Court 2');
      await click(page, `${paymentDialog} button`, 'Review court changes');
      await waitText(page, paymentDialog, 'Court 2');
      assert.deepEqual(await calls(page, 'native_save_assigned_match_schedule'), []);
      await click(page, `${paymentDialog} button`, 'Confirm draw action');
      await waitText(page, paymentDialog, 'The organiser can publish the updated schedule.');
      assert.equal((await calls(page, 'native_save_assigned_match_schedule')).length, 1);
      assert.deepEqual(await calls(page, 'native_save_reviewed_match_schedule'), []);
      await click(page, `${paymentDialog} button`, 'Done');
      await click(page, '.ap-heading-actions button', 'Manage matches');
      await click(page, `${paymentDialog} button`, 'Choose a match');
      await click(page, '[role=option]', 'Semifinal');
      await waitText(page, paymentDialog, 'This booking is in the schedule draft.');
      await click(page, `${paymentDialog} button`, 'Match court setup');
      assert.equal(await page.$eval(court, input => input.value), 'Court 2');
    });
    await withPage('assigned-denied', async page => {
      await waitText(page, 'h2', 'Competition draws');
      assert.equal(await page.$$eval('.ap-heading-actions button', buttons => buttons.some(button => button.textContent.trim() === 'Manage matches')), false);
      assert.deepEqual(await calls(page, 'native_assigned_match_play_days'), []);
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
