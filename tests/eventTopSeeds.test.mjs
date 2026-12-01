import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { eventSeedProfile, indexEventSeedProfiles, legacyTopSeeds, nativeSeedDivisions, nativeTopSeeds, readPublishedNativeSeeds } from '../src/utils/eventTopSeeds.js';

const men = { Id: 'men', Name: 'Men’s Open', SeedingRankingSource: 'category:SAPA|Men-Main|Doubles' };
const women = { Id: 'women', Name: 'Advanced', Gender: 'Female', SeedingRankingSource: 'category:SAPA|Women-Main|Doubles' };
const main = (rank, points, female = false) => ({
    ranking_id: 15809, ranking_type: female ? 4 : 3, age_group_id: female ? 83 : 82,
    org: 'SAPA ranking', age_group: female ? 'Women-Main' : 'Men-Main',
    match_type: female ? 'Women-Doubles' : 'Men-Doubles', rank, points,
});
const profiles = indexEventSeedProfiles([
    { name: 'New Name', rankedin_id: 'R000000101', rankings: [main(6, 700)] },
    { name: 'Another', rankedin_id: 'R000000102', rankings: [main(4, 300)] },
    { name: 'Same Name', rankedin_id: 'R000000103', rankings: [main(1, 999)] },
    { name: 'Same Name', rankedin_id: 'R000000104', rankings: [main(7, 400)] },
    { name: 'Women Player', rankedin_id: 'R000000105', rankings: [main(3, 330, true)] },
    { name: 'Different Tour', rankedin_id: 'R000000106', rankings: [{ ...main(1, 900), ranking_id: 16317 }] },
    { name: 'Conflicting One', rankedin_id: 'R000000107', rankings: [main(1, 900)] },
    { name: 'Conflicting Two', rankedin_id: 'R000000107', rankings: [main(10, 100)] },
]);

test('the linked legacy Top Seeds card keeps explicit historical seeds and uses saved SAPA ranks only by exact provider ID', () => {
    const entries = [
        { Ranking: '30', Participant: { Seed: '2', FirstPlayer: { Name: 'Historical name', RankedinId: 'R000000101' } } },
        { Ranking: '13', Participant: { Players: [{ Name: 'Legacy without a linked profile' }] } },
        { _archived: true, Participant: { Players: [{ Name: 'Old display name', RankedinId: 'r000000102', CountryShort: 'ZA' }] } },
        { Participant: { FirstPlayer: { Name: 'Same Name', RankedinId: 'R000000104' } } },
        { Participant: { FirstPlayer: { Name: 'New Name', RankedinId: 'R000000999' } } },
        { Participant: { FirstPlayer: { Name: 'Same Name', Id: 103 } } },
        { Participant: { FirstPlayer: { Name: 'Different Tour', RankedinId: 'R000000106' } } },
        { Participant: { FirstPlayer: { Name: 'Conflicting One', RankedinId: 'R000000107' } } },
    ];
    assert.deepEqual(legacyTopSeeds([men], { men: entries }, profiles).map(({ name, seed, rank }) => ({ name, seed, rank })), [
        { name: 'Historical name', seed: 2, rank: 30 },
        { name: 'Legacy without a linked profile', seed: null, rank: 13 },
        { name: 'Old display name', seed: null, rank: 4 },
        { name: 'Same Name', seed: null, rank: 7 },
    ]);
    assert.deepEqual(legacyTopSeeds([men], { men: entries.slice(4) }, profiles), []);
    assert.equal(eventSeedProfile({ Name: 'Another', RankedinId: 'R000000999' }, profiles, true), null);
});

const team = (id, names, seed) => ({
    Participant: { Id: `local_${id}`, Name: names.join(' / '), Players: names.map(Name => ({ Name })), ...(seed && { Seed: seed }) },
});
const registrations = {
    men: [team('a', ['Another'], '2'), team('b', ['New Name']), team('c', ['Same Name'])],
    women: [team('d', ['Women Player'])],
};

test('native seed previews respect saved division sources, explicit seeds, and gender filters', () => {
    const preview = nativeSeedDivisions([men, women], registrations, profiles);
    assert.deepEqual(nativeTopSeeds(preview, 'men').map(t => [t.id, t.seed, t.totalPoints]), [
        ['local_b', 1, 700], ['local_a', 2, 300],
    ]);
    assert.deepEqual(nativeTopSeeds(preview, 'women').map(t => [t.id, t.seed, t.totalPoints]), [['local_d', 1, 330]]);
    assert.equal(preview.men.teams.find(t => t.id === 'local_c').seed, null);
});

test('native Top Seeds show the exact published teams, frozen seed and saved points in preference to changing profiles', async () => {
    const data = {
        draws: [
            { id: 'native-men', division_id: 'men', event_id: 11, draw_kind: 'main', status: 'completed', format: 'knockout' },
            { id: 'native-women', division_id: 'women', event_id: 11, draw_kind: 'main', status: 'published', format: 'group_knockout' },
            { id: 'draft', division_id: 'men', event_id: 11, draw_kind: 'main', status: 'draft', format: 'knockout' },
            { id: 'plate', division_id: 'men', event_id: 11, draw_kind: 'silver', status: 'completed', format: 'knockout' },
            { id: 'other-event', division_id: 'men', event_id: 13, draw_kind: 'main', status: 'completed', format: 'knockout' },
        ],
        draw_entries: [
            { id: 'kept', draw_id: 'native-men', source_registration_id: 'a', team_name: 'Published Pair', seed_number: 4, seeding_value: '42' },
            { id: 'unseeded', draw_id: 'native-men', source_registration_id: 'b', team_name: 'Unseeded', seed_number: null },
            { id: 'unseeded-women', draw_id: 'native-women', source_registration_id: 'd', team_name: 'Unseeded', seed_number: null },
            ...['draft', 'plate', 'other-event'].map(drawId => ({ id: drawId, draw_id: drawId, team_name: 'Excluded', seed_number: 1 })),
        ],
    };
    const client = { from(table) {
        let rows = data[table];
        return {
            select() { return this; },
            eq(key, value) { rows = rows.filter(row => row[key] === value); return this; },
            in(key, values) { rows = rows.filter(row => values.includes(row[key])); return this; },
            order() { return this; },
            async range(start, end) { return { data: rows.slice(start, end + 1) }; },
        };
    } };
    const saved = await readPublishedNativeSeeds(client, 11);
    const published = nativeSeedDivisions([men, women], registrations, profiles, saved);
    assert.deepEqual(nativeTopSeeds(published, 'men').map(t => [t.name, t.seed, t.totalPoints]), [['Published Pair', 4, 42]]);
    assert.deepEqual(nativeTopSeeds(published, 'women'), []);
    assert.equal(published.men.teams.find(t => t.id === 'local_a').seed, 4);
    assert.equal(published.men.teams.find(t => t.id === 'local_b').seed, null);
});

test('EventDetails connects the two cards to saved profile and native draw data without leaderboard requests', () => {
    const source = readFileSync(new URL('../src/pages/EventDetails.jsx', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /getOrganisationRankings|fetchGlobalRankings/);
    assert.match(source, /fetchAllRows\(\(\) => supabase\.from\('players_public'\)\s*\.select\('name, rankedin_id, rankings,/);
    assert.match(source, /readPublishedNativeSeeds\(supabase, event\.id\)/);
    assert.match(source, /rankedinTopSeeds\.map/);
    assert.match(source, /const teams = nativeTopSeeds\(manualTeamSeeds, topSeedsGender\)/);
});
