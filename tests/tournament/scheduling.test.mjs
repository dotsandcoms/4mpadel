import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleTournament } from '../../sandbox/tournament-manager/data.js';
import { generateTournamentSchedule, tournamentFixtures, localTime, localDay, scheduleIssues } from '../../src/utils/tournament/scheduling.js';
import { generateDivisionDraw } from '../../src/utils/tournament/draws.js';
import { tournamentWorkflow } from '../../src/utils/tournament/workflow.js';
import { generateTournamentSchedule as generateAdminSchedule, scheduleIssues as adminScheduleIssues } from '../../src/pages/admin-preview/tournament/utils/tournament/scheduling.js';
import { tournamentWorkflow as adminTournamentWorkflow } from '../../src/pages/admin-preview/tournament/utils/tournament/workflow.js';

test('all divisions must be published before auto scheduling', () => {
 const d=sampleTournament(); d.draws[1].status='draft';
 assert.throws(()=>generateTournamentSchedule(d,d.settings),/publish/);
});

test('New Admin plans courts from reviewed private draws only with the server contract', () => {
    const data = sampleTournament();
    data.draws[1].status = 'draft';
    assert.equal(adminTournamentWorkflow(data).canPlanSchedule, false);
    assert.throws(() => generateAdminSchedule(data, data.settings), /publish/);

    data.privateSchedulePlanning = true;
    assert.equal(adminTournamentWorkflow(data).canPlanSchedule, false);

    data.privateScheduleBlockers = [{ divisionId: data.draws[1].division_id, reason: 'refresh-draft' }];
    assert.equal(adminTournamentWorkflow(data).canPlanSchedule, false);
    assert.throws(() => generateAdminSchedule(data, data.settings), /save a fresh draw/);

    data.privateScheduleBlockers = [];
    const workflow = adminTournamentWorkflow(data);
    assert.equal(workflow.canPlanSchedule, true);
    assert.equal(workflow.ready, false);
    assert.equal(workflow.next.workspace, 'schedule');
    assert.equal(Object.keys(generateAdminSchedule(data, data.settings).assignments).length, 21);
    assert.equal(data.draws[1].status, 'draft');
    assert.equal(adminTournamentWorkflow({ ...data, divisions: [] }).canPlanSchedule, false);
});
test('whole tournament fits, with requested final programme and no conflicts', () => {
 const d=sampleTournament(), p=generateTournamentSchedule(d,d.settings);
 assert.equal(Object.keys(p.assignments).length,21);
 assert.deepEqual(scheduleIssues({...p,playDays:d.playDays}),[]);
 for(const f of p.fixtures.filter(f=>f.final)) {
  const a=p.assignments[f.id],role=d.settings.divisionRoles[f.division_id];
  assert.equal(localDay(a.scheduled_start),'2026-10-23');
  assert.equal(localTime(a.scheduled_start),role==='mens_open'?'18:00':'17:00');
  assert.equal(a.court_name,role==='mens_advanced'?'Court 2':'Court 1');
 }
});
test('impossible centre-court programme is not silently moved',()=>{
 const d=sampleTournament();d.playDays.at(-1).end_time='18:00';
 assert.throws(()=>generateTournamentSchedule(d,d.settings),/finals programme has not been moved/);
});
test('valid manually pinned bookings survive regeneration',()=>{
 const d=sampleTournament(),p=generateTournamentSchedule(d,d.settings),f=p.fixtures.find(f=>f.round_number===1);
 const pin={...p.assignments[f.id],pinned:true};
 assert.deepEqual(generateTournamentSchedule(d,d.settings,{[f.id]:pin}).assignments[f.id],pin);
});

