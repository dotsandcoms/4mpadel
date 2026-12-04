import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as results from '../scripts/lib/rankedin-results.mjs';
import * as links from '../scripts/lib/rankedin-player-links.mjs';
import * as sapaMain from '../scripts/lib/sapa-main-rankings.mjs';
import { findPreferredRanking } from '../src/utils/playerRankingSelection.js';
import { rankedinLeaderboardCacheRows } from '../src/utils/rankedinLeaderboardCache.js';

const hit = {
    Name: 'Adam Van Harte', RankedinId: 'R000258011', Standing: 1,
    Participant: { Id: 201351, OrganisationRankingId: 15809, MatchTypeId: 3 },
    ParticipantPoints: { RankingParticipantId: 201351, AgeGroup: 82, Points: 14320, RankingDate: '2026-10-19' },
};
const old = { org:'SAPA ranking', ranking_id:15809, age_group:'Men-Main', age_group_id:82, ranking_type:3, ranking_participant_id:201351, points:'12620', details:[{name:'Old edition',points:12620}], ranking_date:'2026-10-12', synced_at:new Date().toISOString() };
const other = { org:'Club ranking', details:[{name:'Club win',place:1}] };

function syncHarness({ fail = false, remote = hit, leaderboard = { TotalCount: 1, Payload: [remote] }, publicationError = null, linked, changed = false } = {}) {
    const updates=[], invalidations=[], cacheWrites=[], publications=[], writeFilters=[];
    const player={id:293, name:hit.Name, rankedin_id:hit.RankedinId, rankings:[old,other]};
    const query={select(){return this;},eq(...args){writeFilters.push(args);return this;},async maybeSingle(){return {data:changed ? null : player};},delete(){return {in:async(...args)=>{invalidations.push(args);return {};}};},update(patch){updates.push(patch);return this;}};
    const cache = { ...query, async upsert(rows, options) { cacheWrites.push({ rows, options }); return {}; } };
    const source=fs.readFileSync(new URL('../scripts/syncRankedinRankings.js',import.meta.url),'utf8');
    const code=source.slice(source.indexOf('async function fetchRankingPage('),source.indexOf('async function run()'));
    const supabase = {
        from: table => table === 'rankedin_cache' ? cache : query,
        async rpc(name, args) {
            publications.push({ name, args, cacheWritesAtPublication: cacheWrites.length });
            const { p_category: category, p_edition: edition, p_source_count: sourceCount } = args;
            return { data: publicationError ? null : { category, edition, sourceCount }, error: publicationError };
        },
    };
    const context={...results,...links,...sapaMain,rankedinLeaderboardCacheRows,syncFailures:0,supabase,shouldWriteFlatPoints:()=>true,rankedInAgeGroupLabel:()=> 'Men-Main',fetch:async()=>({ok:true,json:async()=>leaderboard}),console:{log(){},error(){},warn(){}},Date,AbortSignal,
        fetchCountedResults:async()=>{if(fail)throw new Error('Provider unavailable');return [{name:'Nationals',points:2600},{name:'Other counted events',points:11720}];},
    };
    vm.createContext(context);vm.runInContext(code,context);
    const players = links.uniqueRankedinPlayerLinks(linked ?? [player]).players;
    return {updates,invalidations,cacheWrites,publications,writeFilters,players,context,run:()=>context.syncCategory(players,15809,3,82,'SAPA Main')};
}

test('interday sync updates headline and saved Best 8 in the same player write',async()=>{
    const h=syncHarness();await h.run();assert.equal(h.updates.length,1);
    const patch=h.updates[0];assert.equal(patch.points,14320);assert.equal(patch.rankings[0].points,'14320');
    assert.equal(patch.rankings[0].details.reduce((sum,r)=>sum+r.points,0),14320);
    assert.equal(patch.rankings[0].ranking_participant_id,201351);assert.equal(patch.rankings[1],other);
    assert.equal(h.invalidations[0][1].length,2);assert.match(h.invalidations[0][1][1],/showAll=true/);
    assert.equal(h.context.syncFailures,0);
});

