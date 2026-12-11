import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

async function entryPoints(client) {
    const { outputFiles } = await build({
        stdin: {
            contents: `
                export { readPublicProfileHistory } from './src/utils/publicProfileHistory.js';
                export { useRankedin } from './src/hooks/useRankedin.js';
                export { fetchPublicPlayerMatchLists } from './mobile/src/lib/matches.ts';
                export { fetchRankings, categoriesFor } from './mobile/src/lib/rankings.ts';
            `,
            resolveDir: process.cwd(),
        },
        bundle: true,
        format: 'cjs',
        platform: 'node',
        write: false,
        define: {
            'import.meta.env': JSON.stringify({ VITE_PUBLIC_RANKEDIN_RANKINGS: 'false', VITE_PUBLIC_RANKEDIN_EVENTS: 'false' }),
            'process.env.EXPO_PUBLIC_RANKEDIN_EVENTS': '"false"',
            'process.env.EXPO_PUBLIC_RANKEDIN_RANKINGS': '"false"',
        },
        plugins: [{
            name: 'public-history-fixture',
            setup(bundler) {
                bundler.onResolve({ filter: /supabaseClient$|^@\/lib\/(supabase|when)$|^react$/ }, ({ path }) =>
                    ({ path, namespace: 'fixture' }));
                bundler.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
                    contents: path === 'react'
                        ? 'export const useState = () => [null, () => {}]; export const useCallback = fn => fn;'
                        : 'export const supabase = fixtureClient; export const LIVE_AFTER_MS = 0;',
                }));
            },
        }],
    });
    const module = { exports: {} };
    let liveCalls = 0;
    const forbiddenFetch = () => { liveCalls++; throw new Error('Unexpected network request'); };
    new Function('module', 'exports', 'fixtureClient', 'fetch', outputFiles[0].text)(
        module, module.exports, client, forbiddenFetch,
    );
    return { api: module.exports, verifyOffline: () => assert.equal(liveCalls, 0) };
}

const playerId = '9007199254740993';
const rankedinId = 'R000000001';
const match = (id, event, date = '2025-04-02') => ({
    MatchId: String(id),
    Info: { EventName: event, Date: date, Challenger: { Name: 'North', RankedinId: rankedinId }, Challenged: { Name: 'South' } },
    Score: { Score: [{ Score1: 6, Score2: 3 }], IsSummary: false },
});
const identity = { playerId, rankedinId };
function fixtures({ archive, legacy, reviewed, payload, savedEdition } = {}) {
    const calls = [];
    return { calls, client: {
        async rpc(name, args) {
            calls.push(name);
            if (name.startsWith('get_public_player_')) assert.equal(args.p_player_id, playerId);
            if (name === 'get_public_player_competition_results') return { error: { code: 'PGRST202' } };
            if (name === 'get_public_player_completed_matches') return { data: {
                playerId,
                matches: [{
                    id: '00000000-0000-0000-0000-000000000001', eventId: '2', eventName: 'Native open', divisionName: 'Doubles',
                    roundLabel: null, playedAt: '2025-01-01T10:00:00Z', teamOne: ['North'], teamTwo: ['South'],
                    playerTeam: 1, winnerTeam: 1, retired: false, sets: [[6, 2]], resultSummary: null,
                }],
            } };
            if (name === 'get_public_player_rankedin_match_history') return { data: archive && {
                ...identity, source: 'archive', coverage: 'complete-provider-feed', updatedAt: '2025-07-01T00:00:00Z',
                snapshotId: '00000000-0000-0000-0000-000000000002', total: archive.length, matches: archive,
            } };
            if (name === 'get_public_player_archived_tournament_results') return { data: reviewed && {
                ...identity, source: 'archive', coverage: 'published-tournament-results',
                revision: '0'.repeat(32), total: reviewed.length, matches: reviewed,
            } };
            if (name === 'get_public_player_saved_match_history') return { data: legacy && {
                ...identity, coverage: 'partial', matches: legacy,
            } };
            if (name === 'get_public_sapa_main_ranking_edition' && savedEdition) return { data: savedEdition };
            return { error: { code: 'PGRST202' } };
        },
        from(table) {
            assert.equal(table, 'rankedin_cache');
            return { select: () => ({ in: async () => ({ data: payload ? [{ payload }] : [], error: null }) }) };
        },
    } };
}

