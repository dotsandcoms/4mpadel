import assert from 'node:assert/strict';
import test from 'node:test';
import { readCaptainLineups, reviewCaptainPairs, saveCaptainLineup } from '../src/utils/teamLeagueCaptainLineups.js';
import { CaptainLineupConflict, readVerifiedCaptainLineups } from '../mobile/src/lib/team-league-captain-lineups.ts';

const homeId = '10000000-0000-4000-8000-000000000001';
const awayId = '10000000-0000-4000-8000-000000000002';
const fixtureId = '20000000-0000-4000-8000-000000000001';
const roster = [{ id: '11', name: 'Home Captain' }, { id: '12', name: 'Home Partner' }, { id: '13', name: 'Home Reserve' }];
const pairs = [['11', '12'], ['13', '11']];
const publishedFixture = { id: fixtureId, round: 2, homeTeamId: homeId, awayTeamId: awayId,
    startsAt: '2034-05-01T15:30:00.000Z', court: 'Court 1', games: [] };
const season = {
    eventId: 65, state: 'published', rules: { gamesPerFixture: 2 },
    teams: [{ id: homeId, name: 'Aces', players: roster }, { id: awayId, name: 'Wolves', players: [{ id: '31', name: 'Away Player' }] }],
    fixtures: [publishedFixture],
};
const fixture = { id: fixtureId, round: 2, startsAt: publishedFixture.startsAt, court: 'Court 1', opponentName: 'Wolves',
    revision: 0, pairs: null, editable: true };
const receipt = { eventId: '65', teamId: homeId, teamName: 'Aces', gamesPerFixture: 2, players: roster, fixtures: [fixture] };
const captain = { eventId: '65', teamId: homeId, teamName: 'Aces', gamesPerFixture: 2, roster, fixtures: [fixture] };

function fake(returned = receipt) {
    const calls = [];
    let actor = 'actor-from-auth';
    return { calls, setActor: value => { actor = value; }, client: {
        auth: { getUser: async () => ({ data: { user: { id: actor } } }) },
        rpc: async (name, args) => {
            calls.push([name, args]);
            return typeof returned === 'function' ? returned(args) : { data: returned };
        },
    } };
}

test('a captain only receives locally verified team and fixture identities', async () => {
    const service = fake({
        ...receipt, players: roster.map(player => ({ ...player, email: 'private-fixture@example.invalid' })),
        fixtures: [{ ...fixture, opponentPairs: [['44', '45']] }],
    });
    const result = await readCaptainLineups(service.client, season, 'actor-from-auth');
    assert.deepEqual(result, captain);
    assert.deepEqual(service.calls, [['get_my_native_team_league_lineups', { p_event: '65' }]]);
    for (const changed of [null, { ...receipt, eventId: '66' }, { ...receipt, teamId: awayId },
        { ...receipt, players: [roster[0], roster[0], roster[2]] },
        { ...receipt, fixtures: [{ ...fixture, opponentName: 'Wrong Club' }] },
        { ...receipt, fixtures: [{ ...fixture, startsAt: '2034-05-02T15:30:00Z' }] },
        { ...receipt, fixtures: [{ ...fixture, revision: 1, pairs: [['11', '12'], ['11', '31']] }] }]) {
        assert.equal(await readCaptainLineups(fake(changed).client, season, 'actor-from-auth'), null);
    }
    const noDraft = fake();
    assert.equal(await readCaptainLineups(noDraft.client, { ...season, state: 'draft' }, 'actor-from-auth'), null);
    assert.equal(await readCaptainLineups(noDraft.client, season, null), null);
    assert.deepEqual(noDraft.calls, []);
});

test('a review requires two distinct teammates for every game in the configured order', () => {
    assert.deepEqual(reviewCaptainPairs(pairs, roster, 2), pairs);
    assert.throws(() => reviewCaptainPairs([[11, 11], [11, 12]], roster, 2), /Game 1/);
    assert.throws(() => reviewCaptainPairs([[11, 12], [11, 31]], roster, 2), /Game 2/);
    assert.throws(() => reviewCaptainPairs([pairs[0]], roster, 2), /every game/);
    assert.throws(() => reviewCaptainPairs(Array(2), roster, 2), /Game 1/);
});