test('a failed results fetch preserves the existing player snapshot and fails the job',async()=>{
    const h=syncHarness({fail:true});await h.run();assert.equal(h.updates.length,0);assert.equal(h.invalidations.length,0);assert.equal(h.context.syncFailures,1);
});

test('a name match cannot assign an ID or receive points from the interday leaderboard', async () => {
    const h = syncHarness({ remote: { ...hit, Name: 'Chris Bodenham', RankedinId: 'R000352558' }, linked: [
        { id: 1476, name: 'J Bodenham', rankedin_id: null },
        { id: 2, name: 'Chris Bodenham', rankedin_id: 'R000000002' },
    ] });
    await h.run();
    assert.equal(h.updates.length, 0);
    assert.equal(h.invalidations.length, 0);
});

test('interday writes are conditional on the original link still belonging to the same approved profile', async () => {
    const h = syncHarness({changed:true});
    await h.run();
    assert.deepEqual(h.writeFilters, [
        ['id', 293], ['rankedin_id', hit.RankedinId], ['approved', true], ['account_type', 'player'],
    ]);
    assert.equal(h.players.get(hit.RankedinId).rankings[0], old);
    assert.equal(h.context.syncFailures, 0);
});

test('all members of a shared ID are excluded, even with an exact name or differently formatted ID', async () => {
    const linked = [
        { id: 1, name: hit.Name, rankedin_id: hit.RankedinId },
        { id: 2, name: 'Another profile', rankedin_id: ` ${hit.RankedinId.toLowerCase()} ` },
        { id: 3, name: hit.Name, rankedin_id: hit.RankedinId },
    ];
    const h = syncHarness({ linked });
    await h.run();
    assert.equal(h.updates.length, 0);
    const repair = repairHarness({ extraPlayers: linked.slice(1) });
    await repair.run();
    assert.equal(repair.updates.length, 0);
});

test('provider profile links must agree with the player ID and stay on the official host', () => {
    assert.equal(links.rankedinLeaderboardPlayerId(hit), hit.RankedinId);
    assert.equal(links.rankedinLeaderboardPlayerId({ Participant: { Id: 201351 } }), undefined);
    assert.equal(links.rankedinLeaderboardPlayerId({ ParticipantUrl: '/en/player/R000352558/chris-bodenham' }), 'R000352558');
    assert.equal(links.rankedinLeaderboardPlayerId({ ...hit, ParticipantUrl: '/en/player/R000352558/chris-bodenham' }), undefined);
    assert.equal(links.rankedinLeaderboardPlayerId({ ParticipantUrl: 'https://other.invalid/en/player/R000352558' }), undefined);
    assert.equal(links.rankedinProfileUrl(hit.RankedinId, '/en/player/R000352558/chris-bodenham'), `https://www.rankedin.com/en/player/${hit.RankedinId}`);
});

test('interday sync publishes the same edition to installed and versioned leaderboard keys', async () => {
    const h = syncHarness();
    await h.run();
    assert.equal(h.cacheWrites.length, 1);
    const [{ rows, options }] = h.cacheWrites;
    const url = 'https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType=3&ageGroup=82&weekFromNow=0&language=en&skip=0&take=1000';
    assert.deepEqual(rows.map(row => row.url), [url, url + '&_4m_cache_version=2']);
    assert.equal(rows[0].payload, rows[1].payload);
    assert.equal(rows[0].updated_at, rows[1].updated_at);
    assert.equal(options.onConflict, 'url');
    const [publication] = h.publications;
    assert.equal(publication.name, 'publish_sapa_main_ranking_edition');
    assert.equal(publication.cacheWritesAtPublication, 0);
    assert.equal(publication.args.p_edition, hit.ParticipantPoints.RankingDate);
    assert.equal(publication.args.p_rows[0].providerId, hit.RankedinId);
    assert.equal(publication.args.p_source_count, 1);
});

test('an unavailable publisher preserves the installed cache path but a stale edition cannot update it', async () => {
    const beforeMigration = syncHarness({ publicationError: { code: 'PGRST202' } });
    await beforeMigration.run();
    assert.equal(beforeMigration.cacheWrites.length, 1);
    assert.equal(beforeMigration.updates.length, 1);
    assert.equal(beforeMigration.context.syncFailures, 0);

    const stale = syncHarness({ publicationError: { code: '40001' } });
    await stale.run();
    assert.equal(stale.cacheWrites.length, 0);
    assert.equal(stale.updates.length, 0);
    assert.equal(stale.context.syncFailures, 1);
});

