import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchArchivePage, pilotTargets, previewArchive, syncArchive } from '../scripts/lib/rankedin-history-worker.mjs';
import { DAY, job, SourceIssue } from '../scripts/lib/rankedin-history-source.mjs';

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

test('a scoped backfill resolves the selected profile, saves a complete history and queues no other kind of work', async () => {
    const { source } = fixture([{ Payload: [recent, earlier], HasMore: false }]);
    const targets = pilotTargets(owner);
    const saved = [];
    const report = await syncArchive({
        async seedPlayerMatches(ids) {
            assert.deepEqual(ids, [owner]);
            return { eligible: 1 };
        },
        async claimPlayerMatches(ids) {
            assert.deepEqual(ids, [owner]);
            const next = saved.length === 0 ? targets[0] : saved.at(-1).jobs[0];
            return next ? { ...next, lease_id: `fixture-${saved.length}` } : null;
        },
        async finish(claimed, page) {
            assert.equal(claimed.lease_id, `fixture-${saved.length}`);
            saved.push(page);
            return true;
        },
        status: async () => ({}),
    }, { source, targets, playerMatchesOnly: true, deadline: Date.now() + 60000 });
    assert.deepEqual(saved[0].jobs, [task]);
    assert.deepEqual(saved[0].records.map(({ kind, key }) => [kind, key]), [['player', owner]]);
    assert.deepEqual(saved[1].jobs, []);
    assert.deepEqual(saved[1].records.map(({ kind, key }) => [kind, key]), [['player', `published-player-matches:${owner}:41`]]);
    assert.equal(byKey(saved[1]).data.publication.total, 2);
    assert.equal(report.scope, 'player_matches');
    assert.deepEqual(report.saved, { player: 2 });
    assert.equal(report.verified_player_histories, 1);
});

test('a scoped backfill saves only the cursor until a rate-limited history is complete', async () => {
    const { source } = fixture([
        { Payload: [earlier], TotalCount: 2, HasMore: true },
        { Payload: [recent], TotalCount: 2, HasMore: false },
    ]);
    const limited = { ...source, async playerMatches() { throw new SourceIssue('rate_limited', { retryAfter: 120 }); } };
    const saved = [];
    const database = {
        seedPlayerMatches: async () => ({ eligible: 1 }),
        claimPlayerMatches: async () => ({ ...task, cursor: saved.at(-1)?.cursor, lease_id: `page-${saved.length}` }),
        async finish(claimed, page) {
            assert.equal(claimed.lease_id, `page-${saved.length}`);
            saved.push(structuredClone(page));
            return true;
        },
        status: async () => ({}),
    };
    const options = { targets: pilotTargets(owner), playerMatchesOnly: true, deadline: Date.now() + 60000, maxPages: 1 };
    const first = await syncArchive(database, { ...options, source });
    assert.equal(saved[0].state, 'page');
    assert.deepEqual(saved[0].records, []);
    assert.equal(saved[0].cursor.skip, 1);
    assert.equal(saved[0].cursor.publication.matches[0].Info.EventName, earlier.Info.EventName);
    assert.deepEqual(first.saved, {});

    const second = await syncArchive(database, { ...options, source: limited });
    assert.equal(saved[1].state, 'retry');
    assert.equal(saved[1].nextSeconds, 120);
    assert.deepEqual(saved[1].cursor, saved[0].cursor);
    assert.deepEqual(second.saved, {});

    const last = await syncArchive(database, { ...options, source });
    assert.equal(saved[2].state, 'done');
    assert.deepEqual(saved[2].records.map(row => row.key), [`published-player-matches:${owner}:41`]);
    assert.equal(byKey(saved[2]).data.publication.total, 2);
    assert.deepEqual(last.saved, { player: 1 });
    assert.equal(last.verified_player_histories, 1);
});

