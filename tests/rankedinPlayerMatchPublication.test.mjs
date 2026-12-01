import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchArchivePage, syncArchive } from '../scripts/lib/rankedin-history-worker.mjs';
import { job } from '../scripts/lib/rankedin-history-source.mjs';

const owner = 'R000000123';
const opponent = 'R000000456';
const task = job('player_matches', owner + ':41', { player_id: owner, internal_id: '41' });
const originalProfile = { Id: 41, Header: { RankedinId: owner },
    Statistics: { CareerWinLossDoubles: '1-1', CareerWinLossSingles: '0-0' } };
const secret = 'private-metadata';
const recent = {
    ChallengeId: 202, MatchId: 12, Email: secret,
    Info: { EventName: 'Recent Open', Date: '08/06/2025 09:00', Court: 'Centre court', Notes: secret,
        Challenger: { Name: 'Opponent', RankedinId: opponent, IsWinner: true, Contact: secret },
        Challenged: { Name: 'Owner', RankedinId: owner, IsWinner: false, CountryShort: 'za' } },
    Score: { Score: [{ Score1: 6, Score2: 0, Label: secret }] },
};
const earlier = {
    MatchId: 11,
    Info: { EventName: 'Earlier Open', Date: '2025-05-06T14:30:00+02:00',
        Challenger: { Name: 'Owner', PlayerId: 41, IsWinner: true },
        Challenger1: { Name: 'Partner', PlayerUrl: '/en/player/R111222333/profile?private=' + secret },
        Challenged: { Name: 'Opponent', RankedinId: opponent } },
    Score: { IsSummary: true, Score: [{ Score1: 2, Score2: 1 }] },
};

function fixture(pages, profile = originalProfile) {
    const calls = [];
    const source = {
        async playerMatches(query) {
            calls.push(query);
            assert.equal(query.playerid, '41');
            assert.equal(query.takehistory, true);
            return structuredClone(pages[query.skip]);
        },
        async get(route, query) {
            calls.push(route);
            assert.equal(route, 'player/playerprofileinfoasync');
            assert.equal(query.rankedinId, owner);
            return structuredClone(profile);
        },
    };
    return { source, calls };
}
const byKey = page => page.records.find(row => row.key.startsWith('published-player-matches:'));
const complete = rows => ({ Payload: rows, TotalCount: rows.length, HasMore: false });

test('publishes one ordered, exact-identity edition only after full provider pagination', async () => {
    const { source, calls } = fixture([
        { Payload: [earlier], TotalCount: 2, HasMore: true }, { Payload: [recent], TotalCount: 2, HasMore: false },
    ]);
    const first = await fetchArchivePage(task, source);
    assert.equal(first.state, 'page');
    assert.equal(byKey(first), undefined);
    assert.equal(first.cursor.publication.matches.length, 1);
    assert.equal(calls.length, 1);
    const second = await fetchArchivePage({ ...task, cursor: JSON.parse(JSON.stringify(first.cursor)) }, source);
    assert.equal(second.state, 'done');
    const snapshot = byKey(second);
    assert.equal(snapshot.key, 'published-player-matches:R000000123:41');
    assert.equal(snapshot.kind, 'player');
    const { publication } = snapshot.data;
    assert.equal(publication.version, 1);
    assert.match(publication.snapshotId, /^[a-f0-9-]{36}$/);
    assert.equal(publication.coverage, 'complete-provider-feed');
    assert.equal(publication.total, 2);
    assert.deepEqual(publication.career, { played: 2, wins: 1, losses: 1 });
    assert.deepEqual(publication.matches.map(row => [row.Info.EventName, row.Info.IsWinner]), [
        ['Recent Open', false], ['Earlier Open', true],
    ]);
    assert.equal(publication.matches[0].Score.Score[0].Score2, 0);
    assert.equal(publication.matches[0].Info.Challenged.CountryShort, 'ZA');
    assert.equal(publication.matches[1].Info.Challenger.RankedinId, owner);
    assert.equal(publication.matches[1].Info.Challenger1.RankedinId, 'R111222333');
    assert.doesNotMatch(JSON.stringify(publication), /private-metadata|Contact|PlayerUrl|PlayerId/);
    const fresh = await fetchArchivePage(task, fixture([complete([recent, earlier])]).source);
    assert.notEqual(byKey(fresh).data.publication.snapshotId, publication.snapshotId);
});

