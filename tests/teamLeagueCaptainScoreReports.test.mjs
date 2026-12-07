import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { pooledSeason as season } from './fixtures/nativeTeamLeaguePools.mjs';

const { outputFiles } = await build({
    entryPoints: ['mobile/src/lib/native-team-league-score-reports.ts'],
    bundle: true, write: false, platform: 'node', format: 'esm',
});
const { readOwnTeamLeagueScoreSubmission, reviewTeamLeagueScoreGames, saveOwnTeamLeagueScoreSubmission, TeamLeagueScoreSubmissionConflict } =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

const fixture = season.fixtures[2];
const actor = 'captain';
const review = { eventId: season.eventId, fixtureId: fixture.id, teamId: fixture.homeTeamId, seasonRevision: season.revision, open: true, submission: null };
const game = { homePlayerIds: ['7', '8'], awayPlayerIds: ['9', '10'], sets: [[6, 4], [4, 6], [13, 11]] };
const submission = { id: '40000000-0000-4000-8000-000000000001', fixtureId: fixture.id, teamId: fixture.homeTeamId,
    status: 'pending', revision: 1, games: [game] };
const receipt = { ...review, submission };

function mockApi(reply) {
    let account = actor;
    const calls = [];
    const switchAccount = () => { account = 'other-account'; };
    const client = {
        auth: { getUser: async () => ({ data: { user: { id: account } } }) },
        rpc: async (name, payload) => { calls.push({ name, payload }); return reply(switchAccount); },
    };
    return { client, calls, switchAccount };
}

test('the score review normalizes complete sets and requires exact doubles rosters and game count', () => {
    assert.deepEqual(reviewTeamLeagueScoreGames([{ ...game, sets: game.sets.map(set => set.map(String)) }], season, fixture), [game]);
    const straight = { ...game, sets: [[6, 4], [7, 6]] };
    assert.deepEqual(reviewTeamLeagueScoreGames([{ ...straight, sets: [['6', '4'], ['7', '6'], ['', '']] }], season, fixture), [straight]);
    for (const invalid of [[], [game, game], [{ ...game, homePlayerIds: ['7', '7'] }], [{ ...game, awayPlayerIds: ['7', '10'] }],
        [{ ...game, sets: [[6, 4], [4, 6], [10, 9]] }], [{ ...game, sets: [[6, 4], [7, 6], [10, 8]] }],
        [{ ...game, sets: [['6.0', 4], [7, 6]] }]]) {
        assert.throws(() => reviewTeamLeagueScoreGames(invalid, season, fixture));
    }
});

test('private reads reject stale or unrelated reports and preserve older backends', async () => {
    const api = mockApi(() => ({ data: { ...receipt, otherTeamSubmission: { id: 'private' } } }));
    assert.deepEqual(await readOwnTeamLeagueScoreSubmission(api.client, season, fixture, actor), receipt);
    for (const code of ['PGRST202', '42883']) {
        const missing = mockApi(() => ({ error: { code } }));
        assert.equal(await readOwnTeamLeagueScoreSubmission(missing.client, season, fixture, actor), null);
    }
    for (const invalid of [{ ...receipt, eventId: '66' }, { ...receipt, fixtureId: season.fixtures[3].id },
        { ...receipt, teamId: season.teams[0].id }, { ...receipt, submission: { ...submission, teamId: fixture.awayTeamId } },
        { ...receipt, submission: { ...submission, games: [{ ...game, sets: [['6', '4'], [4, 6], [13, 11]] }] } }]) {
        const wrong = mockApi(() => ({ data: invalid }));
        await assert.rejects(readOwnTeamLeagueScoreSubmission(wrong.client, season, fixture, actor), /verify the score report/);
    }
    const stale = mockApi(() => ({ data: { ...receipt, seasonRevision: season.revision + 1 } }));
    await assert.rejects(readOwnTeamLeagueScoreSubmission(stale.client, season, fixture, actor), TeamLeagueScoreSubmissionConflict);
    const changed = mockApi(switchAccount => { switchAccount(); return { data: receipt }; });
    await assert.rejects(readOwnTeamLeagueScoreSubmission(changed.client, season, fixture, actor), /account changed/);
});

test('saving binds the reviewed games to the current actor and verifies the private receipt', async () => {
    const api = mockApi(() => ({ data: receipt }));
    assert.deepEqual(await saveOwnTeamLeagueScoreSubmission(api.client, season, fixture, review, [game], actor), receipt);
    assert.deepEqual(api.calls, [{ name: 'save_my_native_team_league_score_submission', payload: {
        p_event: season.eventId, p_fixture: fixture.id, p_expected_season_revision: season.revision, p_expected_revision: 0, p_games: [game],
    } }]);
    for (const invalid of [{ ...submission, revision: 2 }, { ...submission, status: 'approved' },
        { ...submission, games: [{ ...game, sets: [[6, 3], [4, 6], [13, 11]] }] }]) {
        const wrong = mockApi(() => ({ data: { ...receipt, submission: invalid } }));
        await assert.rejects(saveOwnTeamLeagueScoreSubmission(wrong.client, season, fixture, review, [game], actor), /verify the saved report/);
    }
    const changed = mockApi(switchAccount => { switchAccount(); return { data: receipt }; });
    await assert.rejects(saveOwnTeamLeagueScoreSubmission(changed.client, season, fixture, review, [game], actor), /account changed/);
    changed.calls.length = 0;
    await assert.rejects(saveOwnTeamLeagueScoreSubmission(changed.client, season, fixture, review, [game], actor), /account changed/);
    assert.deepEqual(changed.calls, []);
    const closed = mockApi(() => ({ data: receipt }));
    await assert.rejects(saveOwnTeamLeagueScoreSubmission(closed.client, season, fixture, { ...review, open: false }, [game], actor), /closed/);
    assert.deepEqual(closed.calls, []);
});
