const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const compile = file => ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const source = compile('src/lib/home.ts');
const balancesContract = { exports: {} };
vm.runInNewContext(compile('src/lib/entry-balance-contract.ts'), { module: balancesContract, exports: balancesContract.exports });
const own = patch => ({ id: 'reg-1', event_id: 553, email: 'me@example.com', payment_status: 'paid', division: 'Open', calendar: { event_name: 'Brad Test', start_date: '2099-10-01' }, ...patch });
function setup(rows, due = .5, fail = false) {
  const calls = [];
  const query = { select() { return this; }, or() { return this; }, async neq() { return { data: rows }; } };
  const mod = { exports: {} };
  vm.runInNewContext(source, { module: mod, exports: mod.exports, Date, Map, Set, console, require: id => ({
    supabase: { from: () => query }, joinedOne: v => Array.isArray(v) ? v[0] : v,
    formatMoney: n => `R ${n.toFixed(2)}`,
    ...balancesContract.exports,
    fetchEntryBalances: async id => { calls.push(id); if (fail) throw Error('Offline'); return rows.filter(r => r.email === 'me@example.com' && r.event_id === id).map(r => ({ registrationId: r.id, known: true, paid: 1, price: 1 + due, due, ...r.balance })); },
  }) });
  return { ...mod.exports, calls };
}
test('paid entry with a price increase becomes a native balance action', async () => {
  const api = setup([own()]);
  const [action] = await api.fetchPendingPayments('me@example.com');
  assert.equal(action.balanceDue, .5);
  assert.match(action.detail, /R 1.00 paid · R 0.50 outstanding/);
  assert.equal(action.path, '/events/pay-balance?registrationId=reg-1');
  assert.equal(action.eventId, 553);
});
test('verified full payment clears the action', async () => {
  assert.equal((await setup([own()], 0).fetchPendingPayments('me@example.com')).length, 0);
});
test('one summary request per event, distinct divisions retain their own action', async () => {
  const api = setup([own(), own({ id: 'reg-2', division: 'Mixed' })]);
  assert.equal((await api.fetchPendingPayments('me@example.com')).length, 2);
  assert.equal(api.calls.length, 1);
});
test('a doubles pair creates one payment action for the user, not one per reciprocal record', async () => {
  const rows = [own({ division_id: 'open', partner_email: 'partner@example.com', payment_status: 'pending' }),
    own({ id: 'partner-row', division_id: 'open', email: 'partner@example.com', partner_email: 'me@example.com', partner_payment_status: 'pending' })];
  const actions = await setup(rows).fetchPendingPayments('me@example.com');
  assert.equal(actions.length, 1);
  assert.equal(actions[0].key, 'pay_reg-1');
  assert.equal(actions[0].detail, 'Open · Payment outstanding');
});
test('a stale partner mirror cannot ask a fully paid user to pay again', async () => {
  const rows = [own({ division_id: 'open' }), own({ id: 'partner-row', division_id: 'open', email: 'partner@example.com', partner_email: 'me@example.com', partner_payment_status: 'pending' })];
  assert.equal((await setup(rows, 0).fetchPendingPayments('me@example.com')).length, 0);
});
test('division identity stays separate and legacy partner-only records retain a reminder', async () => {
  const rows = [own({ division_id: 'open-a', payment_status: 'pending' }),
    own({ id: 'another-division', division_id: 'open-b', email: 'partner@example.com', partner_email: 'me@example.com', partner_payment_status: 'pending' })];
  assert.equal((await setup(rows).fetchPendingPayments('me@example.com')).length, 2);
  assert.equal((await setup(rows.slice(1)).fetchPendingPayments('me@example.com')).length, 1);
});
test('legacy division names and email casing match mirrored entries without merging other events', async () => {
  const rows = [own({ email: ' ME@EXAMPLE.COM ', payment_status: 'pending' }),
    own({ id: 'mirror', email: 'partner@example.com', partner_email: 'me@example.com', partner_payment_status: 'pending', division: ' open ' }),
    own({ id: 'different-event', event_id: 554, email: 'partner@example.com', partner_email: 'me@example.com', partner_payment_status: 'pending' })];
  assert.equal((await setup(rows).fetchPendingPayments(' Me@Example.com ')).length, 2);
});
test('partner does not inherit registrant balance and original unpaid entries retain checkout', async () => {
  const api = setup([own({ email: 'partner@example.com', partner_payment_status: 'paid' }), own({ id: 'reg-2', payment_status: 'unpaid' }), own({ id: 'reg-3' })]);
  const actions = await api.fetchPendingPayments('me@example.com');
  assert.equal(actions.length, 2);
  assert.equal(actions[0].path, '/events/register?id=553&mode=pay');
});
test('balance debt persists after event start and verification failure offers retry', async () => {
  const past = own({ calendar: { event_name: 'Past event', start_date: '2020-01-01' } });
  assert.equal((await setup([past]).fetchPendingPayments('me@example.com'))[0].balanceDue, .5);
  assert.equal((await setup([past], .5, true).fetchPendingPayments('me@example.com'))[0].title, 'Check entry balance');
});
test('balance CTAs manage existing entry rather than charging full registration again', () => {
  const api = setup([]);
  const event = { hasEntryBalance: true, isRegistered: true, isPaid: false, allow_payments: true, entry_fee: 1.5 };
  assert.equal(api.resolveScheduleEntryCta(event).action, 'manage');
  assert.equal(api.resolveFeaturedCta(event).action, 'manage');
});
test('reviewed division moves route exact payable entries and held balances away from full payment', async () => {
  const api = setup([
    own({ payment_status: 'pending', balance: { reviewedDivisionMove: true, canPayBalance: true, due: 100 } }),
    own({ id: 'held-entry', payment_status: 'pending', balance: { reviewedDivisionMove: true, canPayBalance: false, known: false, paid: null, due: null } }),
    own({ id: 'ordinary-entry', division: 'Other', payment_status: 'pending' }),
  ]);
  const [payable, held, ordinary] = await api.fetchPendingPayments('me@example.com');
  assert.equal(payable.path, '/events/pay-balance?registrationId=reg-1');
  assert.equal(held.path, '/calendar/553');
  assert.equal(held.needsBalanceReview, true);
  assert.equal(ordinary.path, '/calendar/553');
  const event = { hasEntryBalanceReview: true, isRegistered: true, isPaid: false, allow_payments: true, entry_fee: 500 };
  assert.equal(api.resolveScheduleEntryCta(event).label, 'Check entry balance');
  assert.equal(api.resolveFeaturedCta(event).action, 'manage');
});
test('pending balance links never open a browser', async () => {
  const mod = { exports: {} }, routes = [], browsers = [];
  vm.runInNewContext(compile('src/lib/site.ts'), { module: mod, exports: mod.exports, require: () => ({ router: { push: r => routes.push(r) }, openBrowserAsync: url => browsers.push(url) }) });
  await mod.exports.openSitePath('/events/pay-balance?registrationId=reg-1');
  assert.equal(routes[0].pathname, '/events/pay-balance');
  assert.equal(routes[0].params.registrationId, 'reg-1');
  assert.equal(browsers.length, 0);
});