test('a scoped coverage gap sends no raw rows to the writer and keeps dry-run diagnostics', async () => {
    const targets = pilotTargets(owner);
    const options = { targets, playerMatchesOnly: true, deadline: Date.now() + 60000, maxPages: 1 };
    const report = await syncArchive({
        seedPlayerMatches: async () => ({ eligible: 1 }),
        claimPlayerMatches: async () => ({ ...task, lease_id: 'fixture', attempts: 0 }),
        async finish(_task, page) {
            assert.equal(page.state, 'gap');
            assert.equal(page.issue, 'player_match_career_incomplete');
            assert.deepEqual(page.records, []);
            return true;
        },
        status: async () => ({}),
    }, { ...options, source: fixture([complete([recent])]).source });
    assert.deepEqual(report.saved, {});
    assert.equal(report.verified_player_histories, 0);

    const preview = await previewArchive(undefined, targets, { ...options, source: fixture([complete([recent])]).source });
    assert.equal(preview.found.match, 1);
    assert.equal(preview.coverage_passed, false);
});

test('a player match dry run reports placeholder data without claiming a complete match history', async () => {
    const { source, calls } = fixture([complete([{ Info: { EventName: ' \t EventNAME ' } }])]);
    const options = { source, playerMatchesOnly: true };
    const report = await previewArchive(undefined, pilotTargets(owner), options);
    assert.equal(report.pages, 2);
    assert.equal(report.selected_player_histories, 1);
    assert.equal(report.verified_player_histories, 0);
    assert.equal(report.coverage_passed, false);
    assert.deepEqual(report.issues, { player_match_feed_placeholder: 1 });
    assert.equal(calls.length, 2);
    await assert.rejects(previewArchive(undefined, [], options), /choose at least one/i);
    await assert.rejects(syncArchive({}, { ...options, targets: pilotTargets('tournament:825') }), /only exact RankedIn player IDs/i);
});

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

test('recovers a missing total from explicit pagination and exact career outcomes', async () => {
    const { source, calls } = fixture([
        { Payload: [earlier], HasMore: true }, { Payload: [recent], hasMore: false },
    ]);
    const report = await previewArchive(undefined, pilotTargets(owner), { source, playerMatchesOnly: true });
    assert.equal(report.verified_player_histories, 1);
    assert.equal(report.coverage_passed, true);
    assert.deepEqual(report.issues, {});
    assert.deepEqual(calls.map(call => call?.skip ?? call), [
        'player/playerprofileinfoasync', 0, 1, 'player/playerprofileinfoasync',
    ]);

    const page = await fetchArchivePage(task, fixture([{ Payload: [recent, earlier], HasMore: false }]).source);
    assert.equal(page.state, 'done');
    const { publication } = byKey(page).data;
    assert.equal(publication.coverage, 'complete-provider-feed');
    assert.equal(publication.total, 2);
    assert.deepEqual(publication.career, { played: 2, wins: 1, losses: 1 });
    assert.deepEqual(publication.matches.map(match => match.MatchId), ['12', '11']);
    assert.equal(Object.hasOwn(publication, 'explicitPages'), false);
});

test('does not combine a different player or an older unbound cursor with an inferred total', async () => {
    const { source } = fixture([{ Payload: [earlier], HasMore: true }, { Payload: [recent], HasMore: false }]);
    const first = await fetchArchivePage(task, source);
    assert.equal(first.state, 'page');
    assert.equal(byKey(first), undefined);
    for (const explicitPages of [undefined, { providerId: opponent, internalId: '41' }, { providerId: owner, internalId: '99' }]) {
        const cursor = structuredClone(first.cursor);
        cursor.publication.explicitPages = explicitPages;
        const terminal = await fetchArchivePage({ ...task, cursor }, source);
        assert.equal(terminal.state, 'gap');
        assert.equal(terminal.issue, 'player_match_total_missing');
        assert.equal(byKey(terminal), undefined);
    }
});

