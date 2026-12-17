import { courtNames } from '../../../utils/timedRoundRobin.js';
import { RESOLVED } from './utils/tournament/workflow.js';

const clock = match => Date.parse(match.actual_finish || match.actual_start || match.scheduled_start);
const live = match => match.status === 'in_progress';
const finished = match => RESOLVED.includes(match.status);

// A court stays selected as one match finishes and the next begins. Never hide
// simultaneous live records, even if two matches have been assigned the same court.
export function courtBoard(matches, days, selection, today) {
    const fixtures = matches.filter(match => !['bye', 'cancelled'].includes(match.status) && !match.automatic_placement);
    const byCourt = new Map();
    const activeDays = days.filter(day => day.is_active).sort((a, b) => a.play_date.localeCompare(b.play_date));
    const day = activeDays.find(item => item.play_date >= today) || activeDays.at(-1);
    for (const name of courtNames(day)) byCourt.set(name, []);
    for (const match of fixtures) {
        if (!match.court_name && !live(match)) continue;
        const court = match.court_name || 'Court TBC';
        if (!byCourt.has(court)) byCourt.set(court, []);
        byCourt.get(court).push(match);
    }
    const courts = [];
    const names = [...byCourt.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    for (const name of names) {
        const bookings = byCourt.get(name);
        const current = bookings.filter(live);
        if (current.length) {
            current.forEach((match, i) => courts.push({ name, key: i ? name + ':' + match.id : name, match }));
            continue;
        }
        const next = bookings.filter(match => !finished(match)).sort((a, b) =>
            (clock(a) || Infinity) - (clock(b) || Infinity))[0];
        const last = bookings.filter(finished).sort((a, b) => (clock(b) || 0) - (clock(a) || 0))[0];
        courts.push({ name, key: name, match: next || last });
    }
    const active = courts.find(court => court.key === selection)
        || courts.find(({ match }) => match && live(match))
        || courts.find(({ match }) => match && !finished(match))
        || courts.find(({ match }) => match) || courts[0];
    return { courts, active, total: fixtures.length, completed: fixtures.filter(finished).length, liveCount: fixtures.filter(live).length };
}
