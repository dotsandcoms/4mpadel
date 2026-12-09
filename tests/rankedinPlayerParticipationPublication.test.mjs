import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchArchivePage, syncArchive } from '../scripts/lib/rankedin-history-worker.mjs';
import { DAY, job, SourceIssue } from '../scripts/lib/rankedin-history-source.mjs';

const owner = 'R000000123';
const internalId = '41';
const task = job('participation', `${owner}:${internalId}`, { player_id: owner, internal_id: internalId });
const profile = { Id: 41, IsFake: false, Header: { PlayerId: 41, RankedinId: owner } };
const open = {
    Id: 801, Type: 4, Name: ' City Open ', StartDate: '2025-03-01T00:30:00+02:00',
    EndDate: '2025-03-02T10:00:00', State: 4, Link: '/en/tournament/801/city-open?unused=secret',
    PrivateMetadata: 'secret',
};
const league = { Id: 801, Type: 3, Name: 'Team League', StartDate: '2025-08-02', State: 7,
    Link: 'https://www.rankedin.com/en/teamleague/801/team-league?pool=12616' };
const club = { Id: 802, Type: 2, Name: 'Club League', StartDate: '2025-10-04T08:00:00',
    State: 2, Link: '/en/clubleague/802/club-league' };

function fixture(pages, info = profile) {
    const calls = [];
    return {
        calls,
        source: { async get(route, query) {
            calls.push(route);
            if (route === 'player/playerprofileinfoasync') {
                assert.deepEqual(query, { rankedinId: owner, language: 'en' });
                if (info instanceof SourceIssue) throw info;
                return structuredClone(info);
            }
            assert.equal(route, 'player/ParticipatedEventsAsync');
            assert.deepEqual(query, { playerId: internalId, language: 'en', skip: query.skip, take: 100 });
            assert.ok(Object.hasOwn(pages, query.skip));
            return structuredClone(pages[query.skip]);
        } },
    };
}

const complete = (...events) => ({ Payload: events, TotalCount: events.length });
const snapshot = page => page.records.find(row => row.key.startsWith('published-player-participation:'));

test('captures one complete edition across Rankedin pages while archiving every normalized row', async () => {
    const { source, calls } = fixture({ 0: { Payload: [open, league], TotalCount: 3 }, 2: { Payload: [club], TotalCount: 3 } });
    const first = await fetchArchivePage(task, source);
    assert.equal(first.state, 'page');
    assert.equal(first.cursor.skip, 2);
    assert.equal(first.cursor.publication.events.length, 2);
    assert.equal(snapshot(first), undefined);
    assert.deepEqual(first.records.map(row => row.key), [
        'tournament:801', `${owner}:tournament:801`, 'teamleague:801', `${owner}:teamleague:801`,
    ]);
    assert.equal(first.jobs[1].args.pool_id, '12616');
    assert.deepEqual(calls, ['player/ParticipatedEventsAsync']);

    const last = await fetchArchivePage({ ...task, cursor: JSON.parse(JSON.stringify(first.cursor)) }, source);
    assert.equal(last.state, 'done');
    assert.equal(last.nextSeconds, 7 * DAY);
    assert.deepEqual(last.cursor, {});
    assert.deepEqual(calls, ['player/ParticipatedEventsAsync', 'player/ParticipatedEventsAsync', 'player/playerprofileinfoasync']);
    const edition = snapshot(last);
    assert.equal(edition.kind, 'player');
    assert.equal(edition.key, `published-player-participation:${owner}:${internalId}`);
    const { snapshotId, capturedAt, ...data } = edition.data.publication;
    assert.match(snapshotId, /^[a-f0-9-]{36}$/);
    assert.equal(new Date(capturedAt).toISOString(), capturedAt);
    assert.deepEqual(data, { version: 1, coverage: 'complete-provider-feed', providerId: owner, internalId, total: 3, events: [
        { providerId: '801', kind: 'tournament', name: 'City Open', startDate: '2025-03-01', endDate: '2025-03-02', state: 4 },
        { providerId: '801', kind: 'teamleague', name: 'Team League', startDate: '2025-08-02', endDate: null, state: 7, poolId: '12616' },
        { providerId: '802', kind: 'clubleague', name: 'Club League', startDate: '2025-10-04', endDate: null, state: 2 },
    ] });
    assert.doesNotMatch(JSON.stringify(data), /secret|PrivateMetadata|Link/);
});

test('issues an empty edition only for an explicit zero total and verified identity', async () => {
    const verified = fixture([complete()]);
    const result = await fetchArchivePage(task, verified.source);
    assert.deepEqual(snapshot(result).data.publication.events, []);
    assert.equal(snapshot(result).data.publication.total, 0);
    assert.equal(verified.calls.length, 2);

    const missing = fixture([{ Payload: [], HasMore: false }]);
    const partial = await fetchArchivePage(task, missing.source);
    assert.equal(partial.state, 'gap');
    assert.equal(partial.issue, 'player_participation_total_missing');
    assert.equal(snapshot(partial), undefined);
    assert.deepEqual(missing.calls, ['player/ParticipatedEventsAsync']);
});

