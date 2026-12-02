import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTeamLeagueStandings, buildTeamLeagueStandingsByPool, getTeamLeagueFixtureResult,
    getTeamLeagueGameResult, hasVerifiedNativeLeaguePools } from '../src/utils/nativeTeamLeagueStandings.js';
import { prepareMatchResult } from '../src/utils/matchResult.js';
import { pooledSeason } from './fixtures/nativeTeamLeaguePools.mjs';

const straightHome = [[6, 1], [7, 6]];
const straightAway = [[4, 6], [0, 6]];
const contestedHome = [[6, 3], [5, 7], [12, 10]];
const contestedAway = [[6, 4], [3, 6], [7, 10]];
const rules = { gamesPerFixture: 2, winPoints: 2, drawPoints: 1, lossPoints: 0 };
const fixture = (id, homeTeamId, awayTeamId, ...scores) => ({
    id, round: 1, homeTeamId, awayTeamId, startsAt: null, court: null,
    games: scores.map(sets => ({ homePlayerIds: ['101', '102'], awayPlayerIds: ['103', '104'], sets })),
});
const teams = (ids) => ids.map(id => ({ id, name: `Club ${id}`, captainId: null, players: [] }));

test('uneven pools rank and award their own teams and restart positions independently', () => {
    const expected = [
        { pool: 'Pool A', rows: [['Aces', 1, 3], ['Bulls', 2, 0]] },
        { pool: 'Pool B', rows: [['Doves', 1, 3], ['Eagles', 2, 0], ['Cobras', 3, 0]] },
    ];
    const groups = buildTeamLeagueStandingsByPool(pooledSeason);
    assert.deepEqual(groups.map(group => ({ pool: group.poolName,
        rows: group.rows.map(row => [row.teamName, row.position, row.points]) })), expected);
    assert.deepEqual(buildTeamLeagueStandings(pooledSeason), []);
    const single = { teams: teams(['a', 'b']), rules, fixtures: [fixture('single', 'a', 'b', straightHome, straightAway)] };
    assert.deepEqual(buildTeamLeagueStandingsByPool(single), [{ poolId: null, poolName: null, rows: buildTeamLeagueStandings(single) }]);
});

test('pool verification rejects incomplete, cross-pool, repeated and mislabeled published fixture graphs', () => {
    assert.equal(hasVerifiedNativeLeaguePools(pooledSeason), true);
    const [[, foreign], [home], [first, second]] = [pooledSeason.pools, pooledSeason.teams, pooledSeason.fixtures];
    const invalidChanges = [
        { pools: [] },
        { pools: [pooledSeason.pools[0], { ...foreign, name: 'pool a' }] },
        { fixtures: pooledSeason.fixtures.slice(1) },
        { fixtures: [{ ...first, homeTeamId: second.homeTeamId }, ...pooledSeason.fixtures.slice(1)] },
        { fixtures: [{ ...first, poolId: foreign.id }, ...pooledSeason.fixtures.slice(1)] },
        { fixtures: [...pooledSeason.fixtures.slice(0, 3), { ...second, id: pooledSeason.fixtures[3].id, round: 3 }] },
        { fixtures: [...pooledSeason.fixtures.slice(0, 3), { ...pooledSeason.fixtures[3], round: 1 }] },
        { teams: [{ ...home, poolId: null }, ...pooledSeason.teams.slice(1)] },
    ];
    for (const fields of invalidChanges) {
        const candidate = { ...pooledSeason, ...fields };
        assert.equal(hasVerifiedNativeLeaguePools(candidate), false);
        assert.deepEqual(buildTeamLeagueStandingsByPool(candidate), []);
    }
});

test('a league rubber follows terminal best-of-three scoring in bracket order', () => {
    assert.deepEqual(getTeamLeagueGameResult(straightHome), { winner: 'home', homeSets: 2, awaySets: 0 });
    assert.deepEqual(getTeamLeagueGameResult(straightAway), { winner: 'away', homeSets: 0, awaySets: 2 });
    assert.deepEqual(getTeamLeagueGameResult(contestedHome), { winner: 'home', homeSets: 2, awaySets: 1 });
    assert.deepEqual(getTeamLeagueGameResult(contestedAway), { winner: 'away', homeSets: 1, awaySets: 2 });
    assert.deepEqual(getTeamLeagueGameResult([[7, 5], [5, 7], [7, 6]]), { winner: 'home', homeSets: 2, awaySets: 1 });
});

test('the App and web league scorer agrees with the existing 4M scorer across set and decider scores', () => {
    for (let home = 0; home <= 15; home++) {
        for (let away = 0; away <= 15; away++) {
            for (const sets of [[[home, away], [6, 4]], [[6, 4], [3, 6], [home, away]]]) {
                let expected = null;
                try {
                    const result = prepareMatchResult({
                        sets: sets.map(games => ({ games })),
                        matchTiebreak: sets.length === 3 && Math.max(home, away) >= 10,
                    });
                    expected = { winner: result.winner === 1 ? 'home' : 'away', homeSets: result.summary[0], awaySets: result.summary[1] };
                } catch {
                    // The tournament scorer rejects partial and otherwise invalid sets.
                }
                assert.deepEqual(getTeamLeagueGameResult(sets), expected, JSON.stringify(sets));
            }
        }
    }
});

