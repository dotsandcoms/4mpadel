const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const moduleUnderTest = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/companion-schedule.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { module: moduleUnderTest, exports: moduleUnderTest.exports, Date });
const { companionDate, makeCompanionSchedule } = moduleUnderTest.exports;
const now = Date.parse('2026-09-18T08:00:00Z');
const base = { upcomingMatches: [], upcomingSchedule: [], pending: [] };
const event = (id, extra = {}) => ({ id, event_name: `Event ${id}`, start_date: '2026-09-19', ...extra });

test('SAST date-only events have no invented start time, RankedIn times are timezone-stable', () => {
  const d = companionDate('2026-09-19');
  assert.equal(d.time, Date.parse('2026-09-18T22:00:00Z'));
  assert.equal(d.allDay, true);
  const timed = companionDate('19/09/2026 09:30');
  assert.equal(timed.time, Date.parse('2026-09-19T07:30:00Z'));
  assert.equal(timed.allDay, false);
  assert.equal(companionDate('2026-09-19T09:30:00Z').time, Date.parse('2026-09-19T09:30:00Z'));
  assert.equal(companionDate('nonsense').time, null);
});
test('saved is not registered; payment pending requires an actual pending action', () => {
  const snapshot = makeCompanionSchedule({ ...base, upcomingSchedule: [event(1), event(2, { isRegistered: true }), event(3, { isPaid: true }), event(4, { isRegistered: true, slug: 'paris' })], pending: [{ kind: 'payment', path: '/calendar/paris' }] }, now);
  assert.deepEqual(Array.from(snapshot.items, e => e.status), ['Saved event', 'Registered', 'Entry paid', 'Payment pending']);
  assert.equal(snapshot.items[3].path, '/events/paris');
  assert.equal('email' in snapshot, false);
});
test('expired entries are removed, multi-day events remain and duplicate matches appear once', () => {
  const match = { Info: { EventName: 'Match', Date: '19/09/2026 09:30', Court: 'Court 2', Challenger: { Name: 'A' }, Challenged: { Name: 'B' } } };
  const snapshot = makeCompanionSchedule({ ...base, upcomingSchedule: [event(1, { start_date: '2026-09-16' }), event(2, { start_date: '2026-09-16', end_date: '2026-09-20' })], upcomingMatches: [match, match] }, now);
  assert.equal(snapshot.items.length, 2);
  assert.equal(snapshot.items[0].id, 'event-2');
  assert.equal(snapshot.items[1].court, 'Court 2');
  assert.equal(snapshot.items[1].subtitle, 'A vs B');
});
test('payload is bounded, chronological and contains an explicit empty state', () => {
  const snapshot = makeCompanionSchedule({ ...base, upcomingSchedule: Array.from({ length: 15 }, (_, i) => event(i)) }, now);
  assert.equal(snapshot.items.length, 10);
  const empty = makeCompanionSchedule(base, now);
  assert.equal(empty.items.length, 0);
  assert.equal(empty.signedIn, true);
  assert.equal(empty.version, 1);
});
test('a busy match schedule does not crowd upcoming events out of the Watch', () => {
  const snapshot = makeCompanionSchedule({ ...base,
    upcomingMatches: Array.from({ length: 15 }, (_, i) => ({ Info: { EventName: `Match ${i}`, Date: '19/09/2026 09:30' } })),
    upcomingSchedule: [event(1, { start_date: '2026-09-25' })],
  }, now);
  assert.equal(snapshot.items.filter(item => item.kind === 'match').length, 10);
  assert.equal(snapshot.items.filter(item => item.kind === 'event').length, 1);
  assert.equal(snapshot.items.at(-1).title, 'Event 1');
});

