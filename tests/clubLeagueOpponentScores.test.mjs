import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
    entryPoints: ['mobile/src/lib/club-league-score-submissions.ts'],
    bundle: true, write: false, platform: 'node', format: 'esm',
});
const { readClubScoreConfirmations, confirmClubScoreSubmission, ClubScoreSubmissionConflict, isConfirmedClubScorePublished } =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const eventId = '615', round = 2, actor = 'player-one';
const report = { id: id(81), fixtureId: id(23), revision: 4, sets: [[6, 2], [4, 6], [10, 8]] };
const secondReport = { ...report, id: id(82), sets: [[6, 4], [6, 4]] };
const publication = { eventId, round, seasonRevision: 12, submission: { ...report, revision: 5, status: 'approved' } };

function fixture(reply) {
    const calls = [];
    let account = actor;
    const setActor = value => { account = value; };
    const client = {
        auth: { getSession: async () => ({ data: { session: { user: { id: account } } } }) },
        rpc: async (name, args) => { calls.push({ name, args }); return reply(setActor); },
    };
    return { client, calls, setActor };
}

test('opponent score reads preserve competing proposals and discard unrelated receipt fields', async () => {
    const api = fixture(() => ({ data: { eventId, round, submissions: [
        { ...report, reporterId: 'another-player', email: 'player@example.invalid' }, secondReport,
    ] } }));
    assert.deepEqual(await readClubScoreConfirmations(api.client, eventId, actor), { eventId, round, submissions: [report, secondReport] });
    assert.deepEqual(api.calls, [{ name: 'get_my_native_club_score_confirmations', args: { p_event: eventId } }]);
    for (const invalid of [
        { eventId: '616', round, submissions: [report] },
        { eventId, round: null, submissions: [report] },
        { eventId, round, submissions: [report, report] },
        { eventId, round, submissions: [{ ...report, sets: [[6, 5], [6, 3]] }] },
    ]) {
        const mock = fixture(() => ({ data: invalid }));
        await assert.rejects(readClubScoreConfirmations(mock.client, eventId, actor));
    }
});

test('missing opponent endpoints preserve older backends while failed or switched sessions reject reads', async () => {
    for (const code of ['PGRST202', '42883']) {
        const mock = fixture(() => ({ error: { code } }));
        assert.equal(await readClubScoreConfirmations(mock.client, eventId, actor), null);
    }
    const denied = fixture(() => ({ error: { code: '42501' } }));
    await assert.rejects(readClubScoreConfirmations(denied.client, eventId, actor), /could not be loaded/);
    const switched = fixture(setActor => { setActor('different-player'); return { data: { eventId, round, submissions: [report] } }; });
    await assert.rejects(readClubScoreConfirmations(switched.client, eventId, actor), /account changed/);
});

test('opponent confirmation sends exact identifiers and verifies the official publication receipt', async () => {
    const api = fixture(() => ({ data: publication }));
    assert.deepEqual(await confirmClubScoreSubmission(api.client, eventId, actor, round, report), publication);
    assert.deepEqual(api.calls, [{
        name: 'confirm_my_native_club_score_submission',
        args: { p_event: eventId, p_fixture: report.fixtureId, p_submission: report.id, p_expected_revision: 4 },
    }]);
    for (const invalid of [
        { ...publication, eventId: '616' },
        { ...publication, round: 3 },
        { ...publication, seasonRevision: 0 },
        { ...publication, submission: { ...publication.submission, id: id(82) } },
        { ...publication, submission: { ...publication.submission, revision: 6 } },
        { ...publication, submission: { ...publication.submission, status: 'pending' } },
        { ...publication, submission: { ...publication.submission, sets: secondReport.sets } },
    ]) {
        const mock = fixture(() => ({ data: invalid }));
        await assert.rejects(confirmClubScoreSubmission(mock.client, eventId, actor, round, report), /check whether/);
    }
});

test('stale reports and account changes cannot return a successful opponent confirmation', async () => {
    const stale = fixture(() => ({ error: { code: '40001' } }));
    await assert.rejects(confirmClubScoreSubmission(stale.client, eventId, actor, round, report), ClubScoreSubmissionConflict);
    const changed = fixture(setActor => { setActor('different-player'); return { data: publication }; });
    await assert.rejects(confirmClubScoreSubmission(changed.client, eventId, actor, round, report), /account changed/);
    changed.calls.length = 0;
    await assert.rejects(confirmClubScoreSubmission(changed.client, eventId, actor, round, report), /account changed/);
    assert.deepEqual(changed.calls, []);
});

test('public state must contain the exact confirmed fixture and may include a later correction', () => {
    const official = (sets, revision = 12) => ({
        eventId, revision, rounds: [{ number: round, pools: [{ fixtures: [{ id: report.fixtureId, status: 'played',
            sets: sets.map(([home, away]) => ({ home, away })) }] }] }],
    });
    assert.equal(isConfirmedClubScorePublished(official(report.sets), publication), true);
    assert.equal(isConfirmedClubScorePublished(official(report.sets, 11), publication), false);
    assert.equal(isConfirmedClubScorePublished(official(secondReport.sets), publication), false);
    assert.equal(isConfirmedClubScorePublished(official(secondReport.sets, 13), publication), true);
    assert.equal(isConfirmedClubScorePublished({ ...official(report.sets), eventId: '616' }, publication), false);
    const wrongFixture = official(report.sets);
    wrongFixture.rounds[0].pools[0].fixtures[0].id = secondReport.id;
    assert.equal(isConfirmedClubScorePublished(wrongFixture, publication), false);
});
