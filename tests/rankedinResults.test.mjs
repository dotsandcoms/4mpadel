import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchRankedinPointSnapshot, resolveResultIdentity, fetchTrophyHistories, countTournamentWins, refreshResultRanking, readPlayerRankingResultViews } from '../src/utils/rankedinResults.js';

const event = (name, date, points, id, place = 1, type = 4) => ({ EventName: name, EventUrl: `/en/tournament/${id}/event`, EventPoint: { Date: date, EventName: `${name} | Class: Men's Open`, Points: points, Standing: place, EventType: type } });
const rows = [
  event('Growthpoint SA Nationals 2026 - Open','18/10/2026',2600,75314),
  event('The Cape Town Open- CHANGAN SA GRAND TOUR','20/09/2026',1500,74466),
  event('The Pretoria Major','16/08/2026',2600,3),
  event('SA Grand Open - SAPA 1500 Super Gold','05/07/2026',900,4,2),
  event('SAPA 1000 GOLD Tournament @ VAPC LONEHILL','21/06/2026',1000,5),
  event('Pretoria P1 Wild Card tournament','14/06/2026',1560,6,2),
  event('Padel 365 SAPA Cape Town Major','19/04/2026',1560,7,2),
  event('BROLL KCC CUP - SAPA 2000 MAJOR JHB','29/03/2026',2600,8),
];
const payload = (events = rows) => ({ ParticipantWithPoints: { Participant: { Id:201351 }, ParticipantPoints: { AgeGroup:82,Points:14320,Standing:1 }, EventPoints: { Payload:events } } });
const response = value => ({ok:true,json:async()=>value});

test('website Best 8 retains all provider results in date order, including September second',async()=>{
  const snapshot=await fetchRankedinPointSnapshot(201351,82,false,async()=>response(payload()));
  assert.equal(snapshot.details.length,8);assert.equal(snapshot.points,14320);assert.equal(snapshot.rank,1);
  assert.equal(snapshot.details[1].date,'20/09/2026');assert.equal(snapshot.details[1].points,1500);
  assert.deepEqual(snapshot.details.map(row=>row.date),rows.map(row=>row.EventPoint.Date));
  assert.equal(snapshot.details.reduce((sum,row)=>sum+row.points,0),14320);
  const proportional=await fetchRankedinPointSnapshot(201351,82,false,async()=>response(payload([...rows,event('League contribution','28/03/2026',10,9,1,3)])));
  assert.equal(proportional.details.length,9);
});

test('fresh results bypass browser caching, coalesce concurrent requests and refresh after completion',async()=>{
  let calls=0;
  const live=async(_url,options)=>{calls++;assert.equal(options.cache,'no-store');return response(payload());};
  await Promise.all([fetchRankedinPointSnapshot(201351,82,false,live),fetchRankedinPointSnapshot(201351,82,false,live)]);
  assert.equal(calls,1);await fetchRankedinPointSnapshot(201351,82,false,live);assert.equal(calls,2);
});

test('all histories paginate and provider failures cannot masquerade as empty results',async()=>{
  const urls=[];
  const all=await fetchRankedinPointSnapshot(201351,82,true,async url=>{urls.push(url);return response(payload(urls.length===1?Array.from({length:100},()=>rows[0]):[rows[1]]));});
  assert.equal(all.details.length,101);assert.match(urls[1],/skip=100/);
  for(const live of [async()=>({ok:false,status:503}),async()=>response({}),async()=>{throw new Error('offline');}])await assert.rejects(fetchRankedinPointSnapshot(201351,82,false,live));
});

test('participant and category mismatches are rejected',async()=>{
  await assert.rejects(fetchRankedinPointSnapshot(999,82,false,async()=>response(payload())),/different participant/);
  await assert.rejects(fetchRankedinPointSnapshot(201351,83,false,async()=>response(payload())),/different category/);
});

test('missing IDs recover through the exact RankedIn identity without name substitution',async()=>{
  const ranking={org:'SAPA ranking',age_group_id:82,ranking_type:3};
  const live=async url=>{assert.match(url,/rankingId=15809&rankingType=3&ageGroup=82/);return response({Payload:[{Name:'Same name',RankedinId:'Rwrong',Participant:{Id:10}},{Name:'Same name',RankedinId:'R000258011',Participant:{Id:201351}}]});};
  assert.equal((await resolveResultIdentity(ranking,'R000258011',live)).participant,'201351');
  await assert.rejects(resolveResultIdentity(ranking,'Rmissing',live),/not linked/);
});

