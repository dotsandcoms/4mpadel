const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
function load(path, modules = {}, globals = {}) {
  const code = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: name => Object.hasOwn(modules, name) ? modules[name] : require(name), Date, Intl, Number, Set, Error, AbortController, ...globals });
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
const publishedSeeds = load('src/lib/sapa-main-draw-seeds.ts');
const { buildEventTeams, publicEventTopSeeds } = load('src/lib/event-teams.ts', {
  './sapa-main-ranking': load('src/lib/sapa-main-ranking.ts'),
  './sapa-main-ranking-edition': load('src/lib/sapa-main-ranking-edition.ts'),
  './sapa-main-draw-seeds': publishedSeeds,
  './website/player-ranking-selection': rankingResolver,
});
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

test('4M SAPA top seeds wait for publication and keep confirmed slots and points on mobile', async () => {
  const division = { id: 'open', name: 'Men Open', seeding_ranking_source: 'fourm:sapa-main:men' };
  const entries = [
    { id: 'a', division_id: 'open', full_name: 'Adam', partner_name: 'Pair', email_hash: 'adam', partner_email_hash: 'pair', payment_status: 'paid' },
    { id: 'b', division_id: 'open', full_name: 'Pair', partner_name: 'Adam', email_hash: 'pair', partner_email_hash: 'adam', payment_status: 'pending' },
    { id: 'u', division_id: 'open', full_name: 'Unseeded' },
  ];
  const profiles = ['Adam', 'Pair', 'Unseeded'].map((name, index) => ({ id: index + 1, name,
    rankings: [{ org: 'SAPA', age_group: 'Men-Main', points: 7000 - index }] }));
  const draft = buildEventTeams([division], entries, profiles);
  assert.equal(publicEventTopSeeds(draft, 'Men').awaitingPublication, true);
  assert.equal(publicEventTopSeeds(draft, 'Men').teams.length, 0);
  assert.deepEqual(Array.from(draft[0].teams, team => [team.seed, team.total]), [[null, null], [null, null]]);

  const edition = { category: 'men', edition: '2026-12-01', editionRevision: 4 };
  const draw = { id: 'draw', division_id: 'open', event_id: 11, draw_kind: 'main', status: 'completed', format: 'knockout', scoring_rules: { native_seed_edition: edition } };
  const tables = {
    draws: [draw, { ...draw, id: 'draft', status: 'draft' }, { ...draw, id: 'other', event_id: 12 }],
    draw_entries: [
      { id: 'seeded', draw_id: 'draw', source_registration_id: 'b', team_name: 'Published team label', player_one_name: 'Pair', player_two_name: 'Adam', seed_number: 4, seeding_value: 25 },
      { id: 'unseeded', draw_id: 'draw', source_registration_id: 'u', team_name: 'Unseeded', player_one_name: 'Unseeded', seed_number: null, seeding_value: 99 },
      { id: 'private', draw_id: 'draft', source_registration_id: 'a', team_name: 'Private seed', seed_number: 1, seeding_value: 300 },
      { id: 'other-event', draw_id: 'other', source_registration_id: 'a', team_name: 'Other event seed', seed_number: 1, seeding_value: 300 },
    ],
  };
  const results = await publishedSeeds.readPublishedEventSeeds({ from(table) {
    let rows = tables[table];
    return { select() { return this; }, eq(key, value) { rows = rows.filter(row => row[key] === value); return this; },
      in(key, values) { rows = rows.filter(row => values.includes(row[key])); return this; }, order() { return this; },
      async range(start, stop) { return { data: rows.slice(start, stop + 1) }; } };
  } }, 11, []);
  const published = buildEventTeams([{ ...division, seeding_ranking_source: 'active' }], entries, profiles, results);
  assert.deepEqual(Array.from(published[0].teams, team => [team.id, team.seed, team.total]), [['a', 4, 25], ['u', null, 99]]);
  assert.deepEqual(Array.from(published[0].teams[0].players, player => [player.points, player.paymentStatus]), [[null, 'paid'], [null, 'pending']]);
  const seeds = publicEventTopSeeds(published, 'Men');
  assert.equal(seeds.awaitingPublication, false);
  assert.deepEqual(Array.from(seeds.teams, row => [row.name, row.seed, row.points, row.edition.edition]), [['Published team label', 4, 25, '2026-12-01']]);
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
  eventId: 41, revision: 6, state: 'published', pools: [],
  teams: [
    { id: 'a', name: 'North Club', captainId: '101', players: [{ id: '101', name: 'Avery' }, { id: '102', name: 'Jamie' }] },
    { id: 'b', name: 'South Club', captainId: '103', players: [{ id: '103', name: 'Morgan' }, { id: '104', name: 'Lebo' }] },
  ],
  rules: { gamesPerFixture: 2, winPoints: 5, drawPoints: 1, lossPoints: 0 },
  fixtures: [scoredLeagueFixture, { ...scoredLeagueFixture, id: 'league-fixture-b', round: 2, startsAt: null, court: null, games: [] }],
};
const leagueStandings = load('src/lib/native-team-league-standings.ts');
const leagueRpc = 'get_public_native_team_league_with_pools';
const oldLeagueRpc = 'get_public_native_team_league';
const makeLeagueApi = (data, error = null, fallback = null) => {
  const calls = [];
  const api = load('src/lib/native-team-league.ts', {
    './native-team-league-standings': leagueStandings,
    './supabase': { supabase: {
      rpc: async (name, args) => {
        calls.push([name, args.p_event]);
        return name === oldLeagueRpc ? { data: fallback } : { data, error };
      },
    } },
  });
  return { ...api, calls };
};

const leagueUuid = id => `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
const pools = ['Coastal', 'Highveld'].map((name, i) => ({ id: leagueUuid(i + 1), name }));
const pooledTeams = ['False Bay', 'Hout Bay', 'Cape Point', 'Highveld Aces', 'Pretoria Spinners', 'Joburg Racquets'].map((name, i) => ({
  id: leagueUuid(i + 10), name, poolId: pools[Math.floor(i / 3)].id, captainId: String(200 + i * 2),
  players: [0, 1].map(j => ({ id: String(200 + i * 2 + j), name: `${name} player ${j + 1}` })),
}));
const pooledFixtures = pools.flatMap((pool, i) => [[1, 2], [0, 1], [0, 2]].map(([a, b], round) => {
  const home = pooledTeams[i * 3 + a], away = pooledTeams[i * 3 + b];
  return {
    id: leagueUuid(20 + 3 * i + round), round: round + 1, poolId: pool.id, homeTeamId: home.id, awayTeamId: away.id,
    startsAt: `2080-11-01T1${round}:00:00Z`, court: `${pool.name} Court ${round + 1}`,
    games: round === 1 ? [{ homePlayerIds: home.players.map(player => player.id),
      awayPlayerIds: away.players.map(player => player.id), sets: [[6, 4], [7, 6]] }] : [],
  };
}));
const pooledSeason = { ...leagueSeason, pools, teams: pooledTeams, fixtures: pooledFixtures, rules: { ...leagueSeason.rules, gamesPerFixture: 1 } };

test('calendar and existing event links show native league labels only after a matching public receipt', async () => {
  const api = makeLeagueApi(leagueSeason);
  const exact = await api.fetchPublicNativeTeamLeague(leagueEvent);
  assert.deepEqual(api.calls, [[leagueRpc, '41']]);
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
  assert.match(screen, /publishedLeague \|\| showClub \|\| archivedKitKat \? Promise\.resolve\(noTournamentDraw\) : fetchDrawStatus\(row/);
  assert.match(screen, /league && leagueSection && <NativeTeamLeague/);
  assert.match(screen, /!league && !showClubCompetition && !archivedLeague && \(tab === 'Draws' \|\| tab === 'Results'\)/);
});

const kitKatCalendarEvent = {
  ...base, id: 365, event_name: 'Kit Kat Elite Padel League', is_manual: false, is_league: true, is_visible: true,
  start_date: '2026-04-02', end_date: '2026-06-22', event_status: 'active', rankedin_id: '940',
  rankedin_url: 'https://www.rankedin.com/en/teamleague/940/kit-kat-elite-padel-league',
};
const kitKatArchiveApi = load('src/lib/kit-kat-league-archive.ts');

async function kitKatFixtureReceipt() {
  const { teamLeagueFixture } = await import('../../tests/fixtures/teamLeagueSeason.mjs');
  const { captureTeamLeaguePublication } = await import('../../scripts/lib/rankedin-history-team-league-publication.mjs');
  const receipt = await captureTeamLeaguePublication({ args: { event_id: '940', event_key: 'teamleague:940', pool_id: '12616' } }, teamLeagueFixture().source);
  return { source: 'archive', ...receipt.records[0].data.publication };
}

test('KitKat archive eligibility is exact and does not depend on the browser URL implementation', async () => {
  const receipt = await kitKatFixtureReceipt(), calls = [];
  const api = load('src/lib/kit-kat-league-archive.ts', {}, {
    URL: class { constructor() { throw new Error('Platform URL is unavailable'); } },
    URLSearchParams: class { constructor() { throw new Error('Platform URLSearchParams is unavailable'); } },
  });
  const client = { rpc: async (name, args) => { calls.push([name, args.p_league, args.p_pool]); return { data: receipt }; } };
  const source = kitKatCalendarEvent.rankedin_url;
  for (const url of [source, '/en/teamleague/940', `${source}?Po%6Fl=12616#standings`]) {
    assert.equal(api.isKitKatSourceLink(url), true);
    assert.equal(await api.readKitKatCalendarSeason(client, { ...kitKatCalendarEvent, rankedin_url: url }), receipt);
  }
  for (const url of ['//www.rankedin.com/en/teamleague/940', `${source}/../../941`, `${source}/%2e%2e`, `${source}\\941`,
    source.replace('rankedin.com', 'rankedin.com.invalid'), source.replace('/940/', '/941/'),
    `${source}?pool=12616=extra`, `${source}?pool=12617`, `${source}?pool`, `${source}?pool=%GG`, `${source}?pool=12616&POOL=12616`]) {
    assert.equal(await api.readKitKatCalendarSeason(client, { ...kitKatCalendarEvent, rankedin_url: url }), null);
  }
  for (const fields of [{ is_visible: false }, { is_manual: true }, { registration_access: 'code' }, { sanction_status: 'pending' },
    { cancelled_at: '2026-06-01' }, { event_status: 'archived' }, { rankedin_id: '941' }]) {
    assert.equal(await api.readKitKatCalendarSeason(client, { ...kitKatCalendarEvent, ...fields }), null);
  }
  assert.deepEqual(calls, Array(3).fill(['get_public_team_league_season', 940, 12616]));

  const malformed = structuredClone(receipt);
  malformed.board.MatchesSectionModel.Rounds[0].Matches[0].Team1.Id = '999';
  assert.equal(await api.readKitKatSeason({ rpc: async () => ({ data: malformed }) }), null);
  const score = structuredClone(receipt);
  Object.values(score.games)[0][0].MatchResult.Score.DetailedScoring[0].FirstParticipantScore = 'invalid';
  assert.equal(await api.readKitKatSeason({ rpc: async () => ({ data: score }) }), null);
  assert.equal(await api.readKitKatSeason({ rpc: async () => ({ error: { code: 'PGRST202' }, data: null }) }), null);
});

