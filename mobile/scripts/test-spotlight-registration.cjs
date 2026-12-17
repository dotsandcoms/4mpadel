const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function load(file, dependencies = {}, globals = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: name => dependencies[name] ?? {}, Date, Map, Set, ...globals });
  return mod.exports;
}
const publication = load('src/lib/event-publication.ts');
const home = load('src/lib/home.ts', {
  './event-publication': publication, './home-feed': load('src/lib/home-feed.ts'),
  '@/lib/event-rules': load('src/lib/event-rules.ts'),
});
const { registrationStates, resolveFeaturedCta, selectSpotlightEvents, eventCardTags } = home;
const base = { id: 1, start_date: '2099-10-10', registrationKnown: true, allow_payments: true };
const cta = patch => resolveFeaturedCta({ ...base, ...patch });
const own = (extra = {}) => ({ event_id: 1, email: 'me@example.com', payment_status: 'paid', partner_payment_status: 'pending', ...extra });

test('unregistered and saved-only events offer registration', () => {
  assert.equal(cta({ isRegistered: false }).action, 'register');
  assert.equal(cta({ fromSchedule: true, isRegistered: false }).label, 'Register');
});
test('paid registration opens entry, never registration', () => {
  const state = registrationStates([own()], [], 'me@example.com').get(1);
  assert.equal(cta(state).label, 'View my entry');
  assert.equal(cta(state).action, 'manage');
});
test('partner uses their own payment status', () => {
  const state = registrationStates([own()], [], 'partner@example.com').get(1);
  assert.equal(cta(state).label, 'Complete payment');
  assert.equal(cta(state).action, 'pay');
});
test('pending or failed payment takes precedence across multiple divisions', () => {
  for (const status of ['pending', 'failed', 'unpaid']) {
    const state = registrationStates([own(), own({ payment_status: status })], [{ event_id: 1 }], 'ME@example.com').get(1);
    assert.equal(cta(state).action, 'pay');
  }
});
test('paid participant is registered even without an event-registration row', () => {
  const state = registrationStates([], [{ event_id: 1 }], 'me@example.com').get(1);
  assert.equal(cta(state).action, 'manage');
});
test('no payment is inferred from event fees or unknown status', () => {
  assert.equal(cta({ isRegistered: true, entry_fee: 500, isPaid: false }).action, 'manage');
  assert.equal(cta({ isRegistered: true, hasOutstandingPayment: true, allow_payments: false }).action, 'manage');
  assert.equal(cta({ registrationKnown: false }).action, 'view');
});
test('registration deadlines do not hide an existing payment or entry', () => {
  const closed = { registration_closes_at: '2000-01-01' };
  assert.equal(cta(closed).action, 'view');
  assert.equal(cta({ ...closed, isRegistered: true, hasOutstandingPayment: true }).action, 'pay');
  assert.equal(cta({ ...closed, isRegistered: true, isPaid: true }).action, 'manage');
  assert.equal(cta({ registration_opens_at: '2099-10-01' }).action, 'view');
});
test('finished events show results', () => {
  assert.equal(cta({ end_date: '2000-01-01', isRegistered: true }).label, 'View results');
});

test('live and finished Spotlight actions override entry and balance actions at SAST event times', () => {
  const event = { ...base, start_date: '2026-12-10', end_date: '2026-12-11', start_time: '09:00:00', end_time: '18:30:00', isRegistered: true };
  assert.equal(resolveFeaturedCta(event, Date.parse('2026-12-10T06:59:59Z')).action, 'manage');
  assert.equal(resolveFeaturedCta({ ...event, hasEntryBalance: true }, Date.parse('2026-12-10T07:00:00Z')).action, 'matches');
  assert.equal(resolveFeaturedCta(event, Date.parse('2026-12-11T16:30:00Z')).action, 'results');
});