const participationModule = { exports: {} };
vm.runInNewContext(compile('src/lib/calendar-participation.ts'), { module: participationModule, exports: participationModule.exports });

function scheduleFixture({ response, sessions, saved = [], registrations = [], publicRows = [], legacyPaid = [] }) {
  const mod = { exports: {} };
  const calls = [];
  const me = { id: 'active-actor', email: 'me@example.com' };
  let authRead = 0;
  const datasets = { player_schedule_events: saved, event_registrations: registrations, calendar: publicRows, tournament_participants: legacyPaid };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: sessions?.[authRead++] ?? me } } }) },
    rpc(name) {
      calls.push(['rpc', name]);
      return Promise.resolve(response);
    },
    from(table) {
      assert.ok(table in datasets, table);
      const query = { then(resolve) { return Promise.resolve({ data: datasets[table] }).then(resolve); } };
      calls.push(['from', table]);
      for (const method of ['select', 'in', 'or', 'neq', 'eq', 'ilike', 'abortSignal']) query[method] = (...args) => {
        calls.push([table, method, ...args]);
        return query;
      };
      return query;
    },
  };
  vm.runInNewContext(source, { module: mod, exports: mod.exports, Date, Map, Set, console, require: id =>
    id === './calendar-participation' ? participationModule.exports : { supabase: client, joinedOne: row => Array.isArray(row) ? row[0] : row } });
  return { ...mod.exports, calls };
}