test('New Admin drops a pinned reservation when a pairing becomes an automatic advance', () => {
    const data = sampleTournament();
    const original = generateAdminSchedule(data, data.settings);
    const [advanced, played, playable] = data.matches.filter(match => match.round_number === 1);
    const pins = Object.fromEntries([advanced, played, playable].map(match => [match.id, {
        ...original.assignments[match.id], pinned: true,
    }]));
    Object.assign(advanced, { status: 'walkover', winner_entry_id: advanced.entry_one_id, entry_two_id: null });
    Object.assign(played, original.assignments[played.id], { status: 'completed', winner_entry_id: played.entry_one_id });

    const rebuilt = generateAdminSchedule(data, data.settings, pins);
    assert.equal(rebuilt.assignments[advanced.id], undefined);
    assert.deepEqual(rebuilt.assignments[played.id], pins[played.id]);
    assert.deepEqual(rebuilt.assignments[playable.id], pins[playable.id]);
    assert.deepEqual(scheduleIssues({ ...rebuilt, playDays: data.playDays }), []);
});

test('New Admin checks a precise booking against the saved rest and match duration', () => {
    const fixtures = [
        { id: 'first', label: 'Opening match', status: 'scheduled', players: ['shared-player'] },
        { id: 'second', label: 'Next match', status: 'scheduled', players: ['shared-player'], match_duration_minutes: 45 },
    ];
    const playDays = [{ play_date: '2035-01-21', start_time: '08:00', end_time: '20:00', courts_count: 2, is_active: true, minimum_break_minutes: 20 }];
    const settings = { rest: 10 };
    const assignments = {
        first: { court_name: 'Court 1', scheduled_start: '2035-01-21T08:00:00Z', scheduled_end: '2035-01-21T08:45:00Z' },
        second: { court_name: 'Court 2', scheduled_start: '2035-01-21T09:00:00Z', scheduled_end: '2035-01-21T09:45:00Z' },
    };
    assert.match(adminScheduleIssues({ fixtures, assignments, playDays, settings })[0], /insufficient rest/);
    assignments.second.scheduled_start = '2035-01-21T09:05:00Z';
    assert.match(adminScheduleIssues({ fixtures, assignments, playDays, settings })[0], /minimum match duration/);
    assignments.second.scheduled_end = '2035-01-21T09:50:00Z';
    assert.deepEqual(adminScheduleIssues({ fixtures, assignments, playDays, settings }), []);
});
test('inactive divisions do not add matches to scheduling',()=>{
 const d=sampleTournament();d.divisions[2].is_active=false;d.draws[2].status='draft';
 assert.equal(generateTournamentSchedule(d,d.settings).fixtures.length,14);
});
test('other finals can use a single centre court',()=>{
 const d=sampleTournament();d.divisions=d.divisions.slice(0,1);d.divisions[0].name='Mixed Open';d.settings.divisionRoles={[d.divisions[0].id]:'other'};d.playDays.forEach(day=>day.courts_count=1);
 assert.equal(localTime(Object.values(generateTournamentSchedule(d,d.settings).assignments).at(0).scheduled_start),'17:00');
});
test('group matches have unique identities and elimination capacity is reserved',()=>{
 const d=sampleTournament(),v=d.divisions[0],c=d.confirmations[0];
 const draft=generateDivisionDraw(d,v.id,{format:'group_knockout',groups:2,advancers:2},c.review);
 assert.equal(new Set(draft.matches.map(m=>m.id)).size,draft.matches.length);
 assert.equal(new Set(draft.matches.map(m=>m.key)).size,draft.matches.length);
 const draw=d.draws[0];Object.assign(draw,{format:'group_knockout',group_count:2,advancers_per_group:2});
 d.matches=[...d.matches.filter(m=>m.draw_id!==draw.id),...draft.matches.map(m=>({...m,draw_id:draw.id}))];
 d.entries=[...d.entries.filter(e=>e.draw_id!==draw.id),...draft.entries.map(e=>({...e,draw_id:draw.id}))];
 const fs=tournamentFixtures(d).filter(f=>f.draw_id===draw.id);
 assert.equal(fs.filter(f=>f.virtual).length,3);
 d.matches.filter(m=>m.draw_id===draw.id).forEach(m=>m.status='completed');
 assert.equal(tournamentWorkflow(d).rows[0].complete,false);
});