test('interday sync leaves the cached edition and player rows alone on an empty rollover response', async () => {
    const h = syncHarness({ leaderboard: { TotalCount: 0, Payload: [] } });
    await h.run();
    assert.equal(h.cacheWrites.length, 0);
    assert.equal(h.updates.length, 0);
    assert.equal(h.publications.length, 0);
    assert.equal(h.context.syncFailures, 1);
});

test('daily repair identity omissions force a refresh even when total points match',()=>{
    const current={...old,points:'14320',ranking_date:hit.ParticipantPoints.RankingDate,results_synced_at:new Date().toISOString()};
    assert.equal(results.needsResultsRefresh(current,hit),false);
    assert.equal(results.needsResultsRefresh({...current,ranking_participant_id:undefined},hit),true);
    assert.equal(results.needsResultsRefresh({...current,results_synced_at:'invalid',synced_at:null},hit),true);
    assert.equal(results.needsResultsRefresh({...current,results_synced_at:new Date(Date.now()-6*3600000).toISOString()},hit),true);
});

test('counted detail fetch paginates and rejects failures instead of substituting empty results',async()=>{
    const calls=[];const page=Array.from({length:100},()=>({EventPoint:{Points:10,Standing:1}}));
    const rows=await results.fetchCountedResults(201351,82,async url=>{calls.push(url);return {ok:true,json:async()=>({ParticipantWithPoints:{EventPoints:{Payload:calls.length===1?page:[]}}})};});
    assert.equal(rows.length,100);assert.equal(calls.length,2);assert.match(calls[1],/skip=100/);
    await assert.rejects(results.fetchCountedResults(201351,82,async()=>({ok:false,status:503}),async()=>{}),/503/);
    await assert.rejects(results.fetchCountedResults(201351,82,async()=>({ok:true,json:async()=>({})})),/Malformed/);
});