const event = (id, is_league = false, patch = {}) => ({
  id, is_league, event_name: `Event ${id}`, start_date: '2099-01-02', end_date: '2099-01-03',
  slug: `event-${id}`, registration_access: 'public', allow_payments: true, entry_fee: 500, ...patch,
});

test('mobile schedule adds verified league requests, assigned teams, paid participants and released tournament rosters', async () => {
  const api = scheduleFixture({
    response: { data: { events: [
      { eventId: '101', kind: 'league', status: 'pending', teamName: 'North club' },
      { eventId: '102', kind: 'league', status: 'registered', teamName: 'West club' },
      { eventId: '103', kind: 'tournament', status: 'registered', paid: true },
      { eventId: '104', kind: 'tournament', status: 'registered' },
      { eventId: '105', kind: 'league', status: 'registered', teamName: 'Wrong type' },
      { eventId: '106', kind: 'tournament', status: 'registered' },
      { eventId: '107', kind: 'tournament', status: 'registered', paid: true },
      { eventId: '108', kind: 'tournament', status: 'registered' },
      { eventId: '110', kind: 'tournament', status: 'registered' },
      { eventId: '9007199254740992', kind: 'tournament', status: 'registered' },
    ] } },
    saved: [{ event_id: 101, calendar: [event(101, true)] }, { event_id: 109, calendar: event(109) }],
    registrations: [{ event_id: 107, email: 'me@example.com', payment_status: 'pending', calendar: event(107) }],
    publicRows: [event(102, true), event(103), event(104, false, { event_status: 'completed' }),
      event(105), event(106, false, { registration_access: 'code' }),
      event(108, false, { is_visible: false }), event(110, false, { sanction_status: 'pending' }), event(999)],
  });
  const result = await api.fetchSchedule('me@example.com', true);
  assert.deepEqual(Array.from(result.upcoming, row => row.id), [101, 109, 107, 102, 103]);
  assert.deepEqual(Array.from(result.past, row => row.id), [104]);
  assert.deepEqual(Array.from(result.upcoming.filter(api.isMyCalendarEntry), row => row.id), [101, 107, 102, 103]);
  const at = id => result.upcoming.find(row => row.id === id);
  assert.equal(at(101).fromSchedule, true);
  assert.equal(at(101).isRegistered, false);
  assert.equal(at(101).isPaid, false);
  assert.equal(api.calendarParticipationLabel(at(101)), 'Team request pending · North club');
  assert.deepEqual({ ...api.calendarParticipationParams(at(101)) }, { id: '101', signup: '1' });
  assert.equal(api.resolveScheduleEntryCta(at(101)).label, 'View team request');
  assert.equal(api.resolveFeaturedCta(at(101)).action, 'view');
  assert.equal(at(102).isRegistered, true);
  assert.equal(at(102).fromSchedule, false);
  assert.equal(api.calendarParticipationLabel(at(102)), 'Team confirmed · West club');
  assert.deepEqual({ ...api.calendarParticipationParams(at(102)) }, { id: '102' });
  assert.equal(api.resolveScheduleEntryCta(at(102)).action, 'view');
  assert.equal(at(103).isPaid, true);
  assert.equal(result.past[0].isPaid, false);
  assert.equal(api.resolveScheduleEntryCta(result.past[0]).action, 'view');
  assert.equal(at(107).isPaid, false);
  assert.equal(at(107).hasOutstandingPayment, true);
  assert.equal(api.resolveScheduleEntryCta(at(107)).action, 'pay');
  assert.equal(api.resolveScheduleEntryCta(at(109)).action, 'register');
  assert.equal(api.calendarParticipationParams({ ...at(101), id: 200 }), null);
  assert.deepEqual(api.calls.filter(([table, method]) => table === 'calendar' && method === 'in').map(call => call.flat().join(':')),
    ['calendar:in:id:102:103:104:105:106:108:110']);
  assert(api.calls.some(call => call.join(':') === 'calendar:or:registration_access.eq.public,registration_access.is.null'));
  assert(api.calls.some(call => call.join(':') === 'calendar:or:sanction_status.eq.approved,sanction_status.is.null'));
  assert(api.calls.some(call => call.join(':') === 'calendar:neq:is_visible:false'));
  assert(api.calls.some(call => call.join(':') === 'calendar:or:event_status.neq.cancelled,event_status.is.null'));
  assert(!api.calls.some(call => call.includes('tournament_participants')));
});