test('an exact career cannot fill the missing total without positive, fully verified outcomes', async () => {
    const terminal = Payload => ({ Payload, HasMore: false });
    const unknownWinner = { ...earlier, Info: { ...earlier.Info,
        Challenger: { ...earlier.Info.Challenger, IsWinner: undefined } } };
    const cases = [
        [terminal([recent, earlier]), { ...originalProfile, Statistics: undefined }, 'total_missing'],
        [terminal([recent, earlier]), { ...originalProfile,
            Statistics: { CareerWinLossDoubles: '2-0', CareerWinLossSingles: '0-0' } }, 'total_missing'],
        [terminal([recent, unknownWinner]), originalProfile, 'total_missing'],
        [terminal([recent]), originalProfile, 'career_incomplete'],
        [terminal([recent, earlier]), { ...originalProfile, Header: { RankedinId: owner, PlayerId: 99 } }, 'identity_unverified'],
        [terminal([]), { ...originalProfile, Statistics: { CareerWinLossDoubles: '0-0', CareerWinLossSingles: '0-0' } }, 'total_missing'],
    ];
    for (const [payload, profile, issue] of cases) {
        const result = await fetchArchivePage(task, fixture([payload], profile).source);
        assert.equal(result.state, 'gap');
        assert.equal(result.issue, `player_match_${issue}`);
        assert.equal(byKey(result), undefined);
    }
});

test('requires a verified zero-match career to publish an explicitly empty history', async () => {
    const verified = fixture([complete([])], { ...originalProfile,
        Statistics: { CareerWinLossSingles: '0-0', CareerWinLossDoubles: '0-0' } }).source;
    const [{ data }] = (await fetchArchivePage(task, verified)).records;
    assert.deepEqual(data.publication.matches, []);
    assert.deepEqual(data.publication.career, { played: 0, wins: 0, losses: 0 });
    const unknown = fixture([complete([])], { ...originalProfile, Statistics: undefined }).source;
    const result = await fetchArchivePage(task, unknown);
    assert.equal(byKey(result), undefined);
    assert.equal(result.state, 'gap');
    assert.equal(result.issue, 'player_match_career_incomplete');
});

test('the provider identity must still agree when the final snapshot is built', async () => {
    const { source } = fixture([complete([recent, earlier])], { ...originalProfile, Id: 42 });
    const result = await fetchArchivePage(task, source);
    assert.equal(byKey(result), undefined);
    assert.equal(result.state, 'gap');
    assert.equal(result.issue, 'player_match_identity_unverified');
    assert.equal(result.records.length, 2);
});

