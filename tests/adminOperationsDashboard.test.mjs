import assert from 'node:assert/strict';
import test from 'node:test';
import { readDashboardEvents, readDashboardPlayerTrend, readDashboardRegistrations, selectDashboardEvents, summariseDashboardRegistrations } from '../src/pages/admin-preview/operationsDashboard.js';
import { canOpenReviewPage, previewScopes } from '../src/pages/admin-preview/access.js';
import { setupGaps } from '../src/pages/admin-preview/calendarData.js';

const today = '2026-12-11';
const calendarEvent = (id, start_date, fields = {}) => ({
  id, start_date, is_visible: true, is_manual: true, event_status: 'scheduled',
  venue: 'Fixture courts', organiser_name: 'Fixture club', ...fields,
});
const recordIds = rows => rows.map(row => row.id);

test('dashboard separates current operations from its public upcoming calendar', () => {
  const events = [
    calendarEvent(8, '2026-12-18'),
    calendarEvent(4, '2026-12-12', { is_manual: false, is_visible: false }),
    calendarEvent(5, '2026-12-13', { is_visible: false, venue: '' }),
    calendarEvent(3, today, { end_date: today }),
    calendarEvent(2, '2026-12-10', { end_date: today }),
    calendarEvent(7, '2026-12-15', { event_status: 'completed' }),
    calendarEvent(6, '2026-12-14', { event_status: 'cancelled' }),
    calendarEvent(9, '2026-12-19', { cancelled_at: '2026-12-10T13:00:00Z' }),
    calendarEvent(10, '2026-12-10'),
    calendarEvent(11, '2026-12-20', { end_date: '2026-12-10' }),
    calendarEvent(12, '2026-12-32'),
  ];
  const dashboard = selectDashboardEvents(events, today);
  assert.deepEqual(recordIds(dashboard.current), [2, 3, 4, 5, 8]);
  assert.deepEqual(recordIds(dashboard.upcoming), [3, 8]);
  assert.deepEqual(recordIds(dashboard.drafts), [5]);
  assert.deepEqual(setupGaps(dashboard.drafts[0]), ['Venue missing']);
  assert.equal(events[0].id, 8);
});

const registration = (id, day, status, payment_status) => ({
  id, event_id: 80, status, payment_status, created_at: `2026-12-${day}T08:00:00Z`,
});

test('dashboard totals exclude cancelled and withdrawn registrations', () => {
  const summary = summariseDashboardRegistrations([
    registration(1, '01', 'registered', 'paid'),
    registration(2, '02', 'registered', 'failed'),
    registration(3, '03', 'needs_review', 'pending'),
    registration(4, '04', 'withdrawn', 'failed'),
    registration(5, '05', 'cancelled', 'paid'),
  ]);
  const { total, paid, failed, pending } = summary;
  assert.deepEqual({ total, paid, failed, pending }, { total: 3, paid: 1, failed: 1, pending: 1 });
});

test('dashboard prioritises payment failures, caps each issue kind and displays newest first', () => {
  const summary = summariseDashboardRegistrations([
    registration(6, '01', 'registered', 'failed'),
    registration(7, '03', 'needs_review', 'pending'),
    registration(8, '05', 'registered', 'failed'),
    registration(9, '07', 'needs_review', 'pending'),
    registration(10, '09', 'needs_review', 'failed'),
    registration(11, '11', 'pending', 'pending'),
    registration(12, '12', 'withdrawn', 'failed'),
    registration(13, '13', 'cancelled', 'failed'),
  ]);
  assert.deepEqual(summary.issues.map(({ row, kind }) => [row.id, kind]), [
    [11, 'registration'], [10, 'payment'], [9, 'registration'], [8, 'payment'],
  ]);
});


test('organisation and club administrators get a Dashboard limited to the selected workspace', async () => {
  const organiser = { role: 'custom', orgs: [{ id: 'mine', member_role: 'owner' }], clubs: [{ id: 'court', member_role: 'admin' }] };
  assert.equal(canOpenReviewPage(organiser, 'home'), true);
  assert.equal(canOpenReviewPage({ role: 'custom', orgs: [{ id: 'mine', member_role: 'member' }] }, 'home'), false);
  assert.deepEqual(previewScopes(organiser, 'home').map(scope => scope.id), ['org:mine', 'club:court']);
  const trace = [];
  const query = {
    select: fields => { trace.push(['projection', fields]); return query; },
    eq: (...restriction) => { trace.push(restriction); return query; },
    or: dates => { trace.push(['dates', dates]); return query; },
    order: () => query,
    range: () => query,
    abortSignal: () => Promise.resolve({ data: [] }),
  };
  const client = { from: table => { assert.equal(table, 'calendar'); return query; } };
  await readDashboardEvents(client, organiser, { id: 'club:court' }, new AbortController().signal, today);
  assert.deepEqual(trace[1], ['club_id', 'court']);
  assert.match(trace[2][1], /end_date.gte.2026-12-11/);
  assert.doesNotMatch(trace[0][1], /\*/);
  await assert.rejects(readDashboardEvents(client, organiser, { id: 'club:another' }, new AbortController().signal, today));
});

test('dashboard register counts read metadata and request names only for exact issue entries', async () => {
  const trace = [];
  const rows = [registration('paid', '11', 'registered', 'paid'), registration('failed', '10', 'registered', 'failed')];
  const client = { from(table) {
    assert.equal(table, 'event_registrations');
    const call = { filters: [] };
    trace.push(call);
    const query = {
      select: fields => { call.fields = fields; return query; },
      in: (...filter) => { call.filters.push(filter); return query; },
      order: () => query,
      range: start => { call.start = start; return query; },
      abortSignal: () => Promise.resolve({ data: call.fields.includes('full_name')
        ? [{ id: 'failed', event_id: 80, full_name: 'Fictional player' }]
        : call.start ? [] : rows }),
    };
    return query;
  } };
  const summary = await readDashboardRegistrations(client, [{ id: 80 }], new AbortController().signal);
  assert.equal(summary.total, 2);
  assert.equal(summary.issues[0].row.full_name, 'Fictional player');
  assert.doesNotMatch(trace[0].fields, /full_name|email|phone|\*/);
  assert.deepEqual(trace.at(-1).filters, [['id', ['failed']], ['event_id', [80]]]);
});


test('the seven-month player total uses Johannesburg calendar boundaries and a verified platform login', async () => {
  const calls = [];
  let admin = false;
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'platform-user', email: 'test@example.invalid' } } }) },
    rpc: async name => ({ data: name === 'account_is_active' || admin }),
    from(table) {
      assert.equal(table, 'players');
      const query = {
        select(fields, options) { assert.equal(fields, 'id'); assert.deepEqual(options, { count: 'exact', head: true }); return query; },
        lt(field, value) { assert.equal(field, 'created_at'); calls.push(value); return query; },
        abortSignal() { return Promise.resolve({ count: 105 }); },
      };
      return query;
    },
  };
  const read = () => readDashboardPlayerTrend(client, 'platform-user', 'all', new AbortController().signal, '2027-02-01');
  await assert.rejects(read(), /super-admin/);
  assert.equal(calls.length, 0);
  admin = true;
  const trend = await read();
  assert.equal(trend.length, 7);
  assert.deepEqual(trend[0], { date: '2026-08-01', total: 105 });
  assert.equal(trend.at(-1).date, '2027-02-01');
  assert.equal(calls[0], '2026-09-01T00:00:00+02:00');
  assert.equal(calls.at(-1), '2027-03-01T00:00:00+02:00');
});
