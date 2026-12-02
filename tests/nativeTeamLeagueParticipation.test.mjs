import assert from 'node:assert/strict';
import test from 'node:test';
import { exportLeagueParticipationCsv, loadLeagueParticipationPage } from '../src/pages/admin-preview/nativeTeamLeagueParticipation.js';
import { pooledSeason } from './fixtures/nativeTeamLeaguePools.mjs';

function score(home, away) {
    return { homePlayerIds: home.players.slice(0, 2).map(player => player.id),
        awayPlayerIds: away.players.slice(0, 2).map(player => player.id), sets: [[6, 1], [6, 2]] };
}

const teams = pooledSeason.teams.map((team, index) => index === 0 ? { ...team, players: [
    { ...team.players[0], name: '=Scored, "Player"' }, team.players[1], { id: '99', name: 'Unused reserve' },
] } : team);
const teamById = new Map(teams.map(team => [team.id, team]));
const season = { ...pooledSeason, revision: 11, state: 'completed', teams,
    fixtures: pooledSeason.fixtures.map(fixture => fixture.games.length ? fixture : { ...fixture,
        games: [score(teamById.get(fixture.homeTeamId), teamById.get(fixture.awayTeamId))] }) };

function service(saved, reply = page => ({ data: page })) {
    const calls = [];
    let actor = 'operator';
    const rows = saved.fixtures.flatMap(fixture => fixture.games.map((game, index) => ({
        fixtureId: fixture.id, poolId: fixture.poolId ?? null, round: fixture.round, gameNumber: index + 1, ...game,
    })));
    const context = { event: { id: Number(saved.eventId), is_manual: true, is_league: true, organisation_id: 'owner-group' },
        actorId: 'operator', scopeId: 'org:owner-group', client: {
            auth: { getUser: async () => ({ data: { user: actor && { id: actor } } }) },
            async rpc(name, params) {
                calls.push([name, params]);
                return reply({ eventId: saved.eventId, seasonRevision: saved.revision, fixtureCount: saved.fixtures.length,
                    gamesPerFixture: saved.rules.gamesPerFixture, totalGames: rows.length, offset: params.p_offset,
                    games: rows.slice(params.p_offset, params.p_offset + params.p_limit) }, value => { actor = value; });
            },
        } };
    return { context, calls };
}

test('participation pages identify the scored players for the exact pooled fixture and completed revision', async () => {
    const { context, calls } = service(season, page => ({ data: { ...page, games: page.games.map(game => ({ ...game, captainProposal: ['ignored'] })) } }));
    const page = await loadLeagueParticipationPage(context, season, { offset: 1, limit: 2 });
    assert.deepEqual(calls, [['get_native_team_league_participation', { p_event: '65', p_expected_revision: 11, p_offset: 1, p_limit: 2 }]]);
    assert.equal(page.totalGames, 4);
    assert.equal(page.fixtureCount, 4);
    assert.deepEqual(page.rows.map(row => [row.poolName, row.round, row.gameNumber, row.homeTeamName, row.awayTeamName, row.winner]), [
        ['Pool B', 1, 1, 'Cobras', 'Doves', 'away'], ['Pool B', 2, 1, 'Doves', 'Eagles', 'home'],
    ]);
    assert.deepEqual(page.rows[0].homePlayers.map(player => player.id), ['5', '6']);
    assert.equal(Object.hasOwn(page.rows[0], 'captainProposal'), false);
    assert.deepEqual((await loadLeagueParticipationPage(context, season, { offset: 4 })).rows, []);
});