test('requires a verified zero-match career to publish an explicitly empty history', async () => {
    const verified = fixture([complete([])], { ...originalProfile,
        Statistics: { CareerWinLossSingles: '0-0', CareerWinLossDoubles: '0-0' } }).source;
    const [{ data }] = (await fetchArchivePage(task, verified)).records;
    assert.deepEqual(data.publication.matches, []);
    assert.deepEqual(data.publication.career, { played: 0, wins: 0, losses: 0 });
    const unknown = fixture([complete([])], { ...originalProfile, Statistics: undefined }).source;
    assert.equal(byKey(await fetchArchivePage(task, unknown)), undefined);
});

test('the provider identity must still agree when the final snapshot is built', async () => {
    const { source } = fixture([complete([recent, earlier])], { ...originalProfile, Id: 42 });
    assert.equal(byKey(await fetchArchivePage(task, source)), undefined);
});

test('provider career stats are optional and must match the published match outcomes', async () => {
    const { source } = fixture([complete([recent, earlier])], { ...originalProfile,
        Statistics: { CareerWinLossSingles: '0-0', CareerWinLossDoubles: '2-0' } });
    const { data } = byKey(await fetchArchivePage(task, source));
    assert.equal(Object.hasOwn(data.publication, 'career'), false);
});

test('preserves a proven owner-perspective outcome without inventing unpublished scores', async () => {
    const explicit = { ...recent, Score: undefined, Info: { ...recent.Info,
        Challenger: { Name: 'Opponent', RankedinId: opponent },
        Challenged: { Name: 'Owner', RankedinId: owner }, IsWinner: true } };
    const { source } = fixture([complete([explicit, earlier])], { ...originalProfile, Statistics: undefined });
    const { data } = byKey(await fetchArchivePage(task, source));
    assert.equal(data.publication.matches[0].Info.IsWinner, true);
    assert.equal(Object.hasOwn(data.publication.matches[0], 'Score'), false);
});

for (const [label, build] of [
    ['no provider total', () => ({ Payload: [recent, earlier], HasMore: false })],
    ['a contradictory terminal count', () => ({ ...complete([recent, earlier]), TotalCount: 4 })],
    ['placeholder event', () => complete([recent, { ...earlier, Info: { ...earlier.Info, EventName: 'EventName' } }])],
    ['unproven owner membership', () => complete([recent, { ...earlier, Info: { ...earlier.Info, Challenger: { Name: 'Owner' } } }])],
    ['unpublished result', () => complete([recent, { ...earlier, ShowResult: false }])],
    ['an explicitly private match', () => complete([recent, { ...earlier, Info: { ...earlier.Info, IsPublished: false } }])],
    ['future match', () => complete([recent, { ...earlier, Info: { ...earlier.Info, Date: '08/06/2999 09:00' } }])],
    ['impossible date', () => complete([recent, { ...earlier, Info: { ...earlier.Info, Date: '31/02/2024 09:00' } }])],
    ['a provider placeholder date', () => complete([recent, { ...earlier, Info: { ...earlier.Info, Date: '0001-01-01T00:00:00' } }])],
    ['contradictory owner result', () => complete([recent, { ...earlier, Info: { ...earlier.Info, IsWinner: false } }])],
    ['repeated exact match', () => complete([recent, { ...earlier, MatchId: recent.MatchId }])],
]) {
    test('keeps ' + label + ' out of the complete archive', async () => {
        const { source, calls } = fixture([build()]);
        assert.equal(byKey(await fetchArchivePage(task, source)), undefined);
        assert.equal(calls.length, 1);
    });
}

test('a terminal partial refresh cannot replace an earlier whole edition', async () => {
    const whole = byKey(await fetchArchivePage(task, fixture([complete([recent, earlier])]).source));
    let latest = whole;
    let calls = 0;
    await syncArchive({
        seed: async () => ({}),
        claim: async () => calls++ ? null : { ...task, lease_id: 'fixture', attempts: 0 },
        finish: async (_, page) => { latest = byKey(page) ?? latest; return true; },
        status: async () => ({}),
    }, { source: fixture([complete([recent])]).source, deadline: Date.now() + 60000 });
    assert.equal(latest, whole);
});
