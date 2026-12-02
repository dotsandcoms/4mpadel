const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
function load(path, modules = {}) {
  const code = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: name => Object.hasOwn(modules, name) ? modules[name] : require(name), Date, Intl, Number, Set, Error });
  return module.exports;
}
const { entryFee, isEarlyBirdActive, registrationState, registrationPaymentClosed, filterEvents, plainText } = load('src/lib/event-rules.ts');
const { joinedOne } = load('src/lib/query-result.ts');
const now = new Date('2026-09-07T10:00:00+02:00');
const base = { id: 1, event_name: 'Cape Town Open', city: 'Cape Town', venue: 'City courts', start_date: '2026-09-09', end_date: '2026-09-11', entry_fee: 300 };
test('early bird boundary matches website and preserves zero fees', () => {
  const event = { ...base, early_bird_fee: 0, early_bird_ends_at: now.toISOString() };
  assert.equal(isEarlyBirdActive(event, now), false);
  assert.equal(entryFee(event, { entry_fee: 450 }, now), 450);
  assert.equal(entryFee({ ...event, early_bird_ends_at: '2026-09-08T10:00:00Z' }, { entry_fee: 450 }, now), 0);
  assert.equal(entryFee({ ...event, early_bird_fee: null }, { entry_fee: 0 }, now), 0);
});
test('registration respects event and division deadlines and cancellation', () => {
  assert.equal(registrationState(base, null, now), 'open');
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
    .map((sapa_status, i) => ({ ...base, id: i + 1, sapa_status }));
  const filters = { search: '', timing: 'upcoming', city: '' };
  const ids = tier => Array.from(filterEvents(events, { ...filters, tier }, [], now), event => event.id);
  assert.deepEqual(ids('sapa-pro-tour'), [1, 2, 3, 4]);
  assert.deepEqual(ids('silver-bronze'), [5, 6]);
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

const leagueEvent = { id: 41, is_manual: true, is_league: true, is_visible: true, sanction_status: 'approved', registration_access: 'public' };
const leagueGame = (sets) => ({ homePlayerIds: ['101', '102'], awayPlayerIds: ['103', '104'], sets });
const scoredLeagueFixture = { id: 'league-fixture-a', round: 1, homeTeamId: 'a', awayTeamId: 'b', startsAt: '2026-11-01T11:00:00Z', court: 'Court 1',
  games: [leagueGame([[6, 4], [7, 6]]), leagueGame([[6, 2], [4, 6], [12, 10]])] };
const leagueSeason = {
  eventId: 41, revision: 6, state: 'published',
  teams: [
    { id: 'a', name: 'North Club', captainId: '101', players: [{ id: '101', name: 'Avery' }, { id: '102', name: 'Jamie' }] },
    { id: 'b', name: 'South Club', captainId: '103', players: [{ id: '103', name: 'Morgan' }, { id: '104', name: 'Lebo' }] },
  ],
  rules: { gamesPerFixture: 2, winPoints: 5, drawPoints: 1, lossPoints: 0 },
  fixtures: [scoredLeagueFixture, { ...scoredLeagueFixture, id: 'league-fixture-b', round: 2, startsAt: null, court: null, games: [] }],
};
const makeLeagueApi = (data, error = null) => {
  const calls = [];
  const api = load('src/lib/native-team-league.ts', { './supabase': { supabase: {
    rpc: async (name, args) => { calls.push([name, args.p_event]); return { data, error }; },
  } } });
  return { ...api, calls };
};

test('calendar and existing event links show native league labels only after a matching public receipt', async () => {
  const api = makeLeagueApi(leagueSeason);
  const exact = await api.fetchPublicNativeTeamLeague(leagueEvent);
  assert.deepEqual(api.calls, [['get_public_native_team_league', '41']]);
  assert.equal(exact.eventId, 41);
  for (const [tab, league] of [['Players', 'Teams'], ['Draws', 'Fixtures'], ['Results', 'Standings']]) {
    assert.equal(api.requestedEventDetailTab(tab, false), tab);
    assert.equal(api.nativeLeagueSection(tab, exact), league);
    assert.equal(api.nativeLeagueSection(tab, null), null);
  }
  assert.equal(api.requestedEventDetailTab(undefined, false), 'Overview');
  assert.equal(api.requestedEventDetailTab(undefined, true), 'Draws');
  assert.equal(api.nativeLeagueSection('Overview', exact), null);
  const screen = fs.readFileSync('src/app/(tabs)/(calendar)/events/[id].tsx', 'utf8');
  assert.match(screen, /leaguePublication\?\.routeId === id/);
  assert.match(screen, /publishedLeague \? Promise\.resolve\(noTournamentDraw\) : fetchDrawStatus\(row/);
  assert.match(screen, /league && leagueSection && <NativeTeamLeague/);
  assert.match(screen, /!league && \(tab === 'Draws' \|\| tab === 'Results'\)/);
});

test('foreign, missing, draft, malformed and rejected receipts preserve the old event sections', async () => {
  for (const value of [null, { ...leagueSeason, eventId: 99 }, { ...leagueSeason, state: 'draft' },
    { ...leagueSeason, fixtures: [{ ...scoredLeagueFixture, homeTeamId: 'foreign' }] }]) {
    const api = makeLeagueApi(value);
    assert.equal(await api.fetchPublicNativeTeamLeague(leagueEvent), null);
  }
  assert.equal(await makeLeagueApi(null, { code: 'PGRST202' }).fetchPublicNativeTeamLeague(leagueEvent), null);
  const api = makeLeagueApi(leagueSeason);
  for (const fields of [{ is_manual: false }, { is_league: false }, { is_weekly: true }, { is_quick_event: true },
    { is_visible: false }, { sanction_status: 'pending' }, { registration_access: 'code' }, { event_status: 'cancelled' }]) {
    assert.equal(await api.fetchPublicNativeTeamLeague({ ...leagueEvent, ...fields }), null);
  }
  assert.deepEqual(api.calls, []);
});

test('native Teams, Fixtures and Standings render saved pairs, set scores and exact competition points', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const View = ({ children }) => React.createElement('div', null, children);
  const Text = ({ children, accessibilityLabel }) => React.createElement('span', { 'aria-label': accessibilityLabel }, children);
  const Pressable = ({ children, accessibilityState }) => React.createElement('button', { 'aria-expanded': accessibilityState?.expanded }, children);
  const { NativeTeamLeague } = load('src/components/events/native-team-league.tsx', {
    'react-native': { View, Pressable, ScrollView: View, StyleSheet: { create: value => value } },
    './website-ui': { EventIcon: () => null, EventText: Text },
    '@/theme/tokens': load('src/theme/tokens.ts'),
    '@/lib/tournament-draw': { drawMatchWhen: () => 'Sun, 1 Nov 13:00 SAST' },
    '@/lib/native-team-league-standings': load('src/lib/native-team-league-standings.ts'),
  });
  const render = (section, extra) => renderToStaticMarkup(React.createElement(NativeTeamLeague, { season: leagueSeason, section, ...extra }));
  assert.match(render('Teams'), /League teams.*North Club.*Avery.*Jamie.*South Club/);
  const fixtures = render('Fixtures', { matchId: scoredLeagueFixture.id });
  assert.match(fixtures, /League fixtures.*Round 1.*Round 2.*Court 1/);
  assert.match(fixtures, /2–0/);
  assert.match(fixtures, /Avery \/ Jamie.*Morgan \/ Lebo/);
  assert.match(fixtures, /6–4 · 7–6/);
  assert.match(fixtures, /6–2 · 4–6 · 12–10/);
  assert.match(fixtures, /aria-expanded="true"/);
  assert.match(render('Standings'), /League standings.*North Club.*5 pts.*South Club.*0 pts/);
});