function loadModule(file, imports = {}) {
  const exports = {};
  const source = fs.readFileSync('src/lib/' + file + '.ts', 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  vm.runInNewContext(js.outputText, { exports, Date, URL, TextEncoder, AbortController, setTimeout, clearTimeout, require: key => imports[key] || {} });
  return exports;
}
const game = { id: 'abc', entry_one_id: 'left', entry_two_id: 'right', status: 'scheduled', draw_match_sets: [] };
const pairs = [
  { id: 'right', player_one_id: 3, player_two_id: 4, player_one_name: 'Same Name', player_two_name: 'Partner' },
  { id: 'left', player_one_id: 1, player_two_id: null, player_one_name: 'Same Name', player_two_name: 'Same Name' },
];
const directory = [
  { id: '3', name: 'Same Name', nationality: 'South Africa', image_url: 'https://photos.test/3' },
  { id: 4, name: 'Partner', image_url: 'https://photos.test/4?token=private' },
  { id: 1, name: 'Same Name', nationality: 'ES', image_url: 'https://photos.test/1' },
];
const tables = { draw_matches: [game], draw_entries: pairs, players_public: directory };
const smart = loadModule('smart-schedule', {
  './supabase': { supabase: { from: name => ({
    select() { return this; }, in() { return this; }, eq() { return this; }, get data() { return tables[name]; },
  }) } },
  './player-hub': loadModule('player-hub'),
  './pro-padel': { ...loadModule('pro-padel'), fetchProFollows: async () => [{ player_id: 55 }] },
  './pro-player-portraits': { loadProPortraits: async () => [{ id: 55, photoUrl: 'https://photos.test/55', nationality: 'AR' }] },
});
test('Watch keeps partners, time TBC and fixed-team fallback fixtures with stable IDs across a reschedule', () => {
  const { companionFixture } = loadModule('home-draw-fixtures');
  const draw = { eventId: '8', eventName: 'Open', divisionId: 'D', matchId: 'm1', court: null, startsAt: null, partner: 'Partner', opponents: 'Pair' };
  const fallback = { id: 'second', eventId: '8', eventName: 'Open', startsAt: '2026-09-18T10:30:00Z', court: 'Court 5',
    teamOne: ['Alice', 'Ben'], teamTwo: ['Carla', 'David'] };
  const snapshot = makeCompanionSchedule({ ...base, upcomingMatches: [{ draw }, fallback].map(companionFixture) }, now);
  assert.equal(snapshot.items.length, 2);
  assert.equal(snapshot.items[0].court, 'Court 5');
  assert.equal(snapshot.items[0].subtitle, 'Alice & Ben vs Carla & David');
  assert.equal(snapshot.items[1].startAt, null);
  assert.equal(snapshot.items[1].allDay, true);
  assert.equal(snapshot.items[1].subtitle, 'You & Partner vs Pair');
  const changed = companionFixture({ draw: { ...draw, court: 'Court 4', startsAt: '2026-09-19T08:00:00Z' } });
  assert.equal(makeCompanionSchedule({ ...base, upcomingMatches: [changed] }, now).items[0].id, snapshot.items[1].id);
});
test('SAST event times, cancellations and confirmed entries survive a full list of saved events', () => {
  const upcomingSchedule = [...Array.from({ length: 12 }, (_, i) => event(i)),
    event(13, { start_date: '2026-10-01', start_time: '08:30:00', isRegistered: true }),
    event(14, { isRegistered: true, event_status: 'Cancelled' })];
  const result = makeCompanionSchedule({ ...base, upcomingSchedule }, now);
  assert.equal(result.items.length, 10);
  assert.equal(result.items.at(-1).status, 'Registered');
  assert.equal(result.items.at(-1).startAt, Date.parse('2026-10-01T06:30:00Z'));
  assert.equal(result.items.at(-1).allDay, false);
  assert.ok(!result.items.some(item => item.id === 'event-14'));
});
test('the phone schedule joins partner registrations and paid-only entries without restoring a withdrawal', async () => {
  const email = 'player@example.test';
  const future = id => event(id, { start_date: '2099-05-03' });
  const rows = {
    player_schedule_events: [{ event_id: 1, calendar: future(1) }],
    event_registrations: [
      { event_id: 2, email: 'other@example.test', partner_email: email, partner_payment_status: 'paid', calendar: [future(2)] },
      { event_id: 3, email, status: 'withdrawn', calendar: future(3) },
      { event_id: 5, email, status: 'cancelled', calendar: future(5) },
    ],
    tournament_participants: [{ event_id: 3 }, { event_id: 4 }],
    calendar: [future(4)],
  };
  const queries = [];
  const supabase = { from: name => ({ data: rows[name], select() { return this; }, ilike() { return this; },
    or() { return this; }, eq() { return this; }, neq() { return this; },
    in(key, ids) { queries.push([name, key, Array.from(ids)]); return this; } }) };
  const { fetchSchedule } = loadModule('home', {
    '@/lib/supabase': { supabase }, './query-result': loadModule('query-result'),
  });
  const result = await fetchSchedule(email, true);
  assert.deepEqual(queries, [['calendar', 'id', [4]]]);
  const watch = makeCompanionSchedule({ ...base, upcomingSchedule: result.upcoming }, now);
  assert.deepEqual(Array.from(watch.items, i => [i.id, i.status]), [
    ['event-1', 'Saved event'], ['event-2', 'Entry paid'], ['event-4', 'Entry paid'],
  ]);
});
test('published side order and exact IDs control photos, flags and the owner even with identical names', () => {
  const teams = smart.drawTeams(game, pairs, directory, 3);
  assert.equal(teams[0][0].photo, 'https://photos.test/1');
  assert.equal(teams[0][0].flag, '🇪🇸');
  assert.equal(teams[0][1].photo, undefined);
  assert.equal(teams[0][1].flag, '');
  assert.equal(teams[1][0].me, true);
  assert.equal(teams[1][0].flag, '🇿🇦');
  assert.equal(teams[1][0].photo, 'https://photos.test/3');
  assert.equal(teams[1][1].photo, undefined);
  assert.equal(smart.drawTeams(game, pairs, directory, 88), undefined);
  assert.equal(smart.drawTeams(game, pairs, directory.concat(directory[0]), 3)[1][0].photo, undefined);
  assert.equal(smart.drawTeams(game, [pairs[0], { ...pairs[1], player_two_id: 3 }], directory, 3), undefined);
});
test('Watch attaches only exact draw lineups and court changes and keeps phone-only data out', () => {
  const teams = smart.drawTeams(game, pairs, directory, 3);
  const item = { id: 'match-abc', kind: 'match', court: 'Court 8' };
  const snapshot = { signedIn: true, items: [item, { ...item, id: 'match-other' }, { kind: 'event', id: 'event-abc' }] };
  const phone = { items: [{ fixture: 'abc', kind: 'match', teams, oldCourt: 'Court 2', changedAt: now, pin: 'private' },
    { id: 'pro-abc', kind: 'match', teams }, { kind: 'ranking' }] };
  const watch = JSON.parse(smart.watchScheduleJSON(snapshot, phone));
  assert.equal(watch.items.length, 3);
  assert.equal(watch.items[0].teams[1][0].photo, 'https://photos.test/3');
  assert.equal(watch.items[0].teams[0][0].flag, '🇪🇸');
  assert.equal(watch.items[0].oldCourt, 'Court 2');
  assert.equal(watch.items[0].changedAt, now);
  assert.equal(watch.items[0].pin, undefined);
  assert.equal(watch.items[1].teams, undefined);
  assert.equal(watch.items[2].teams, undefined);
  assert.equal(item.teams, undefined);
});
test('large Watch agendas lose distant artwork before player identities or matches', () => {
  const player = { name: '🎾'.repeat(34), flag: '🇿🇦', photo: 'https://photos.test/' + 'a'.repeat(1500) };
  const items = Array.from({ length: 10 }, (_, i) => ({ kind: 'match', id: 'match-' + i }));
  const phone = { items: items.map((item, i) => ({ ...item, fixture: String(i), teams: [[player, player], [player, player]] })) };
  const json = smart.watchScheduleJSON({ items }, phone);
  assert.ok(Buffer.byteLength(json) < 56000);
  const watch = JSON.parse(json);
  assert.equal(watch.items.length, 10);
  assert.equal(watch.items[0].teams[0][0].photo, player.photo);
  assert.equal(watch.items.at(-1).teams[0][0].photo, undefined);
  assert.equal(watch.items.at(-1).teams[0][0].flag, '🇿🇦');
  assert.ok(phone.items[9].teams[1][1].photo);
});
test('court changes survive refresh and confirmed scores follow kickoff without reversing the teams', async () => {
  const fixture = { id: 'abc', eventId: 7, eventName: 'Open', startsAt: new Date(now + 120000).toISOString(), teamOne: ['You'], teamTwo: [] };
  const run = (elapsed, previous, court) => smart.smartSchedule(makeCompanionSchedule(base, now + elapsed),
    court ? [{ ...fixture, court }] : [], { id: 3 }, previous, 'user', { matches: [] });
  const first = await run(0, null, 'Court 2');
  const moved = await run(1000, first, 'Court 8');
  const repeat = await run(2000, moved, 'Court 8');
  assert.equal(repeat.items[0].oldCourt, 'Court 2');
  assert.equal(repeat.items[0].changedAt, now + 1000);
  const waiting = await run(130000, repeat);
  assert.equal(waiting.items[0].score, undefined);
  tables.draw_matches = [{ ...game, status: 'completed', winner_entry_id: 'right', draw_match_sets: [
    { set_number: 2, entry_one_games: 0, entry_two_games: 6 }, { set_number: 1, entry_one_games: 4, entry_two_games: 6 },
  ] }];
  const finished = await run(140000, waiting);
  assert.equal(finished.items[0].score.winner, 1);
  const recap = JSON.parse(smart.watchScheduleJSON({ signedIn: true, items: [] }, finished, { results: [] }, { id: 3 }));
  assert.equal(recap.profile.results[0].won, true);
  assert.equal(recap.profile.results[0].score, '6–4  6–0');
  assert.equal(recap.profile.results[0].fixture, undefined);
  const archived = { results: [{ fixture: 'abc', title: 'Open', score: '6–4  6–0' }] };
  assert.equal(JSON.parse(smart.watchScheduleJSON({ signedIn: true, items: [] }, finished, archived, { id: 3 })).profile.results.length, 1);
  assert.equal(JSON.parse(smart.watchScheduleJSON({ signedIn: false, items: [] }, finished, archived, { id: 3 })).profile, undefined);
  assert.equal(JSON.stringify(finished.items[0].score.sets), '[[4,6],[0,6]]');
  assert.equal((await run(150000, finished)).items[0].expiresAt, finished.items[0].expiresAt);
  tables.draw_matches = [];
  assert.equal((await run(160000, finished)).items.length, 0);
});
test('followed scores use the tour player ID and source timestamp without crossing into local profiles', async () => {
  const match = { id: 11, tournamentName: 'Tour', round: 2, status: 'live', teams: [[{ id: 3, name: 'Same Name' }], [{ id: 55, name: 'Pro' }]], score: [['6', '4']] };
  const tour = { updatedAt: new Date(now - 90000).toISOString(), matches: [{ ...match, id: 9, teams: [[], []] }, match] };
  const schedule = await smart.smartSchedule(makeCompanionSchedule(base, now), [], null, null, 'user', tour);
  const item = schedule.items[0];
  assert.equal(item.path, '/pro/match/11');
  assert.equal(item.teams[1][0].photo, 'https://photos.test/55');
  assert.equal(item.teams[1][0].flag, '🇦🇷');
  assert.equal(item.teams[0][0].photo, undefined);
  assert.equal(item.score.observed, now - 90000);
  assert.equal(item.score.freshUntil, now + 90000);
});

test('Watch profile shows verified SAPA awards and owner-side results without contact data', () => {
  const { watchProfile } = loadModule('watch-profile', {
    './player-preferences': loadModule('player-preferences'),
    './player-hub': loadModule('player-hub'), './sapa-main-ranking': loadModule('sapa-main-ranking'),
  });
  const profile = watchProfile({ name: 'Sam', nationality: 'ZA', contact_number: 'private', rank_label: 99,
    rankings: [{ org: 'SAPA', age_group: 'Men-Main', match_type: 'Doubles', rank: 8, points: 1900,
      details: [{ name: 'Cape Open', points: 180 }, { name: 'Other', points: null }] }] },
  { wins: 15, losses: 6, lastFive: ['W','L'], savedAt: new Date(now).toISOString() },
  [{ eventName: 'Open', sets: [[4,6],[3,6]], teamOne: ['A','B'], teamTwo: ['Sam','C'], playerTeam: 2, winnerTeam: 2, retired: false }]);
  assert.equal(profile.rank, 8);
  assert.equal(profile.flag, '🇿🇦');
  assert.equal(profile.career.form, 'WL');
  assert.equal(profile.awards.length, 1);
  assert.equal(profile.awards[0].points, 180);
  assert.equal(profile.results[0].score, '6–4  6–3');
  assert.equal(profile.results[0].opponents, 'A & B');
  assert.equal(profile.results[0].won, true);
  assert.equal(JSON.stringify(profile).includes('private'), false);
});

function watchRuntime() {
  const core = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/americano-core.js', 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports: core });
  const players = Array.from({ length: 5 }, (_, i) => ({ id: String(i + 1), name: 'Name ' + i }));
  const game = { ...core.generateQuickAmericano(players), id: 'game', name: 'Open', my_slot: null, host: false };
  game.fixtures.forEach(f => { f.version = 3; });
  const writes = [];
  const api = loadModule('watch-americano', {
    './americano-core': core,
    './player-hub': loadModule('player-hub'),
    './supabase': { supabase: {
      auth: { getSession: async () => ({ data: { session: { user: { id: 'host' } } } }) },
      from: () => ({
        select() { return this; }, in() { return this; }, abortSignal() { return this; }, data: directory,
      }),
    } },
    './quick-americano': {
      quickAmericanoId: /^game$/, maxAmericanoPlayers: 64,
      startQuickAmericano: async state => { writes.push(state); return game.id; },
      readQuickAmericano: async () => game,
      saveAmericanoScore: async (id, match, first) => {
        writes.push({ id, match, first });
        match.score = [first, game.points - first];
        match.version++;
        return game;
      },
    },
  });
  return { ...api, game, writes };
}
test('Americano assigns only the linked slot through rests and credits points to the right side', () => {
  const { game, watchRound } = watchRuntime();
  assert.equal(watchRound(game).rotation, undefined);
  const first = game.fixtures[0];
  game.my_slot = first.two[0];
  const turn = watchRound(game);
  assert.equal(turn.rotation.partner, first.two[1]);
  assert.equal(turn.rotation.opponents.join(','), first.one.join(','));
  first.score = [8,16];
  const next = watchRound(game);
  assert.equal(next.recap.earned, 16);
  assert.equal(next.recap.against, 8);
  assert.ok(next.rotation.round > 1);
  game.my_slot = next.resting[0];
  const rest = watchRound(game);
  assert.equal(rest.rotation.resting, true);
  assert.ok(rest.rotation.round > rest.activeRound);
  for (const f of game.fixtures) f.score = [8,16];
  assert.equal(watchRound(game).rotation, undefined);
});
test('Americano portraits and flags stay on their own slots even when names are identical', () => {
  const { game, watchRound } = watchRuntime();
  Object.assign(game.players[0], { name: 'Same', image_url: 'https://photos.test/9', nationality: 'ZA' });
  Object.assign(game.players[1], { name: 'Same', image_url: 'https://photos.test/9?token=secret' });
  const players = watchRound(game).players;
  assert.equal(players.find(p => p.id === '1').image, 'https://photos.test/9');
  assert.equal(players.find(p => p.id === '1').flag, '🇿🇦');
  assert.equal(players.find(p => p.id === '2').flag, '');
  assert.equal(players.find(p => p.id === '2').image, undefined);
});
test('Watch setup uses the verified profile per slot and never treats a guest slot as a player ID', async () => {
  const { game, watchGameRequest } = watchRuntime();
  game.host = true;
  game.players[0].name = 'Same Name';
  const players = game.players.map((p, i) => i ? p : { ...p, profileId: 3, image: 'https://bad.test/999', nationality: 'AR' });
  const started = await watchGameRequest('host', { action: 'start', name: 'Friday', id: game.id, players, points: 24, courts: 1, rounds: 5 });
  assert.equal(started.game.players.find(p => p.id === '1').flag, '🇿🇦');
  assert.equal(started.game.players.find(p => p.id === '1').image, 'https://photos.test/3');
  assert.equal(started.game.players.find(p => p.id === '3').image, undefined);
  game.players[0].profile_id = 1;
  const reopened = await watchGameRequest('host', { action: 'open', id: game.id });
  assert.equal(reopened.game.players.find(p => p.id === '1').flag, '🇪🇸');
  assert.equal(reopened.game.players.find(p => p.id === '1').image, 'https://photos.test/1');
});
test('Watch setup reuses Quick Americano, rejects invalid rotations and never submits a stale account', async () => {
  const { watchGameRequest, writes, game } = watchRuntime();
  const request = { action: 'start', name: 'Friday', id: game.id, players: game.players, points: 24, courts: 1, rounds: 5 };
  assert.ok((await watchGameRequest('previous', request)).error);
  assert.ok((await watchGameRequest('host', { ...request, rounds: 6 })).error);
  assert.ok((await watchGameRequest('host', { ...request, courts: 2 })).error);
  assert.ok((await watchGameRequest('host', { ...request, points: 100 })).error);
  assert.equal(writes.length, 0);
  const result = await watchGameRequest('host', request);
  assert.equal(writes[0].players.length, 5);
  assert.equal(result.game.resting.length, 1);
  assert.equal(result.game.average, true);
  assert.equal(result.game.matches.length, 1);
});
test('Watch scores require host or playing slot, sum to the fixed total and never overwrite a different revision', async () => {
  const { watchGameRequest, game, writes } = watchRuntime();
  const match = game.fixtures[0];
  const request = { action: 'score', id: game.id, match: match.id, version: 3, first: 14 };
  const send = update => watchGameRequest('host', { ...request, ...update });
  assert.ok((await send()).error);
  game.my_slot = match.two[1];
  assert.ok((await send({ first: 25 })).error);
  assert.equal(writes.length, 0);
  const result = await send();
  assert.equal(result.game.round, 2);
  assert.equal(result.game.players[0].average, 14);
  assert.equal(match.score[1], 10);
  assert.ok((await send()).game, 'same score after a lost reply is idempotent');
  assert.ok((await send({ first: 15 })).conflict);
  assert.ok((await send({ first: 15, version: 4 })).error);
  assert.equal(writes.length, 1);
  game.host = true;
  assert.ok((await send({ first: 15, version: 4 })).game);
  assert.equal(writes.length, 2);
});
