import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const divisions = [
    { key: 'men-elite', name: "Men's Elite (indicative 5+)", category: 'men', count: 38, plates: 'double' },
    { key: 'women-elite', name: 'Ladies Elite (indicative 4+)', category: 'women', count: 20, plates: 'none' },
    { key: 'men-advanced', name: "Men's Advanced (indicative 3 - 5.2)", category: 'men', count: 94, plates: ['places_9_16', 'places_13_16'] },
    { key: 'women-advanced', name: 'Ladies Advanced (indicative 2 - 4)', category: 'women', count: 49, plates: 'none' },
];

export function rehearsalRoster(makePlayer) {
    const players = [];
    const firstDivisionPairs = [];
    const roster = divisions.map(({ key, name, category, count, plates }) => {
        const pairs = Array.from({ length: Math.ceil(count / 2) }, (_, index) => {
            // Three teams enter both men's divisions, so a scheduler must check players across draws.
            if (key === 'men-advanced' && index < 3) return firstDivisionPairs[index];
            const pair = [makePlayer(players.length), makePlayer(players.length + 1)];
            players.push(...pair);
            return pair;
        });
        if (key === 'men-elite') firstDivisionPairs.push(...pairs.slice(0, 3));
        return {
            key, name, category, count, pairs,
            configuration: {
                format: 'knockout', seeded_team_count: 8, sets_to_win: 2,
                plate_mode: Array.isArray(plates) ? [...plates] : plates, playoff_mode: 'top4',
            },
        };
    });
    return { players, divisions: roster };
}

export function rehearsalPlayDays(startDate) {
    const start = new Date(`${startDate}T00:00:00Z`);
    if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(startDate) || !Number.isFinite(start.getTime())
        || start.toISOString().slice(0, 10) !== startDate || startDate > '9999-12-28') {
        throw new Error('Choose a valid start date in YYYY-MM-DD format for four play days.');
    }
    return Array.from({ length: 4 }, (_, offset) => ({
        play_date: new Date(start.getTime() + offset * 86_400_000).toISOString().slice(0, 10),
        start_time: '07:00', end_time: '22:00', courts_count: 8,
        is_active: true, minimum_break_minutes: 20, match_duration_minutes: 45,
    }));
}

export function tournamentRehearsalFixture(run, startDate, { organiser = false } = {}) {
    if (typeof run !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(run) || run.length > 24) {
        throw new Error('Choose a run name of 1–24 lowercase letters, digits or single hyphens.');
    }
    const playDays = rehearsalPlayDays(startDate);
    const roster = rehearsalRoster(index => {
        const number = String(index + 1).padStart(3, '0');
        return {
            key: `player-${number}`, name: `Fictional player ${number}`,
            email: `rehearsal-${run}-${startDate}-${number}@example.test`, seedPoints: 1500 - index,
        };
    });
    const registrations = roster.divisions.flatMap(({ key, count, pairs }) => pairs.flatMap(pair => [
        { divisionKey: key, playerKey: pair[0].key, partnerKey: pair[1].key },
        { divisionKey: key, playerKey: pair[1].key, partnerKey: pair[0].key },
    ]).slice(0, count));
    const slug = `nationals-rehearsal-${run}-${startDate}`;
    return {
        schemaVersion: 1, synthetic: true, run,
        event: {
            slug, event_name: `Fictional Nationals rehearsal (${run})`,
            start_date: startDate, end_date: playDays.at(-1).play_date, venue: 'Fictional rehearsal courts',
            is_manual: true, is_visible: false, allow_payments: false, licences_required: true,
        },
        ...(organiser && { organiser: {
            slug: `${slug}-host`,
            name: `Fictional rehearsal organiser (${run})`,
            email: `rehearsal-${run}-${startDate}-organiser@example.test`,
        } }),
        playDays,
        divisions: roster.divisions.map(({ key, name, category, count, pairs, configuration }) => ({
            key, name, category, expectedRegistrations: count, expectedPairs: pairs.length, configuration,
        })),
        players: roster.players.map(player => ({ ...player, licenceSeason: Number(startDate.slice(0, 4)) })),
        registrations: registrations.map(row => ({ ...row, status: 'registered', payment_status: 'paid', is_test: true })),
        localReference: {
            bookings: 113, playedMatches: 113, completedDivisions: 4,
            awards: { divisionKey: 'men-advanced', testTier: 'major', manualPlacements: 15, syntheticOverrideRule: 'r32_17', count: 94 },
        },
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    const usage = 'Usage: node scripts/tournament-rehearsal-fixture.mjs RUN YYYY-MM-DD [--organiser]';
    if (args.length === 1 && args[0] === '--help') {
        console.log(usage);
    } else {
        try {
            const [run, date, option] = args;
            const organiser = option === '--organiser';
            if (args.length !== 2 && (args.length !== 3 || !organiser)) throw new Error(usage);
            console.log(JSON.stringify(tournamentRehearsalFixture(run, date, { organiser }), null, 2));
        } catch (error) {
            console.error(error.message);
            process.exitCode = 1;
        }
    }
}