test('the Calendar event opens the exact archived league sections and leaves other leagues on their own route', async () => {
  const React = require('react');
  const { create, act } = require('react-test-renderer');
  const receipt = await kitKatFixtureReceipt();
  let currentReceipt = receipt;
  const routes = [], requests = [], drawReads = [];
  const params = { id: '365', tab: 'fixtures' };
  const named = (...names) => Object.fromEntries(names.map(name => [name, name]));
  const actor = { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) };
  const returned = data => async () => data;
  const screen = load('src/app/(tabs)/(calendar)/events/[id].tsx', {
    'react-native': { ...named('View', 'Pressable', 'ScrollView', 'RefreshControl', 'Modal', 'ActivityIndicator'),
      AppState: { addEventListener: () => ({ remove() {} }) } },
    'expo-router': { useLocalSearchParams: () => params, useFocusEffect: hook => React.useEffect(hook, [hook]), useRouter: () => ({}) },
    'expo-image': named('Image'), '@expo/vector-icons': named('Ionicons'),
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0 }) },
    '@/theme/tokens': { onAccent: () => '#111', loadingBlue: '#111' },
    '@/theme/sapa': { lightSapaTone: () => ({ fill: '#fff' }) },
    '@/hooks/use-tab-scene-padding': { useTabScenePadding: () => 0 },
    '@/lib/analytics': { trackEvent() {} }, '@/lib/notifications': {}, '@/lib/device-calendar': {},
    '@/lib/federation-branding': { fetchEventFederationBranding: returned(null) },
    '@/lib/event-rules': { registrationState: () => 'finished', entryFee: () => 0 },
    '@/lib/home': { eventLocation: () => '', formatEventRange: () => '' },
    '@/lib/site': { openSitePath: async (path, options) => routes.push([path, options.forceBrowser]) },
    '@/lib/calendar-participation': {}, '@/lib/event-map': {}, '@/lib/event-documents': {}, '@/lib/event-pdf-html': {},
    '@/lib/club-league-publication': { clubLeagueCalendarScope: () => null, publicNativeClubLeagueEventId: () => null,
      cancelledNativeClubLeagueEventId: () => null, isRankedinClubLeague: () => false,
      readPublicNativeClubLeague: returned(null), readPublicCancelledNativeClubLeague: returned(null) },
    '@/lib/kit-kat-league-archive': kitKatArchiveApi,
    '@/lib/native-team-league': makeLeagueApi(null),
    '@/lib/team-league-registration': { readPublicLeagueRegistration: returned({ kind: 'legacy' }) },
    '@/lib/club-league-score-submissions': {}, '@/lib/sapa-main-ranking-edition': {}, '@/lib/sapa-main-draw-seeds': {},
    '@/lib/event-teams': { buildEventTeams: () => [] },
    '@/lib/events': { fetchEvent: async route => route === '365' ? kitKatCalendarEvent
      : { ...kitKatCalendarEvent, id: 366, rankedin_id: '941', rankedin_url: '/en/teamleague/941' },
    fetchDrawStatus: async event => { drawReads.push(event.id); return { source: 'none', hasDraw: false }; },
    fetchEventOrganisation: returned(null), fetchEventPlayerRankings: returned([]), currentEmail: returned(null) },
    '@/lib/supabase': { supabase: { auth: actor, rpc: async (name, args) => {
      requests.push([name, args.p_league, args.p_pool]);
      return { data: currentReceipt };
    } } },
    '@/components/messaging/entry-buttons': named('EventMessagesButton'),
    '@/components/events/follow-tournament': named('EventNotificationBell'),
    '@/components/events/tournament-draw': named('TournamentDraw'),
    '@/components/events/club-league-round': named('ClubLeagueRoundView'),
    '@/components/events/native-team-league': named('NativeTeamLeague'),
    '@/components/events/team-league-registration': named('TeamLeagueRegistration'),
    '@/components/events/club-league-registration': named('ClubLeagueRegistration'),
    '@/components/events/club-league-fee-card': named('ClubLeagueFeeCard'),
    '@/components/events/event-ui': named('Notice'),
    '@/components/events/website-ui': { ...named('Accordion', 'CircleAction', 'EventIcon', 'EventText', 'Fade', 'InfoRows', 'WebsiteHeader', 'EventAccent'),
      useEventAccent: () => '#fff' },
    '@/components/events/event-timeline': named('EventTimeline', 'RegistrationCountdown'),
    '@/components/events/event-title': named('EventTitle'), '@/components/guided-tour': named('TourTarget', 'TourScrollScope', 'ContextualTip'),
    '@/components/events/event-teams': named('TeamDivisionCard', 'TopSeedRows'),
    '@/components/events/event-rich-text': named('EventRichText'), '@/components/events/event-location': named('EventLocation'),
    '@/components/events/event-content': named('TournamentDetails', 'PrizeMoney', 'EventWeatherSection'),
    '@/components/events/event-information': named('EventInformation'), '@/components/events/event-activity': named('EventActivity'),
    '@/components/events/event-media': named('EventMedia'), '@/components/events/registration-entries': named('RegistrationEntries'),
    '@/components/events/historical-tournament-entries': { default: 'HistoricalTournamentEntries' },
  }).default;
  const previousAct = global.IS_REACT_ACT_ENVIRONMENT;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(screen)); });
    assert.deepEqual(requests, [['get_public_team_league_season', 940, 12616]]);
    assert.deepEqual(drawReads, []);
    await act(async () => renderer.root.findByProps({ label: 'View league fixtures on 4M' }).props.onPress());
    assert.deepEqual(routes, [['/tournaments/kit-kat-league?tab=fixtures', true]]);
    assert.equal(renderer.root.findAllByType('NativeTeamLeague').length, 0);

    params.tab = 'standings';
    await act(async () => renderer.update(React.createElement(screen)));
    await act(async () => renderer.root.findByProps({ label: 'View league standings on 4M' }).props.onPress());
    assert.deepEqual(routes.at(-1), ['/tournaments/kit-kat-league?tab=standings', true]);

    params.tab = 'teams';
    await act(async () => renderer.update(React.createElement(screen)));
    await act(async () => renderer.root.findByProps({ label: 'View league teams on 4M' }).props.onPress());
    assert.deepEqual(routes.at(-1), ['/tournaments/kit-kat-league?tab=teams', true]);

    params.tab = 'Activity';
    await act(async () => renderer.update(React.createElement(screen)));
    assert.equal(renderer.root.findByType('EventActivity').props.showTournamentCompetition, false);

    params.id = '366';
    params.tab = 'Results';
    await act(async () => renderer.update(React.createElement(screen)));
    assert.deepEqual(drawReads, [366]);
    assert.equal(requests.length, 1);
    assert.equal(renderer.root.findAllByProps({ label: 'View league standings on 4M' }).length, 0);

    currentReceipt = { ...receipt, poolId: '12617' };
    params.id = '365';
    await act(async () => renderer.update(React.createElement(screen)));
    assert.deepEqual(drawReads, [366, 365]);
    assert.equal(requests.length, 2);
    assert.equal(renderer.root.findAllByProps({ label: 'View league standings on 4M' }).length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    global.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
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

test('mobile reads exact validated pools and falls back only when the new RPC is missing', async () => {
  const configured = makeLeagueApi(pooledSeason);
  assert.equal(await configured.fetchPublicNativeTeamLeague(leagueEvent), pooledSeason);
  assert.deepEqual(configured.calls, [[leagueRpc, '41']]);

  const { pools: _pools, ...unversionedLeague } = leagueSeason;
  for (const [code, season] of [['PGRST202', unversionedLeague], ['42883', leagueSeason]]) {
    const legacy = makeLeagueApi(null, { code }, season);
    assert.equal(await legacy.fetchPublicNativeTeamLeague(leagueEvent), season);
    assert.deepEqual(legacy.calls, [[leagueRpc, '41'], [oldLeagueRpc, '41']]);
  }

  const wrongFallback = makeLeagueApi(null, { code: 'PGRST202' }, pooledSeason);
  assert.equal(await wrongFallback.fetchPublicNativeTeamLeague(leagueEvent), null);
  assert.deepEqual(wrongFallback.calls, [[leagueRpc, '41'], [oldLeagueRpc, '41']]);
  for (const result of [
    [null, null], [null, { code: '42501' }], [unversionedLeague, null],
    [{ ...pooledSeason, pools: undefined }, null],
    [{ ...pooledSeason, teams: pooledTeams.map((team, index) => index ? team : { ...team, poolId: null }) }, null],
    [{ ...pooledSeason, fixtures: pooledFixtures.map((fixture, index) => index ? fixture : { ...fixture, awayTeamId: pooledTeams.at(-1).id }) }, null],
  ]) {
    const rejected = makeLeagueApi(...result, leagueSeason);
    assert.equal(await rejected.fetchPublicNativeTeamLeague(leagueEvent), null);
    assert.deepEqual(rejected.calls, [[leagueRpc, '41']]);
  }
});

test('native Teams, Fixtures and Standings render saved pairs, set scores and exact competition points', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const View = ({ children }) => React.createElement('div', null, children);
  const Text = ({ children, accessibilityLabel }) => React.createElement('span', { 'aria-label': accessibilityLabel }, children);
  const Pressable = ({ children, accessibilityState }) => React.createElement('button', {
    'aria-expanded': accessibilityState?.expanded, 'aria-pressed': accessibilityState?.selected,
  }, children);
  const { NativeTeamLeague } = load('src/components/events/native-team-league.tsx', {
    'react-native': { View, Pressable, ScrollView: View, StyleSheet: { create: value => value } },
    './native-captain-lineups': { NativeCaptainFixtures: ({ season, children }) =>
      children(fixture => React.createElement('i', { 'data-fixture': fixture.id, 'data-season-fixtures': season.fixtures.length }), null) },
    '@/components/select-field': { SelectField: ({ label, value, options }) => React.createElement('select', {
      'aria-label': label, defaultValue: value,
    }, options.map(option => React.createElement('option', { key: option.value, value: option.value }, option.label))) },
    './website-ui': { EventIcon: () => null, EventText: Text },
    '@/theme/tokens': load('src/theme/tokens.ts'),
    '@/lib/tournament-draw': { drawMatchWhen: () => 'Sun, 1 Nov 13:00 SAST' },
    '@/lib/native-team-league-standings': leagueStandings,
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
  const later = render('Fixtures', { matchId: 'league-fixture-b' });
  assert.match(later, /data-fixture="league-fixture-b"/);
  assert.doesNotMatch(later, /data-fixture="league-fixture-a"/);
  assert.match(render('Standings'), /League standings.*North Club.*5 pts.*South Club.*0 pts/);
  const target = pooledFixtures[4];
  const poolRender = (section, matchId) => render(section, { season: pooledSeason, matchId });
  assert.match(poolRender('Teams'), /<select aria-label="Pool".*False Bay.*Cape Point/);
  assert.doesNotMatch(poolRender('Teams'), /Highveld Aces/);

  const { sharedLinkDestination } = load('src/lib/shared-links.ts', {}, { URL });
  const linked = new URL(sharedLinkDestination(`https://4mpadel.co.za/calendar/41?tab=fixtures&match=${target.id}`), 'https://4mpadel.co.za');
  assert.equal(linked.pathname, '/events/41');
  const { requestedEventDetailTab, nativeLeagueSection } = makeLeagueApi(pooledSeason);
  const tab = requestedEventDetailTab(linked.searchParams.get('tab'), linked.searchParams.has('match'));
  const linkedFixtures = poolRender(nativeLeagueSection(tab, pooledSeason), linked.searchParams.get('match'));
  assert.match(linkedFixtures, new RegExp(`<option value="${pools[1].id}" selected="">Highveld</option>`));
  assert.match(linkedFixtures, /<button aria-pressed="true"><span>Round 2<\/span><\/button>/);
  assert.match(linkedFixtures, /Highveld Aces vs Pretoria Spinners.*Highveld Court 2/);
  assert.match(linkedFixtures, new RegExp(`data-fixture="${target.id}" data-season-fixtures="6"`));
  assert.doesNotMatch(linkedFixtures, /Joburg Racquets|Coastal Court/);
  assert.match(poolRender('Standings', target.id), /#1 · Highveld Aces.*5 pts.*Pretoria Spinners/);
  assert.doesNotMatch(poolRender('Standings', target.id), /False Bay|Hout Bay/);

});

const signupTeams = [
  { id: '00000000-0000-4000-8000-000000000021', name: 'North Club' },
  { id: '00000000-0000-4000-8000-000000000022', name: 'South Club' },
];
const signupReceipt = { eventId: 41, open: true, teams: signupTeams };
const makeSignupApi = ({ publicData = signupReceipt, publicError = null, mine = null, save } = {}) => {
  const calls = [];
  let actor = 'first-player';
  const setActor = value => { actor = value; };
  const api = load('src/lib/team-league-registration.ts', {
    './native-team-league': makeLeagueApi(null),
    './supabase': { supabase: {
      auth: { getSession: async () => ({ data: { session: actor ? { user: { id: actor } } : null } }) },
      rpc(name, args) {
        calls.push({ name, ...args });
        if (name === 'get_public_native_team_league_registration') return Promise.resolve({ data: publicData, error: publicError });
        return { abortSignal: async signal => {
          assert.equal(signal.aborted, false);
          if (name === 'get_my_native_team_league_registration') return { data: mine };
          assert.equal(name, 'save_my_native_team_league_registration');
          return save(args, setActor);
        } };
      },
    } },
  });
  return { ...api, calls, setActor };
};

test('a matching public team registration config excludes new paid entries before and after signup closes', async () => {
  for (const open of [true, false]) {
    const api = makeSignupApi({ publicData: { ...signupReceipt, open } });
    const result = await api.readPublicLeagueRegistration(leagueEvent);
    assert.equal(result.kind, 'configured');
    assert.equal(result.registration.eventId, '41');
    assert.equal(result.registration.open, open);
    assert.deepEqual(Array.from(result.registration.teams, team => team.name), ['North Club', 'South Club']);
    assert.deepEqual(api.calls, [{ name: 'get_public_native_team_league_registration', p_event: '41' }]);
  }
  const eventScreen = fs.readFileSync('src/app/(tabs)/(calendar)/events/[id].tsx', 'utf8');
  assert.match(eventScreen, /<EventContent key=\{id\}/);
  assert.match(eventScreen, /<TeamLeagueRegistration/);
  assert.match(eventScreen, /allowNewRegistration=\{allowNewRegistration\}/);
  const checkoutScreen = fs.readFileSync('src/app/events/register.tsx', 'utf8');
  assert.match(checkoutScreen, /const legacyEntryAction = payOnly \|\| mode === 'add-partner'/);
  assert.match(checkoutScreen, /showPaymentStatus \? <>[\s\S]*?leagueCheckoutBlocked \? <>/);
  assert.equal((checkoutScreen.match(/await requireNewRegistration\(\);\s+const result = await invokeCheckout\(input/g) || []).length, 2);
});

test('team signup never reuses foreign or malformed receipts and preserves older event registration', async () => {
  for (const publicData of [
    { ...signupReceipt, eventId: 42 },
    { ...signupReceipt, open: 'false' },
    { ...signupReceipt, teams: [] },
    { ...signupReceipt, teams: [{ id: 'unknown', name: 'Foreign' }] },
    { ...signupReceipt, teams: [signupTeams[0], signupTeams[0]] },
  ]) {
    assert.equal((await makeSignupApi({ publicData }).readPublicLeagueRegistration(leagueEvent)).kind, 'unavailable');
  }
  assert.equal((await makeSignupApi({ publicError: { code: '503' } }).readPublicLeagueRegistration(leagueEvent)).kind, 'unavailable');
  assert.equal((await makeSignupApi({ publicError: { code: 'PGRST202' } }).readPublicLeagueRegistration(leagueEvent)).kind, 'legacy');
  assert.equal((await makeSignupApi({ publicData: null }).readPublicLeagueRegistration(leagueEvent)).kind, 'legacy');
  const api = makeSignupApi();
  for (const fields of [{ is_manual: false }, { is_league: false }, { is_visible: false }, { registration_access: 'private' }]) {
    assert.equal((await api.readPublicLeagueRegistration({ ...leagueEvent, ...fields })).kind, 'legacy');
  }
  assert.equal(api.calls.length, 0);
});

test('a claimed Club League receipt closes native signup without creating a Team League request', async () => {
  const club = { eventId: 41, open: false, teams: [], format: 'club' };
  const api = makeSignupApi({ publicData: club });
  const result = await api.readPublicLeagueRegistration(leagueEvent);
  assert.equal(result.kind, 'club');
  assert.equal(result.eventId, '41');
  assert.equal(result.registration, undefined);
  assert.deepEqual(api.calls, [{ name: 'get_public_native_team_league_registration', p_event: '41' }]);

  for (const publicData of [{ ...club, eventId: 42 }, { ...club, open: true }, { ...club, teams: signupTeams }, { ...club, format: 'unknown' }]) {
    assert.equal((await makeSignupApi({ publicData }).readPublicLeagueRegistration(leagueEvent)).kind, 'unavailable');
  }
  const eventScreen = fs.readFileSync('src/app/(tabs)/(calendar)/events/[id].tsx', 'utf8');
  assert.match(eventScreen, /const isClubLeague = !!nativeClub \|\| clubRegistration/);
  assert.match(eventScreen, /clubRegistration \? 'Club League round awaiting publication'/);
  assert.match(eventScreen, /clubRegistration && <View[^>]+onLayout=\{revealSignup\}>\s+<ClubLeagueRegistration eventId=\{String\(event.id\)\}/);
});

test('a team request and a pending withdrawal use the exact event, revision and team', async () => {
  const [north, south] = signupTeams, signal = new AbortController().signal, player = 'first-player';
  const api = makeSignupApi({ mine: { eventId: 41, status: 'none', teamId: null, revision: 0 }, save: args => ({
    data: { eventId: 41, status: args.p_action === 'request' ? 'pending' : 'withdrawn',
      teamId: args.p_team ?? north.id, revision: args.p_expected_revision + 1 },
  }) });
  const { registration } = await api.readPublicLeagueRegistration(leagueEvent);
  const before = await api.fetchMyLeagueRequest(registration, player, signal);
  assert.equal(before.status, 'none');
  const pending = await api.saveMyLeagueRequest(registration, before, player, 'request', north.id, signal);
  assert.equal(pending.teamId, north.id);
  assert.equal(pending.status, 'pending');
  await assert.rejects(api.saveMyLeagueRequest(registration, pending, player, 'request', south.id, signal), /latest team request/);
  const withdrawn = await api.saveMyLeagueRequest({ ...registration, open: false }, pending, player, 'withdraw', null, signal);
  assert.equal(withdrawn.status, 'withdrawn');
  assert.equal(withdrawn.revision, 2);
  assert.equal(withdrawn.teamId, north.id);
  assert.equal(api.canRequestLeagueTeam(registration, withdrawn), true);
  assert.equal(api.canRequestLeagueTeam({ ...registration, open: false }, withdrawn), false);
  assert.deepEqual(api.calls.slice(1), [
    { name: 'get_my_native_team_league_registration', p_event: '41' },
    { name: 'save_my_native_team_league_registration', p_event: '41', p_team: north.id, p_expected_revision: 0, p_action: 'request' },
    { name: 'save_my_native_team_league_registration', p_event: '41', p_team: null, p_expected_revision: 1, p_action: 'withdraw' },
  ]);
});

test('private team requests preserve rostered revisions, reject stale saves and never cross player accounts', async () => {
  const [north] = signupTeams, signal = new AbortController().signal, player = 'first-player';
  const before = { eventId: '41', status: 'declined', teamId: north.id, revision: 4 };
  const api = makeSignupApi({
    mine: { ...before, status: 'rostered' },
    save: () => ({ data: null, error: { code: '40001' } }),
  });
  const { registration } = await api.readPublicLeagueRegistration(leagueEvent);
  const rostered = await api.fetchMyLeagueRequest(registration, player, signal);
  assert.equal(rostered.revision, 4);
  assert.equal(api.canRequestLeagueTeam(registration, rostered), false);
  await assert.rejects(api.saveMyLeagueRequest(registration, before, player, 'request', north.id, signal), /request changed/);
  api.setActor('second-player');
  const calls = api.calls.length;
  await assert.rejects(api.saveMyLeagueRequest(registration, before, player, 'request', north.id, signal), /account changed/);
  assert.equal(api.calls.length, calls);
  const changed = makeSignupApi({ save: (_args, setActor) => {
    setActor('second-player');
    return { data: { ...before, status: 'pending', revision: 5 } };
  } });
  await assert.rejects(changed.saveMyLeagueRequest(registration, before, player, 'request', north.id, signal), /account changed/);
  for (const mine of [{ ...before, eventId: 42 }, { ...before, revision: 0 }, { ...before, teamId: null },
    { ...before, status: 'none', teamId: null }]) {
    await assert.rejects(makeSignupApi({ mine }).fetchMyLeagueRequest(registration, player, signal), /could not be confirmed/);
  }
  const withdrawn = { ...before, status: 'withdrawn', revision: 5 };
  for (const data of [{ ...withdrawn, revision: 6 }, { ...withdrawn, teamId: signupTeams[1].id }]) {
    const unexpected = makeSignupApi({ save: () => ({ data }) });
    await assert.rejects(unexpected.saveMyLeagueRequest(registration, { ...before, status: 'pending' }, player, 'withdraw', null, signal), /could not be confirmed/);
  }
  assert.equal(await makeSignupApi().fetchMyLeagueRequest(registration, player, signal), null);
});

function nativeHookHost() {
  const cells = [], effects = [];
  let index = 0;
  const changed = (before, after) => !before || after.some((value, i) => !Object.is(value, before[i]));
  const hooks = {
    useState(initial) {
      const slot = index++;
      if (!(slot in cells)) cells[slot] = initial;
      return [cells[slot], value => {
        cells[slot] = typeof value === 'function' ? value(cells[slot]) : value;
      }];
    },
    useRef(current) {
      const slot = index++;
      return cells[slot] ??= { current };
    },
    useCallback(fn, deps) {
      const slot = index++;
      if (changed(cells[slot]?.deps, deps)) cells[slot] = { deps, fn };
      return cells[slot].fn;
    },
    useEffect(effect, deps) {
      const slot = index++;
      if (!changed(cells[slot]?.deps, deps)) return;
      effects.push(() => {
        cells[slot]?.cleanup?.();
        cells[slot] = { deps, cleanup: effect() };
      });
    },
  };
  async function render(component) {
    for (let renders = 0; renders < 6; renders++) {
      index = 0;
      const tree = component();
      if (!effects.length) return tree;
      effects.splice(0).forEach(effect => effect());
      await flushNativeEffects();
    }
    throw new Error('Native fixture did not settle.');
  }
  return { hooks, render, unmount: () => cells.forEach(cell => cell?.cleanup?.()) };
}

const nativeJsx = (type, props) => ({ type, props });
const flushNativeEffects = () => new Promise(resolve => setImmediate(resolve));
const find = (node, type, matches) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.map(child => find(child, type, matches)).find(Boolean);
    if (node.type === type && matches(node.props)) return node.props;
    return find(node.props?.children, type, matches);
  };

test('changing the public pool carries the selection into the other league tabs', async () => {
  let host = nativeHookHost(), scope;
  const { NativeTeamLeague } = load('src/components/events/native-team-league.tsx', {
    react: { useState: initial => host.hooks.useState(initial) },
    'react/jsx-runtime': { jsx: (type, props, key) => ({ type, props, key }), jsxs: nativeJsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', StyleSheet: { create: value => value } },
    './native-captain-lineups': {},
    './website-ui': {},
    '@/components/select-field': { SelectField: 'SelectField' },
    '@/theme/tokens': { lightBrand: {} },
    '@/lib/tournament-draw': {},
    '@/lib/native-team-league-standings': leagueStandings,
  });
  const renderTab = (section, matchId = pooledFixtures[1].id) => {
    const screen = NativeTeamLeague({ season: pooledSeason, section, matchId });
    if (screen.key !== scope) {
      host.unmount();
      host = nativeHookHost();
      scope = screen.key;
    }
    return host.render(() => screen.type(screen.props));
  };
  const teams = await renderTab('Teams');
  const picker = find(teams, 'SelectField', props => props.label === 'Pool');
  assert.equal(picker.value, pools[0].id);
  picker.onChange(pools[1].id);
  const switched = await renderTab('Teams');
  assert.deepEqual(Array.from(switched.props.children[1].props.teams, team => team.id), pooledTeams.slice(3).map(team => team.id));
  assert.equal((await renderTab('Fixtures')).props.children[1].props.poolId, pools[1].id);
  assert.equal((await renderTab('Standings')).props.children[1].props.poolId, pools[1].id);

  const linked = await renderTab('Fixtures', pooledFixtures[2].id);
  assert.equal(linked.props.children[1].props.poolId, pools[0].id);
  assert.equal(linked.props.children[1].props.matchId, pooledFixtures[2].id);
});

test('native team signup uses a compact searchable picker and requires a current team selection', async () => {
  // Mount the signup card with the native controls replaced by inspectable nodes.
  const host = nativeHookHost(), saves = [];
  const hooks = host.hooks;
  const jsx = nativeJsx;
  const player = 'first-player';
  const { TeamLeagueRegistration } = load('src/components/events/team-league-registration.tsx', {
    react: hooks,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { ActivityIndicator: 'ActivityIndicator', View: 'View', StyleSheet: { create: value => value } },
    'expo-router': { useRouter: () => ({}), useFocusEffect: fn => hooks.useEffect(fn, [fn]) },
    '@/components/select-field': { SelectField: 'SelectField' },
    '@/lib/supabase': { supabase: { auth: {
      getSession: async () => ({ data: { session: { user: { id: player } } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    } } },
    '@/lib/team-league-registration': {
      canRequestLeagueTeam: makeSignupApi().canRequestLeagueTeam,
      fetchMyLeagueRequest: async () => ({ eventId: '41', status: 'none', teamId: null, revision: 0 }),
      saveMyLeagueRequest: async (registration, request, actor, action, team, signal) => {
        saves.push([registration.eventId, request.revision, actor, action, team, signal.aborted]);
        return { eventId: '41', status: 'pending', teamId: team, revision: 1 };
      },
    },
    '@/theme/tokens': { lightBrand: {} },
    './event-ui': { ActionButton: 'ActionButton' },
    './website-ui': { EventText: 'Text' },
  });
  const longNames = Array.from({ length: 16 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    name: `South African Coastal and Winelands Performance Padel Squad ${i + 1}`,
  }));
  const registration = { eventId: '41', open: true, teams: longNames };
  let current = registration;
  const render = async () => {
    const tree = await host.render(() => TeamLeagueRegistration({ registration: current, published: false }));
    return {
      pick: find(tree, 'SelectField', () => true),
      submit: find(tree, 'ActionButton', props => props.label === 'Request to join'),
      text: content => find(tree, 'Text', props => props.children === content),
    };
  };
  const last = longNames.at(-1);
  let view = await render();
  assert.equal(view.pick.searchable, true);
  assert.equal(view.pick.presentation, 'dialog');
  assert.deepEqual(Array.from(view.pick.options, option => [option.value, option.label]), longNames.map(team => [team.id, team.name]));
  assert.equal(view.submit.disabled, true);
  view.submit.onPress();
  assert.deepEqual(saves, []);

  view.pick.onChange(last.id);
  view = await render();
  assert.equal(view.pick.value, last.id);
  assert.equal(view.submit.disabled, false);

  current = { ...registration, teams: longNames.slice(0, -1) };
  view = await render();
  assert.equal(view.pick.value, '');
  assert.equal(view.submit.disabled, true);
  view.submit.onPress();
  assert.deepEqual(saves, []);

  current = registration;
  view = await render();
  assert.equal(view.submit.disabled, true);
  view.pick.onChange(last.id);
  view = await render();
  view.submit.onPress();
  await new Promise(resolve => setImmediate(resolve));
  view = await render();
  assert.deepEqual(saves, [['41', 0, player, 'request', last.id, false]]);
  assert.ok(view.text('Pending approval'));
  assert.ok(view.text(last.name));
  assert.equal(view.pick, undefined);
});

test('native Club signup reviews exact doubles players and keeps pending requests scoped', async () => {
  const api = load('src/lib/club-league-registration.ts');
  const eventId = '615';
  const alice = { id: '101', name: 'Alice' };
  const partner = { id: '202', name: 'Jamie Smith' };
  const mate = { id: '203', name: 'Jamie Smith' };
  const registration = { eventId, round: 1, entrySize: 1, open: true };
  let actor = null, authChange, publicConfig = registration, request = null, stale = false, deferredSearch;
  let refreshKey = 0;
  const lookups = [], searches = [], writes = [], navigation = [];
  const viewHost = nativeHookHost();
  let formHost = nativeHookHost(), selected = viewHost.hooks;
  const hooks = Object.fromEntries(Object.keys(selected).map(name => [name, (...args) => selected[name](...args)]));
  const { ClubLeagueRegistration } = load('src/components/events/club-league-registration.tsx', {
    react: hooks,
    './club-league-fee-card': { ClubLeagueFeeCard: 'FeeCard' },
    'react/jsx-runtime': { jsx: nativeJsx, jsxs: nativeJsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', TextInput: 'TextInput', Pressable: 'Pressable', ActivityIndicator: 'Spinner', StyleSheet: { create: rules => rules } },
    'expo-router': { useFocusEffect: fn => hooks.useEffect(fn, [fn]), useRouter: () => ({ push: path => navigation.push(path) }) },
    '@/lib/supabase': { supabase: { auth: {
      getSession: async () => ({ data: { session: actor && { user: { id: actor } } } }),
      onAuthStateChange: fn => {
        authChange = id => { actor = id; fn('AUTH', id && { user: { id } }); };
        return { data: { subscription: { unsubscribe() {} } } };
      },
    } } },
    '@/lib/club-league-registration': {
      ...api,
      readPublicClubRegistration: async (_client, event, signal) => {
        assert.equal(event, eventId);
        assert.equal(signal.aborted, false);
        return publicConfig;
      },
      readMyClubRegistration: async (_client, event, session, signal) => {
        lookups.push({ event, session, signal });
        return { eventId: event, round: publicConfig.round, signupRevision: 3, playerId: session,
          rostered: false, request: request?.players.some(player => player.id === session) ? request : null };
      },
      findClubRegistrationPartners: async (_client, config, session, name, signal) => {
        searches.push({ eventId: config.eventId, round: config.round, session, name, signal });
        if (name === 'Delayed') return new Promise(resolve => { deferredSearch = resolve; });
        return [partner, mate];
      },
      saveClubRegistration: async (_client, config, receipt, session, action, partnerId, signal) => {
        writes.push({ eventId: config.eventId, round: config.round, signupRevision: receipt.signupRevision,
          session, request: receipt.request?.id ?? null, revision: receipt.request?.revision ?? 0, action, partnerId });
        assert.equal(signal.aborted, false);
        if (stale) throw new Error('Your request or round changed. Reload your request and review it again.');
        const status = { request: partnerId ? 'invited' : 'pending', accept: 'pending', decline: 'declined', withdraw: 'withdrawn' }[action];
        request = action === 'request' ? {
          id: 'entry-' + writes.length, revision: 1, status, inviterId: session,
          players: [alice, ...[partner, mate].filter(player => player.id === partnerId)],
        } : { ...request, status, revision: request.revision + 1 };
        return { ...receipt, request };
      },
    },
    '@/theme/tokens': { lightBrand: {} },
    './event-ui': { ActionButton: 'ActionButton' },
    './website-ui': { EventText: 'Text' },
  });

  const screen = async () => {
    selected = viewHost.hooks;
    return viewHost.render(() => ClubLeagueRegistration({ eventId, refreshKey }));
  };
  const form = async () => {
    const tree = await screen();
    const content = tree.props.children[1]?.props.children?.[1];
    if (content?.type?.name !== 'ClubSignupRequest') return tree;
    selected = formHost.hooks;
    return formHost.render(() => content.type(content.props));
  };
  const resetForm = () => {
    formHost.unmount();
    formHost = nativeHookHost();
  };
  const account = async id => {
    authChange(id);
    resetForm();
    await flushNativeEffects();
    return form();
  };
  const button = (tree, label) => find(tree, 'ActionButton', props => props.label === label);
  const text = (tree, value) => find(tree, 'Text', props => props.children === value);
  const checkPress = async (tree, label) => {
    assert.ok(button(tree, label), label);
    button(tree, label).onPress();
    await flushNativeEffects();
    return form();
  };

  let tree = await screen();
  assert.equal(lookups.length, 0);
  button(tree, 'Sign in to enter').onPress();
  assert.deepEqual(navigation, ['/(auth)/sign-in']);
  tree = await account(alice.id);
  tree = await checkPress(tree, 'Request to enter singles');
  assert.ok(text(tree, 'Awaiting organiser review.'));
  assert.deepEqual(writes[0], { eventId, round: 1, signupRevision: 3, session: alice.id, request: null, revision: 0, action: 'request', partnerId: null });
  tree = await checkPress(tree, 'Withdraw request');
  assert.equal(writes.length, 1);
  tree = await checkPress(tree, 'Confirm withdrawal');
  assert.ok(text(tree, 'This entry request was withdrawn.'));

  publicConfig = { ...registration, round: 2, entrySize: 2 };
  request = null;
  await account(null);
  tree = await account(alice.id);
  const input = tree => find(tree, 'TextInput', props => props.accessibilityLabel === 'Search doubles partners by name');
  assert.equal(button(tree, 'Find a partner').disabled, true);
  input(tree).onChangeText('Jamie');
  tree = await form();
  tree = await checkPress(tree, 'Find a partner');
  assert.deepEqual([searches[0].eventId, searches[0].round, searches[0].session, searches[0].name], [eventId, 2, alice.id, 'Jamie']);
  const select = find(tree, 'Pressable', props => props.accessibilityLabel === 'Select Jamie Smith, 4M player 202');
  select.onPress();
  tree = await form();
  assert.ok(text(tree, 'Review doubles invitation'));
  assert.ok(text(tree, '4M player 202'));
  assert.ok(text(tree, partner.name));
  assert.equal(writes.length, 2);
  tree = await checkPress(tree, 'Send doubles invitation');
  assert.equal(writes.at(-1).partnerId, partner.id);
  assert.ok(text(tree, 'Waiting for your partner to accept.'));

  publicConfig = { ...publicConfig, open: false };
  const invitation = request;
  tree = await account(partner.id);
  assert.ok(text(tree, 'You’ve been invited to play doubles.'));
  assert.ok(text(tree, alice.name));
  assert.equal(button(tree, 'Request without a partner'), undefined);
  stale = true;
  tree = await checkPress(tree, 'Accept invitation');
  assert.equal(button(tree, 'Accept invitation'), undefined);
  assert.ok(text(tree, 'Your request or round changed. Reload your request and review it again.'));
  stale = false;
  request = { ...invitation, revision: 2 };
  button(tree, 'Reload your request').onPress();
  resetForm();
  tree = await form();
  tree = await checkPress(tree, 'Decline invitation');
  assert.ok(text(tree, 'Decline this invitation?'));
  tree = await checkPress(tree, 'Cancel review');
  tree = await checkPress(tree, 'Accept invitation');
  assert.deepEqual(writes.at(-1), { eventId, round: 2, signupRevision: 3, session: partner.id, request: invitation.id, revision: 2, action: 'accept', partnerId: null });
  assert.ok(text(tree, 'Awaiting organiser review.'));
  request = { ...request, status: 'approved', revision: 4 };
  refreshKey += 1;
  resetForm();
  tree = await form();
  assert.ok(text(tree, 'Approved. The organiser will place you in a pool.'));

  request = { ...invitation, revision: 3 };
  refreshKey += 1;
  resetForm();
  tree = await form();
  tree = await checkPress(tree, 'Decline invitation');
  tree = await checkPress(tree, 'Confirm decline');
  assert.deepEqual(writes.at(-1), { eventId, round: 2, signupRevision: 3, session: partner.id, request: invitation.id, revision: 3, action: 'decline', partnerId: null });
  assert.ok(text(tree, 'This entry request was declined.'));

  publicConfig = { ...publicConfig, open: true, round: 3 };
  request = null;
  tree = await account(alice.id);
  input(tree).onChangeText('Delayed');
  tree = await form();
  await checkPress(tree, 'Find a partner');
  const scope = lookups.at(-1).signal;
  const lastSearch = searches.at(-1).signal;
  await account(null);
  assert.equal(scope.aborted, true);
  assert.equal(lastSearch.aborted, true);
  deferredSearch([partner]);
  await flushNativeEffects();
  tree = await account(alice.id);
  assert.equal(find(tree, 'Pressable', () => true), undefined);
  tree = await checkPress(tree, 'Request without a partner');
  tree = await checkPress(tree, 'Send entry request');
  assert.equal(writes.at(-1).partnerId, null);
  assert.ok(text(tree, 'The organiser will help find a partner.'));

  publicConfig = null;
  await account(null);
  const before = lookups.length;
  tree = await account(alice.id);
  assert.equal(lookups.length, before);
  assert.ok(text(tree, 'Contact the organiser about entries.'));
  assert.equal(button(tree, 'Request to enter singles'), undefined);
  viewHost.unmount();
});


test('native captain reviews and reloads an exact fixture, with read-only scores and account isolation', async () => {
  const screen = nativeHookHost(), form = nativeHookHost();
  let activeHooks = screen.hooks;
  const hooks = Object.fromEntries(Object.keys(activeHooks).map(name => [name, (...args) => activeHooks[name](...args)]));
  const api = load('src/lib/team-league-captain-lineups.ts');
  const reads = [], writes = [];
  const captainActor = 'captain-player';
  const selected = { ...scoredLeagueFixture, id: 'upcoming-own-fixture', round: 2, startsAt: '2099-11-01T11:00:00Z', games: [] };
  const other = { ...selected, id: 'unrelated-fixture', homeTeamId: 'c', awayTeamId: 'd' };
  const locked = { ...scoredLeagueFixture, startsAt: '2099-10-01T11:00:00Z' };
  const season = { ...leagueSeason, rules: { ...leagueSeason.rules, gamesPerFixture: 1 }, fixtures: [locked, other, selected] };
  const receiptFor = ({ id, round, startsAt, court }) => ({
    id, round, startsAt, court, opponentName: 'South Club', editable: true, revision: 0, pairs: null,
  });
  let saved = receiptFor(selected);
  const closed = { ...receiptFor(locked), revision: 1, pairs: [['101', '102']] };
  let changeActor, now = Date.now();
  class FixtureClock extends Date { static now() { return now; } }
  const { NativeCaptainFixtures } = load('src/components/events/native-captain-lineups.tsx', {
    react: hooks,
    'react/jsx-runtime': { jsx: nativeJsx, jsxs: nativeJsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', StyleSheet: { create: value => value } },
    'expo-router': { useFocusEffect: fn => hooks.useEffect(fn, [fn]) },
    '@/lib/supabase': { supabase: { auth: {
      getSession: async () => ({ data: { session: { user: { id: captainActor } } } }),
      onAuthStateChange: callback => {
        changeActor = id => callback('SIGNED_IN', { user: { id } });
        return { data: { subscription: { unsubscribe() {} } } };
      },
    } } },
    '@/lib/team-league-captain-lineups': {
      ...api,
      readVerifiedCaptainLineups: async (_client, snapshot, actor, signal) => {
        reads.push({ eventId: snapshot.eventId, actor, signal });
        return actor === captainActor ? {
          eventId: '41', teamId: 'a', teamName: 'North Club', gamesPerFixture: 1,
          roster: leagueSeason.teams[0].players, fixtures: [closed, saved],
        } : null;
      },
      saveCaptainLineup: async (_client, captain, fixture, candidate, actor) => {
        writes.push(JSON.parse(JSON.stringify([captain.eventId, fixture.id, fixture.revision, candidate, actor])));
        if (writes.length === 1) throw new api.CaptainLineupConflict();
        saved = { ...fixture, pairs: candidate, revision: fixture.revision + 1 };
        return saved;
      },
    },
    '@/components/select-field': { SelectField: 'SelectField' },
    '@/lib/tournament-draw': { drawMatchWhen: () => 'Sun, 1 Nov 13:00 SAST' },
    '@/theme/tokens': { lightBrand: {} },
    './event-ui': { ActionButton: 'ActionButton' },
    './native-team-score-reports': { CaptainFixtureScoreReport: 'CaptainFixtureScoreReport' },
    './website-ui': { EventText: 'Text' },
  }, { Date: FixtureClock });
  async function fixtureControls() {
    activeHooks = screen.hooks;
    return screen.render(() => NativeCaptainFixtures({ season, children: control => season.fixtures.map(control) }));
  }
  async function editor(host, index) {
    const node = (await fixtureControls())[index];
    activeHooks = host.hooks;
    return host.render(() => node.type(node.props));
  }
  const button = (tree, label) => find(tree, 'ActionButton', props => props.label === label);
  const field = (tree, label) => find(tree, 'SelectField', props => props.label === label);
  const text = (tree, content) => find(tree, 'Text', props => props.children === content);

  const fixtures = await fixtureControls();
  assert.equal(fixtures[1], null);
  assert.equal(fixtures[2].props.fixture.id, selected.id);
  assert.equal(fixtures[0].props.scoreAction, false);
  assert.equal(fixtures[2].props.scoreAction.props.fixture.id, selected.id);
  assert.equal(fixtures[2].props.scoreAction.props.teamId, 'a');
  assert.equal(reads[0].eventId, 41);

  const scoredForm = nativeHookHost();
  let rendered = await editor(scoredForm, 0);
  button(rendered, 'View captain line-up').onPress();
  rendered = await editor(scoredForm, 0);
  assert.ok(text(rendered, 'Your saved line-up'));
  assert.equal(button(rendered, 'Review line-up'), undefined);
  assert.equal(button(rendered, 'Submit line-up'), undefined);
  scoredForm.unmount();

  rendered = await editor(form, 2);
  button(rendered, 'Choose captain line-up').onPress();
  rendered = await editor(form, 2);
  assert.equal(field(rendered, 'Game 1, player 1').searchable, true);
  button(rendered, 'Use previous line-up').onPress();
  rendered = await editor(form, 2);
  assert.equal(field(rendered, 'Game 1, player 1').value, '101');
  assert.deepEqual(Array.from(field(rendered, 'Game 1, player 2').options, option => option.value), ['102']);
  assert.deepEqual(writes, []);
  button(rendered, 'Review line-up').onPress();
  rendered = await editor(form, 2);
  assert.deepEqual(writes, []);
  button(rendered, 'Submit line-up').onPress();
  await flushNativeEffects();
  rendered = await editor(form, 2);
  assert.ok(text(rendered, 'The saved line-up changed. Reload before submitting.'));
  assert.equal(button(rendered, 'Submit line-up'), undefined);
  saved = { ...saved, revision: 1, pairs: [['102', '101']] };
  button(rendered, 'Reload saved line-up').onPress();
  await flushNativeEffects();
  rendered = await editor(form, 2);
  assert.equal(field(rendered, 'Game 1, player 1').value, '101');
  assert.ok(button(rendered, 'Use saved pairs'));
  button(rendered, 'Review line-up').onPress();
  rendered = await editor(form, 2);
  button(rendered, 'Submit line-up').onPress();
  await flushNativeEffects();
  rendered = await editor(form, 2);
  assert.ok(text(rendered, 'Line-up submitted.'));
  assert.deepEqual(writes, [
    ['41', selected.id, 0, [['101', '102']], captainActor],
    ['41', selected.id, 1, [['101', '102']], captainActor],
  ]);
  assert.equal(reads.length, 2);
  button(rendered, 'Edit captain line-up').onPress();
  rendered = await editor(form, 2);
  now = Date.parse(selected.startsAt);
  button(rendered, 'Review line-up').onPress();
  rendered = await editor(form, 2);
  assert.ok(text(rendered, 'Line-ups are closed for this fixture.'));
  assert.equal(button(rendered, 'Submit line-up'), undefined);
  assert.equal(writes.length, 2);

  changeActor('player-without-captain-access');
  assert.deepEqual(await fixtureControls(), [null, null, null]);
  assert.equal(reads[0].signal.aborted, true);
  assert.deepEqual(reads.map(read => read.actor), [captainActor, captainActor, 'player-without-captain-access']);
  screen.unmount();
  assert.equal(reads.at(-1).signal.aborted, true);
});

test('native Team League captain can report an early fixture without a saved line-up or reusing a superseded score', async () => {
  const host = nativeHookHost(), scope = new AbortController();
  const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
  const [home, away] = leagueSeason.teams.map((team, index) => ({ ...team, id: id(index + 1) }));
  const fixture = { ...scoredLeagueFixture, id: id(3), homeTeamId: home.id, awayTeamId: away.id,
    startsAt: '2099-01-01T10:00:00Z', games: [] };
  const season = { ...leagueSeason, teams: [home, away], fixtures: [fixture], rules: { ...leagueSeason.rules, gamesPerFixture: 2 } };
  const actor = 'captain-player';
  const api = load('src/lib/native-team-league-score-reports.ts', { './native-team-league-standings': leagueStandings });
  const calls = [];
  const games = [[[6, 3], [6, 2]], [[6, 1], [4, 6], [13, 15]]];
  const prior = { id: id(4), fixtureId: fixture.id, teamId: home.id, revision: 1, status: 'superseded',
    games: games.map(sets => ({ sets, homePlayerIds: home.players.map(player => player.id).reverse(),
      awayPlayerIds: away.players.map(player => player.id) })) };
  let receipt = { eventId: String(season.eventId), fixtureId: fixture.id, teamId: home.id,
    seasonRevision: season.revision, open: true, submission: prior };
  let conflict = true;
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: actor } } }) },
    rpc: async (name, args) => {
      calls.push(JSON.parse(JSON.stringify({ name, args })));
      if (name === 'get_my_native_team_league_score_submission') return { data: receipt };
      if (conflict) { conflict = false; return { error: { code: '40001' } }; }
      receipt = { ...receipt, submission: {
        id: id(4), fixtureId: fixture.id, teamId: home.id, revision: args.p_expected_revision + 1,
        status: 'pending', games: args.p_games,
      } };
      return { data: receipt };
    },
  };
  const { CaptainFixtureScoreReport } = load('src/components/events/native-team-score-reports.tsx', {
    react: host.hooks,
    'react/jsx-runtime': { jsx: nativeJsx, jsxs: nativeJsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', TextInput: 'TextInput', StyleSheet: { create: value => value } },
    '@/lib/native-team-league-score-reports': api,
    '@/lib/native-team-league-standings': leagueStandings,
    '@/lib/supabase': { supabase: client },
    '@/components/select-field': { SelectField: 'SelectField' },
    '@/theme/tokens': { lightBrand: {} },
    './event-ui': { ActionButton: 'ActionButton' },
    './website-ui': { EventText: 'Text' },
  });
  const expand = node => {
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node?.type === 'function') return expand(node.type(node.props));
    return node?.props ? { ...node, props: { ...node.props, children: expand(node.props.children) } } : node;
  };
  const render = async () => expand(await host.render(() => CaptainFixtureScoreReport({
    season, fixture, actor, teamId: home.id, scopeSignal: scope.signal, pairs: null,
  })));
  const button = (tree, label) => find(tree, 'ActionButton', props => props.label === label);
  const field = (tree, label) => find(tree, 'SelectField', props => props.label === label);
  const input = (tree, label) => find(tree, 'TextInput', props => props.accessibilityLabel === label);
  const text = (tree, content) => find(tree, 'Text', props => props.children === content);

  let tree = await render();
  assert.deepEqual(calls, [{ name: 'get_my_native_team_league_score_submission', args: { p_event: String(season.eventId), p_fixture: fixture.id } }]);
  assert.ok(text(tree, 'Previous score report superseded'));
  assert.equal(button(tree, 'Edit score report'), undefined);
  button(tree, 'Report fixture score').onPress();
  tree = await render();
  assert.equal(input(tree, `Game 1, set 1, home score for ${home.name}`).value, '');
  button(tree, 'Review score').onPress();
  tree = await render();
  assert.ok(text(tree, 'Choose two different players from each roster for game 1.'));
  assert.equal(calls.length, 1);

  for (const [index, sets] of games.entries()) {
    for (const [side, team] of [['home', home], ['away', away]]) {
      const first = field(tree, `Game ${index + 1}, ${side} player 1`);
      assert.ok(first.searchable);
      assert.equal(first.value, '');
      assert.deepEqual(Array.from(first.options, option => option.value), team.players.map(player => player.id));
      first.onChange(team.players[0].id);
      tree = await render();
      const second = field(tree, `Game ${index + 1}, ${side} player 2`);
      assert.deepEqual(Array.from(second.options, option => option.value), [team.players[1].id]);
      second.onChange(team.players[1].id);
      for (const [setIndex, scores] of sets.entries()) {
        input(tree, `Game ${index + 1}, set ${setIndex + 1}, ${side} score for ${team.name}`)
          .onChangeText(String(scores[side === 'home' ? 0 : 1]));
      }
      tree = await render();
    }
  }

  button(tree, 'Review score').onPress();
  tree = await render();
  assert.ok(text(tree, 'Review fixture score'));
  assert.ok(text(tree, 'The organiser will review your report before publishing the result.'));
  assert.equal(calls.length, 1);
  button(tree, 'Send for review').onPress();
  button(tree, 'Send for review').onPress();
  await flushNativeEffects();
  tree = await render();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args.p_expected_revision, 1);
  assert.ok(text(tree, 'The fixture or saved report changed. Reload it before submitting.'));
  assert.equal(button(tree, 'Send for review'), undefined);

  receipt = { ...receipt, submission: { ...prior, revision: 2, status: 'declined' } };
  button(tree, 'Reload score report').onPress();
  await flushNativeEffects();
  tree = await render();
  assert.ok(text(tree, 'Score returned by the organiser'));
  assert.equal(input(tree, `Game 2, set 3, away score for ${away.name}`).value, '15');
  assert.equal(field(tree, 'Game 1, home player 1').value, home.players[0].id);
  button(tree, 'Review score').onPress();
  tree = await render();
  button(tree, 'Send for review').onPress();
  await flushNativeEffects();
  tree = await render();
  assert.ok(text(tree, 'Score sent for review'));
  assert.ok(button(tree, 'Edit score report'));
  assert.deepEqual(calls.at(-1), { name: 'save_my_native_team_league_score_submission', args: {
    p_event: String(season.eventId), p_fixture: fixture.id, p_expected_revision: 2, p_expected_season_revision: season.revision,
    p_games: games.map(sets => ({ sets, homePlayerIds: home.players.map(player => player.id), awayPlayerIds: away.players.map(player => player.id) })),
  } });
  assert.deepEqual(fixture.games, []);
  scope.abort();
  assert.equal(await render(), null);
  host.unmount();
});


test('native Club League fee controls open verified checkout and retain the exact pending payment check', async () => {
  const opened = [], operations = [];
  const feeApi = load('src/lib/club-league-fee.ts');
  const payer = { eventId: '614', amountCents: 12500, canPay: true, status: 'due' };
  const submit = async (action, platform, open) => {
    operations.push([action, platform]);
    if (open) await open('https://checkout.paystack.com/synthetic-mobile-checkout');
  };
  let state = { fee: payer, submit };
  const { ClubLeagueFeeCard } = load('src/components/events/club-league-fee-card.tsx', {
    react: {},
    'react/jsx-runtime': { jsx: nativeJsx, jsxs: nativeJsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', StyleSheet: { create: value => value } },
    'expo-web-browser': { openBrowserAsync: async url => opened.push(url) },
    '@/lib/club-league-fee': feeApi,
    '@/lib/use-club-league-fee': { useClubLeagueFee: (_react, _client, eventId, actorId) => {
      assert.deepEqual([eventId, actorId], ['614', 'payer']);
      return state;
    } },
    '@/lib/supabase': { supabase: {} },
    '@/theme/tokens': { lightBrand: {} },
    './event-ui': { ActionButton: 'ActionButton' },
    './website-ui': { EventText: 'Text' },
  });
  const card = cancelledOnly => ClubLeagueFeeCard({ eventId: '614', actorId: 'payer', cancelledOnly });
  const text = (tree, value) => find(tree, 'Text', props => props.children === value);
  const button = (label, cancelledOnly) => find(card(cancelledOnly), 'ActionButton', props => props.label === label);
  button('Pay entry fee').onPress();
  await flushNativeEffects();
  const reference = 'CLUB-00000000-0000-4000-8000-000000000019';
  state = { fee: { ...payer, canPay: false, status: 'pending', reference }, submit };
  assert.equal(button('Pay entry fee'), undefined);
  button('Check payment').onPress();
  await flushNativeEffects();
  state = { fee: { ...payer, canPay: false, status: 'paid' }, submit };
  assert.equal(button('Check payment'), undefined);
  assert.deepEqual(operations, [['start', 'native'], ['verify', 'native']]);
  assert.deepEqual(opened, ['https://checkout.paystack.com/synthetic-mobile-checkout']);

  assert.equal(card(true), null);
  state = { fee: { ...payer, canPay: false, status: 'pending', reference, cancelled: true, refundStatus: 'awaiting_payment' }, submit };
  assert.equal(button('Resume checkout', true), undefined);
  button('Check payment', true).onPress();
  await flushNativeEffects();
  state = { fee: { ...payer, canPay: false, status: 'paid', cancelled: true, refundStatus: 'refunded' }, submit };
  assert.ok(text(card(true), 'Entry fee refunded'));
  assert.equal(button('Check payment', true), undefined);
  assert.equal(text(card(true), feeApi.formatClubLeagueFee(payer.amountCents)), undefined);
  state = { fee: { ...payer, canPay: false, status: 'void', cancelled: true }, submit };
  assert.ok(text(card(true), 'Entry fee cancelled'));
});

test('My Schedule and My Entries keep exact pending entries separate from saved event toggles and open the Signup card', () => {
  const calendar = fs.readFileSync('src/app/(tabs)/(calendar)/calendar.tsx', 'utf8');
  const entries = fs.readFileSync('src/components/account-activity.tsx', 'utf8');
  const event = fs.readFileSync('src/app/(tabs)/(calendar)/events/[id].tsx', 'utf8');
  assert.match(calendar, /setSaved\(own\.filter\(event => event\.fromSchedule\)/);
  assert.match(calendar, /setMyEvents\(own\.filter\(isMyCalendarEntry\)\)/);
  assert.match(calendar, /params: calendarParticipationParams\(item\)/);
  assert.match(entries, /schedule\.upcoming\.filter\(isMyCalendarEntry\)/);
  assert.match(entries, /params: calendarParticipationParams\(event\)/);
  assert.match(event, /setTab\(goToSignup \? 'Overview'/);
  assert.match(event, /onLayout=\{teamRegistration\.eventId === id \? revealSignup : undefined\}[\s\S]*?<TeamLeagueRegistration/);
});


test('Club League exact event and provider receipts control displayed pool scores and public fallback', async () => {
  const { calendarEvent, receipt } = require('./fixtures/club-league-round.cjs');
  const api = load('src/lib/club-league-publication.ts', {}, { URL });
  const scope = api.clubLeagueCalendarScope(calendarEvent);
  assert.equal(scope.eventId, '614');
  assert.equal(scope.providerId, '8821');
  assert.equal(scope.url, calendarEvent.rankedin_url.split('?')[0]);
  assert.equal(api.clubLeagueCalendarScope({ ...calendarEvent, rankedin_id: '8822' }), null);
  assert.equal(api.clubLeagueCalendarScope({ ...calendarEvent, rankedin_url: 'https://rankedin.com.evil.test/en/clubleague/8821' }), null);
  assert.equal(api.clubLeagueCalendarScope({ ...calendarEvent, registration_access: 'private' }), null);
  assert.equal(api.clubLeagueCalendarScope({ ...calendarEvent, rankedin_url: 'https://www.rankedin.com/en/clubleague/8821/../../tournament/8821' }), null);
  const calls = [];
  const loaded = await api.readPublicClubLeagueRound({ rpc: async (name, args) => {
    calls.push([name, args.p_event, args.p_league]); return { data: receipt };
  } }, scope);
  assert.deepEqual(calls, [['get_public_club_league_round', '614', '8821']]);
  assert.equal(api.clubLeaguePool(loaded, '12').name, 'Inland Pool');
  const pool = api.clubLeaguePool(loaded, 'unknown');
  assert.equal(pool.name, 'Atlantic Pool');
  assert.equal(api.clubLeagueFixtureScore(pool.fixtures[0]), '6–2 · 7–6');
  assert.equal(api.clubLeagueFixtureScore(pool.fixtures[1]), 'Result 2–1');
  assert.equal(pool.fixtures[2].dateLabel, undefined);
  assert.equal(api.clubLeagueFixtureScore(pool.fixtures[2]), null);
  assert.equal(api.clubLeaguePointsLabel(loaded), 'No ranking points are linked to this round.');

  const invalid = [
    { ...receipt, eventId: '615' }, { ...receipt, providerId: '8822' },
    { ...receipt, publication: { ...receipt.publication, leagueId: '8822' } },
  ];
  for (const problem of invalid) {
    assert.equal(await api.readPublicClubLeagueRound({ rpc: async () => ({ data: problem }) }, scope), null);
  }
  for (const badFixture of [
    { ...pool.fixtures[0], homeId: '600' },
    { ...pool.fixtures[1], sets: [{ home: 2, away: 1 }] },
    { ...pool.fixtures[2], scoreSummary: { home: 0, away: 0 } },
    { ...pool.fixtures[0], sets: [] },
    { ...pool.fixtures[0], sets: undefined },
    { ...pool.fixtures[2], court: 'Hidden court' },
    { ...pool.fixtures[1], homeId: '2', awayId: '1' },
  ]) {
    const problem = structuredClone(receipt);
    const rows = problem.publication.pools[0].fixtures;
    rows[rows.findIndex(row => row.id === badFixture.id)] = badFixture;
    assert.equal(await api.readPublicClubLeagueRound({ rpc: async () => ({ data: problem }) }, scope), null);
  }
  for (const change of [
    round => { round.publication.pools[1].fixtures[0].id = '303'; },
    round => { round.publication.pools[1].fixtures = []; },
    round => { round.publication.pools[1].entries.pop(); round.publication.pools[1].standings.pop(); },
  ]) {
    const problem = structuredClone(receipt);
    change(problem);
    assert.equal(await api.readPublicClubLeagueRound({ rpc: async () => ({ data: problem }) }, scope), null);
  }
  assert.equal(await api.readPublicClubLeagueRound({ rpc: async () => ({ error: { code: 'PGRST202' } }) }, scope), null);
  const eventScreen = fs.readFileSync('src/app/(tabs)/(calendar)/events/[id].tsx','utf8');
  assert.match(eventScreen, /publishedLeague \|\| showClub \|\| archivedKitKat \? Promise\.resolve\(noTournamentDraw\)/);
  assert.match(eventScreen, /showClubCompetition && clubSection && \(clubCompetition/);
  assert.match(eventScreen, /ClubLeagueRoundView[^>]+poolId=\{pool\}/);
});


test('mobile Club League screens keep the chosen pool and distinguish summary scores from unpublished results', async () => {
  const { calendarEvent, receipt } = require('./fixtures/club-league-round.cjs');
  const data = load('src/lib/club-league-publication.ts', {}, { URL });
  const round = await data.readPublicClubLeagueRound({ rpc: async () => ({ data: receipt }) }, data.clubLeagueCalendarScope(calendarEvent));
  const element = (type, props) => ({ type, props });
  let selection = null;
  const { ClubLeagueRoundView } = load('src/components/events/club-league-round.tsx', {
    react: { useState: () => [selection, value => { selection = value; }], useCallback: fn => fn, useRef: () => ({ current: null }), useEffect: () => {} },
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' },
    'react-native': { View: 'View', StyleSheet: { create: value => value } },
    'expo-router': { useFocusEffect: () => {} },
    '@/components/select-field': { SelectField: 'pool-selector' },
    '@/lib/club-league-publication': data,
    '@/lib/club-league-score-submissions': {},
    '@/lib/supabase': {},
    './club-league-time-proposal': { useClubTimeActions: () => ({}) },
    './event-ui': {},
    './website-ui': { EventText: 'Text' },
    '@/theme/tokens': { lightBrand: {} },
  });
  const text = node => Array.isArray(node) ? node.map(text).join(' ')
    : typeof node === 'function' || node == null || node === false ? ''
      : typeof node !== 'object' ? String(node)
        : typeof node.type === 'function' ? text(node.type(node.props)) : text(node.props.children);
  const draws = ClubLeagueRoundView({ round, tab: 'Draws' });
  assert.match(text(draws), /6–2 · 7–6/);
  assert.match(text(draws), /Result 2–1/);
  assert.match(text(draws), /Date not published/);
  assert.match(text(draws), /No result published/);
  const picker = draws.props.children.find(child => child?.type === 'pool-selector');
  assert.equal(picker.props.value, '11');
  picker.props.onChange('12');
  const results = ClubLeagueRoundView({ round, tab: 'Results' });
  assert.equal(results.props.children.find(child => child?.type === 'pool-selector').props.value, '12');
  assert.match(text(results), /#\s*1\s*·\s*East/);
  assert.match(text(results), /No match results were published for this pool/);
  assert.doesNotMatch(text(results), /North|Result 2–1/);

  const { nativeReceipt } = require('./fixtures/club-league-round.cjs');
  const native = await data.readPublicNativeClubLeague({ rpc: async () => ({ data: nativeReceipt }) }, '615');
  selection = null;
  const activeDraws = ClubLeagueRoundView({ round: native, tab: 'Draws' });
  assert.match(text(activeDraws), /18:30 SAST · Main Court · 90 min/);
  assert.match(text(activeDraws), /No result published/);
  const roundPicker = activeDraws.props.children.find(child => child?.props?.label === 'Club League round');
  assert.equal(roundPicker.props.value, '2');
  roundPicker.props.onChange('1');
  const past = ClubLeagueRoundView({ round: native, tab: 'Results' });
  assert.match(text(past), /Played 1 · Won 1 · Lost 0/);
  assert.doesNotMatch(text(past), /ranking points/);
  assert.equal(past.props.children.find(child => child?.props?.label === 'Club League round').props.value, '1');
});


test('native Club League submits, corrects, and confirms scores for the exact linked fixture', async () => {
  const { nativeReceipt, receipt: archived } = require('./fixtures/club-league-round.cjs');
  const base = load('src/lib/club-league-publication.ts', {}, { URL });
  const api = load('src/lib/club-league-score-submissions.ts', { './native-team-league-standings': leagueStandings });
  const season = await base.readPublicNativeClubLeague({ rpc: async () => ({ data: nativeReceipt }) }, '615');
  const active = season.rounds[0];
  const current = active.pools[0].fixtures[0];
  const historic = season.rounds[1].pools[0].fixtures[0];
  const unrelatedId = '00000000-0000-4000-8000-000000000279';
  active.pools[0].fixtures.push({ ...current, id: unrelatedId });
  const actorId = 'first-player';
  let actor = actorId, authChange, receipt = null, olderBackend = false, stale = false;
  let opponentProposals = null, holdConfirmation = false, releaseConfirmation;
  const reads = [], writes = [], confirmations = [], publicRefreshes = [];
  const roundHost = nativeHookHost(), scopeHost = nativeHookHost();
  let formHost = nativeHookHost(), selected = roundHost.hooks;
  const hooks = Object.fromEntries(Object.keys(selected).map(name => [name, (...args) => selected[name](...args)]));
  const { ClubLeagueRoundView } = load('src/components/events/club-league-round.tsx', {
    react: hooks,
    'react/jsx-runtime': { jsx: nativeJsx, jsxs: nativeJsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', TextInput: 'TextInput', StyleSheet: { create: value => value } },
    'expo-router': { useFocusEffect: fn => hooks.useEffect(fn, [fn]) },
    '@/components/select-field': { SelectField: 'SelectField' },
    '@/lib/club-league-publication': base,
    './club-league-time-proposal': { useClubTimeActions: () => ({}) },
    '@/lib/club-league-score-submissions': {
      ...api,
      readOwnClubScoreSubmissions: async (_client, eventId, session, signal) => {
        reads.push({ eventId, session, signal });
        return olderBackend ? null : session === actorId
          ? { eventId, round: 2, fixtures: [{ fixtureId: current.id, submission: receipt }] }
          : { eventId, round: null, fixtures: [] };
      },
      readClubScoreConfirmations: async (_client, eventId, session) => opponentProposals === null ? null
        : { eventId, round: 2, submissions: session === actorId ? opponentProposals : [] },
      confirmClubScoreSubmission: async (_client, eventId, session, round, proposal, signal) => {
        confirmations.push({ eventId, session, round, proposal, signal });
        if (stale) throw new api.ClubScoreSubmissionConflict();
        const accepted = { eventId, round, seasonRevision: 5, submission: { ...proposal, revision: proposal.revision + 1, status: 'approved' } };
        if (holdConfirmation) return new Promise(resolve => { releaseConfirmation = () => resolve(accepted); });
        return accepted;
      },
      saveOwnClubScoreSubmission: async (_client, eventId, session, fixtureId, expected, sets, signal) => {
        writes.push([eventId, session, fixtureId, expected, JSON.parse(JSON.stringify(sets)), signal.aborted]);
        if (stale) throw new api.ClubScoreSubmissionConflict();
        receipt = { id: '00000000-0000-4000-8000-000000000604', fixtureId, status: 'pending', revision: expected + 1, sets };
        return receipt;
      },
    },
    '@/lib/supabase': { supabase: { auth: {
      getSession: async () => ({ data: { session: actor && { user: { id: actor } } } }),
      onAuthStateChange: listener => {
        authChange = id => { actor = id; listener('SIGNED_IN', id && { user: { id } }); };
        return { data: { subscription: { unsubscribe() {} } } };
      },
    } } },
    '@/theme/tokens': { lightBrand: {} },
    './event-ui': { ActionButton: 'ActionButton' },
    './website-ui': { EventText: 'Text' },
  });

  const onRefreshResult = async (confirmation, signal) => {
    publicRefreshes.push({ confirmation, signal });
    if (publicRefreshes.length === 1) throw new Error('Public snapshot unavailable');
  };
  const draw = async (input = { round: season, tab: 'Draws', roundId: '1', matchId: current.id, onRefreshResult }) => {
    selected = roundHost.hooks;
    return roundHost.render(() => ClubLeagueRoundView(input));
  };
  const root = await draw();
  const scopeNode = root.props.children.find(node => node?.type?.name === 'ClubScoreFixtures');
  assert.equal(scopeNode.props.matchId, current.id);
  const viewScope = async () => {
    selected = scopeHost.hooks;
    return scopeHost.render(() => scopeNode.type(scopeNode.props));
  };
  const cards = async () => {
    const scopeTree = await viewScope();
    const fixtureList = scopeTree.props.children.find(node => node?.type?.name === 'Fixtures');
    return fixtureList.type(fixtureList.props).props.children;
  };
  const editor = async () => {
    const fixtureCards = await cards();
    assert.equal(fixtureCards[1].props.children.at(-1), null);
    const ownScore = fixtureCards[0].props.children.at(-1);
    if (!ownScore) return null;
    selected = formHost.hooks;
    return formHost.render(() => ownScore.type(ownScore.props));
  };
  const button = (tree, label) => find(tree, 'ActionButton', props => props.label === label);
  const input = (tree, label) => find(tree, 'TextInput', props => props.accessibilityLabel === label);
  const contains = (tree, label) => !!find(tree, 'Text', props => [props.children].flat().includes(label));

  let tree = await editor();
  assert.deepEqual(reads.map(({ eventId, session }) => [eventId, session]), [['615', actorId]]);
  button(tree, 'Submit match score').onPress();
  tree = await editor();
  button(tree, 'Review score').onPress();
  tree = await editor();
  assert.ok(contains(tree, 'Enter both scores for each set played.'));
  assert.equal(writes.length, 0);
  for (const [label, value] of [
    ['Set 1, home score for North', '2'], ['Set 1, away score for East', '6'],
    ['Set 2, home score for North', '3'], ['Set 2, away score for East', '6'],
  ]) input(tree, label).onChangeText(value);
  tree = await editor();
  button(tree, 'Review score').onPress();
  tree = await editor();
  assert.ok(contains(tree, 'Review match score'));
  assert.equal(writes.length, 0);
  button(tree, 'Send for review').onPress();
  await flushNativeEffects();
  tree = await editor();
  assert.deepEqual(writes, [['615', actorId, current.id, 0, [[2, 6], [3, 6]], false]]);
  assert.ok(contains(tree, 'Awaiting confirmation'));
  assert.equal(button(tree, 'Review opponent score'), undefined);
  assert.ok(contains((await cards())[0], 'No result published'));
  assert.ok(contains((await cards())[0], base.clubLeagueFixtureBooking(current)));

  button(tree, 'Correct score').onPress();
  tree = await editor();
  const north = input(tree, 'Set 1, home score for North');
  assert.equal(north.value, '2');
  north.onChangeText('4');
  tree = await editor();
  button(tree, 'Review score').onPress();
  stale = true;
  tree = await editor();
  button(tree, 'Send for review').onPress();
  await flushNativeEffects();
  tree = await editor();
  assert.deepEqual(writes.at(-1), ['615', actorId, current.id, 1, [[4, 6], [3, 6]], false]);
  assert.equal(button(tree, 'Send for review'), undefined);
  assert.ok(button(tree, 'Reload score submissions'));
  assert.ok(contains(tree, new api.ClubScoreSubmissionConflict().message));

  receipt = { ...receipt, status: 'declined', revision: 2 };
  stale = false;
  button(tree, 'Reload score submissions').onPress();
  formHost.unmount();
  formHost = nativeHookHost();
  tree = await editor();
  assert.ok(contains(tree, 'Returned by the organiser'));
  button(tree, 'Correct score').onPress();
  tree = await editor();
  assert.equal(input(tree, 'Set 2, away score for East').value, '6');
  button(tree, 'Review score').onPress();
  tree = await editor();
  button(tree, 'Send for review').onPress();
  await flushNativeEffects();
  assert.deepEqual(writes.at(-1), ['615', actorId, current.id, 2, [[2, 6], [3, 6]], false]);
  assert.ok(contains(await editor(), 'Awaiting confirmation'));

  const switchTo = async id => {
    const old = reads.at(-1).signal;
    authChange(id);
    assert.equal(old.aborted, true);
    await flushNativeEffects();
    formHost.unmount();
    formHost = nativeHookHost();
  };
  await switchTo('different-player');
  assert.equal(await editor(), null);
  assert.deepEqual(reads.map(({ session }) => session), [actorId, actorId, 'different-player']);

  const first = { id: 'report-one', fixtureId: current.id, revision: 2, sets: [[6, 1], [6, 2]] };
  const second = { id: 'report-two', fixtureId: current.id, revision: 1, sets: [[2, 6], [3, 6]] };
  opponentProposals = [first, second];
  await switchTo(actorId);
  tree = await editor();
  assert.ok(button(tree, 'Review opponent score 1'));
  assert.ok(button(tree, 'Review opponent score 2'));
  button(tree, 'Review opponent score 2').onPress();
  tree = await editor();
  assert.ok(contains(tree, 'Home · '));
  assert.ok(contains(tree, 'North'));
  assert.ok(contains(tree, 'East'));
  button(tree, 'Enter a different score').onPress();
  tree = await editor();
  assert.ok(input(tree, 'Set 1, home score for North'));
  assert.equal(confirmations.length, 0);
  button(tree, 'Cancel').onPress();

  tree = await editor();
  button(tree, 'Review opponent score 2').onPress();
  tree = await editor();
  assert.ok(contains(tree, 'Confirming publishes this result and updates the standings.'));
  stale = true;
  button(tree, 'Confirm and publish score').onPress();
  await flushNativeEffects();
  tree = await editor();
  assert.equal(confirmations[0].proposal, second);
  assert.equal(button(tree, 'Confirm and publish score'), undefined);
  assert.ok(contains(tree, new api.ClubScoreSubmissionConflict().message));
  assert.equal(publicRefreshes.length, 0);

  stale = false;
  const revised = { ...second, revision: 2, sets: [[3, 6], [4, 6]] };
  opponentProposals = [revised];
  button(tree, 'Reload score submissions').onPress();
  formHost.unmount();
  formHost = nativeHookHost();
  tree = await editor();
  button(tree, 'Review opponent score').onPress();
  tree = await editor();
  button(tree, 'Confirm and publish score').onPress();
  await flushNativeEffects();
  tree = await editor();
  assert.deepEqual([confirmations[1].eventId, confirmations[1].session, confirmations[1].round], ['615', actorId, 2]);
  assert.equal(confirmations[1].proposal, revised);
  assert.ok(contains(tree, 'Score confirmed'));
  assert.equal(button(tree, 'Confirm and publish score'), undefined);
  assert.equal(publicRefreshes[0].confirmation.submission.fixtureId, current.id);
  assert.equal(publicRefreshes[0].confirmation.seasonRevision, 5);
  button(tree, 'Refresh result').onPress();
  await flushNativeEffects();
  assert.equal(publicRefreshes[1].confirmation, publicRefreshes[0].confirmation);
  assert.ok(contains((await cards())[0], 'No result published'));

  await switchTo('different-player');
  await switchTo(actorId);
  holdConfirmation = true;
  tree = await editor();
  button(tree, 'Review opponent score').onPress();
  tree = await editor();
  button(tree, 'Confirm and publish score').onPress();
  await flushNativeEffects();
  await switchTo('different-player');
  assert.equal(confirmations[2].signal.aborted, true);
  releaseConfirmation();
  await flushNativeEffects();
  assert.equal(publicRefreshes.length, 2);
  assert.equal(await editor(), null);

  olderBackend = true;
  opponentProposals = null;
  await switchTo(actorId);
  assert.equal(await editor(), null);
  scopeHost.unmount();
  assert.equal(reads.at(-1).signal.aborted, true);

  for (const input of [
    { round: season, tab: 'Draws', matchId: historic.id },
    { round: season, tab: 'Results' },
    { round: archived, tab: 'Draws' },
  ]) {
    const view = await draw(input);
    assert.equal(view.props.children.some(node => node?.type?.name === 'ClubScoreFixtures'), false);
  }
});


test('native Club time review proposes and agrees at the exact fixture and revision', async () => {
  const api = load('src/lib/club-league-time-proposals.ts', {}, { Intl });
  const { nativeReceipt } = require('./fixtures/club-league-round.cjs');
  const fixture = nativeReceipt.rounds[1].pools[0].fixtures[0];
  const proposalFixture = fixture.id;
  const official = fixture.startsAt;
  const reads = [], writes = [];
  let scope = null, round = 2, failed = null, legacy = false, remoteRevision = 4;
  let refreshes = 0;
  let latest = { fixtureId: proposalFixture, revision: 0, proposal: null };
  const scopeHost = nativeHookHost();
  let formHost = nativeHookHost(), selected = scopeHost.hooks;
  const hooks = Object.fromEntries(Object.keys(selected).map(name => [name, (...args) => selected[name](...args)]));
  const { useClubTimeActions } = load('src/components/events/club-league-time-proposal.tsx', {
    react: hooks,
    'react/jsx-runtime': { jsx: nativeJsx, jsxs: nativeJsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', TextInput: 'TextInput', StyleSheet: { create: value => value } },
    '@/lib/supabase': { supabase: {} },
    '@/lib/club-league-time-proposals': {
      ...api,
      readClubTimeProposals: async (_client, eventId, actor, signal) => {
        reads.push({ eventId, actor, signal });
        return legacy ? null : { eventId, round: 2, seasonRevision: remoteRevision, fixtures: actor === 'player' ? [latest] : [] };
      },
      saveClubTimeProposal: async (_client, eventId, actor, matchRound, seasonRevision, fixtureId, revision, action, startsAt, signal) => {
        writes.push([eventId, actor, matchRound, seasonRevision, fixtureId, revision, action, startsAt, signal.aborted]);
        if (failed) throw failed;
        const proposal = { fixtureId, revision: revision + 1, startsAt: startsAt ? startsAt.replace('.000Z', '.000000Z') : latest.proposal.startsAt,
          status: action === 'agree' ? 'agreed' : 'pending', fromMySide: action === 'propose' };
        latest = { fixtureId, revision: proposal.revision, proposal };
        return { eventId, round: matchRound, seasonRevision, proposal };
      },
    },
    '@/theme/tokens': { lightBrand: {} },
    './event-ui': { ActionButton: 'ActionButton' },
    './website-ui': { EventText: 'Text' },
  });
  const renderScope = async () => {
    selected = scopeHost.hooks;
    return scopeHost.render(() => useClubTimeActions('615', round, 4, scope, () => { refreshes += 1; }));
  };
  const form = async () => {
    const actions = await renderScope();
    assert.equal(actions.timeAction({ ...fixture, id: 'other-fixture' }), null);
    assert.equal(actions.timeAction({ ...fixture, status: 'played' }), null);
    const editor = actions.timeAction(fixture);
    if (!editor) return null;
    selected = formHost.hooks;
    return formHost.render(() => editor.type(editor.props));
  };
  const changeActor = actor => {
    scope?.controller.abort();
    formHost.unmount();
    formHost = nativeHookHost();
    scope = { actor, controller: new AbortController() };
  };
  const button = (tree, label) => find(tree, 'ActionButton', props => props.label === label);
  const input = (tree, label) => find(tree, 'TextInput', props => props.accessibilityLabel.startsWith(label));
  const text = (tree, copy) => find(tree, 'Text', props => props.children === copy);
  const press = async (tree, label) => {
    button(tree, label).onPress();
    await flushNativeEffects();
    return form();
  };

  assert.equal(await form(), null);
  assert.equal(reads.length, 0);
  changeActor('player');
  let tree = await form();
  assert.deepEqual(reads.map(({ eventId, actor }) => [eventId, actor]), [['615', 'player']]);
  tree = await press(tree, 'Suggest another time');
  assert.equal(input(tree, 'Match date').value, '2026-12-08');
  assert.equal(input(tree, 'Match time').value, '18:30');
  input(tree, 'Match date').onChangeText('20261209');
  input(tree, 'Match time').onChangeText('1915');
  tree = await form();
  tree = await press(tree, 'Review proposed time');
  const proposed = '2026-12-09T17:15:00.000Z';
  assert.ok(text(tree, api.clubProposalTime(proposed)));
  assert.equal(writes.length, 0);

  failed = new api.ClubTimeProposalDateError();
  tree = await press(tree, 'Send time proposal');
  assert.ok(text(tree, 'Choose a date within this Club League event.'));
  assert.equal(input(tree, 'Match time').value, '19:15');
  assert.equal(reads.length, 1);
  failed = null;
  tree = await press(tree, 'Review proposed time');
  tree = await press(tree, 'Send time proposal');
  assert.deepEqual(writes.at(-1), ['615', 'player', 2, 4, proposalFixture, 0, 'propose', proposed, false]);
  assert.ok(text(tree, 'Awaiting opponents'));
  assert.ok(text(tree, api.clubProposalTime(proposed)));
  assert.equal(button(tree, 'Review opponent time'), undefined);

  const previousStart = '2026-12-08T15:30:00.000Z';
  latest = { fixtureId: proposalFixture, revision: 2,
    proposal: { fixtureId: proposalFixture, revision: 2, status: 'pending', fromMySide: false, startsAt: previousStart } };
  changeActor('player');
  tree = await form();
  tree = await press(tree, 'Review opponent time');
  assert.ok(text(tree, api.clubProposalTime(previousStart)));
  failed = new Error('This match or proposed time changed. Reload the match time and review it again.');
  tree = await press(tree, 'Agree to this time');
  assert.deepEqual(writes.at(-1), ['615', 'player', 2, 4, proposalFixture, 2, 'agree', null, false]);
  assert.equal(button(tree, 'Agree to this time'), undefined);
  assert.ok(text(tree, failed.message));

  const currentStart = '2026-12-08T17:30:00.000Z';
  latest = { ...latest, revision: 3, proposal: { ...latest.proposal, revision: 3, startsAt: currentStart } };
  failed = null;
  button(tree, 'Reload match time').onPress();
  formHost.unmount();
  formHost = nativeHookHost();
  tree = await form();
  tree = await press(tree, 'Review opponent time');
  assert.ok(text(tree, api.clubProposalTime(currentStart)));
  tree = await press(tree, 'Agree to this time');
  assert.deepEqual(writes.at(-1), ['615', 'player', 2, 4, proposalFixture, 3, 'agree', null, false]);
  assert.ok(text(tree, 'Time agreed · court pending'));
  assert.equal(fixture.startsAt, official);

  changeActor('spectator');
  assert.equal(await form(), null);
  assert.equal(reads.at(-2).signal.aborted, true);
  round = null;
  const attempts = reads.length;
  assert.equal(await form(), null);
  assert.equal(reads.length, attempts);
  round = 2;
  remoteRevision = 5;
  changeActor('player');
  assert.equal(await form(), null);
  const mismatch = (await renderScope()).timeNotice;
  assert.ok(text(mismatch, 'The published fixtures changed.'));
  button(mismatch, 'Refresh fixtures').onPress();
  assert.equal(refreshes, 1);
  legacy = true;
  changeActor('player');
  assert.equal(await form(), null);
  assert.equal((await renderScope()).timeNotice, null);
});


test('native Club League releases stay bound to the exact Calendar event and only expose fully verified rounds', async () => {
  const { nativeEvent, nativeReceipt } = require('./fixtures/club-league-round.cjs');
  const api = load('src/lib/club-league-publication.ts');
  assert.equal(api.publicNativeClubLeagueEventId(nativeEvent), '615');
  assert.equal(api.publicNativeClubLeagueEventId({ ...nativeEvent, is_manual: false }), null);
  assert.equal(api.publicNativeClubLeagueEventId({ ...nativeEvent, registration_access: 'code' }), null);
  assert.equal(api.publicNativeClubLeagueEventId({ ...nativeEvent, is_weekly: true }), null);
  assert.equal(api.publicNativeClubLeagueEventId({ ...nativeEvent, rankedin_id: '615' }), null);
  assert.equal(api.publicNativeClubLeagueEventId({ ...nativeEvent, rankedin_url: 'https://www.rankedin.com/en/clubleague/815' }), null);
  const calls = [];
  const round = await api.readPublicNativeClubLeague({ rpc: async (name, args) => {
    calls.push([name, args.p_event]); return { data: nativeReceipt };
  } }, '615');
  assert.deepEqual(calls, [['get_public_native_club_league', '615']]);
  assert.equal(round.source, 'native');
  assert.equal(round.revision, 4);
  assert.deepEqual(Array.from(round.rounds, item => item.number), [2, 1]);
  const selection = api.clubLeagueSelection(round);
  assert.equal(selection.roundNumber, 2);
  assert.equal(selection.pool.name, 'Championship Pool');
  assert.match(api.clubLeagueFixtureBooking(selection.pool.fixtures[0]), /18:30 SAST · Main Court · 90 min/);
  assert.equal(api.clubLeagueFixtureScore(selection.pool.fixtures[0]), null);
  const matchId = nativeReceipt.rounds[0].pools[1].fixtures[0].id;
  assert.equal(api.clubLeagueSelection(round, { round: '2', match: matchId }).pool.name, 'Inland Pool');
  assert.equal(api.clubLeagueSelection(round, { round: '1', pool: nativeReceipt.rounds[0].pools[0].id }).pool.name, 'Atlantic Pool');
  assert.equal(api.clubLeagueHasFixture(round, 'another-event'), false);

  const read = raw => api.readPublicNativeClubLeague({ rpc: async () => ({ data: raw }) }, '615');
  const completedWithUnplayed = structuredClone(nativeReceipt);
  completedWithUnplayed.rounds[1].state = 'completed';
  const completed = await read(completedWithUnplayed);
  assert.equal(completed.rounds[0].state, 'completed');
  assert.equal(completed.rounds[0].pools[0].fixtures[0].status, 'unplayed');
  assert.equal(await read({ ...nativeReceipt, eventId: '616' }), null);
  assert.equal(await read({ ...nativeReceipt, source: 'archive' }), null);
  assert.equal(await read(null), null);
  assert.equal(await api.readPublicNativeClubLeague({ rpc: async () => ({ error: { code: 'PGRST202' } }) }, '615'), null);
  for (const mutate of [
    receipt => { receipt.rounds[1].state = 'draft'; },
    receipt => { receipt.rounds[1].pools[0].fixtures[0].durationMinutes = null; },
    receipt => { receipt.rounds[1].pools[0].fixtures[0].homeId = receipt.rounds[0].pools[0].entries[0].id; },
  ]) {
    const changed = structuredClone(nativeReceipt);
    mutate(changed);
    assert.equal(await read(changed), null);
  }
  const screen = fs.readFileSync('src/app/(tabs)/(calendar)/events/[id].tsx', 'utf8');
  assert.match(screen, /readPublicNativeClubLeague\(supabase, publicNativeClubLeagueEventId\(row\)\)/);
  assert.match(screen, /const clubCompetition = nativeClub \?\? cancelledClub \?\? archivedClubRound/);
  assert.match(screen, /roundId=\{roundId\} matchId=\{matchId\}/);
  assert.match(screen, /isConfirmedClubScorePublished\(fresh, confirmation\)/);
  assert.match(screen, /teams: 'Players'/);
});

test('cancelled Club League history uses its own exact read and rejects incomplete or foreign rounds', async () => {
  const { nativeEvent, nativeReceipt } = require('./fixtures/club-league-round.cjs');
  const api = load('src/lib/club-league-publication.ts');
  const event = { ...nativeEvent, event_status: 'cancelled' };
  assert.equal(api.publicNativeClubLeagueEventId(event), null);
  assert.equal(api.cancelledNativeClubLeagueEventId(event), '615');
  assert.equal(api.cancelledNativeClubLeagueEventId({ ...event, is_visible: false, registration_access: 'code' }), '615');
  assert.equal(api.cancelledNativeClubLeagueEventId(nativeEvent), null);
  assert.equal(api.cancelledNativeClubLeagueEventId({ ...event, id: 'not-an-event' }), null);
  assert.equal(api.cancelledNativeClubLeagueEventId({ ...event, is_weekly: true }), null);
  const read = data => api.readPublicCancelledNativeClubLeague({ rpc: async (method, args) => {
    assert.deepEqual([method, args.p_event], ['get_public_cancelled_native_club_league', '615']);
    return { data };
  } }, '615');
  const completed = await read({ ...nativeReceipt, rounds: nativeReceipt.rounds.slice(0, 1) });
  assert.deepEqual(Array.from(completed.rounds, item => [item.number, item.state]), [[1, 'completed']]);
  assert.equal(await read(nativeReceipt), null);
  assert.equal(await read({ ...nativeReceipt, eventId: '616', rounds: nativeReceipt.rounds.slice(0, 1) }), null);
  assert.equal(await read({ ...nativeReceipt, rounds: [] }), null);
  assert.equal(await api.readPublicCancelledNativeClubLeague({ rpc: async () => ({ error: { code: 'PGRST202' } }) }, '615'), null);
  const screen = fs.readFileSync('src/app/(tabs)/(calendar)/events/[id].tsx', 'utf8');
  assert.match(screen, /readPublicCancelledNativeClubLeague\(supabase, cancelledNativeClubLeagueEventId\(row\)\)/);
  assert.match(screen, /cancelledClubEventId && leagueActorId && <ClubLeagueFeeCard[^>]+cancelledOnly/);
  assert.match(screen, /readOnly=\{Boolean\(cancelledClub\)\}/);
});
