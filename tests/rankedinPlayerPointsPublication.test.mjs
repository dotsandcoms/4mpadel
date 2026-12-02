import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchArchivePage, syncArchive } from '../scripts/lib/rankedin-history-worker.mjs';
import { readArchivedPlayerRankingResults } from '../mobile/src/lib/player-ranking-results-archive.ts';

const providerId = 'R999900101';
const participantId = '730195';
const scope = { providerId, participantId, organisationId: '15809', ageGroup: 82, rankingType: 3, playerId: 42 };
const task = { kind: 'points', args: { player_id: providerId, participant_id: participantId, age_group: '82', ranking_id: '15809' } };
const sourceDate = '2026-11-30T00:00:00';

function event(index, counted, points, eventType = 4) {
    return {
        EventName: 'Event ' + index,
        EventUrl: '/' + (eventType === 4 ? 'tournament' : 'teamleague') + '/' + (1000 + index),
        EventPoint: {
            EventName: `Event ${index} | Class: Men Main`, Standing: '1', IsInCalculation: counted,
            Points: points.toFixed(3), EventType: eventType, RankingEventTypeId: 1, Date: '24/10/2026',
        },
    };
}

const allResults = Array.from({ length: 101 }, (_, index) => {
    if (index === 0) return event(index, true, 40);
    if (index === 100) return event(index, true, 10.25);
    return event(index, false, 0, index === 4 ? 3 : 4);
});
const bestResults = [allResults[100], allResults[0]];

function data(rows, total, partial = {}) {
    return { WeekFromNow: 0, ParticipantWithPoints: {
        Participant: { Id: Number(participantId), OrganisationRankingId: 15809, MatchTypeId: 3 },
        ParticipantUrl: `/en/player/${providerId}/fixture`,
        ParticipantPoints: {
            RankingParticipantId: Number(participantId), AgeGroup: 82, RankingDate: sourceDate, Standing: 12, Points: 50.25,
        },
        EventPoints: { TotalCount: total, Payload: rows },
        ...partial,
    } };
}

function provider(modify = () => {}) {
    const requests = [];
    return {
        requests,
        async get(route, query) {
            assert.equal(route, 'ranking/getparticipantpointsdetailsasync');
            requests.push([query.showAll, query.skip]);
            const feed = query.showAll ? allResults : bestResults;
            const response = data(feed.slice(query.skip, query.skip + query.take), feed.length);
            modify(response, query);
            return response;
        },
    };
}

const publication = result => result.records.find(row => row.key.startsWith('published-player-points:'));

async function readThroughArchive(source) {
    const first = await fetchArchivePage(task, source);
    assert.equal(first.state, 'page');
    assert.equal(publication(first), undefined);
    return fetchArchivePage({ ...task, cursor: first.cursor }, source);
}

test('stores only a complete exact edition and uses the provider Best 8 order', async () => {
    const source = provider();
    const result = await readThroughArchive(source);
    assert.deepEqual(source.requests, [[true, 0], [true, 100], [false, 0]]);
    assert.equal(result.state, 'done');
    const row = publication(result);
    assert.equal(row.key, `published-player-points:${providerId}:${participantId}:82:2026-11-30`);
    assert.equal(row.kind, 'ranking');
    const archived = row.data.publication;
    assert.equal(archived.bestCount, 2);
    assert.equal(archived.allCount, 101);
    assert.deepEqual(archived.best8.map(item => item.name), ['Event 100', 'Event 0']);
    assert.deepEqual(archived.best8[0], {
        date: '2026-10-24', name: 'Event 100', class: 'Men Main', place: '1',
        event_type: 'tournament', points: 10.25, eventId: '1100',
    });
    assert.equal(archived.allResults[4].event_type, 'team league');

    const decoded = await readArchivedPlayerRankingResults({
        async rpc(name, args) {
            assert.equal(name, 'get_public_player_ranking_results');
            assert.deepEqual(args, { p_provider_id: providerId, p_participant_id: participantId, p_organisation_id: '15809',
                p_age_group: 82, p_ranking_type: 3, p_player_id: '42' });
            return { data: archived, error: null };
        },
    }, { ...scope, providerId: providerId.toLowerCase() });
    assert.deepEqual(decoded, archived);
});