test('a write submits an exact fixture revision and accepts only the same reviewed pairs', async () => {
    const saved = { eventId: 65, teamId: homeId, fixtureId, revision: 1, pairs };
    const service = fake(saved);
    assert.deepEqual(await saveCaptainLineup(service.client, captain, fixture, pairs, 'actor-from-auth'), { ...fixture, pairs, revision: 1 });
    assert.deepEqual(service.calls, [['save_my_native_team_league_lineup', {
        p_event: '65', p_fixture: fixtureId, p_expected_revision: 0, p_pairs: pairs,
    }]]);
    assert.equal((await saveCaptainLineup(service.client, captain, { ...fixture, revision: 1, pairs }, pairs, 'actor-from-auth')).revision, 1);
    await assert.rejects(saveCaptainLineup(fake({ ...saved, revision: 2 }).client, captain, fixture, pairs, 'actor-from-auth'), /could not be verified/);
    await assert.rejects(saveCaptainLineup(fake({ ...saved, teamId: awayId }).client, captain, fixture, pairs, 'actor-from-auth'), /could not be verified/);
    await assert.rejects(saveCaptainLineup(fake(() => ({ error: { code: '40001' } })).client, captain, fixture, pairs, 'actor-from-auth'),
        error => error instanceof CaptainLineupConflict && error.code === '40001');
    await assert.rejects(saveCaptainLineup(service.client, captain, { ...fixture, editable: false }, pairs, 'actor-from-auth'), /closed/);
    await assert.rejects(saveCaptainLineup(service.client, captain, { ...fixture, id: '20000000-0000-4000-8000-000000000002' }, pairs,
        'actor-from-auth'), /current league fixtures/);
    assert.equal(service.calls.length, 2);
});

test('the app distinguishes missing or ineligible line-ups from failures and cancels a stale fixture read', async () => {
    assert.equal(await readVerifiedCaptainLineups(fake(null).client, season, 'actor-from-auth'), null);
    assert.equal(await readVerifiedCaptainLineups(fake(() => ({ error: { code: 'PGRST202' } })).client, season, 'actor-from-auth'), null);
    const offline = fake(() => ({ error: { code: 'network' } }));
    assert.equal(await readCaptainLineups(offline.client, season, 'actor-from-auth'), null);
    await assert.rejects(readVerifiedCaptainLineups(offline.client, season, 'actor-from-auth'), /Try again/);
    await assert.rejects(readVerifiedCaptainLineups(fake({ ...receipt, eventId: 66 }).client, season, 'actor-from-auth'), /verify/);
    const completed = fake();
    assert.equal(await readVerifiedCaptainLineups(completed.client, { ...season, state: 'completed' }, 'actor-from-auth'), null);
    assert.deepEqual(completed.calls, []);
    const publicResult = { ...season, fixtures: [{ ...publishedFixture, games: [{ sets: [[6, 1], [6, 2]] }] }] };
    const closed = await readVerifiedCaptainLineups(fake().client, publicResult, 'actor-from-auth');
    assert.equal(closed.fixtures[0].editable, false);
    const denied = fake();
    await assert.rejects(saveCaptainLineup(denied.client, closed, fixture, pairs, 'actor-from-auth'), /closed/);
    assert.deepEqual(denied.calls, []);

    const inFlight = fake();
    const controller = new AbortController();
    inFlight.client.rpc = () => ({ abortSignal(signal) {
        assert.equal(signal, controller.signal);
        controller.abort();
        return Promise.resolve({ data: receipt });
    } });
    await assert.rejects(readVerifiedCaptainLineups(inFlight.client, season, 'actor-from-auth', controller.signal), /Reopen/);
});

test('a late auth change prevents rendering or accepting a private receipt', async () => {
    const read = fake(() => { read.setActor('different-actor'); return { data: receipt }; });
    assert.equal(await readCaptainLineups(read.client, season, 'actor-from-auth'), null);
    const write = fake();
    write.setActor('different-actor');
    await assert.rejects(saveCaptainLineup(write.client, captain, fixture, pairs, 'actor-from-auth'), /account changed/);
    assert.deepEqual(write.calls, []);

    const afterSend = fake(() => {
        afterSend.setActor('different-actor');
        return { data: { eventId: 65, teamId: homeId, fixtureId, revision: 1, pairs } };
    });
    await assert.rejects(saveCaptainLineup(afterSend.client, captain, fixture, pairs, 'actor-from-auth'), /account changed/);
    assert.equal(afterSend.calls.length, 1);
});