test('installed backends without the participation RPC retain bookmarked and legacy verified payment behavior', async () => {
  const api = scheduleFixture({
    response: { data: null, error: { code: 'PGRST202' } },
    saved: [{ event_id: 201, calendar: event(201) }],
    legacyPaid: [{ event_id: 201 }],
  });
  const result = await api.fetchSchedule('me@example.com', true);
  assert.equal(result.upcoming[0].fromSchedule, true);
  assert.equal(result.upcoming[0].isPaid, true);
  assert.equal(result.upcoming[0].participation, undefined);
  assert(api.calls.some(call => call.includes('tournament_participants')));
  assert(!api.calls.some(([method, table]) => method === 'from' && table === 'calendar'));
});

test('Club League entry cards open private signup and released fixtures with existing payment precedence', async () => {
  const nativeClub = (id, patch = {}) => event(id, true, { is_manual: true, ...patch });
  const calendar = [nativeClub(401), nativeClub(402), nativeClub(403), nativeClub(404), nativeClub(405),
    nativeClub(406, { rankedin_url: 'https://www.rankedin.com/en/clubleague/406' }), nativeClub(407, { is_visible: false })];
  const states = ['invitation_received', 'invitation_sent', 'pending', 'approved', 'rostered', 'approved', 'invitation_received'];
  const api = scheduleFixture({
    publicRows: calendar,
    registrations: [{ event_id: 402, email: 'me@example.com', payment_status: 'pending', calendar: calendar[1] }],
    response: { data: { events: states.map((clubStatus, index) => ({
      eventId: String(401 + index), kind: 'league', status: clubStatus === 'rostered' ? 'registered' : 'pending', clubStatus,
    })) } },
  });
  const result = await api.fetchSchedule('me@example.com', true);
  const entries = result.upcoming.filter(api.isMyCalendarEntry);
  assert.deepEqual(Array.from(entries, row => row.id), [402, 401, 403, 404, 405]);
  assert.deepEqual(Array.from(entries, row => [api.calendarParticipationLabel(row), api.resolveScheduleEntryCta(row).label]), [
    ['Awaiting partner', 'Pay Now'], ['Doubles invitation received', 'Review invitation'], ['Entry awaiting review', 'Check Club League entry'],
    ['Entry approved', 'Check Club League entry'], ['Club League roster confirmed', 'View Club League fixtures'],
  ]);
  assert.deepEqual(Array.from(entries, row => ({ ...api.calendarParticipationParams(row) })), [
    { id: '402' }, { id: '401', signup: '1' }, { id: '403', signup: '1' }, { id: '404', signup: '1' }, { id: '405', tab: 'Draws' },
  ]);
});

test('permissions and account changes during the participation read cannot leak a team row or fall back to paid guesses', async () => {
  const fixtures = [
    { response: { data: null, error: { code: '42501' } } },
    { response: { data: { events: [{ eventId: '300', kind: 'league', status: 'registered', teamName: 'Other roster' }] } },
      sessions: [{ id: 'active-actor', email: 'me@example.com' }, { id: 'other-actor', email: 'other@example.com' }] },
  ];
  for (const fixture of fixtures) {
    const api = scheduleFixture({ ...fixture,
      saved: [{ event_id: 301, calendar: event(301) }], publicRows: [event(300, true)], legacyPaid: [{ event_id: 300 }],
    });
    const result = await api.fetchSchedule('me@example.com', true);
    assert.deepEqual(Array.from(result.upcoming, row => row.id), [301]);
    assert(!api.calls.some(([method, table]) => method === 'from' && (table === 'calendar' || table === 'tournament_participants')));
  }
});