test('leaves existing editions readable when part of the written source is foreign, drifted or missing', async () => {
    for (const change of [
        player => { player.ParticipantUrl = '/en/player/R999900102/foreign'; },
        player => { player.ParticipantPoints.RankingParticipantId++; },
        player => { player.ParticipantPoints.AgeGroup = 83; },
        player => { player.Participant.OrganisationRankingId = 16317; },
        player => { player.ParticipantPoints.RankingDate = '2026-12-07T00:00:00'; },
        player => { player.EventPoints.TotalCount++; },
        player => { player.EventPoints.Payload = []; player.EventPoints.TotalCount = 100; },
    ]) {
        const result = await readThroughArchive(provider((response, query) => {
            if (query.showAll && query.skip === 100) change(response.ParticipantWithPoints);
        }));
        assert.equal(publication(result), undefined);
    }
    const drift = await readThroughArchive(provider((response, query) => {
        if (!query.showAll) response.ParticipantWithPoints.EventPoints.Payload = [allResults[99], allResults[0]];
    }));
    assert.equal(publication(drift), undefined);
    assert.equal(drift.issue, 'player_points_publication_unverified');
});

test('recognises zero counted points and a verified empty history as a real edition', async () => {
    const source = { async get() {
        const response = data([], 0);
        response.ParticipantWithPoints.ParticipantPoints.Points = 0;
        return response;
    } };
    const result = await fetchArchivePage(task, source);
    const archived = publication(result).data.publication;
    const read = await readArchivedPlayerRankingResults({ async rpc() { return { data: archived }; } }, scope);
    assert.deepEqual(read.best8, []);
    assert.deepEqual(read.allResults, []);
    assert.equal(read.points, 0);
});

test('reader distinguishes genuinely absent coverage from malformed verification and denied reads', async () => {
    const result = await readThroughArchive(provider());
    const archived = publication(result).data.publication;
    const client = (data, error = null) => ({ async rpc() { return { data, error }; } });
    assert.equal(await readArchivedPlayerRankingResults(client(null), scope), null);
    assert.equal(await readArchivedPlayerRankingResults(client(null, { code: 'PGRST202' }), scope), null);
    await assert.rejects(readArchivedPlayerRankingResults(client(null, { code: '42501' }), scope), /Could not read/);
    for (const corrupt of [
        { providerId: 'R999900102' }, { rankingType: 4 }, { edition: '2026-11-31' }, { bestCount: 4 },
        { allResults: archived.allResults.slice(0, -1) }, { points: 50.26 },
        { best8: [{ ...archived.best8[0], eventId: '9999' }, archived.best8[1]] },
    ]) {
        await assert.rejects(readArchivedPlayerRankingResults(client({ ...archived, ...corrupt }), scope), /saved ranking results edition/);
    }
    assert.equal(await readArchivedPlayerRankingResults({ async rpc() { assert.fail('invalid local ID reached RPC'); } },
        { ...scope, playerId: 'not-a-player' }), null);
});

test('the national cohort worker requires the queued date, rank and points and reports publications', async () => {
    const args = { provider_id: providerId, participant_id: participantId, age_group: 82, ranking_id: '15809',
        edition: '2026-11-30', rank: 12, points: 50.25 };
    const national = { kind: 'points', args };
    for (const patch of [{ edition: '2026-11-23' }, { rank: 11 }, { points: 51 }]) {
        const mismatch = await fetchArchivePage({ ...national, args: { ...args, ...patch } }, provider());
        assert.equal(publication(mismatch), undefined);
        assert.equal(mismatch.state, 'gap');
        assert.equal(mismatch.nextSeconds, 3600);
        assert.equal(mismatch.issue, 'player_points_publication_unverified');
    }
    const source = provider();
    let cursor = {};
    const calls = [];
    const report = await syncArchive({
        async seed() { calls.push('seed existing archive'); },
        async seedSapaPoints() { calls.push('seed verified cohort'); return { eligible: 1, queued: 1, retired: 0 }; },
        async claim() { return { ...national, cursor }; },
        async finish(_job, result) { cursor = result.cursor; return true; },
        async status() { return {}; },
    }, { source, maxPages: 2 });
    assert.deepEqual(calls, ['seed existing archive', 'seed verified cohort']);
    assert.deepEqual(report.sapa_points, { eligible: 1, queued: 1, retired: 0 });
    assert.equal(report.player_ranking_publications, 1);
});
