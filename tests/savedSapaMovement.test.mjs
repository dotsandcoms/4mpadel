import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readSavedSapaMovement } from '../src/utils/savedSapaMovement.js';

const date = '2026-11-29';
const providerId = 'R000000123';
const main = {
    org: 'SAPA ranking', age_group: 'Men-Main', match_type: 'Men-Doubles',
    ranking_id: 15809, ranking_type: 3, age_group_id: 82, ranking_participant_id: 7315,
    ranking_date: date, rank: '11', points: '450',
};
const player = { name: 'Same Name', rankedin_id: providerId, gender: 'male', rank_label: '11', points: 450, rankings: [main] };
const result = { Name: 'Saved Name', RankedinId: providerId, Participant: { Id: 7315 },
    ParticipantPoints: { RankingDate: date, Points: 450.4 }, Standing: 11, StandingDiff: -2 };

function cache(rows, error = null) {
    const reads = [];
    return { reads, client: { from(relation) {
        return {
            select(fields) { assert.equal(fields, 'payload'); return this; },
            eq(column, key) { reads.push([relation, column, key]); return this; },
            async maybeSingle() { return { data: rows && { payload: { Payload: rows } }, error }; },
        };
    } } };
}

const cacheKey = (type, age) => `https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType=${type}&ageGroup=${age}&weekFromNow=0&language=en&skip=0&take=1000&_4m_cache_version=2`;

test('Home movement reads the trusted SAPA Main edition and matches exact provider and ranking participant IDs', async () => {
    const sameName = { ...result, Name: player.name, RankedinId: 'R000000124', StandingDiff: 99 };
    const fixture = cache([sameName, result]);
    assert.equal(await readSavedSapaMovement(fixture.client, player), -2);
    assert.deepEqual(fixture.reads, [['rankedin_cache', 'url', cacheKey(3, 82)]]);
    assert.equal(await readSavedSapaMovement(cache([sameName]).client, player), null);
    assert.equal(await readSavedSapaMovement(cache([result, { ...result, RankedinId: providerId.toLowerCase() }]).client, player), null);
});

test('an out-of-date rank, missing provenance or incompatible active ranking earns no badge', async () => {
    for (const data of [
        { ...player, rank_label: '9' },
        { ...player, points: 451 },
        { ...player, rankedin_id: '' },
        { ...player, rankings: [{ ...main, ranking_date: null }] },
        { ...player, rankings: [{ ...main, ranking_participant_id: null }] },
        { ...player, rankings: [{ ...main, ranking_id: null }] },
        { ...player, preferred_ranking: 'Club|Men-Main|Men-Doubles',
            rankings: [main, { ...main, org: 'Club', ranking_id: 900 }] },
    ]) {
        const fixture = cache([result]);
        assert.equal(await readSavedSapaMovement(fixture.client, data), null);
        assert.deepEqual(fixture.reads, []);
    }
});

test('movement retains true zero and ignores a different ranking date, participant, rank or points', async () => {
    for (const row of [
        { ...result, ParticipantPoints: { ...result.ParticipantPoints, RankingDate: '2026-11-22' } },
        { ...result, ParticipantPoints: { ...result.ParticipantPoints, RankingParticipantId: 8647 } },
        { ...result, ParticipantPoints: { ...result.ParticipantPoints, RankingId: 16317 } },
        { ...result, ParticipantPoints: { ...result.ParticipantPoints, AgeGroup: 83 } },
        { ...result, Participant: { Id: 7316 } },
        { ...result, Standing: 12 },
        { ...result, ParticipantPoints: { ...result.ParticipantPoints, Points: 451 } },
        { ...result, StandingDiff: '' },
        { ...result, StandingDiff: true },
    ]) {
        assert.equal(await readSavedSapaMovement(cache([row]).client, player), null);
    }
    assert.equal(await readSavedSapaMovement(cache([{ ...result, StandingDiff: 0 }]).client, player), 0);
    assert.equal(await readSavedSapaMovement(cache(null).client, player), null);
    assert.equal(await readSavedSapaMovement(cache(null, Error('cache unavailable')).client, player), null);
});

test('the women’s badge queries only the women’s national category', async () => {
    const women = { ...player, gender: 'female', rankings: [{
        ...main, age_group: 'Women-Main', match_type: 'Women-Doubles', ranking_type: 4, age_group_id: 83,
    }] };
    const fixture = cache([result]);
    assert.equal(await readSavedSapaMovement(fixture.client, women), -2);
    assert.deepEqual(fixture.reads, [['rankedin_cache', 'url', cacheKey(4, 83)]]);
});

test('Hero renders the saved movement and clears old browser-only badges', () => {
    const source = readFileSync(new URL('../src/components/Hero.jsx', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /getOrganisationRankings|resolveRankingChange/);
    assert.match(source, /setPlayer\(\{ \.\.\.JSON\.parse\(cached\), rankingChange: null \}\)/);
    assert.match(source, /await readSavedSapaMovement\(supabase,/);
});
