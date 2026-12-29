import assert from 'node:assert/strict';
import test from 'node:test';
import {
    generateTournamentSchedule, localTime, planAutomaticSchedule, scheduleIssues, tournamentFixtures,
} from '../../src/pages/admin-preview/tournament/utils/tournament/scheduling.js';

const date = '2034-10-03';
const stamp = time => date + 'T' + time + '+02:00';
const booking = (start, end, court = 'Court 1') => ({
    scheduled_start: stamp(start), scheduled_end: stamp(end), court_name: court,
});
const settings = { duration: 60, rest: 10, stageDurations: { group: 15, r2: 15, r1: 15 } };
const base = () => ({
    divisions: [{ id: 'open', name: 'Open' }], settings,
    draws: [{ id: 'd', division_id: 'open', draw_kind: 'main', format: 'group_knockout', status: 'published',
        group_count: 2, advancers_per_group: 2, scoring_rules: { playoff_mode: 'top4' } }],
    entries: ['a', 'b', 'c', 'd'].map(id => ({ id, player_one_id: id, team_name: id })),
    matches: ['a', 'c'].map((id, i) => ({
        id, group_id: id, draw_id: 'd', stage: 'group', round_number: 1, bracket_position: i + 1,
        entry_one_id: id, entry_two_id: i ? 'd' : 'b', status: 'pending',
    })),
    playDays: [{ play_date: date, start_time: '09:00', end_time: '10:30', courts_count: 2, is_active: true }],
});
const third = 'd:future:placement-3-4';
const final = 'd:future:r2-m1';
const firstSemi = 'd:future:r1-m1';
const thirdPlan = [{ key: 'd:knockout:2' }, { key: 'd:placement:2', earliestTime: '09:00' }];

test('a 15 minute final estimate covers the third-place playoff, including its round start and rest', () => {
    const data = base();
    const { plan, finish, count } = planAutomaticSchedule(data, settings, {}, thirdPlan);
    assert.equal(count, 6);
    assert.equal(localTime(finish), '10:30');
    assert.deepEqual(plan.extensions, {});
    assert.equal(localTime(plan.assignments[third].scheduled_start), '10:15');
    assert.equal(localTime(plan.assignments[third].scheduled_end), '10:30');
    assert.deepEqual(scheduleIssues({ ...plan, playDays: data.playDays }), []);
    assert.equal(data.playDays[0].end_time, '10:30');
});

test('use other confirmed playing days first, otherwise extend just the constrained day and never shorten rest', () => {
    const data = base();
    data.playDays[0].end_time = '10:00';
    data.playDays.push({ ...data.playDays[0], play_date: '2034-10-04' });
    const { plan } = planAutomaticSchedule(data, settings, {}, thirdPlan);
    assert.deepEqual(plan.extensions, {});
    assert.equal(plan.assignments[third].scheduled_start.slice(0, 10), '2034-10-04');
    const constrained = planAutomaticSchedule(data, settings, {}, [{ ...thirdPlan[1], playDate: date }]);
    assert.equal(constrained.plan.assignments[third].scheduled_start.slice(0, 10), date);
    data.settings = { ...settings, divisionDays: { open: [date] }, rest: 12 };
    const restricted = planAutomaticSchedule(data, settings, {}, thirdPlan);
    assert.deepEqual(restricted.plan.extensions, { [date]: '10:36' });
    assert.equal(restricted.plan.settings.rest, 12);
    assert.equal(data.playDays[0].end_time, '10:00');
    assert.throws(() => generateTournamentSchedule(data, data.settings, {}, thirdPlan), /Not enough court time/);
});

function delayed() {
    const data = base();
    const { assignments } = generateTournamentSchedule(data, settings);
    data.schedule = { status: 'published', assignments };
    data.matches = data.matches.map(m => ({ ...m, ...assignments[m.id], status: 'completed',
        actual_finish: stamp(m.id === 'a' ? '09:17:01' : '09:15:00') }));
    return data;
}

test('repair an overrun from the actual finish, keeping the played bookings and cascading to both finals', () => {
    const data = delayed();
    const before = structuredClone(data);
    const issues = scheduleIssues({ fixtures: tournamentFixtures(data), assignments: data.schedule.assignments,
        playDays: data.playDays, settings });
    assert.ok(issues.some(message => message.includes('09:28')));
    const { plan, changes } = planAutomaticSchedule(data, settings, {}, [], Date.parse(stamp('09:18')));
    assert.equal(changes.length, 4);
    assert.equal(localTime(plan.assignments[firstSemi].scheduled_start), '09:28');
    assert.equal(localTime(plan.assignments[final].scheduled_start), '09:53');
    assert.equal(localTime(plan.assignments[third].scheduled_start), '10:18');
    assert.deepEqual(plan.extensions, { [date]: '10:33' });
    assert.equal(plan.assignments.a.scheduled_end, data.matches[0].scheduled_end);
    assert.equal(plan.assignments.a.pinned, true);
    assert.deepEqual(data, before);
});

