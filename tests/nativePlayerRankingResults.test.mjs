import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { nativeSapaMainRankingCategoryFromStoredIds, readNativeSapaMainRankingEdition, readNativeSapaMainRankingPlayer } from '../mobile/src/lib/sapa-main-ranking-edition.ts';

const { outputFiles: [helper] } = await build({ entryPoints: ['mobile/src/lib/native-player-ranking-results.ts'],
    bundle: true, platform: 'node', format: 'esm', write: false });
const { nativeRankingCountedLabel, nativeRankingTrophies, readNativePlayerRankingResults } =
    await import(`data:text/javascript;base64,${Buffer.from(helper.contents).toString('base64')}`);

const playerId = '9007199254740993';
const scope = { category: 'men', revision: 7, playerId };
const divisionId = '10000000-0000-4000-8000-000000000001';
const entry = { eventId: '61', divisionId, eventName: 'Synthetic Nationals', divisionName: 'Open', eventDate: '2026-11-23',
    position: '1', points: 75.2, counted: true, source: 'native', tier: 'MAJOR', eventType: 'tournament' };
const details = { version: 1, category: 'men', editionRevision: 7, revision: 2, edition: '2026-12-01', playerId,
    rank: 2, points: 100, rows: [entry, { ...entry, eventId: '69', source: 'archive', divisionId: 'archive:24',
        position: '9th–16th', points: 24.8, tier: null },
        { ...entry, eventId: '73', counted: false, divisionId: 'team:season', eventType: 'team_league' }] };
const client = (data, error = null) => ({ rpc: async () => ({ data, error }) });

test('the native result reader keeps exact bigint identities, current edition and the reviewed result metadata', async () => {
    const controller = new AbortController();
    const snapshot = await readNativePlayerRankingResults({ rpc(name, args) {
        assert.equal(name, 'get_public_native_ranking_breakdown');
        assert.deepEqual(args, { p_category: 'men', p_edition_revision: 7, p_player_id: playerId });
        return Object.assign(Promise.resolve({ data: details, error: null }), { abortSignal(signal) {
            assert.equal(signal, controller.signal);
            return this;
        }});
    }}, scope, controller.signal);
    assert.equal(snapshot.breakdownRevision, 2);
    assert.deepEqual(snapshot.results.map(({ eventId, divisionId, source, counted }) => [eventId, divisionId, source, counted]), [
        ['61', divisionId, 'native', true], ['69', 'archive:24', 'archive', true], ['73', 'team:season', 'native', false],
    ]);
    assert.deepEqual(nativeRankingTrophies([...snapshot.results, snapshot.results[0]]), [{ tier: 'Major', count: 1 }]);
    assert.equal(nativeRankingCountedLabel('men'), 'Best 8');
    assert.equal(nativeRankingCountedLabel('broll-men'), 'Counted results');
});

test('wrong identities, editions, evidence and counted totals fail closed', async () => {
    for (const saved of [
        { ...details, playerId: '9007199254740992' }, { ...details, editionRevision: 8 }, { ...details, revision: 0 },
        { ...details, category: 'broll-men' }, { ...details, rows: [entry, entry], points: 150.4 },
        { ...details, rows: [{ ...entry, eventDate: '2027-03-20' }], points: 75.2 },
        { ...details, rows: [{ ...entry, divisionId: 'team:season' }], points: 75.2 },
        { ...details, points: 100.01 },
        { ...details, rows: Array.from({ length: 9 }, (_, index) => ({ ...entry, eventId: String(61 + index), points: 1 })), points: 9 },
    ]) await assert.rejects(readNativePlayerRankingResults(client(saved), scope), /did not match/);
    assert.equal(await readNativePlayerRankingResults(client(null), scope), null);
    assert.equal(await readNativePlayerRankingResults(client(null, { code: 'PGRST202' }), scope), null);
    await assert.rejects(readNativePlayerRankingResults(client(null, { code: '42501' }), scope), /Could not load/);
    await assert.rejects(readNativePlayerRankingResults({ rpc() { assert.fail('Unexpected request'); } }, { ...scope, revision: 0 }), /did not match/);
    const circuit = { ...details, category: 'broll-men', rows: Array.from({ length: 9 }, (_, index) => ({ ...entry, eventId: String(61 + index), points: 1 })), points: 9 };
    assert.equal((await readNativePlayerRankingResults(client(circuit), { ...scope, category: 'broll-men' })).results.length, 9);
});

test('additive standings revisions are preserved for boards and profile entries', async () => {
    const row = { playerId, name: 'Large ID fixture', rank: 2, points: 100, change: null };
    const edition = { edition: details.edition, verifiedAt: '2026-12-01T08:00:00Z', category: scope.category, sourceCount: 1, rows: [row], revision: 7 };
    assert.equal((await readNativeSapaMainRankingEdition(client(edition), 'men', 1)).revision, 7);
    assert.equal((await readNativeSapaMainRankingPlayer(client({ men: { edition: details.edition, revision: 7, row }, women: null }), playerId)).men.revision, 7);
    await assert.rejects(readNativeSapaMainRankingEdition(client({ ...edition, revision: '7' }), 'men', 1), /Invalid SAPA Main ranking revision/);
});

test('native coverage uses exact stored main category IDs even when the old display label has drifted', () => {
    const row = { ranking_id: '15809', ranking_type: '3', age_group_id: '82', age_group: 'Men Over 40', match_type: 'Doubles' };
    assert.equal(nativeSapaMainRankingCategoryFromStoredIds(row), 'men');
    assert.equal(nativeSapaMainRankingCategoryFromStoredIds({ ...row, match_type: 'Singles' }), null);
    assert.equal(nativeSapaMainRankingCategoryFromStoredIds({ ...row, ranking_id: '16317' }), null);
});