test('keeps raw matches when the verification profile is unavailable and preserves rate-limit recovery', async () => {
    const { source } = fixture([complete([recent, earlier])]);
    source.get = async () => { throw new SourceIssue('source_unavailable'); };
    const result = await fetchArchivePage(task, source);
    assert.equal(byKey(result), undefined);
    assert.equal(result.state, 'gap');
    assert.equal(result.issue, 'player_match_profile_unavailable');
    assert.equal(result.records.length, 2);

    source.get = async () => { throw new SourceIssue('rate_limited', { retryAfter: 120 }); };
    await assert.rejects(() => fetchArchivePage(task, source), { code: 'rate_limited', retryAfter: 120 });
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

for (const [label, expected, build] of [
    ['neither provider total nor an explicit terminal page', 'total_missing', () => ({ Payload: [recent, earlier] })],
    ['a malformed count', 'total_inconsistent', () => ({ ...complete([recent, earlier]), TotalCount: '2' })],
    ['a contradictory terminal count', 'total_inconsistent', () => ({ ...complete([recent, earlier]), TotalCount: 4 })],
    ['conflicting provider count fields', 'total_inconsistent', () => ({ ...complete([recent, earlier]), totalCount: 4 })],
    ['placeholder event', 'id_unavailable', () => complete([recent, { ...earlier, Info: { ...earlier.Info, EventName: 'EventName' } }])],
    ['unproven owner membership', 'identity_unverified', () => complete([recent, { ...earlier, Info: { ...earlier.Info, Challenger: { Name: 'Owner' } } }])],
    ['unpublished result', 'rows_unverified', () => complete([recent, { ...earlier, ShowResult: false }])],
    ['an explicitly private match', 'rows_unverified', () => complete([recent, { ...earlier, Info: { ...earlier.Info, IsPublished: false } }])],
    ['future match', 'rows_unverified', () => complete([recent, { ...earlier, Info: { ...earlier.Info, Date: '08/06/2999 09:00' } }])],
    ['impossible date', 'rows_unverified', () => complete([recent, { ...earlier, Info: { ...earlier.Info, Date: '31/02/2024 09:00' } }])],
    ['a provider placeholder date', 'rows_unverified', () => complete([recent, { ...earlier, Info: { ...earlier.Info, Date: '0001-01-01T00:00:00' } }])],
    ['contradictory owner result', 'rows_unverified', () => complete([recent, { ...earlier, Info: { ...earlier.Info, IsWinner: false } }])],
    ['repeated exact match', 'rows_unverified', () => complete([recent, { ...earlier, MatchId: recent.MatchId }])],
    ['a malformed score row', 'rows_unverified', () => complete([recent, { ...earlier, Score: { Score: [null] } }])],
]) {
    test('keeps ' + label + ' out of the complete archive', async () => {
        const { source, calls } = fixture([build()]);
        const result = await fetchArchivePage(task, source);
        assert.equal(byKey(result), undefined);
        assert.equal(result.state, 'gap');
        assert.equal(result.issue, 'player_match_' + expected);
        assert.equal(result.records[0].key, 'challenge:202');
        assert.equal(calls.length, 1);
    });
}

test('carries a changed total across subsequent raw pages on the exact job lease', async () => {
    const third = { ...recent, ChallengeId: 203, MatchId: 13 };
    const { source, calls } = fixture([
        { Payload: [recent], TotalCount: 3, HasMore: true },
        { Payload: [earlier], TotalCount: 4, HasMore: true },
        { Payload: [third], TotalCount: 3, HasMore: false },
    ]);
    const pages = [];
    const report = await syncArchive({
        seed: async () => ({}),
        claim: async () => pages.length < 3 ? { ...task, cursor: pages.at(-1)?.cursor, lease_id: `page-${pages.length}` } : null,
        finish: async (claimed, page) => {
            assert.equal(claimed.key, 'player_matches:R000000123:41');
            assert.equal(claimed.lease_id, `page-${pages.length}`);
            pages.push(page);
            return true;
        },
        status: async () => ({}),
    }, { source, deadline: Date.now() + 60000 });
    assert.deepEqual(pages.map(page => [page.state, page.nextSeconds, page.issue]), [
        ['page', 0, undefined], ['page', 0, 'player_match_total_inconsistent'], ['gap', 7 * DAY, 'player_match_total_inconsistent'],
    ]);
    assert.deepEqual(pages.map(page => page.records.map(row => row.key)), [['challenge:202'], ['player-match:11'], ['challenge:203']]);
    assert.equal(pages[1].cursor.skip, 2);
    assert.equal(pages[1].cursor.issue, 'player_match_total_inconsistent');
    assert.deepEqual(pages[2].cursor, {});
    assert.equal(report.issues.player_match_total_inconsistent, 2);
    assert.equal(calls.length, 3);
});

test('an older continuation without publication rows archives its remaining raw page', async () => {
    const { source } = fixture([undefined, { Payload: [earlier], TotalCount: 2, HasMore: false }]);
    const result = await fetchArchivePage({ ...task, cursor: { skip: 1 } }, source);
    assert.equal(result.state, 'gap');
    assert.equal(result.issue, 'player_match_cursor_incomplete');
    assert.deepEqual(result.records.map(row => row.key), ['player-match:11']);
});

test('a terminal partial refresh reports its coverage gap and preserves an earlier whole edition', async () => {
    const whole = byKey(await fetchArchivePage(task, fixture([complete([recent, earlier])]).source));
    let latest = whole;
    let calls = 0;
    const report = await syncArchive({
        seed: async () => ({}),
        claim: async () => calls++ ? null : { ...task, lease_id: 'fixture', attempts: 0 },
        finish: async (claimed, page) => {
            assert.equal(claimed.key, task.key);
            assert.equal(claimed.lease_id, 'fixture');
            assert.equal(page.issue, 'player_match_career_incomplete');
            assert.equal(page.state, 'gap');
            assert.equal(page.nextSeconds, 7 * DAY);
            assert.deepEqual(page.records.map(row => row.key), ['challenge:202']);
            latest = byKey(page) ?? latest;
            return true;
        },
        status: async () => ({}),
    }, { source: fixture([complete([recent])]).source, deadline: Date.now() + 60000 });
    assert.equal(latest, whole);
    assert.equal(report.issues.player_match_career_incomplete, 1);
});
