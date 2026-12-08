import assert from 'node:assert/strict';
import test from 'node:test';
import {
    collectSapaMainRankingEdition,
    publishSapaMainRankingEdition,
} from '../scripts/lib/sapa-main-rankings.mjs';

function providerRow(index, category = 'men') {
    const women = category === 'women';
    const participantId = 50_000 + index + (women ? 10_000 : 0);
    return {
        RankedinId: 'R' + participantId,
        Name: `Player ${index + 1}`,
        Standing: index === 1000 ? 1000 : index + 1,
        StandingDiff: index === 1 ? 0 : -1,
        HasPreviousWeekEntries: index !== 0,
        Participant: { Id: participantId, OrganisationRankingId: 15809, MatchTypeId: women ? 4 : 3 },
        ParticipantPoints: {
            RankingParticipantId: participantId,
            RankingDate: '2026-11-30T00:00:00',
            AgeGroup: women ? 83 : 82,
            Points: Math.max(3000 - 2 * index - 0.25, 0),
        },
    };
}

function providerPage(offset, take, total = 1451, category = 'men') {
    return {
        TotalCount: total,
        Payload: Array.from({ length: Math.min(total - offset, take) }, (_, index) => providerRow(offset + index, category)),
    };
}

function clientResponding(data, error = null) {
    return { rpc: async () => ({ data, error }) };
}

test('sync collects the entire main edition while retaining the legacy first page and tied ranks', async () => {
    const calls = [];
    const result = await collectSapaMainRankingEdition('men', (offset, take) => {
        calls.push([offset, take]);
        return providerPage(offset, take);
    });
    assert.deepEqual(calls, [[0, 1000], [1000, 1000]]);
    assert.equal(result.sourceCount, 1451);
    assert.equal(result.rows.length, 1451);
    assert.equal(result.firstPage.Payload.length, 1000);
    assert.equal(result.edition, '2026-11-30');
    assert.deepEqual(result.rows.slice(999, 1001).map(row => row.rank), [1000, 1000]);
    assert.deepEqual(result.rows[0], {
        providerId: 'R50000', participantId: '50000', name: 'Player 1', rank: 1, points: 2999.75, change: null,
    });
    assert.equal(result.rows[1].change, 0);

    const women = await collectSapaMainRankingEdition('women', (offset, take) => providerPage(offset, take, 469, 'women'));
    assert.equal(women.rows.length, 469);
    assert.equal(women.rows[0].participantId, '60000');
});

test('sync rejects incomplete, drifting, cross-category and duplicated editions before publication', async () => {
    const fail = change => collectSapaMainRankingEdition('men', (offset, take) => {
        const page = providerPage(offset, take);
        if (offset) change(page);
        return page;
    });
    await assert.rejects(fail(page => page.Payload.pop()), /incomplete/);
    await assert.rejects(fail(page => page.TotalCount++), /changing/);
    await assert.rejects(fail(page => { page.Payload[0].ParticipantPoints.RankingDate = '2026-12-07T00:00:00'; }), /inconsistent/);
    await assert.rejects(fail(page => { page.Payload[0].Standing = 999; }), /inconsistent/);
    await assert.rejects(fail(page => { page.Payload[0].RankedinId = 'r50000'; }), /inconsistent/);
    await assert.rejects(fail(page => {
        page.Payload[0].Participant.Id = 50_000;
        page.Payload[0].ParticipantPoints.RankingParticipantId = 50_000;
    }), /inconsistent/);
    await assert.rejects(fail(page => { page.Payload[0].ParticipantPoints.RankingParticipantId = 1; }), /incorrectly scoped/);
    await assert.rejects(fail(page => { page.Payload[0].ParticipantPoints.AgeGroup = 83; }), /incorrectly scoped/);
    await assert.rejects(fail(page => { page.Payload[0].ParticipantPoints.RankingDate = '2026-11-31'; }), /invalid/);
    await assert.rejects(collectSapaMainRankingEdition('men', () => ({ TotalCount: 0, Payload: [] })), /invalid.*total/);
});

test('sync accepts a matching service receipt and narrowly recognises the pre-migration endpoint', async () => {
    const snapshot = await collectSapaMainRankingEdition('men', (offset, take) => providerPage(offset, take, 2));
    assert.equal(await publishSapaMainRankingEdition({
        rpc: async (rpc, args) => {
            assert.equal(rpc, 'publish_sapa_main_ranking_edition');
            assert.deepEqual(args, {
                p_category: 'men', p_edition: '2026-11-30', p_source_count: 2, p_rows: snapshot.rows,
            });
            return { data: { category: 'men', edition: snapshot.edition, sourceCount: 2 }, error: null };
        },
    }, snapshot), true);
    assert.equal(await publishSapaMainRankingEdition(clientResponding(null, { code: 'PGRST202' }), snapshot), false);
    await assert.rejects(
        publishSapaMainRankingEdition(clientResponding(null, { code: '40001' }), snapshot), /40001/,
    );
    await assert.rejects(
        publishSapaMainRankingEdition(clientResponding({ category: 'women', edition: snapshot.edition, sourceCount: 2 }), snapshot),
        /Could not publish/,
    );
});
