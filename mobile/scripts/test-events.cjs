const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
require('./test-native-organisation-navigation.cjs');
function load(path, modules) {
  const code = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: modules ? name => modules[name] ?? {} : require, Date, Intl, Number, Set, Error });
  return module.exports;
}
const { entryFee, isEarlyBirdActive, registrationState, registrationPaymentClosed, filterEvents, plainText } = load('src/lib/event-rules.ts');
const { joinedOne } = load('src/lib/query-result.ts');
const { quickEventSapaPoints } = load('src/lib/quick-event-points.ts');
const now = new Date('2026-09-07T10:00:00+02:00');
const base = { id: 1, event_name: 'Cape Town Open', city: 'Cape Town', venue: 'City courts', start_date: '2026-09-09', end_date: '2026-09-11', entry_fee: 300 };
test('quick event cards display saved SAPA points without using unranked defaults', () => {
  const event = { is_quick_event: true, sapa_status: 'Bronze', points: 300 };
  assert.equal(quickEventSapaPoints(event), 300);
  assert.equal(quickEventSapaPoints({ ...event, sapa_status: ' Silver ', points: '450' }), 450);
  assert.equal(quickEventSapaPoints({ ...event, sapa_status: 'None', points: 1000 }), null);
  assert.equal(quickEventSapaPoints({ ...event, sapa_status: null }), null);
  assert.equal(quickEventSapaPoints({ ...event, is_quick_event: false }), null);
  for (const points of [null, 0, -1, '', 'invalid']) {
    assert.equal(quickEventSapaPoints({ ...event, points }), null);
  }
});