test('a live late start reserves the original duration and a full break, and pins cannot be silently moved', () => {
    const data = delayed();
    data.matches[0] = { ...data.matches[0], status: 'in_progress', actual_start: stamp('09:06'), actual_finish: null };
    const { plan } = planAutomaticSchedule(data, settings, {}, [], Date.parse(stamp('09:18')));
    assert.equal(localTime(plan.assignments[firstSemi].scheduled_start), '09:31');
    assert.equal(plan.assignments.a.scheduled_start, data.matches[0].scheduled_start);
    const pins = { [firstSemi]: { ...data.schedule.assignments[firstSemi], pinned: true } };
    assert.throws(() => planAutomaticSchedule(data, settings, pins, [], Date.parse(stamp('09:18'))), /09:31/);
});

test('real feeder with no saved booking still enforces actual finish and rest', () => {
    const data = base();
    data.draws[0].format = 'knockout';
    data.matches = data.matches.map((m, i) => ({ ...m, group_id: null, stage: 'knockout', status: 'completed',
        winner_to_match_id: 'championship', winner_to_slot: i + 1, actual_finish: stamp('09:40') }));
    data.matches.push({ id: 'championship', draw_id: 'd', stage: 'knockout', round_number: 2, status: 'pending',
        entry_one_id: 'a', entry_two_id: 'c', match_duration_minutes: 20 });
    const { plan } = planAutomaticSchedule(data, settings, {}, [], Date.parse(stamp('09:40')));
    assert.equal(localTime(plan.assignments.championship.scheduled_start), '09:50');
});

test('published repairs retain valid later bookings and avoid moving a match into the past', () => {
    const data = delayed();
    data.schedule.assignments[third] = booking('11:00', '11:15', 'Court 2');
    data.playDays[0].end_time = '11:15';
    const { plan, changes } = planAutomaticSchedule(data, settings, {}, [], Date.parse(stamp('09:32:03')));
    assert.equal(localTime(plan.assignments[firstSemi].scheduled_start), '09:33');
    assert.equal(changes.some(change => change.id === third), false);
    assert.equal(plan.assignments[third].court_name, 'Court 2');
    assert.deepEqual(plan.extensions, {});
});

test('use a free court first and preserve pins and group court restrictions', () => {
    const data = base();
    data.draws[0].format = 'group_only';
    data.playDays[0].end_time = '09:15';
    const preferences = { ...settings, groupCourts: { c: 'Court 1', obsolete: 'Court 3' } };
    const { plan } = planAutomaticSchedule(data, preferences, {}, []);
    assert.deepEqual(plan.settings.groupCourts, { c: 'Court 1' });
    assert.equal(plan.assignments.a.court_name, 'Court 2');
    assert.equal(plan.assignments.c.court_name, 'Court 1');
    assert.deepEqual(plan.extensions, {});
    const pin = { ...booking('09:05', '09:20', 'Court 2'), pinned: true };
    const pinned = planAutomaticSchedule(data, preferences, { a: pin }, []);
    assert.deepEqual(pinned.plan.assignments.a, pin);
    assert.deepEqual(pinned.plan.extensions, { [date]: '09:20' });
});

test('if the last day cannot hold the remaining rounds, move feeders to an earlier extension', () => {
    const data = base();
    data.playDays = [date, '2034-10-04'].map(play_date => ({
        ...data.playDays[0], play_date, start_time: '23:00', end_time: '23:15',
    }));
    const { plan } = planAutomaticSchedule(data, settings, {}, []);
    assert.deepEqual(plan.extensions, { [date]: '23:40', '2034-10-04': '23:40' });
    assert.equal(plan.assignments[firstSemi].scheduled_start.slice(0, 10), date);
    assert.equal(plan.assignments[final].scheduled_start.slice(0, 10), '2034-10-04');
});

test('never manufacture a new playing day or bypass a locked start to fit an impossible draw', () => {
    const data = base();
    Object.assign(data.playDays[0], { start_time: '23:00', end_time: '23:50' });
    assert.throws(() => planAutomaticSchedule(data, settings, {}, thirdPlan), /Not enough court time/);
    assert.throws(() => planAutomaticSchedule(base(), { ...settings, divisionFinalTimes: { open: '09:05' } }, {}, []),
        /finals programme has not been moved/);
});
