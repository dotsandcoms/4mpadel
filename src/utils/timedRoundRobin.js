import { isTimedRoundRobin, TIMED_GAMES } from './matchFormat.js';

// Team numbers refer to the confirmed order. Keep the generated round keys and
// bracket positions, including the switch of courts in the last round.
export const fourTeamRounds = [
    [[1, 2], [3, 4]],
    [[1, 3], [2, 4]],
    [[2, 3], [1, 4]],
];

export function timedFixtures(entries, fixtures) {
    if (entries.length !== 4) return fixtures;
    return fixtures.map(match => {
        const [a, b] = fourTeamRounds[match.round_number - 1][match.bracket_position - 1];
        return { ...match, entry_one: entries[a - 1], entry_two: entries[b - 1] };
    });
}

export function levelGames(games) {
    return games?.length === 2 && games.every(v => v != null && v !== '') && Number(games[0]) === Number(games[1]);
}

export function validCourtNumbers(numbers) {
    return Array.isArray(numbers) && numbers.length === 2 && numbers[0] !== numbers[1]
        && numbers.every(number => Number.isInteger(number) && number > 0 && number <= 9999);
}

export function venueCourts(draw) {
    const numbers = (draw?.scoring_rules ?? draw)?.match_format?.courts;
    return isTimedRoundRobin(draw) && validCourtNumbers(numbers)
        ? numbers.map(number => 'Court ' + number) : null;
}

// Court numbers are labels for the two booked courts, never additional capacity.
export function venueDays(days, draws) {
    const active = draws.filter(draw => draw.status !== 'archived');
    if (active.length !== 1 || !isTimedRoundRobin(active[0])) return days;
    const labels = venueCourts(active[0]);
    return days.map(day => ({
        ...day,
        match_duration_minutes: TIMED_GAMES.minutes,
        ...(labels && { courtNames: labels }),
    }));
}

export function checkVenueCapacity(days) {
    if (days.some(day => day.is_active && day.courtNames && day.courtNames.length !== Number(day.courts_count))) {
        throw new Error('Set availability to two courts for this numbered court plan.');
    }
}

export const courtNames = day => day?.courtNames
    ?? Array.from({ length: day?.courts_count || 0 }, (_, i) => 'Court ' + (i + 1));