function cardModules() {
  const jsx = (type, props) => ({ type, props });
  return {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { StyleSheet: { create: styles => styles }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@/theme/tokens': { lightBrand: {} },
    '@/hooks/use-reduced-motion': { useReducedMotion: () => true },
    '@/theme/sapa': { lightSapaTone: () => ({}), sapaLabel: tier => tier },
    '@/lib/event-rules': load('src/lib/event-rules.ts'),
    '@/lib/quick-event-points': { quickEventSapaPoints },
    './sapa-pro-tour-badge': { SapaProTourBadge: 'SapaProTourBadge' },
    './events/sapa-pro-tour-badge': { SapaProTourBadge: 'SapaProTourBadge' },
    '@/lib/home': {
      eventCardTags: () => [],
      eventDayParts: () => ({ day: '19', month: 'Dec' }),
      eventLocation: () => 'City courts',
      formatEventRange: () => '19 December',
      resolveFeaturedCta: () => ({ label: 'Details' }),
      resolveScheduleEntryCta: () => ({ action: 'manage' }),
    },
  };
}

test('Calendar cards show the full poster before the cover and tier artwork', () => {
  const modules = cardModules();
  let state, artwork;
  modules.react = { useState(initial) {
    if (state === undefined) state = initial;
    return [state, next => { state = typeof next === 'function' ? next(state) : next; }];
  } };
  modules['@/lib/home'].featuredBackgroundSource = () => 'tier';
  const { EventArtwork } = load('src/components/event-artwork.tsx', modules);
  modules['@/components/event-artwork'] = { EventArtwork };
  const { jsx } = modules['react/jsx-runtime'];
  modules['react/jsx-runtime'].jsx = (type, props) => {
    if (type === EventArtwork) artwork = props;
    return jsx(type, props);
  };
  const { CalendarEventCard } = load('src/components/events/calendar-event-card.tsx', modules);
  function render(media) {
    CalendarEventCard({ event: { ...base, ...media }, saved: false });
    return EventArtwork(artwork).props.children.props;
  }
  const both = { custom_image_url: 'cover.jpg', poster_image_url: 'poster.jpg' };
  assert.equal(render({ ...both, image: 'legacy.jpg' }).source.uri, 'poster.jpg');
  assert.equal(render({ ...both, poster_image_url: '  ' }).source.uri, 'cover.jpg');
  const poster = render(both);
  assert.equal(poster.source.uri, 'poster.jpg');
  assert.equal(poster.contentFit, 'contain');
  poster.onError();
  const cover = render(both);
  assert.equal(cover.source.uri, 'cover.jpg');
  assert.equal(cover.contentFit, 'cover');
  cover.onError();
  assert.equal(render(both).source, 'tier');
  assert.equal(render({ ...both, poster_image_url: 'replacement.jpg' }).source.uri, 'replacement.jpg');
});

test('Calendar and Home cards show SAPA points and independent Pro Tour badges', () => {
  const modules = cardModules();
  const { CalendarEventCard } = load('src/components/events/calendar-event-card.tsx', modules);
  const { SpotlightRail, UpcomingEntries, LocalNowRail, LocalResults } = load('src/components/home-feed.tsx', modules);
  const event = { ...base, event_name: 'The Invitational', is_quick_event: true, sapa_status: 'Bronze', points: 300 };
  const actions = { onPress() {}, onSave() {}, onOpen() {}, onAction() {} };
  function pressables(node) {
    if (Array.isArray(node)) return node.flatMap(pressables);
    if (!node?.props) return [];
    return [...(node.type === 'Pressable' ? [node.props.accessibilityLabel] : []), ...pressables(node.props.children)];
  }
  const cards = [
    row => CalendarEventCard({ event: row, ...actions, saved: false }),
    row => UpcomingEntries({ events: [row], ...actions }),
    row => SpotlightRail({ events: [row], ...actions, active: false }).props.renderCard(row),
  ];
  for (const render of cards) {
    const rendered = render(event);
    assert.match(JSON.stringify(rendered), /"children":"300 points"/);
    assert.match(pressables(rendered).join(' '), /The Invitational.*300 points/);
    assert.doesNotMatch(JSON.stringify(render({ ...event, sapa_status: 'None', points: 1000 })), /1000 points/);
  }
  cards.push(
    row => LocalNowRail({ events: [row], ...actions }).props.renderCard(row),
    row => {
      const card = LocalResults({ events: [row], ...actions }).props.renderCard(row);
      return card.type(card.props);
    },
  );
  function badgePositions(node) {
    if (Array.isArray(node)) return node.flatMap(badgePositions);
    if (!node?.props) return [];
    const items = [node.props.children].flat().filter(Boolean);
    const index = items.findIndex(child => child.type === 'SapaProTourBadge');
    return [...(index < 0 ? [] : [index]), ...items.flatMap(badgePositions)];
  }
  for (const render of cards) {
    const marked = render({ ...event, sapa_status: 'Silver', is_sapa_pro_tour: true });
    assert.deepEqual(badgePositions(marked), [0], 'SPT must be the first tag in its row');
    assert.doesNotMatch(JSON.stringify(render({ ...event, sapa_status: 'Gold' })), /SapaProTourBadge|SAPA Pro Tour/);
  }
});

test('early bird boundary matches website and preserves zero fees', () => {
  const event = { ...base, early_bird_fee: 0, early_bird_ends_at: now.toISOString() };
  assert.equal(isEarlyBirdActive(event, now), false);
  assert.equal(entryFee(event, { entry_fee: 450 }, now), 450);
  assert.equal(entryFee({ ...event, early_bird_ends_at: '2026-09-08T10:00:00Z' }, { entry_fee: 450 }, now), 0);
  assert.equal(entryFee({ ...event, early_bird_fee: null }, { entry_fee: 0 }, now), 0);
});
test('registration respects event and division deadlines and cancellation', () => {
  assert.equal(registrationState(base, null, now), 'open');
  const listed = { ...base, sapa_rules_status: 'pending', is_visible: true, sanction_status: 'draft' };
  assert.equal(registrationState(listed, null, now), 'not-open');
  assert.equal(registrationPaymentClosed(listed, null, now), true);
  assert.equal(registrationState({ ...listed, sapa_rules_status: 'accepted', sanction_status: 'approved' }, null, now), 'open');
  assert.equal(registrationState({ ...base, registration_opens_at: '2026-09-08' }, null, now), 'not-open');
  assert.equal(registrationState(base, { entries_close_at: '2026-09-06' }, now), 'closed');
  assert.equal(registrationState({ ...base, event_status: 'cancelled' }, null, now), 'cancelled');
  assert.equal(registrationState({ ...base, end_date: '2026-09-06' }, null, now), 'finished');
});
test('calendar includes multi-day ongoing events and filters combined fields', () => {
  const events = [{ ...base, start_date: '2026-09-06', end_date: '2026-09-08', sapa_status: 'Gold' }, { ...base, id: 2, end_date: '2026-09-06' }];
  assert.equal(filterEvents(events, { search: 'CITY COURTS', timing: 'upcoming', city: 'Cape Town', tier: 'Gold' }, [], now).length, 1);
  assert.equal(filterEvents(events, { search: '', timing: 'past', city: '', tier: '' }, [], now)[0].id, 2);
  assert.equal(filterEvents(events, { search: '', timing: 'saved', city: '', tier: '' }, [1], now)[0].id, 1);
  assert.equal(filterEvents([{ ...base, event_status: 'cancelled' }], { search: '', timing: 'saved', city: '', tier: '' }, [1], now).length, 0);
});
test('event tiers include untiered events in All and My schedule', () => {
  const events = ['Major', ' Super Gold ', 'S Gold', 'Gold', 'Silver', 'Bronze', null, 'None']
    .map((sapa_status, i) => ({ ...base, id: i + 1, sapa_status, is_sapa_pro_tour: i === 2 || i === 4 }));
  const filters = { search: '', timing: 'upcoming', city: '' };
  const ids = tier => Array.from(filterEvents(events, { ...filters, tier }, [], now), event => event.id);
  assert.deepEqual(ids('sapa-pro-tour'), [3, 5]);
  assert.deepEqual(ids('sapa-other'), [1, 2, 4, 6]);
  assert.deepEqual(ids(''), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(ids('Gold'), [4]);
  const saved = filterEvents(events, { ...filters, timing: 'saved', tier: '' }, [1, 5, 7], now);
  assert.deepEqual(Array.from(saved, event => event.id), [1, 5, 7]);
});
test('upcoming schedule runs from the nearest October event to the November event', () => {
  const events = ['2026-11-13', '2026-10-30', '2026-10-22', '2026-10-16', '2026-10-09']
    .map((day, index) => ({ ...base, id: index + 1, start_date: day, end_date: day }));
  const today = new Date('2026-10-08T10:00:00+02:00');
  for (const timing of ['upcoming', 'saved']) {
    const ordered = filterEvents(events, { search: '', timing, city: '', tier: '' }, events.map(event => event.id), today);
    assert.deepEqual(Array.from(ordered, event => event.start_date), ['2026-10-09', '2026-10-16', '2026-10-22', '2026-10-30', '2026-11-13']);
  }
  assert.equal(events[0].start_date, '2026-11-13');
});
test('saved schedules put ongoing and upcoming events before completed events and undated events', () => {
  const events = [
    { ...base, id: 1, start_date: '2026-10-03', end_date: '2026-10-03' },
    { ...base, id: 2, start_date: '2026-11-13', end_date: '2026-11-13' },
    { ...base, id: 3, start_date: '2026-07-24', end_date: '2026-07-26' },
    { ...base, id: 4, start_date: '2026-10-07', end_date: '2026-10-09' },
    { ...base, id: 5, start_date: null, end_date: null },
    { ...base, id: 6, start_date: '2026-10-09', end_date: '2026-10-11' },
  ];
  const ordered = filterEvents(events, { search: '', timing: 'saved', city: '', tier: '' }, events.map(event => event.id), new Date('2026-10-08T10:00:00+02:00'));
  assert.deepEqual(Array.from(ordered, event => event.id), [4, 6, 2, 1, 3, 5]);
  const past = filterEvents(events, { search: '', timing: 'past', city: '', tier: '' }, [], new Date('2026-10-08T10:00:00+02:00'));
  assert.deepEqual(Array.from(past, event => event.id), [1, 3]);
});
test('joins handle PostgREST object, array and missing results', () => {
  const row = { id: 7 };
  assert.equal(joinedOne(row), row);
  assert.equal(joinedOne([row]), row);
  assert.equal(joinedOne([]), null);
  assert.equal(joinedOne(null), null);
});
test('published text removes scripts and keeps paragraph breaks', () => {
  assert.equal(plainText('<p>Padel &amp; friends</p><script>bad()</script><p>Bring a racket.</p>'), 'Padel & friends\nBring a racket.');
});

const rankingResolver = load('src/lib/website/player-ranking-selection.js');
const teamCode = ts.transpileModule(fs.readFileSync('src/lib/event-teams.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const teamModule = { exports: {} };
vm.runInNewContext(teamCode, { module: teamModule, exports: teamModule.exports, require: name => name.includes('sapa-main-ranking') ? load('src/lib/sapa-main-ranking.ts') : rankingResolver, Map, Set });
const { buildEventTeams } = teamModule.exports;
test('each player keeps their own payment status and never inherits a paid partner status', () => {
  const division = { id: 'open', name: 'Open' };
  const entries = [
    { id: 'a', division_id: 'open', full_name: 'Player A', email_hash: 'a', partner_name: 'Player B', partner_email_hash: 'b', payment_status: 'paid' },
    { id: 'b', division_id: 'open', full_name: 'Player B', email_hash: 'b', partner_name: 'Player A', partner_email_hash: 'a', payment_status: 'pending' },
    { id: 'old', division_id: 'open', full_name: 'Player B', email_hash: 'b', payment_status: 'paid', status: 'withdrawn' },
    { id: 'other', division_id: 'other', full_name: 'Player B', email_hash: 'b', payment_status: 'paid' },
  ];
  const players = buildEventTeams([division], entries, [])[0].teams[0].players;
  assert.deepEqual(Array.from(players, p => [p.name, p.paymentStatus]), [['Player A', 'paid'], ['Player B', 'pending']]);
});
test('ambiguous partner identity does not borrow another player’s payment status', () => {
  const entries = [
    { id: 'a', division_id: 'open', full_name: 'Player A', partner_name: 'Sam', payment_status: 'paid' },
    { id: 'b', division_id: 'open', full_name: 'Sam', payment_status: 'paid' },
    { id: 'c', division_id: 'open', full_name: 'Sam', payment_status: 'pending' },
  ];
  assert.equal(buildEventTeams([{ id: 'open', name: 'Open' }], entries, [])[0].teams[0].players[1].paymentStatus, null);
});
test('teams combine mirrored entries, exclude withdrawn partners, and stay within their division', () => {
  const divisions = [{ id: 'open', name: 'Open' }, { id: '40', name: '40+' }];
  const entries = [
    { id: 'a', full_name: 'Martin', partner_name: 'James', email_hash: 'm', partner_email_hash: 'j', division_id: 'open' },
    { id: 'b', full_name: 'James', partner_name: 'Martin', email_hash: 'j', partner_email_hash: 'm', division_id: 'open' },
    { id: 'c', full_name: 'Solo', partner_name: 'Withdrawn', email_hash: 's', partner_email_hash: 'w', division_id: 'open' },
    { id: 'd', full_name: 'Withdrawn', status: 'withdrawn', email_hash: 'w', division_id: 'open' },
    { id: 'e', full_name: 'Martin', division_id: '40' },
  ];
  const result = buildEventTeams(divisions, entries, [{ name: 'Martin', rankings: [{ org: 'SAPA ranking', age_group: 'Men-Main', points: 2692 }] }, { name: 'James', rankings: [{ org: 'SAPA ranking', age_group: 'Men-Main', points: 2782 }] }]);
  assert.equal(result[0].teams.length, 2);
  assert.equal(result[0].teams[0].total, 5474);
  assert.equal(result[0].teams[0].seed, 1);
  assert.equal(result[0].teams[1].players.length, 1);
  assert.equal(result[1].teams.length, 1);
});
test('division-specific ranking source does not silently fall back to unrelated points', () => {
  const result = buildEventTeams([{ id: 'open', name: 'Open', seeding_ranking_source: 'category:Missing|Main|Men-Doubles' }], [{ id: 'a', division_id: 'open', full_name: 'Player' }], [{ name: 'Player', points: 999 }]);
  assert.equal(result[0].teams[0].total, null);
  assert.equal(result[0].teams[0].seed, null);
});
test('event player rows link only an unambiguous public profile', () => {
  const division = { id: 'open', name: 'Open' };
  const entries = [{ id: 'a', division_id: 'open', full_name: 'Adam' }, { id: 'b', division_id: 'open', full_name: 'Sam' }];
  const profiles = [{ id: 12, name: 'Adam' }, { id: 13, name: 'Sam' }, { id: 14, name: 'Sam' }];
  const teams = buildEventTeams([division], entries, profiles)[0].teams;
  assert.equal(teams.find(team => team.players[0].name === 'Adam').players[0].id, '12');
  assert.equal(teams.find(team => team.players[0].name === 'Sam').players[0].id, null);
});


test('payment availability follows the organiser switch and effective division deadline', () => {
  const event = { ...base, registration_closes_at: '2026-09-06', allow_payments_after_close: false };
  assert.equal(registrationPaymentClosed(event, null, now), true);
  assert.equal(registrationPaymentClosed(event, { allow_payments_after_close: null }, now), true);
  assert.equal(registrationPaymentClosed(event, { allow_payments_after_close: true }, now), false);
  assert.equal(registrationPaymentClosed({ ...event, allow_payments_after_close: true }, { allow_payments_after_close: false }, now), true);
  assert.equal(registrationState(event, { allow_payments_after_close: true }, now), 'closed');
  assert.equal(registrationPaymentClosed({ ...event, allow_payments_after_close: true }, null, now), false);
  assert.equal(registrationPaymentClosed(event, { entries_close_at: '2026-09-08' }, now), false);
  assert.equal(registrationPaymentClosed(event, { entries_close_at: now.toISOString() }, now), true);
});

test('calendar hides cancelled events in default upcoming and past lists but supports an explicit status filter', () => {
  for (const timing of ['upcoming', 'past']) {
    const day = timing === 'past' ? '2026-09-01' : '2026-09-10';
    const events = [{ ...base, id: 1, start_date: day, end_date: day }, { ...base, id: 2, start_date: day, end_date: day, event_status: 'cancelled' }];
    const filters = { search: '', timing, city: '', tier: '' };
    assert.deepEqual(Array.from(filterEvents(events, filters, [], now), event => event.id), [1]);
    assert.deepEqual(Array.from(filterEvents(events, { ...filters, status: 'cancelled' }, [], now), event => event.id), [2]);
    assert.equal(filterEvents(events, { ...filters, status: 'all' }, [], now).length, 2);
    assert.equal(events.length, 2);
  }
});

test('SAPA Calendar requests the tour flag and shows SPT first, independently of tier', async () => {
  const rows = [
    { ...base, id: 1, sapa_status: 'Gold', is_sapa_pro_tour: true },
    { ...base, id: 2, sapa_status: 'Gold', is_sapa_pro_tour: false },
    { ...base, id: 3, sapa_status: null, is_sapa_pro_tour: true },
  ];
  const query = {
    select(fields) { assert.ok(fields.split(/, */).includes('is_sapa_pro_tour')); return this; },
    eq() { return this; }, or() { return this; }, order() { return this; },
    range: async () => ({ data: rows }),
  };
  const api = load('src/lib/sapa-federation.ts', {
    './supabase': { supabase: { from: table => { assert.equal(table, 'calendar'); return query; } } },
    './query-result': { joinedOne },
  });
  const events = await api.fetchSapaCalendar('sapa', '2026-09-01');
  const jsx = (type, props) => ({ type, props });
  const modules = {
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { StyleSheet: { create: value => value }, View: 'View', Text: 'Text', SectionList: 'List' },
    'expo-router': { useRouter: () => ({}), useFocusEffect() {} },
    react: { useState: initial => [Array.isArray(initial) ? events : initial, () => {}], useCallback: fn => fn, useMemo: fn => fn() },
    '@/hooks/use-tab-scene-padding': { useTabScenePadding: () => 0 },
    '@/lib/sapa-federation': api,
    '@/theme/sapa': { lightSapaTone: () => ({}) },
    '@/theme/tokens': { lightBrand: {} },
  };
  const badge = load('src/components/events/sapa-pro-tour-badge.tsx', modules);
  const { SapaCalendar } = load('src/components/sapa/calendar.tsx', {
    ...modules, '@/components/events/sapa-pro-tour-badge': badge,
  });
  const list = SapaCalendar({ federationId: 'sapa' }).props.children.find(node => node.type === 'List');
  const cards = list.props.sections[0].data.map(item => {
    const row = list.props.renderItem({ item });
    return row.type(row.props);
  });
  const tags = card => card.props.children[1].props.children.at(-1).props.children.filter(Boolean);
  assert.equal(tags(cards[0])[0].type, badge.SapaProTourBadge);
  assert.equal(tags(cards[0])[1].props.children, 'Gold');
  assert.match(cards[0].props.accessibilityLabel, /SAPA Pro Tour, Gold/);
  assert.doesNotMatch(cards[1].props.accessibilityLabel, /SAPA Pro Tour/);
  assert.equal(tags(cards[1]).length, 1);
  assert.equal(tags(cards[1])[0].props.children, 'Gold');
  assert.equal(tags(cards[2])[0].type, badge.SapaProTourBadge);
  assert.match(JSON.stringify(badge.SapaProTourBadge()), /"children":"SPT"/);
});
