import assert from 'node:assert/strict';
import test from 'node:test';
import {
    SapaMainRankingRpcUnavailable,
    readNativeSapaMainRankingEdition,
    readNativeSapaMainRankingPlayer,
    readSapaMainRankingEdition,
    sapaMainRankingCategory,
    toSapaMainRankedinRows,
} from '../mobile/src/lib/sapa-main-ranking-edition.ts';
import {
    collectSapaMainRankingEdition,
    publishSapaMainRankingEdition,
    sapaMainSourceCategory,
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

function editionResponse(rows, overrides = {}) {
    return {
        category: 'men',
        edition: '2026-11-30',
        verifiedAt: '2026-12-01T09:15:00.000Z',
        sourceCount: rows.length,
        rows,
        ...overrides,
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

test('reader verifies completeness for previews and preserves known zero and an unknown change', async () => {
    const snapshot = await collectSapaMainRankingEdition('men', (offset, take) => providerPage(offset, take, 3));
    const signal = new AbortController().signal;
    const edition = await readSapaMainRankingEdition({
        rpc: (rpc, args) => {
            assert.equal(rpc, 'get_public_sapa_main_ranking_edition');
            assert.deepEqual(args, { p_category: 'men', p_take: 2 });
            return Object.assign(Promise.resolve(), {
                abortSignal: async actual => {
                    assert.equal(actual, signal);
                    return { data: editionResponse(snapshot.rows.slice(0, 2), { sourceCount: 3 }), error: null };
                },
            });
        },
    }, 'men', 2, signal);
    assert.equal(edition.sourceCount, 3);
    const rows = toSapaMainRankedinRows(edition);
    assert.equal(rows[0].EditionDate, '2026-11-30');
    assert.equal(rows[0].ParticipantUrl, '/en/player/R50000');
    assert.equal(rows[0].ParticipantPoints.RankingDate, '2026-11-30T00:00:00');
    assert.equal(rows[0].StandingDiff, null);
    assert.equal(rows[1].StandingDiff, 0);
});

test('reader distinguishes unavailable API, authoritative empty and invalid editions', async () => {
    assert.equal(await readSapaMainRankingEdition(clientResponding(null), 'women', 5), null);
    for (const code of ['PGRST202', '42883']) {
        await assert.rejects(readSapaMainRankingEdition(clientResponding(null, { code }), 'women', 5), SapaMainRankingRpcUnavailable);
    }
    await assert.rejects(readSapaMainRankingEdition(clientResponding(null, { code: '42501' }), 'women', 5), /Could not read/);

    const { rows } = await collectSapaMainRankingEdition('men', (offset, take) => providerPage(offset, take, 2));
    for (const override of [
        { category: 'women' },
        { edition: '2026-11-31' },
        { sourceCount: 3 },
        { rows: [rows[0], rows[0]] },
        { rows: [rows[0], { ...rows[1], providerId: '' }] },
    ]) {
        await assert.rejects(readSapaMainRankingEdition(clientResponding(editionResponse(rows, override)), 'men', 5), /Invalid SAPA Main/);
    }
    await assert.rejects(readSapaMainRankingEdition(clientResponding(null), 'men', 10001), /Invalid.*request/);
});

const nativeRow = { playerId: '9223372036854775807', name: '4M Athlete', rank: 2, points: 27.5, change: 0 };

test('native standing editions preserve exact 4M identities and privacy-filtered ranks', async () => {
    const signal = new AbortController().signal;
    const row = { ...nativeRow, providerId: 'R000001', email: 'private@example.test' };
    const snapshot = editionResponse([row], { sourceCount: 2 });
    const edition = await readNativeSapaMainRankingEdition({ rpc(name, args) {
        assert.equal(name, 'get_public_native_sapa_main_ranking_edition');
        assert.deepEqual(args, { p_category: 'men', p_take: 1 });
        return { abortSignal: async actual => {
            assert.equal(actual, signal);
            return { data: snapshot, error: null };
        } };
    } }, 'men', 1, signal);
    assert.deepEqual(edition, { ...snapshot, rows: [nativeRow] });
    assert.deepEqual(await readNativeSapaMainRankingEdition(clientResponding(editionResponse([])), 'men', 1), editionResponse([]));
    assert.equal(await readNativeSapaMainRankingEdition(clientResponding(null), 'men', 1), null);
    for (const code of ['PGRST202', '42883']) {
        assert.equal(await readNativeSapaMainRankingEdition(clientResponding(null, { code }), 'men', 1), null);
    }
    await assert.rejects(readNativeSapaMainRankingEdition(clientResponding(null, { code: '42501' }), 'men', 1), /Could not read/);
    for (const rows of [
        [row, row], [row, { ...row, playerId: '3', rank: 1 }], [{ ...row, playerId: 'R123' }],
        [{ ...row, playerId: 42 }], [{ ...row, playerId: '9223372036854775808' }],
    ]) await assert.rejects(readNativeSapaMainRankingEdition(clientResponding(editionResponse(rows)), 'men', 5), /Invalid SAPA Main/);
});

test('native player standings distinguish uncovered categories from an absent exact player', async () => {
    const men = { edition: '2026-11-30', row: nativeRow };
    const women = { edition: '2026-11-23', row: null };
    assert.deepEqual(await readNativeSapaMainRankingPlayer({ rpc: async (name, args) => {
        assert.equal(name, 'get_public_native_sapa_main_ranking_player');
        assert.deepEqual(args, { p_player_id: nativeRow.playerId });
        return { data: { men, women }, error: null };
    } }, nativeRow.playerId), { men, women });
    assert.deepEqual(await readNativeSapaMainRankingPlayer(clientResponding(null, { code: 'PGRST202' }), nativeRow.playerId), { men: null, women: null });
    assert.deepEqual(await readNativeSapaMainRankingPlayer(clientResponding({ men, women: null }), nativeRow.playerId), { men, women: null });
    await assert.rejects(readNativeSapaMainRankingPlayer(clientResponding({ men, women }), '2'), /Invalid SAPA Main ranking player response/);
    await assert.rejects(readNativeSapaMainRankingPlayer(clientResponding({ men, women }), 'R123'), /Invalid SAPA Main ranking player request/);
    await assert.rejects(readNativeSapaMainRankingPlayer(clientResponding(null, { code: '42501' }), nativeRow.playerId), /Could not read/);
});

test('worker and clients keep age-group and circuit rankings outside SAPA Main', () => {
    for (const [ranking, type, age, expected] of [
        [15809, 3, 82, 'men'], [15809, 4, 83, 'women'], [15809, 3, 83, null],
        [15809, 4, 82, null], [15809, 3, 84, null], [16482, 3, 82, null],
    ]) {
        assert.equal(sapaMainSourceCategory(ranking, type, age), expected);
        assert.equal(sapaMainRankingCategory(String(ranking), String(type), String(age)), expected);
    }
});
