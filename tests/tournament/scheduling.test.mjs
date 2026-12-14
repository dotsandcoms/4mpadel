import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleTournament } from '../../sandbox/tournament-manager/data.js';
import { generateTournamentSchedule, tournamentFixtures, localTime, localDay, scheduleIssues } from '../../src/utils/tournament/scheduling.js';
import { generateDivisionDraw } from '../../src/utils/tournament/draws.js';
import { tournamentWorkflow } from '../../src/utils/tournament/workflow.js';
import { generateKnockoutDraft } from '../../src/utils/nativeDrawGenerator.js';
import { persistableDraft } from '../../src/pages/admin-preview/tournament/utils/tournament/draws.js';
import {
    generateTournamentSchedule as generateAdminSchedule,
    scheduleIssues as adminScheduleIssues,
    tournamentFixtures as adminFixtures,
    tournamentPlanningRounds,
} from '../../src/pages/admin-preview/tournament/utils/tournament/scheduling.js';

test('all divisions must be published before auto scheduling', () => {
 const d=sampleTournament(); d.draws[1].status='draft';
 assert.throws(()=>generateTournamentSchedule(d,d.settings),/publish/);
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


const planningKey = match => `${match.draw_id}:${match.stage}:${match.round_number}`;

function twoTeamAdminSchedule(divisionCount = 2) {
    const data = sampleTournament();
    data.divisions = data.divisions.slice(0, divisionCount);
    data.draws = data.draws.slice(0, divisionCount);
    data.matches = data.draws.map(draw => {
        const [first, second] = data.entries.filter(entry => entry.draw_id === draw.id);
        return { id: crypto.randomUUID(), draw_id: draw.id, stage: 'knockout', round_label: 'Final',
            round_number: 1, bracket_position: 1, status: 'pending', entry_one_id: first.id, entry_two_id: second.id };
    });
    data.settings.finalsTime = '';
    data.playDays = data.playDays.map(day => ({ ...day, courts_count: 1 }));
    return data;
}

test('admin round planning lists each eligible division round once and preserves qualifier round keys', () => {
    const data = sampleTournament();
    const draw = data.draws[0];
    const opening = adminFixtures(data).filter(match => match.draw_id === draw.id && match.round_number === 1);
    const otherOpening = adminFixtures(data).find(match => match.draw_id === data.draws[1].id && match.round_number === 1);
    const planningFixtures = [
        ...opening.map((match, i) => ({ ...match, ...[
            {}, { status: 'in_progress', actual_start: '2026-10-21T06:00:00Z' },
            { automatic_placement: true }, { status: 'completed' },
        ][i] })),
        otherOpening,
        { ...otherOpening, id: 'rotation', draw_id: 'rotation', format: 'americano' },
    ];
    assert.deepEqual(tournamentPlanningRounds(planningFixtures, data.divisions, { [opening[0].id]: true }),
        [{ key: planningKey(otherOpening), divisionName: data.divisions[1].name,
            label: otherOpening.round_label, matchCount: 1 }]);
    const plate = { ...otherOpening, id: 'silver-match', draw_id: 'silver-draw', draw_kind: 'silver', round_label: 'Final' };
    assert.deepEqual(tournamentPlanningRounds([plate], data.divisions),
        [{ key: planningKey(plate), divisionName: data.divisions[1].name, label: 'Silver · Final', matchCount: 1 }]);

    const groups = generateDivisionDraw(data, draw.division_id, { format: 'group_knockout', groups: 2, advancers: 2 },
        data.confirmations[0].review);
    Object.assign(draw, { format: 'group_knockout', group_count: 2, advancers_per_group: 2 });
    data.matches = [...data.matches.filter(match => match.draw_id !== draw.id),
        ...groups.matches.map(match => ({ ...match, draw_id: draw.id }))];
    data.entries = [...data.entries.filter(entry => entry.draw_id !== draw.id),
        ...groups.entries.map(entry => ({ ...entry, draw_id: draw.id }))];
    const provisional = adminFixtures(data).find(match => match.draw_id === draw.id && match.virtual && match.round_number === 1);
    const provisionalRound = tournamentPlanningRounds(adminFixtures(data), data.divisions)
        .find(round => round.key === planningKey(provisional));
    assert.equal(provisionalRound.matchCount, 2);
    const qualifiers = data.entries.filter(entry => entry.draw_id === draw.id).slice(0, 4);
    const elimination = persistableDraft(generateKnockoutDraft(qualifiers), 'knockout');
    data.entries.push(...elimination.entries.map(entry => ({ ...entry, draw_id: draw.id })));
    data.matches.push(...elimination.matches.map(match => ({ ...match, draw_id: draw.id })));
    const realRound = tournamentPlanningRounds(adminFixtures(data), data.divisions)
        .find(round => round.key === provisionalRound.key);
    assert.deepEqual(realRound, provisionalRound);
});

test('admin round day and earliest time constrain movable matches and preserve a pinned booking', () => {
    const data = sampleTournament();
    const baseline = generateAdminSchedule(data, data.settings);
    const opening = baseline.fixtures.filter(match => match.draw_id === data.draws[0].id && match.round_number === 1);
    const pin = { ...baseline.assignments[opening[0].id], pinned: true };
    const pinned = { [opening[0].id]: pin };
    const result = generateAdminSchedule(data, data.settings, pinned,
        [{ key: planningKey(opening[0]), playDate: '2026-10-22', earliestTime: '11:30' }]);
    assert.deepEqual(result.assignments[opening[0].id], pin);
    for (const match of opening.slice(1)) {
        const booking = result.assignments[match.id];
        assert.equal(localDay(booking.scheduled_start), '2026-10-22');
        assert.ok(localTime(booking.scheduled_start) >= '11:30');
    }
    assert.deepEqual(adminScheduleIssues({ ...result, playDays: data.playDays }), []);
});

test('admin time-only floor applies on the next available day and ordered priority receives the first court', () => {
    const data = twoTeamAdminSchedule();
    const rounds = tournamentPlanningRounds(adminFixtures(data), data.divisions);
    const first = data.matches.find(match => planningKey(match) === rounds[0].key);
    const second = data.matches.find(match => planningKey(match) === rounds[1].key);
    const baseline = generateAdminSchedule(data, data.settings);
    assert.ok(Date.parse(baseline.assignments[first.id].scheduled_start) < Date.parse(baseline.assignments[second.id].scheduled_start));

    data.playDays[0].end_time = '10:00';
    const result = generateAdminSchedule(data, data.settings, {}, [
        { key: rounds[1].key, earliestTime: '11:15' },
        { key: rounds[0].key, playDate: '', earliestTime: '11:15' },
    ]);
    const prioritized = result.assignments[second.id];
    assert.equal(localDay(prioritized.scheduled_start), '2026-10-22');
    assert.equal(localTime(prioritized.scheduled_start), '11:15');
    assert.ok(Date.parse(prioritized.scheduled_start) < Date.parse(result.assignments[first.id].scheduled_start));
});

test('admin round priority follows feeder dependencies and rejects incompatible selected days', () => {
    const data = sampleTournament();
    data.settings.finalsTime = '';
    const fixtures = adminFixtures(data);
    const final = fixtures.find(match => match.draw_id === data.draws[0].id && match.final);
    const opening = fixtures.find(match => match.draw_id === final.draw_id && match.round_number === 1);
    const plan = [{ key: planningKey(final) }, { key: planningKey(opening), playDate: '2026-10-22' }];
    const result = generateAdminSchedule(data, data.settings, {}, plan);
    assert.equal(localDay(result.assignments[final.id].scheduled_start), '2026-10-22');
    for (const feederId of final.dependency_ids) {
        assert.ok(Date.parse(result.assignments[final.id].scheduled_start)
            >= Date.parse(result.assignments[feederId].scheduled_end) + 10 * 60_000);
    }
    assert.throws(() => generateAdminSchedule(data, data.settings, {},
        [{ ...plan[0], playDate: '2026-10-21' }, plan[1]]), /Quarterfinals is planned for 2026-10-22, but it feeds a later round planned for 2026-10-21/);
});

test('admin reserves a tight selected day for an entire feeder path before giving courts to flexible matches', () => {
    const data = twoTeamAdminSchedule();
    const [flexibleDraw, datedDraw] = data.draws;
    const entrants = data.entries.filter(entry => entry.draw_id === datedDraw.id).slice(0, 4);
    const bracket = persistableDraft(generateKnockoutDraft(entrants), 'knockout');
    data.entries = [...data.entries.filter(entry => entry.draw_id !== datedDraw.id),
        ...bracket.entries.map(entry => ({ ...entry, draw_id: datedDraw.id }))];
    data.matches = [...data.matches.filter(match => match.draw_id !== datedDraw.id),
        ...bracket.matches.map(match => ({ ...match, draw_id: datedDraw.id }))];
    data.playDays[0].end_time = '11:10';
    const fixtures = adminFixtures(data);
    const flexible = fixtures.find(match => match.draw_id === flexibleDraw.id);
    const dated = fixtures.find(match => match.draw_id === datedDraw.id && match.final);
    const result = generateAdminSchedule(data, data.settings, {}, [
        { key: planningKey(flexible) }, { key: planningKey(dated), playDate: '2026-10-21' },
    ]);
    assert.equal(localDay(result.assignments[flexible.id].scheduled_start), '2026-10-22');
    assert.equal(localDay(result.assignments[dated.id].scheduled_start), '2026-10-21');
    for (const feederId of dated.dependency_ids) {
        assert.equal(localDay(result.assignments[feederId].scheduled_start), '2026-10-21');
    }
    assert.deepEqual(adminScheduleIssues({ ...result, playDays: data.playDays }), []);
});

test('admin rejects stale rounds, invalid dates and times, and conflicting named finals anchors', () => {
    const data = sampleTournament();
    const final = adminFixtures(data).find(match => match.final && match.draw_id === data.draws[0].id);
    const key = planningKey(final);
    assert.throws(() => generateAdminSchedule(data, data.settings, {}, [{ key: 'removed-round' }]), /available rounds changed/);
    assert.throws(() => generateAdminSchedule(data, data.settings, {}, [{ key, earliestTime: '24:00' }]), /valid earliest start/);
    assert.throws(() => generateAdminSchedule(data, data.settings, {}, [{ key, playDate: '2026-10-20' }]), /active playing day/);
    assert.throws(() => generateAdminSchedule(data, data.settings, {}, [{ key, playDate: '2026-10-21' }]),
        /round plan conflicts with the reserved final/);
    assert.throws(() => generateAdminSchedule(data, data.settings, {}, [{ key, earliestTime: '17:10' }]),
        /round plan conflicts with the reserved final/);
});
