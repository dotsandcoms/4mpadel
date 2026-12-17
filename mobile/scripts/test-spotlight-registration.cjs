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
const home = load('src/lib/home.ts', { './event-publication': publication });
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

test('spotlight only shows featured events, with pinned events first', () => {
  const event = (id, patch = {}) => ({ id, start_date: `2099-10-${String(id).padStart(2, '0')}`, ...patch });
  const curated = [event(2, { featured_event: true }), event(9, { is_spotlight: true })];
  const upcoming = [event(1), event(3), event(4), event(5)];
  assert.deepEqual(Array.from(selectSpotlightEvents([...curated, ...upcoming]), row => row.id), [9, 2]);
  assert.deepEqual(curated.map(row => row.id), [2, 9]);
});

test('spotlight stays below five when fewer eligible events exist', () => {
  const event = { id: 1, start_date: '2099-10-01', featured_event: true };
  assert.equal(selectSpotlightEvents([event, event]).length, 1);
  assert.equal(selectSpotlightEvents([]).length, 0);
});

test('spotlight supports up to five featured cards', () => {
  const curated = Array.from({ length: 7 }, (_, index) => ({ id: index + 1, featured_event: true, start_date: '2099-10-01' }));
  assert.deepEqual(Array.from(selectSpotlightEvents(curated), row => row.id), [1, 2, 3, 4, 5]);
});

test('both promotion flags expire at the end of the second South African day after the event', () => {
  const featured = { id: 11, start_date: '2026-12-03', end_date: '2026-12-05', featured_event: true };
  const spotlight = { id: 12, start_date: '2026-12-05', is_spotlight: true };
  const older = { id: 13, start_date: '2026-12-04', featured_event: true, is_spotlight: true };
  const next = { id: 14, start_date: '2026-12-11', featured_event: true };
  const undated = { id: 15, featured_event: true };
  const before = publication.eventPromotionCutoff(Date.parse('2026-12-07T21:59:59.999Z'));
  const after = publication.eventPromotionCutoff(Date.parse('2026-12-07T22:00:00.000Z'));
  assert.equal(before, '2026-12-05');
  assert.equal(after, '2026-12-06');
  assert.deepEqual(Array.from(selectSpotlightEvents([featured, older, spotlight, next, undated], before), event => event.id), [12, 11, 14]);
  assert.deepEqual(Array.from(selectSpotlightEvents([featured, spotlight, older, next, undated], after), event => event.id), [14]);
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