test('partial sets, extra sets and malformed tiebreaks cannot win a rubber', () => {
    for (const scores of [
        [], [[6, 2]], [[6, 3], [2, 6]], [[6, 2], [4, 6], [10, 9]],
        [[6, 2], [4, 6], [11, 8]], [[6, 2], [4, 6], [8, 6]],
        [[6, 1], [6, 3], [10, 2]], [[10, 8], [6, 2]], [[6, 5], [6, 1]],
        [[6, 2], [6, 6]], [[6, -1], [6, 2]], [[6, '2'], [6, 3]],
        [[6, 2, 0], [6, 3]], [[6, 2], null], [[6, 2], [6, 3.5]],
        [[6, 2], [3, 6], [32768, 32766]],
    ]) assert.equal(getTeamLeagueGameResult(scores), null, JSON.stringify(scores));
});

test('a league fixture is available only after exactly the configured number of rubbers finish', () => {
    const draw = fixture('draw', 'a', 'b', contestedHome, straightAway);
    assert.deepEqual(getTeamLeagueFixtureResult(draw, rules), {
        winner: 'draw', homeGames: 1, awayGames: 1, homeSets: 2, awaySets: 3,
        games: [{ winner: 'home', homeSets: 2, awaySets: 1 }, { winner: 'away', homeSets: 0, awaySets: 2 }],
    });
    assert.equal(getTeamLeagueFixtureResult(fixture('away', 'a', 'b', straightAway, contestedAway), rules).winner, 'away');
    assert.equal(getTeamLeagueFixtureResult(fixture('pending', 'a', 'b', straightHome), rules), null);
    assert.equal(getTeamLeagueFixtureResult(fixture('partial', 'a', 'b', straightHome, [[6, 3], [2, 6]]), rules), null);
    assert.equal(getTeamLeagueFixtureResult(fixture('extra', 'a', 'b', straightHome, contestedHome, straightAway), rules), null);
    assert.equal(getTeamLeagueFixtureResult(draw, { ...rules, gamesPerFixture: '2' }), null);
    assert.equal(getTeamLeagueFixtureResult(draw, { ...rules, gamesPerFixture: 33 }), null);
});

test('table applies configured points once per completed fixture and follows exact team IDs', () => {
    const win = fixture('first', 'a', 'b', straightHome, contestedHome);
    const draw = fixture('second', 'b', 'c', straightHome, straightAway);
    const teamsWithSameName = teams(['a', 'b', 'c']).map(team => ({ ...team, name: 'Same Club' }));
    const season = {
        eventId: 41, revision: 2, state: 'published', teams: teamsWithSameName,
        rules: { ...rules, winPoints: 5, drawPoints: 3, lossPoints: 2 },
        fixtures: [fixture('first', 'a', 'b', []), win, { ...win }, draw,
            fixture('unknown-team', 'a', 'z', straightHome, straightHome),
            fixture('same-team', 'c', 'c', straightHome, straightHome)],
    };
    const before = JSON.stringify(season);
    const rows = buildTeamLeagueStandings(season);
    assert.deepEqual(rows.map(row => [row.teamId, row.played, row.wins, row.draws, row.losses, row.points]), [
        ['a', 1, 1, 0, 0, 5], ['b', 2, 0, 1, 1, 5], ['c', 1, 0, 1, 0, 3],
    ]);
    assert.deepEqual(rows.map(row => [row.gamesWon, row.gamesLost, row.gameDifference, row.setsWon, row.setsLost, row.setDifference]), [
        [2, 0, 2, 4, 1, 3], [1, 3, -2, 3, 6, -3], [1, 1, 0, 2, 2, 0],
    ]);
    assert.equal(JSON.stringify(season), before);
});

test('standings sort by points, games and sets, and preserve order in a competition tie', () => {
    const season = {
        teams: teams(['e', 'a', 'g', 'c', 'b', 'd', 'f']),
        rules,
        fixtures: [
            fixture('a-f', 'a', 'f', straightHome, straightHome),
            fixture('e-b', 'e', 'b', straightHome, straightHome),
            fixture('c-d', 'c', 'd', contestedHome, contestedHome),
            fixture('g-d', 'g', 'd', straightHome, contestedAway),
            fixture('g-b', 'g', 'b', straightHome, contestedAway),
        ],
    };
    assert.deepEqual(buildTeamLeagueStandings(season).slice(0, 4).map(row => [row.teamId, row.position, row.tied, row.points, row.gameDifference, row.setDifference]), [
        ['e', 1, true, 2, 2, 4], ['a', 1, true, 2, 2, 4], ['c', 3, false, 2, 2, 2], ['g', 4, false, 2, 0, 2],
    ]);
});