for (const [description, reason, page] of [
    ['an unsupported event type', 'rows_unverified', complete({ ...open, Type: 6 })],
    ['a conflicting event ID and link', 'rows_unverified', complete({ ...open, Link: '/en/tournament/999/open' })],
    ['a conflicting event kind and link', 'rows_unverified', complete({ ...open, Link: '/en/teamleague/801/open' })],
    ['a non-Rankedin event link', 'rows_unverified', complete({ ...open, Link: 'https://example.test/en/tournament/801' })],
    ['a blank calendar date', 'rows_unverified', complete({ ...open, StartDate: '' })],
    ['an impossible calendar date', 'rows_unverified', complete({ ...open, StartDate: '2025-02-30' })],
    ['an end before the start', 'rows_unverified', complete({ ...open, EndDate: '2025-02-28' })],
    ['a placeholder name', 'rows_unverified', complete({ ...open, Name: 'EventName' })],
    ['an unpublished event', 'rows_unverified', complete({ ...open, IsPublished: false })],
    ['a private event', 'rows_unverified', complete({ ...open, IsPrivate: true })],
    ['a hidden event', 'rows_unverified', complete({ ...open, IsVisible: false })],
    ['a repeated pool parameter', 'rows_unverified', complete({ ...league, Link: league.Link + '&pool=99' })],
    ['a repeated event', 'duplicate_event', complete(open, open)],
    ['a non-numeric total', 'total_inconsistent', { ...complete(open), TotalCount: '1' }],
    ['conflicting count fields', 'total_inconsistent', { ...complete(open), totalCount: 0 }],
    ['a contradictory terminal flag', 'total_inconsistent', { ...complete(open), TotalCount: 2, HasMore: false }],
    ['an unexpectedly small total', 'total_inconsistent', { ...complete(open), TotalCount: 0 }],
]) {
    test(`leaves ${description} outside the complete edition`, async () => {
        const { source, calls } = fixture([page]);
        const result = await fetchArchivePage(task, source);
        assert.equal(result.state, 'gap');
        assert.equal(result.issue, `player_participation_${reason}`);
        assert.equal(snapshot(result), undefined);
        assert.equal(result.records.filter(row => row.kind === 'participation').length, 1);
        assert.deepEqual(calls, ['player/ParticipatedEventsAsync']);
    });
}

test('rejects duplicate events across distinct pages and older uncaptured continuations', async () => {
    const { source } = fixture({ 0: { Payload: [open, club], TotalCount: 3 }, 2: { Payload: [open], TotalCount: 3 } });
    const first = await fetchArchivePage(task, source);
    const duplicate = await fetchArchivePage({ ...task, cursor: first.cursor }, source);
    assert.equal(duplicate.state, 'gap');
    assert.equal(duplicate.issue, 'player_participation_duplicate_event');
    assert.equal(snapshot(duplicate), undefined);
    const legacy = await fetchArchivePage({ ...task, cursor: { skip: 2 } }, source);
    assert.equal(legacy.state, 'gap');
    assert.equal(legacy.issue, 'player_participation_cursor_incomplete');
    assert.equal(snapshot(legacy), undefined);
    assert.equal(legacy.records.find(row => row.kind === 'participation').event_key, 'tournament:801');
});

test('propagates a changed total through all normalized pages and retains the previous complete edition', async () => {
    const original = snapshot(await fetchArchivePage(task, fixture([complete(open, club, league)]).source));
    const { source, calls } = fixture({
        0: { Payload: [open], TotalCount: 3 }, 1: { Payload: [club], TotalCount: 4 }, 2: { Payload: [league], TotalCount: 3 },
    });
    let latest = original;
    const saved = [];
    const report = await syncArchive({
        seed: async () => ({}),
        claim: async () => saved.length < 3 ? { ...task, cursor: saved.at(-1)?.cursor, lease_id: 'fixture' } : null,
        finish: async (claimed, page) => {
            assert.equal(claimed.key, task.key);
            assert.equal(claimed.lease_id, 'fixture');
            saved.push(page);
            latest = snapshot(page) ?? latest;
            return true;
        },
        status: async () => ({}),
    }, { source, deadline: Date.now() + 60000 });
    assert.deepEqual(saved.map(page => page.state), ['page', 'page', 'gap']);
    assert.deepEqual(saved.map(page => page.records.map(row => row.kind)), Array.from({ length: 3 }, () => ['event', 'participation']));
    assert.equal(saved[1].cursor.issue, 'player_participation_total_inconsistent');
    assert.equal(saved[2].issue, 'player_participation_total_inconsistent');
    assert.equal(report.issues.player_participation_total_inconsistent, 2);
    assert.equal(calls.length, 3);
    assert.equal(latest, original);
});

test('rechecks the provider identity on the final page and respects retryable profile failures', async () => {
    for (const info of [{ ...profile, Id: 42 }, { ...profile, Header: { ...profile.Header, PlayerId: 42 } },
        { ...profile, Header: { ...profile.Header, RankedinId: 'R000000456' } }, { ...profile, IsFake: true }]) {
        const result = await fetchArchivePage(task, fixture([complete(open)], info).source);
        assert.equal(result.state, 'gap');
        assert.equal(result.issue, 'player_participation_identity_unverified');
        assert.equal(result.records.filter(row => row.kind === 'participation').length, 1);
        assert.equal(snapshot(result), undefined);
    }
    const rateLimit = new SourceIssue('rate_limited', { retryAfter: 120 });
    await assert.rejects(() => fetchArchivePage(task, fixture([complete(open)], rateLimit).source),
        { code: 'rate_limited', retryAfter: 120 });
    const unavailable = new SourceIssue('source_unavailable', { permanent: true });
    const result = await fetchArchivePage(task, fixture([complete(open)], unavailable).source);
    assert.equal(result.state, 'gap');
    assert.equal(result.issue, 'player_participation_profile_unavailable');
    assert.equal(snapshot(result), undefined);
});