test('counted detail fetch retries timeouts with a fresh signal and keeps pagination intact', async () => {
    const calls = [], waits = [];
    const firstPage = Array.from({ length: 100 }, () => ({ EventPoint: { Points: 10 } }));
    const rows = await results.fetchCountedResults(201351, 82, async (url, { signal }) => {
        calls.push({ url, signal });
        if (calls.length === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        if (calls.length === 3) return { ok: false, status: 503 };
        return { ok: true, json: async () => ({ ParticipantWithPoints: { EventPoints: {
            Payload: calls.length === 2 ? firstPage : [{ EventPoint: { Points: 5 } }],
        } } }) };
    }, async (ms) => waits.push(ms));

    assert.equal(rows.length, 101);
    assert.equal(rows.reduce((sum, row) => sum + row.points, 0), 1005);
    assert.equal(calls.length, 4);
    assert.equal(calls[0].url, calls[1].url);
    assert.equal(calls[2].url, calls[3].url);
    assert.match(calls[2].url, /skip=100/);
    assert.equal(new Set(calls.map(call => call.signal)).size, 4);
    assert.deepEqual(waits, [1000, 1000]);
});

test('counted detail fetch bounds retries for temporary provider failures', async () => {
    for (const failure of [
        new DOMException('Timed out', 'TimeoutError'),
        new DOMException('Aborted', 'AbortError'),
        new TypeError('fetch failed'),
        ...[408, 429, 500, 502, 503, 504].map(status => ({ ok: false, status })),
    ]) {
        let calls = 0;
        const waits = [];
        await assert.rejects(results.fetchCountedResults(201351, 82, async () => {
            calls++;
            if (failure instanceof Error) throw failure;
            return failure;
        }, async (ms) => waits.push(ms)));
        assert.equal(calls, 3);
        assert.deepEqual(waits, [1000, 2000]);
    }
});

test('counted detail fetch does not retry permanent errors or invalid data', async () => {
    for (const response of [
        { ok: false, status: 400 },
        { ok: false, status: 401 },
        { ok: false, status: 404 },
        { ok: true, json: async () => ({}) },
        { ok: true, json: async () => { throw new SyntaxError('Invalid JSON'); } },
    ]) {
        let calls = 0;
        await assert.rejects(results.fetchCountedResults(201351, 82, async () => {
            calls++;
            return response;
        }, async () => assert.fail('Permanent errors must not be retried')));
        assert.equal(calls, 1);
    }
});

test('merging a category preserves uncovered ranking rows',()=>{
    const previous=results.findResultRanking([other,old],{orgId:15809,orgName:'SAPA ranking',age:82,type:3,ageLabel:'Men-Main'});
    assert.equal(previous,old);
    const updated=results.mergeResultRanking([other,old],previous,{...old,points:'14320'});
    assert.equal(updated.length,2);assert.equal(updated[0],other);assert.equal(updated[1].points,'14320');
});

function repairHarness({fail=false,skipDetails=false,playerOverrides={},extraPlayers=[]}={}) {
    const updates=[];
    const player={id:293,name:hit.Name,rankedin_id:hit.RankedinId,category:'Men',rankings:[old,other],...playerOverrides};
    const query={select(){return this;},eq(){return this;},not(){return this;},order(){return this;},async range(){return {data:[player,...extraPlayers]};},async maybeSingle(){return {data:player};},delete(){return {in:async()=>({})};},update(patch){updates.push(patch);return this;}};
    const source=fs.readFileSync(new URL('../scripts/repairAllPlayerRankings.js',import.meta.url),'utf8');
    const code=source.slice(source.indexOf('async function run()'),source.indexOf('\nrun().catch'));
    const context={...results,...links,process:{argv:['node','repair',...(skipDetails?['--skip-details']:[])],stdout:{write(){}},exitCode:undefined},console:{log(){},warn(){},error(){}},supabase:{from:()=>query},Date,
        LISTS:[{orgId:15809,orgName:'SAPA ranking',type:3,age:82,ageLabel:'Men-Main',match:'Men-Doubles'}],
        fetchList:async()=>[hit],sleep:async()=>{},keepUncoveredRows:rows=>rows.filter(row=>row.org!=='SAPA ranking'),
        findPreferredRanking,rankingRowKey:row=>`${row.org}|${row.age_group}|${row.match_type}`,
        fetchCountedResults:async()=>{if(fail)throw new Error('Provider unavailable');return [{name:'Nationals',points:2600}];},
    };
    vm.createContext(context);vm.runInContext(code,context);
    return {updates,context,run:()=>context.run()};
}

test('daily repair retains the participant identity and existing details when explicitly skipping details',async()=>{
    const h=repairHarness({skipDetails:true});await h.run();
    const ranking=h.updates[0].rankings.find(row=>row.org==='SAPA ranking');
    assert.equal(ranking.ranking_participant_id,201351);assert.equal(ranking.details,old.details);
});

test('daily repair reports partial failures and never wipes a player on provider failure',async()=>{
    const h=repairHarness({fail:true});await h.run();
    assert.equal(h.updates.length,0);assert.equal(h.context.process.exitCode,1);
});

test('daily repair rounds decimal preferred points for the integer column and preserves the ranking', async () => {
    for (const [points, expected] of [['302.84', 303], ['142.623', 143], ['204.11', 204]]) {
        const preferred = { org: 'Club ranking', age_group: 'Men-Main', match_type: 'Men-Doubles', rank: '8', points };
        const preference = 'Club ranking|Men-Main|Men-Doubles';
        const h = repairHarness({ playerOverrides: { rankings: [old, preferred], preferred_ranking: preference } });
        await h.run();
        assert.equal(h.updates.length, 1);
        const patch = h.updates[0];
        assert.equal(patch.points, expected);
        assert.ok(Number.isInteger(patch.points));
        assert.equal(patch.rankings[0], preferred);
        assert.equal(patch.rankings[0].points, points);
        assert.equal(patch.rank_label, '8');
        assert.equal(patch.active_ranking_label, 'Club ranking - Men-Main');
        assert.equal(patch.preferred_ranking, undefined);
        assert.equal(h.context.process.exitCode, undefined);
    }
});