test('Spotlight includes the next three active SAPA Pro Tour events plus all manually featured events', () => {
  const event = (id, patch = {}) => ({ id, start_date: `2026-12-${String(id).padStart(2, '0')}`, ...patch });
  const rows = [
    event(1, { sapa_status: 'Major', featured_event: true }),
    event(2, { sapa_status: 'Gold', is_spotlight: true }),
    event(8, { sapa_status: 'Major', is_sapa_pro_tour: true, event_status: 'cancelled' }),
    event(9, { is_spotlight: true }),
    event(10, { sapa_status: 'Gold', featured_event: true }),
    event(11, { is_sapa_pro_tour: true, sapa_status: 'Silver' }),
    event(12, { is_sapa_pro_tour: true, sapa_status: 'S Gold' }),
    event(13, { is_sapa_pro_tour: true, sapa_status: 'Major' }),
    event(14, { is_sapa_pro_tour: true, sapa_status: 'Super Gold' }),
    event(15, { featured_event: true }),
    event(16, { featured_event: true }),
    event(17, { featured_event: true }),
    event(18, { featured_event: true }),
    event(19, { featured_event: true }),
  ];
  const now = Date.parse('2026-12-08T10:00:00Z');
  assert.deepEqual(Array.from(selectSpotlightEvents(rows, now), row => row.id), [9, 11, 12, 13, 10, 15, 16, 17, 18, 19]);
  assert.deepEqual(Array.from(selectSpotlightEvents([rows[4], rows[4]], now), row => row.id), [10]);
  assert.equal(selectSpotlightEvents([], now).length, 0);
});
test('Spotlight keeps events for exactly 24 hours after their scheduled finish', () => {
  const featured = { id: 11, start_date: '2026-12-03', end_date: '2026-12-05', end_time: '17:00', featured_event: true };
  const last = { id: 12, start_date: '2026-12-05' };
  const next = { id: 14, start_date: '2026-12-11', featured_event: true };
  const canceled = { ...next, id: 16, event_status: 'cancelled' };
  const events = [featured, last, next, canceled, featured];
  assert.deepEqual(Array.from(selectSpotlightEvents(events, Date.parse('2026-12-06T14:59:59Z')), event => event.id), [14, 12, 11]);
  assert.deepEqual(Array.from(selectSpotlightEvents(events, Date.parse('2026-12-06T15:00:00Z')), event => event.id), [14, 12]);
  assert.deepEqual(Array.from(selectSpotlightEvents(events, Date.parse('2026-12-06T22:00:00Z')), event => event.id), [14]);
});

test('an open promotion list updates at South African midnight and cancels its timer on close', () => {
  let now = Date.parse('2026-12-07T21:59:59.000Z');
  let scheduled, notificationCount = 0;
  const timers = {
    Date: class extends Date { static now() { return now; } },
    setTimeout(callback, delay) { scheduled = { callback, delay }; return scheduled; },
    clearTimeout(timer) { assert.equal(timer, scheduled); scheduled = undefined; },
  };
  const { subscribeToEventPromotionCutoff } = load('src/lib/event-publication.ts', {}, timers);
  const unsubscribe = subscribeToEventPromotionCutoff(() => { notificationCount++; });
  assert.equal(scheduled.delay, 1000);
  now += 1000;
  scheduled.callback();
  assert.equal(notificationCount, 1);
  assert.equal(scheduled.delay, 24 * 60 * 60 * 1000);
  unsubscribe();
  assert.equal(scheduled, undefined);
});

test('Spotlight only labels an age shared by every active division and keeps the series', () => {
  const division = (age_category, is_active = true) => ({ age_category, is_active });
  for (const category of ['Open', '50+', 'None', '', null]) {
    assert.deepEqual(Array.from(eventCardTags({
      tournament_tag: 'SA Grand',
      tournament_divisions: [division('40+'), division(category)],
    })), ['SA Grand']);
  }
  assert.deepEqual(Array.from(eventCardTags({
    tournament_tag: 'SA Grand',
    tournament_divisions: [division('40+'), division(' 40+ '), division('Open', false), division('50+', false)],
  })), ['40+', 'SA Grand']);
  assert.deepEqual(Array.from(eventCardTags({ tournament_divisions: [division('Open')] })), []);
  assert.deepEqual(Array.from(eventCardTags({ tournament_divisions: [division('40+', false)] })), []);
  assert.deepEqual(Array.from(eventCardTags({ tournament_tag: 'SAPA', sapa_status: 'Gold' })), []);
});
