import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    generateTournamentSchedule, localDay, localTime, tournamentFixtures, tournamentPlanningRounds,
} from '../../../src/pages/admin-preview/tournament/utils/tournament/scheduling.js';

const snapshot = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const [firstDay, lastDay] = snapshot.playDays.map(day => day.play_date);
assert.equal(snapshot.event.id, 900120913);
assert.equal(snapshot.registrations.length, 16);
assert.equal(snapshot.players.length, 8);
assert.equal(snapshot.draws.length, 2);
assert.ok(snapshot.draws.every(draw => draw.status === 'draft'));

const rounds = tournamentPlanningRounds(tournamentFixtures(snapshot), snapshot.divisions);
const round = (divisionName, label) => {
    const value = rounds.find(row => row.divisionName === divisionName && row.label === label);
    assert.ok(value, divisionName + ' ' + label);
    return value.key;
};
const planning = [
    { key: round('Men Open', 'Semifinal'), playDate: firstDay, earliestTime: '08:00' },
    { key: round('Men Open', 'Final'), playDate: lastDay, earliestTime: '10:30' },
    { key: round('Men Advanced', 'Semifinal'), playDate: lastDay, earliestTime: '11:30' },
];
const settings = { centreCourt: 'Court 1', duration: 60, rest: 10 };
const plan = generateTournamentSchedule(snapshot, settings, {}, planning);
assert.equal(Object.keys(plan.assignments).length, 6);
const booking = (divisionName, roundNumber, bracketPosition) => {
    const { id } = snapshot.divisions.find(division => division.name === divisionName);
    const match = plan.fixtures.find(fixture => fixture.division_id === id
        && fixture.round_number === roundNumber && fixture.bracket_position === bracketPosition);
    return [match.id, plan.assignments[match.id]];
};
const [, openFinal] = booking('Men Open', 2, 1);
const [advancedSemiId, advancedSemi] = booking('Men Advanced', 1, 1);
assert.equal(localDay(booking('Men Open', 1, 1)[1].scheduled_start), firstDay);
assert.equal(localDay(openFinal.scheduled_start), lastDay);
assert.equal(localTime(openFinal.scheduled_start), '10:30');
for (const position of [1, 2]) {
    const [, semi] = booking('Men Advanced', 1, position);
    assert.equal(localDay(semi.scheduled_start), lastDay);
    assert.ok(Date.parse(semi.scheduled_start) >= Date.parse(openFinal.scheduled_end) + 10 * 60_000);
}
assert.ok(Date.parse(booking('Men Advanced', 2, 1)[1].scheduled_start) > Date.parse(advancedSemi.scheduled_end));

const conflictingAssignments = {
    ...plan.assignments,
    [advancedSemiId]: {
        ...openFinal,
        court_name: openFinal.court_name === 'Court 1' ? 'Court 2' : 'Court 1',
    },
};

process.stdout.write(JSON.stringify({
    p_source: snapshot.sourceFingerprint,
    p_expected: snapshot.schedule?.revision || 0,
    p_assignments: plan.assignments,
    p_fixtures: plan.fixtures.map(({ id, draw_id }) => ({ id, draw_id })),
    p_settings: plan.settings,
    conflictingAssignments,
}));