test('trophies use full histories across organisations and classify duplicate calendar rows correctly',async()=>{
  const live=async url=>{assert.match(url,/showAll=true/);const data=payload([...rows,event('Uncounted Silver win','01/02/2026',250,9),event('Team league','01/01/2026',200,10,1,3)]);delete data.ParticipantWithPoints.Participant;return response(data);};
  const histories=await fetchTrophyHistories([{org:'SAPA ranking',ranking_participant_id:201351,age_group_id:82,details:[]},{org:'Broll Pro Tour',ranking_participant_id:201436,age_group_id:82}],null,live);
  const counts=countTournamentWins(histories,[{rankedin_id:75314,sapa_status:'Major'},{rankedin_id:74466,sapa_status:'None'},{rankedin_id:74466,sapa_status:'Super Gold'}]);
  assert.deepEqual(counts,{Major:3,'Super Gold':1,Gold:1,Silver:1});
});

test('refreshing a saved ranking updates its total and details without changing the input',async()=>{
  const saved={org:'SAPA ranking',ranking_participant_id:201351,age_group_id:82,points:'12620',details:[]};
  const fresh=await refreshResultRanking(saved,'R000258011',false,async()=>response(payload()));
  assert.equal(fresh.points,14320);assert.equal(fresh.details[1].date,'20/09/2026');assert.equal(saved.points,'12620');assert.equal(saved.details.length,0);
});

const archivedScope = {org:'SAPA ranking',ranking_participant_id:201351,age_group_id:82,ranking_type:3,points:100};
const countedGame = {date:'2026-11-01',name:'Verified Major',class:'Open',place:'1',event_type:'tournament',points:300,eventId:'77'};
const extraGame = {date:'2026-10-25',name:'Verified Silver',class:'Advanced',place:'1',event_type:'tournament',points:200,eventId:'66'};
const edition = {version:1,coverage:'complete-provider-feed',edition:'2026-11-30',providerId:'R000258011',participantId:'201351',organisationId:'15809',
  ageGroup:82,rankingType:3,rank:4,points:300,bestCount:1,allCount:2,best8:[countedGame],allResults:[countedGame,extraGame]};

test('the web views and trophy history share one exact verified player edition', async () => {
  const reads = [];
  const options = {playerId:42,archiveReads:new Map(),client:{async rpc(name,args){reads.push([name,args]);return {data:edition};}}};
  const provider = () => assert.fail('A verified edition must not request provider results');
  const [views, ranking, history] = await Promise.all([
    readPlayerRankingResultViews(archivedScope,'R000258011',provider,options),
    refreshResultRanking(archivedScope,'R000258011',false,provider,options),
    fetchTrophyHistories([archivedScope],'R000258011',provider,options),
  ]);
  assert.deepEqual(reads,[['get_public_player_ranking_results',{p_provider_id:'R000258011',p_participant_id:'201351',p_organisation_id:'15809',
    p_age_group:82,p_ranking_type:3,p_player_id:'42'}]]);
  assert.deepEqual(views,{edition:'2026-11-30',points:300,rank:4,counted:[countedGame],all:[countedGame,extraGame]});
  assert.equal(ranking.verifiedResultEdition,views.edition);
  assert.deepEqual(ranking.details,views.counted);
  assert.deepEqual(history[0].details,views.all);
  assert.deepEqual(countTournamentWins(history,[]),{Major:1,Silver:1});
});

test('missing archive coverage uses the provider and a rejected receipt stops the read', async () => {
  const provider = async () => response(payload());
  for (const archive of [{data:null},{data:null,error:{code:'PGRST202'}}]) {
    const legacy = await readPlayerRankingResultViews(archivedScope,'R000258011',provider,{client:{async rpc(){return archive;}}});
    assert.equal(legacy.edition,null);
    assert.equal(legacy.points,14320);
    assert.equal(legacy.all.length,8);
  }
  const disabledProvider = () => assert.fail('Denied or invalid receipts must not use the provider');
  for (const invalid of [{data:{...edition,ageGroup:83}},{data:null,error:{code:'42501'}}]) {
    await assert.rejects(readPlayerRankingResultViews(archivedScope,'R000258011',disabledProvider,{client:{async rpc(){return invalid;}}}),/ranking results/);
  }
  const broll = {...archivedScope,org:'Broll Pro Tour'};
  const result = await refreshResultRanking(broll,'R000258011',false,provider,{client:{async rpc(){assert.fail('Unlinked non-SAPA scope is ineligible');}}});
  assert.equal(result.points,14320);
});