test('web and app prefer a verified edition, preserve separately reviewed and native results and make zero provider calls', async () => {
    const { calls, client } = fixtures({
        archive: [match(1, 'Verified open')],
        legacy: [match(1, 'Old saved open')],
        reviewed: [match(1, 'Duplicate reviewed open'), match(2, 'Reviewed open')],
    });
    const { api, verifyOffline } = await entryPoints(client);
    const web = await api.readPublicProfileHistory({ client, ...identity });
    const app = await api.fetchPublicPlayerMatchLists(playerId, rankedinId);
    assert.deepEqual(app.past, web.history);
    assert.deepEqual(app.past.map(row => row.Info.EventName), ['Verified open', 'Reviewed open', 'Native open']);
    assert.equal(app.historyCoverage, 'partial');
    assert(!calls.includes('get_public_player_saved_match_history'));
    verifyOffline();
});

test('web and app expose saved past rows as partial and missing or empty evidence as unavailable', async () => {
    for (const legacy of [[match(3, 'Saved open'), match(4, 'Future open', '2099-04-02')], [], undefined]) {
        const { client } = fixtures({ archive: [], legacy });
        const { api, verifyOffline } = await entryPoints(client);
        const web = await api.readPublicProfileHistory({ client, ...identity });
        const app = await api.fetchPublicPlayerMatchLists(playerId, rankedinId);
        assert.deepEqual(app.past, web.history);
        assert.equal(app.historyCoverage, legacy?.length ? 'partial' : 'unavailable');
        assert.equal(app.career, undefined);
        assert.deepEqual(app.past.map(row => row.Info.EventName), legacy?.length ? ['Saved open', 'Native open'] : ['Native open']);
        assert.deepEqual(await api.useRankedin().getPlayerMatches(rankedinId), []);
        verifyOffline();
    }
});

test('public web and app ranking entry points label saved pages and ignore empty feeds without provider requests', async () => {
    const row = {
        Name: 'North', RankedinId: rankedinId, Standing: 1,
        Participant: { Id: 321, OrganisationRankingId: 15809, MatchTypeId: 3 },
        ParticipantPoints: { Points: 100, AgeGroup: 82, RankingParticipantId: 321, RankingDate: '2025-04-07T00:00:00' },
    };
    for (const payload of [{ TotalCount: 2, Payload: [row] }, { TotalCount: 0, Payload: [] }]) {
        const { client } = fixtures({ payload });
        const { api, verifyOffline } = await entryPoints(client);
        const web = await api.useRankedin().getOrganisationRankings(3, 82, 1000, 15809);
        const app = await api.fetchRankings(15809, api.categoriesFor(15809)[0]);
        assert.equal(web.length, payload.Payload.length);
        assert.equal(app.length, web.length);
        if (app.length) {
            assert.equal(app[0].coverage, 'partial');
            assert.equal(app[0].sourceCount, 2);
            assert.equal(app[0].edition, '2025-04-07');
        }
        verifyOffline();
    }
});

test('reviewed saved ranking editions take precedence over cache pages for both platforms', async () => {
    const { client } = fixtures({ savedEdition: {
        category: 'men', edition: '2025-04-07', verifiedAt: '2025-04-08T00:00:00Z', sourceCount: 1,
        rows: [{ providerId: rankedinId, participantId: '321', name: 'North', rank: 1, points: 100, change: null }],
    } });
    client.from = () => assert.fail('A verified edition must skip the cache');
    const { api, verifyOffline } = await entryPoints(client);
    const web = await api.useRankedin().getOrganisationRankings(3, 82, 1000, 15809);
    const app = await api.fetchRankings(15809, api.categoriesFor(15809)[0]);
    assert.equal(web[0].EditionDate, '2025-04-07');
    assert.equal(app[0].edition, web[0].EditionDate);
    assert.equal(app[0].points, 100);
    verifyOffline();
});
