import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { readArchivedPlayerHistory } from '../mobile/src/lib/player-match-archive.ts';

const built = await build({ entryPoints: ['src/utils/playerProfileMatchSources.js'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { enrichProfileMatchDates, loadProfileMatchSources, loadProfilePastMatches, loadProfileUpcomingMatches, nativePlayerFixtureHref, nativePlayerResultHref, profileFixtureDateLabel, profileFixtureStatusLabel, profileMatchOutcome } = await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
);

const playerId = 34;
const rankedinId = 'R000000034';
const matches = Array.from({ length: 101 }, (_, index) => ({ ChallengeId: index + 1,
    Info: { EventName: 'Fixture Open', IsWinner: index < 55 }, Score: { Score: [{ Score1: 6, Score2: 4 }] },
}));
const receipt = { source: 'archive', coverage: 'complete-provider-feed', playerId, rankedinId,
    snapshotId: '00000000-0000-4000-8000-000000000001',
    updatedAt: '2026-11-30T20:00:00Z', total: matches.length, career: { played: 101, wins: 55, losses: 46 },
};
const participation = { source: 'archive', coverage: 'complete-provider-feed', playerId: '34', rankedinId, providerPlayerId: '234',
    snapshotId: receipt.snapshotId, projectionId: 'a'.repeat(32), updatedAt: receipt.updatedAt, total: 2, events: [
        { providerId: '811', kind: 'tournament', name: 'Fixture Open', startDate: '2025-01-10', endDate: '2025-01-12' },
        { providerId: '712', kind: 'tournament', name: 'Fixture Open', startDate: '2024-01-10', endDate: '2024-01-12' },
    ] };
function fixture(change = value => value, participationResult = null) {
    const calls = [];
    const client = { async rpc(name, args) {
        calls.push([name, args]);
        if (['get_public_player_upcoming_fixtures', 'get_public_player_competition_results', 'get_public_player_completed_matches'].includes(name)) return { data: null, error: { code: 'PGRST202' } };
        if (name === 'get_public_player_rankedin_participation') {
            assert.deepEqual(args, { p_player_id: '34', p_rankedin_id: rankedinId, p_offset: 0, p_limit: 100 });
            return { data: participationResult };
        }
        if (name === 'get_public_event_competition_handovers') return { data: {} };
        assert.equal(name, 'get_public_player_rankedin_match_history');
        assert.equal(args.p_rankedin_id, rankedinId);
        assert.equal(args.p_player_id, playerId);
        const data = { ...receipt, matches: matches.slice(args.p_offset, args.p_offset + args.p_limit) };
        return { data: change(data, args.p_offset) };
    } };
    return { client, calls };
}

test('the shared reader verifies one complete edition and all its ordered match IDs', async () => {
    const { client, calls } = fixture();
    const history = await readArchivedPlayerHistory(client, playerId, rankedinId.toLowerCase());
    assert.deepEqual(history.matches, matches);
    assert.deepEqual(history.career, receipt.career);
    assert.deepEqual(calls.map(([, args]) => [args.p_offset, args.p_limit]), [[0, 100], [100, 100]]);
});

test('the archive never merges foreign identities, duplicate IDs, partial pages or a concurrent refresh', async () => {
    for (const replace of [
        (page, offset) => offset ? { ...page, playerId: 35 } : page,
        (page, offset) => offset ? { ...page, matches: matches.slice(0, 1) } : page,
        (page, offset) => offset ? { ...page, matches: [] } : page,
        (page, offset) => offset ? { ...page, snapshotId: '00000000-0000-4000-8000-000000000002' } : page,
        (page, offset) => offset ? { ...page, updatedAt: '2026-11-30T21:00:00Z' } : page,
        (page, offset) => offset ? { ...page, rankedinId: 'R000000035' } : page,
    ]) assert.equal(await readArchivedPlayerHistory(fixture(replace).client, playerId, rankedinId), null);
});

test('verified archived matches appear before the optional live schedule and survive its failure', async () => {
    const { client } = fixture();
    let signalReady;
    const ready = new Promise(resolve => { signalReady = resolve; });
    let rejectSchedule;
    const schedule = new Promise((_, reject) => { rejectSchedule = reject; });
    const pending = loadProfileMatchSources({ client, rankedinId, playerId, getPlayerMatches: (id, past) => {
        assert.equal(id, rankedinId);
        assert.equal(past, false);
        return schedule;
    }, getPlayerEvents: async () => { throw new Error('Provider offline'); }, onPastPreview: signalReady });
    assert.deepEqual(await ready, { matches, archived: true });
    rejectSchedule(new Error('Schedule offline'));
    assert.deepEqual(await pending, { upcoming: [], upcomingUnavailable: false, history: matches, events: [], archived: true });
});

test('exact archived participation supplies profile match dates without a live participation read', async () => {
    const { client } = fixture(undefined, participation);
    const reads = [];
    const result = await loadProfileMatchSources({ client, rankedinId, playerId,
        getPlayerMatches: async (_id, past) => { reads.push(past ? 'live history' : 'upcoming fixtures'); return []; },
        getPlayerEvents: async () => { reads.push('live participation'); throw new Error('Provider offline'); },
    });
    assert.deepEqual(reads, ['upcoming fixtures']);
    const input = [
        { Info: { EventName: 'Fixture Open', EventUrl: '/en/tournament/811' } },
        { Info: { EventName: 'Fixture Open', TournamentId: '712' } },
        { Info: { EventName: 'Fixture Open', EventUrl: '/en/tournament/913' } },
        { Info: { EventName: 'Fixture Open' } },
        { Info: { EventName: 'Fixture Open', EventUrl: '/en/tournament/811', Date: '2025-01-11' } },
    ];
    assert.deepEqual(enrichProfileMatchDates(input, result.events).map(row => row.Info.EventStartDate),
        ['2025-01-10', '2024-01-10', undefined, undefined, undefined]);
});

test('incomplete and wrong-profile participation receipts retain the historical compatibility fallback', async () => {
    for (const invalid of [null, { ...participation, playerId: '35' }, { ...participation, events: participation.events.slice(0, 1) }]) {
        const { client } = fixture(undefined, invalid);
        const legacy = { event_name: 'Fixture Open', start_date: '2024-05-26' };
        const result = await loadProfileMatchSources({ client, rankedinId, playerId,
            getPlayerMatches: async () => [], getPlayerEvents: async () => [legacy],
        });
        assert.deepEqual(result.events, [legacy]);
        assert.equal(enrichProfileMatchDates([{ Info: { EventName: 'Fixture Open' } }], result.events)[0].Info.EventStartDate,
            '2024-05-26');
    }
});

test('the player card preserves live upcoming placeholders alongside archived match history', async () => {
    const { client, calls } = fixture(undefined, participation);
    const providerEvents = [
        { id: '811', providerType: 4, event_name: 'Completed registration', start_date: '2025-02-10', state: 4 },
        { id: '812', providerType: 4, event_name: 'Upcoming registration', start_date: '2099-06-20', state: 1 },
    ];
    const result = await loadProfileMatchSources({ client, rankedinId, playerId, includeUpcomingEventPlaceholders: true,
        getPlayerMatches: async () => [], getPlayerEvents: async () => providerEvents,
    });
    assert.deepEqual(result.events, [providerEvents[1]]);
    assert.equal(result.archived, true);
    assert.equal(calls.some(([name]) => name === 'get_public_player_rankedin_participation'), false);
});

test('My Schedule reads only the requested recent archive rows with no provider history request', async () => {
    const { client, calls } = fixture();
    const result = await loadProfilePastMatches({ client, playerId, rankedinId, take: 15, getPlayerMatches: () => assert.fail('provider contacted') });
    assert.deepEqual(result, { archived: true, matches: matches.slice(0, 15) });
    assert.equal(calls.filter(([name]) => name === 'get_public_player_rankedin_match_history').length, 1);
});

test('a missing archive preserves old profile history and an explicitly verified empty archive stays empty', async () => {
    let fallbackCalls = 0;
    const getPlayerMatches = async () => { fallbackCalls++; return matches.slice(0, 1); };
    assert.deepEqual(await loadProfilePastMatches({ client: fixture(() => null).client, playerId, rankedinId, getPlayerMatches }),
        { matches: matches.slice(0, 1), archived: false });
    assert.deepEqual(await loadProfilePastMatches({ client: fixture(page => ({ ...page, total: 0, matches: [], career: undefined })).client, playerId, rankedinId, getPlayerMatches }),
        { matches: matches.slice(0, 1), archived: false });
    assert.deepEqual(await loadProfilePastMatches({ client: fixture(page => ({ ...page, total: 0, matches: [], career: { played: 0, wins: 0, losses: 0 } })).client, playerId, rankedinId, getPlayerMatches }),
        { matches: [], archived: true });
    assert.equal(fallbackCalls, 2);
});

test('a team winner never becomes the personal result of an archived score without a verified outcome', () => {
    const match = { Info: { Challenger: { IsWinner: true } } };
    assert.equal(profileMatchOutcome(match, false), true);
    assert.equal(profileMatchOutcome(match, true), undefined);
    assert.equal(profileMatchOutcome({ Info: { ...match.Info, IsWinner: false } }, true), false);
});

const nativeId = '00000000-0000-4000-8000-000000000089';
const native = { id: nativeId, eventId: '89', kind: 'tournament', eventName: 'Native Fixture Open',
    startsAt: '2020-12-01T19:15:00Z', status: 'live', teamOne: ['Opponent One', 'Opponent Two'],
    teamTwo: ['Exact 4M Player', 'Player Partner'], playerTeam: 2, providerEventId: '721', court: 'Courtyard',
    divisionName: 'Advanced', roundLabel: 'Quarterfinal' };

function nativeClient(result) {
    return { async rpc(name, args) {
        if (['get_public_player_competition_results', 'get_public_player_completed_matches'].includes(name)) return { data: null, error: { code: 'PGRST202' } };
        assert.equal(name, 'get_public_player_upcoming_fixtures');
        assert.deepEqual(args, { p_player_id: '34' });
        return result;
    } };
}

const completedId = '00000000-0000-4000-8000-000000000090';
const exactEventId = '9007199254740993';
const completed = { id: completedId, eventId: exactEventId, eventName: '4M Nationals Final',
    divisionName: 'Premier Doubles', roundLabel: 'Final', playedAt: '2026-12-01T19:15:00Z',
    teamOne: ['Identical Display Name', 'First Partner'], teamTwo: ['Identical Display Name', 'Second Partner'],
    playerTeam: 2, winnerTeam: 1, retired: true, sets: [[6, 0], [4, 1]], resultSummary: [1, 0] };

test('4M completed results retain exact player side, scores and event links without RankedIn', async () => {
    const client = { async rpc(name, args) {
        assert.equal(name, 'get_public_player_competition_results');
        assert.deepEqual(args, { p_player_id: '34' });
        return { data: { playerId: '34', matches: [completed] } };
    } };
    const result = await loadProfilePastMatches({ client, playerId, getPlayerMatches: () => assert.fail('provider contacted') });
    const [match] = result.matches;
    assert.equal(profileMatchOutcome(match, false), false);
    assert.equal(match.Info.Challenger.IsWinner, true);
    assert.equal(match.Info.NativeRetired, true);
    assert.deepEqual(match.Score.Score, [{ Score1: 6, Score2: 0 }, { Score1: 4, Score2: 1 }]);
    assert.equal(nativePlayerFixtureHref(match), null);
    assert.equal(nativePlayerResultHref(match), `/native-draws/${exactEventId}?tab=results&match=${completedId}`);
    assert.match(profileFixtureDateLabel(match), /21:15 SAST$/);
});

test('completed league results link to the exact released fixture on the calendar', async () => {
    const fixtureId = '00000000-0000-4000-8000-000000000091';
    const team = { ...completed, id: `${fixtureId}:1`, fixtureId, kind: 'team-league', eventId: '613' };
    const club = { ...completed, fixtureId: completedId, kind: 'club-league', eventId: '614' };
    const client = { async rpc(name) {
        assert.equal(name, 'get_public_player_competition_results');
        return { data: { playerId: '34', matches: [team, club] } };
    } };
    const result = await loadProfilePastMatches({ client, playerId, getPlayerMatches: () => assert.fail('provider contacted') });
    assert.deepEqual(result.matches.map(nativePlayerResultHref), [
        `/calendar/613?tab=fixtures&match=${fixtureId}`, `/calendar/614?tab=results&match=${completedId}`,
    ]);
    assert.equal(profileMatchOutcome(result.matches[0], false), false);
});

test('published 4M results arrive before a slow provider and preserve verified historic rows', async () => {
    let finishArchive, reveal;
    const preview = new Promise(resolve => { reveal = resolve; });
    const archiveWait = new Promise(resolve => { finishArchive = resolve; });
    const client = { rpc(name, args) {
        if (name === 'get_public_player_competition_results') return Promise.resolve({ data: { playerId: '34', matches: [completed] } });
        return archiveWait.then(() => fixture().client.rpc(name, args));
    } };
    const pending = loadProfilePastMatches({ client, playerId, rankedinId, take: 2, onPastPreview: reveal,
        getPlayerMatches: () => assert.fail('provider contacted instead of the verified archive') });
    assert.equal((await preview).matches[0].MatchId, completedId);
    finishArchive();
    const result = await pending;
    assert.equal(result.archived, true);
    assert.deepEqual(result.matches.slice(1), matches.slice(0, 2));
});

test('a foreign or malformed native receipt cannot replace a compatible history source', async () => {
    for (const native of [{ playerId: '35', matches: [completed] }, { playerId: '34', matches: [completed, completed] }]) {
        const client = { rpc(name, args) {
            if (name === 'get_public_player_competition_results') return Promise.resolve({ data: native });
            return fixture().client.rpc(name, args);
        } };
        const result = await loadProfilePastMatches({ client, playerId, rankedinId, take: 2 });
        assert.deepEqual(result, { archived: true, matches: matches.slice(0, 2) });
    }
});

test('native upcoming fits the exact local player and keeps a started fixture with no RankedIn link', async () => {
    const client = nativeClient({ data: { playerId: '34', fixtures: [native] } });
    const disallowProvider = () => assert.fail('unlinked player triggered RankedIn');
    const result = await loadProfileMatchSources({ client, playerId, getPlayerMatches: disallowProvider, getPlayerEvents: disallowProvider });
    assert.equal(result.upcomingUnavailable, false);
    assert.deepEqual(result.history, []);
    assert.deepEqual(result.events, []);
    assert.equal(result.upcoming.length, 1);
    const match = result.upcoming[0];
    assert.equal(match.Info.Challenger.Name, 'Exact 4M Player');
    assert.equal(match.Info.NativeDivisionName, 'Advanced');
    assert.match(profileFixtureDateLabel(match), /21:15 SAST$/);
    assert.equal(profileFixtureStatusLabel(match), 'In progress');
    assert.equal(nativePlayerFixtureHref(match), `/native-draws/89?tab=order-of-play&match=${nativeId}`);
    assert.equal(nativePlayerFixtureHref({ Info: { ...match.Info, NativeFixtureKind: 'league', NativeEventId: '27' } }), `/calendar/27?tab=fixtures&match=${nativeId}`);
    assert.equal(nativePlayerFixtureHref({ Info: { ...match.Info, NativeEventId: '../other' } }), null);
});

test('upcoming source statuses distinguish verified empty, missing capability and a rejected native receipt', async () => {
    const legacy = [{ MatchId: 93, Info: { EventName: 'Legacy Schedule' } }];
    const load = result => loadProfileUpcomingMatches({ client: nativeClient(result), playerId, rankedinId, take: 20,
        getPlayerMatches(id, past, take) {
            assert.equal(id, rankedinId);
            assert.equal(past, false);
            assert.equal(take, 20);
            return legacy;
        },
    });
    assert.deepEqual(await load({ data: { playerId: '34', fixtures: [] } }), { matches: legacy, available: true, unavailable: false });
    assert.deepEqual(await load({ data: null, error: { code: 'PGRST202' } }), { matches: legacy, available: false, unavailable: false });
    assert.deepEqual(await load({ data: { playerId: '35', fixtures: [native] } }), { matches: legacy, available: false, unavailable: true });
    assert.deepEqual(await load({ data: null, error: { code: '42501' } }), { matches: legacy, available: false, unavailable: true });
});

test('optional provider failures do not prevent native results or make them past history', async () => {
    const client = { async rpc(name, args) {
        if (name === 'get_public_player_upcoming_fixtures') return nativeClient({ data: { playerId: '34', fixtures: [native] } }).rpc(name, args);
        return { data: null };
    } };
    const rejectProvider = async () => { throw new Error('Provider offline'); };
    const result = await loadProfileMatchSources({ client, playerId, rankedinId, getPlayerMatches: rejectProvider, getPlayerEvents: rejectProvider });
    assert.equal(result.upcoming.length, 1);
    assert.equal(result.upcomingUnavailable, false);
    assert.deepEqual(result.history, []);
    assert.deepEqual(result.events, []);
});