test('shared players across divisions cannot be double booked in the finals',()=>{
 const d=sampleTournament(),one=d.entries.find(e=>e.draw_id===d.draws[0].id),two=d.entries.find(e=>e.draw_id===d.draws[2].id);
 two.player_one_id=one.player_one_id;two.snapshot.registration_email=one.snapshot.registration_email;
 assert.throws(()=>generateTournamentSchedule(d,d.settings),/Cannot place.*final/);
});
test('earliest-start restrictions are honored without moving finals',()=>{
 const d=sampleTournament(),first=d.matches.find(m=>m.round_number===1);
 first.not_before='2026-10-22T06:00:00Z';
 const p=generateTournamentSchedule(d,d.settings);
 assert.ok(Date.parse(p.assignments[first.id].scheduled_start)>=Date.parse(first.not_before));
});
test('final roles cannot be accidentally assigned to two active divisions',()=>{
 const d=sampleTournament();d.settings.divisionRoles[d.divisions[1].id]='ladies_open';
 assert.throws(()=>generateTournamentSchedule(d,d.settings),/only one active division/);
});

test('division final overrides resolve shared-player finals without moving other anchors',()=>{
 const d=sampleTournament(),one=d.entries.find(e=>e.draw_id===d.draws[0].id),two=d.entries.find(e=>e.draw_id===d.draws[2].id);
 two.player_one_id=one.player_one_id;two.snapshot.registration_email=one.snapshot.registration_email;
 d.settings.divisionFinalTimes={[d.divisions[2].id]:'15:50'};
 const p=generateTournamentSchedule(d,d.settings);
 const advanced=p.fixtures.find(f=>f.final&&f.division_id===d.divisions[2].id);
 assert.equal(localTime(p.assignments[advanced.id].scheduled_start),'15:50');
 assert.deepEqual(scheduleIssues({...p,playDays:d.playDays}),[]);
});
test('division duration overrides retain explicit match minimums',()=>{
 const d=sampleTournament();d.settings.divisionDurations={[d.divisions[0].id]:20};
 const first=d.matches.find(m=>m.draw_id===d.draws[0].id&&m.round_number===1);first.match_duration_minutes=45;
 const p=generateTournamentSchedule(d,d.settings);
 const elapsed=id=>(Date.parse(p.assignments[id].scheduled_end)-Date.parse(p.assignments[id].scheduled_start))/60000;
 assert.equal(elapsed(first.id),45);
 const final=p.fixtures.find(f=>f.final&&f.division_id===d.divisions[0].id);assert.equal(elapsed(final.id),20);
});

test('ranked provisional placement bookings retain only playable slots and their real feeder waits', async () => {
 const { tournamentFixtures: nextAdminFixtures } = await import('../../src/pages/admin-preview/tournament/utils/tournament/scheduling.js');
 const draw = { id:'group-stage',division_id:'division',format:'group_knockout',status:'published',group_count:2,advancers_per_group:1 };
 const entries = Array.from({length:5}, (_, i) => ({id:'team-'+i,draw_id:draw.id,group_id:i<3?'ga':'gb'}));
 const matches = [{ id:'group-result', draw_id:draw.id, stage:'group', status:'scheduled' }];
 const future = settings => {
  const data = {draws:[{...draw,scoring_rules:settings}],entries,matches};
  const reference = tournamentFixtures(data).filter(row => row.virtual);
  assert.deepEqual(nextAdminFixtures(data).filter(row => row.virtual), reference);
  return reference;
 };
 const best = future({plate_mode:'double',playoff_mode:'top4',qualification:{mode:'best_placed',extras:1}});
 assert.equal(best.length,4);
 assert.equal(best.find(row => row.stage==='placement').status, 'bye');
 const all = future({plate_mode:['places_7_8'],playoff_mode:'top4',qualification:{mode:'all'}});
 assert.equal(all.filter(row => row.stage==='knockout').length,7);
 assert.equal(all.find(row => row.key==='places_7_8_r1_m1').status,'bye');
 assert.ok(all.some(row => row.stage==='placement' && row.key==='places_3_4_r1_m1' && row.status==='pending'));
 const semifinals = all.filter(row => row.round_number === 2);
 assert.ok(semifinals.every(row => row.dependency_ids.every(id => id === 'group-result' || all.some(feeder => feeder.id===id && feeder.status==='pending'))));
});