test('an unscoped, unfinished, stale, altered or replaced report is withheld', async () => {
    const { context, calls } = service(season);
    await assert.rejects(loadLeagueParticipationPage(context, { ...season, state: 'published' }), /completed team league/);
    await assert.rejects(loadLeagueParticipationPage(context, { ...season, eventId: 66 }), /completed team league/);
    await assert.rejects(loadLeagueParticipationPage({ ...context, scopeId: 'org:foreign' }, season), /authorised workspace/);
    await assert.rejects(loadLeagueParticipationPage(context, season, { limit: 501 }), /valid participation page/);
    assert.deepEqual(calls, []);

    for (const change of [page => ({ ...page, eventId: 66 }), page => ({ ...page, seasonRevision: 12 }),
        page => ({ ...page, fixtureCount: 999 }), page => ({ ...page, offset: 3 }),
        page => ({ ...page, games: page.games.slice(1) }), page => ({ ...page, games: page.games.toReversed() }),
        page => ({ ...page, games: [{ ...page.games[0], homePlayerIds: ['99', '2'] }, ...page.games.slice(1)] }),
        page => ({ ...page, games: [{ ...page.games[0], poolId: page.games[1].poolId }, ...page.games.slice(1)] }),
        page => ({ ...page, games: [{ ...page.games[0], sets: [[6, 0], [6, 0]] }, ...page.games.slice(1)] })]) {
        await assert.rejects(loadLeagueParticipationPage(service(season, page => ({ data: change(page) })).context, season), /could not be matched/);
    }
    const switched = service(season, (page, setActor) => { setActor('replacement'); return { data: page }; });
    await assert.rejects(loadLeagueParticipationPage(switched.context, season), /account changed/);
    const controller = new AbortController();
    const leftWorkspace = service(season, page => { controller.abort(); return { data: page }; });
    await assert.rejects(loadLeagueParticipationPage(leftWorkspace.context, season, { signal: controller.signal }), /workspace changed/);
    await assert.rejects(loadLeagueParticipationPage(service(season, () => ({ error: { code: '42501' } })).context, season), /does not have access/);
    await assert.rejects(loadLeagueParticipationPage(service(season, () => ({ error: { code: '40001' } })).context, season), /league changed/);
});

test('the CSV has one row per actual player appearance, with exact IDs and safe names', async () => {
    const { filename, blob } = await exportLeagueParticipationCsv(service(season).context, season);
    assert.equal(filename, '4m-league-participation-65-v11.csv');
    assert.equal(blob.type, 'text/csv;charset=utf-8');
    const text = await blob.text();
    assert.equal(text.trimEnd().split('\r\n').length, 17);
    assert.match(text, /"Event ID","Season revision","Fixture ID","Pool ID","Pool","Round","Game","Player ID"/);
    assert.match(text, /"1","'=Scored, ""Player"""/);
    assert.match(text, /"away","1"[^\n]+"Loss","6–1 · 6–2"/);
    assert.doesNotMatch(text, /Unused reserve|email|Award amount/);
});

test('a multi-page export stays tied to the same league and stops when the actor changes', async () => {
    const clubs = Array.from({ length: 8 }, (_, index) => ({ id: `club-${index}`, name: `Club ${index}`,
        players: [{ id: String(2 * index + 1), name: `Player ${2 * index + 1}` }, { id: String(2 * index + 2), name: `Player ${2 * index + 2}` }] }));
    const rotation = [...clubs], fixtures = [];
    for (let round = 1; round <= 7; round++) {
        for (let pair = 0; pair < 4; pair++) {
            const home = rotation[pair], away = rotation[7 - pair];
            fixtures.push({ id: `fixture-${round}-${pair}`, round, homeTeamId: home.id, awayTeamId: away.id,
                games: Array.from({ length: 20 }, () => score(home, away)) });
        }
        rotation.splice(1, 0, rotation.pop());
    }
    const large = { ...season, pools: [], teams: clubs, fixtures, rules: { ...season.rules, gamesPerFixture: 20 } };
    const complete = service(large);
    const { blob } = await exportLeagueParticipationCsv(complete.context, large);
    assert.deepEqual(complete.calls.map(([, value]) => [value.p_offset, value.p_limit, value.p_expected_revision]), [[0, 500, 11], [500, 500, 11]]);
    assert.equal((await blob.text()).trimEnd().split('\r\n').length, 2241);
    const switched = service(large, (page, setActor) => {
        if (page.offset === 500) setActor(null);
        return { data: page };
    });
    await assert.rejects(exportLeagueParticipationCsv(switched.context, large), /account changed/);
});
