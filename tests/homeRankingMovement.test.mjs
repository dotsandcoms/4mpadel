import assert from 'node:assert/strict';
import test from 'node:test';
import { readPublishedHomeRanking } from '../src/utils/publicRankingSource.js';

const id = '9007199254740993';
const player = { id, name: 'Same Name', gender: 'Women', category: 'Men', rankedin_id: null };
const ranking = { playerId: id, name: 'Recorded Name', rank: 1214, points: 540, change: -3 };
const noSavedRead = () => assert.fail('A published native category does not need a saved edition');

test('Home reads the precise 4M identity and movement without an external player ID', async () => {
    const result = await readPublishedHomeRanking(player, async requested => {
        assert.equal(requested, id);
        return { men: { row: { ...ranking, rank: 12, change: 5 } }, women: { row: ranking } };
    }, noSavedRead);

    assert.deepEqual(result, { rank_label: '1214', points: 540, rankingChange: -3 });
});

test('Home rejects a same-name native row with a different local ID', async () => {
    const result = await readPublishedHomeRanking(player, async () => ({
        men: null,
        women: { row: { ...ranking, playerId: '9007199254740992', name: player.name } },
    }), noSavedRead);
    assert.equal(result, null);
});

test('Home uses an exact saved identity only when the relevant category is unpublished', async () => {
    const linked = { ...player, rankedin_id: 'r100' };
    const absent = async () => ({ men: null, women: null });
    const result = await readPublishedHomeRanking(linked, absent, async category => {
        assert.equal(category, 'women');
        return { rows: [
            { providerId: 'R200', name: linked.name, rank: 2, points: 1500, change: 8 },
            { providerId: 'R100', name: 'Saved Name', rank: 13, points: 743, change: 0 },
        ] };
    });
    assert.deepEqual(result, { rank_label: '13', points: 743, rankingChange: 0 });

    const nameOnly = await readPublishedHomeRanking(linked, absent, async () => ({
        rows: [{ providerId: 'R200', name: linked.name, rank: 2, points: 1500, change: 8 }],
    }));
    assert.equal(nameOnly, null);

    const unpublishedPlayer = await readPublishedHomeRanking(linked,
        async () => ({ men: null, women: { row: null } }), noSavedRead);
    assert.equal(unpublishedPlayer, null);
});

test('an unclassified player cannot borrow movement across two matching categories', async () => {
    const result = await readPublishedHomeRanking({ ...player, gender: null, category: null },
        async () => ({ men: { row: ranking }, women: { row: ranking } }), noSavedRead);
    assert.equal(result, null);
});
