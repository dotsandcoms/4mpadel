import { checkVenueCapacity, courtNames, venueDays } from '../../../../../utils/timedRoundRobin.js';
import { isTimedRoundRobin, TIMED_GAMES } from '../../../../../utils/matchFormat.js';
import { planningMatches } from '../drawPlanning.js';
import { generateKnockoutDraft } from '../../../../../utils/nativeDrawGenerator.admin.js';
import { qualificationSize } from '../../../../../utils/drawQualification.admin.js';
import { RESOLVED, tournamentWorkflow, defaultSettings, activeDivisions } from './workflow.js';

const minute = 60000;
export const localStamp = (date, time) => Date.parse(`${date}T${String(time).slice(0, 5)}:00+02:00`);
export const localDay = stamp => new Date(Date.parse(stamp) + 120 * minute).toISOString().slice(0, 10);
export const localTime = stamp => new Date(Date.parse(stamp) + 120 * minute).toISOString().slice(11, 16);
const iso = ms => new Date(ms).toISOString();
// Future knockout bookings carry the entire qualifying field. Each qualifier
// can only occupy one slot in a round. Still enforce court and feeder checks.
function sharePlayers(a, b) {
    if (a.virtual && b.virtual && a.stage === 'knockout' && b.stage === 'knockout'
        && a.draw_id === b.draw_id && a.round_number === b.round_number) return false;
    return a.players.some(key => b.players.includes(key));
}
function restBetween(a, b, settings, minimumRest) {
    if (settings.backToBackGroups === true && a.stage === 'group' && b.stage === 'group'
        && a.draw_id === b.draw_id && a.group_id && a.group_id === b.group_id) return 0;
    return minimumRest;
}

const bookingMoveStates = ['pending', 'scheduled'];
const fixedPairFormats = ['knockout', 'group_only', 'group_knockout'];
const validTime = /^([01]\d|2[0-3]):[0-5]\d$/;
export const canMoveBooking = match => bookingMoveStates.includes(match?.status)
    && !match.actual_start && !match.actual_finish && !match.automatic_placement && !match.drawComplete;

// Keep the original booking for publication. Only the occupied interval expands
// when a match starts early or finishes late.
function occupiedStart(match, slot) {
    return Math.min(Date.parse(slot.scheduled_start), Date.parse(match.actual_start) || Infinity);
}
function occupiedEnd(match, slot, now = 0) {
    const scheduled = Date.parse(slot?.scheduled_end) || 0;
    const actual = Date.parse(match?.actual_finish);
    if (actual || match?.status !== 'in_progress') return Math.max(scheduled, actual || 0);
    // A live match that started late still needs its booked playing time.
    const delay = Date.parse(match.actual_start) - Date.parse(slot?.scheduled_start);
    return Math.max(now, scheduled + Math.max(0, delay || 0));
}
const nextMinute = stamp => Math.ceil(stamp / minute) * minute;
export function publishedBookingEvidence(data, matchId) {
    const schedule = data?.schedule;
    if (schedule?.status !== 'published' || !Number.isSafeInteger(schedule.revision) || schedule.revision < 1
        || schedule.published_revision !== schedule.revision || data.event?.is_visible !== true
        || data.event.cancelled_at || data.tournamentFinish?.finishedAt || !data.capabilities?.includes('schedule')) return null;
    const match = data.matches.find(row => row.id === matchId);
    if (!canMoveBooking(match) || !match.entry_one_id || !match.entry_two_id || match.entry_one_id === match.entry_two_id
        || match.americano_fixture_key || match.winner_entry_id || match.result_type
        || !Number.isFinite(Date.parse(match.updated_at))) return null;
    const draw = data.draws.find(row => row.id === match.draw_id);
    if (!draw || String(draw.event_id) !== String(data.event.id) || !['published', 'in_progress'].includes(draw.status)
        || !fixedPairFormats.includes(draw.format) || !Number.isFinite(Date.parse(draw.updated_at))) return null;
    const booking = schedule.assignments?.[matchId];
    const published = schedule.published_assignments?.[matchId];
    if (booking || published) {
        const start = Date.parse(match.scheduled_start), end = Date.parse(match.scheduled_end);
        if (!booking || !published || !match.court_name || !Number.isFinite(start) || !Number.isFinite(end) || end <= start
            || [booking, published].some(slot => slot.court_name !== match.court_name
                || Date.parse(slot.scheduled_start) !== start || Date.parse(slot.scheduled_end) !== end)) return null;
    } else if (match.court_name || match.scheduled_start || match.scheduled_end) return null;
    return {
        eventId: String(data.event.id), organisationId: data.organisationId ?? null, scheduleRevision: schedule.revision,
        drawId: draw.id, drawVersion: draw.updated_at, matchId, matchVersion: match.updated_at,
        booking: published ? { court_name: published.court_name, scheduled_start: published.scheduled_start, scheduled_end: published.scheduled_end } : null,
    };
}

export const tournamentRestMinutes = (playDays, settings) => Math.max(Number(settings.rest ?? 10),
    ...playDays.filter(day => day.is_active).map(day => Number(day.minimum_break_minutes || 0)));

export function participantKeys(entry) {
    if (!entry) return [];
    return ['one', 'two'].flatMap(side => {
        const email = entry.snapshot?.[side === 'one' ? 'registration_email' : 'partner_email'];
        return [entry[`player_${side}_id`] && `player:${entry[`player_${side}_id`]}`,
            email && `email:${email.trim().toLowerCase()}`,
            !entry[`player_${side}_id`] && !email && entry[`player_${side}_name`] && `name:${entry[`player_${side}_name`].trim().toLowerCase()}`].filter(Boolean);
    });
}

/** One scheduling representation for fixed pairs, rotating pairs and future qualifiers. */
export function tournamentFixtures({ draws = [], matches = [], entries = [], scheduleGroups = [], divisions, registrations = [], automaticPlacementRoutes = {} }) {
    if (divisions) draws = draws.filter(d => activeDivisions(divisions).some(v => v.id === d.division_id) && d.status !== 'archived');
    matches = matches.filter(m => draws.some(d => d.id === m.draw_id));
    const groupNames = new Map(scheduleGroups.map(group => [group.id, group.name]));
    const drawMap = new Map(draws.map(d => [d.id, d]));
    const entryMap = new Map(entries.map(e => [e.id, e]));
    let fixtures = planningMatches(matches).map(m => {
        const draw = drawMap.get(m.draw_id);
        return { ...m, ...(isTimedRoundRobin(draw) && m.stage === 'group' ? { match_duration_minutes: TIMED_GAMES.minutes, timedGames: true } : {}),
            groupName: groupNames.get(m.group_id), division_id: draw?.division_id, format: draw?.format, draw_kind: draw?.draw_kind,
            drawComplete: draw?.status === 'completed',
            automatic_placement: Object.hasOwn(automaticPlacementRoutes, m.id),
            dependency_ids: [...new Set(m.dependency_ids.flatMap(id => automaticPlacementRoutes[id] || [id]))],
            players: [...new Set((m.possible_entry_ids || []).flatMap(id => participantKeys(entryMap.get(id))))],
            label: [entryMap.get(m.entry_one_id)?.team_name, entryMap.get(m.entry_two_id)?.team_name].filter(Boolean).join(' vs ') || m.round_label,
            final: draw?.draw_kind === 'main' && m.stage === 'knockout' && !m.winner_to_match_id,
        };
    });
    for (const draw of draws) {
        const rotation = draw.scoring_rules?.americano;
        if (rotation) {
            const players = new Map(rotation.players.map(p => [p.id, p]));
            const previousWaves = new Map();
            for (const f of rotation.fixtures) {
                const wave = f.round * 10000 + f.wave;
                if (!previousWaves.has(wave)) previousWaves.set(wave, []);
                previousWaves.get(wave).push(f.id);
            }
            const waves = [...previousWaves.keys()].sort((a, b) => a - b);
            fixtures = fixtures.filter(m => m.draw_id !== draw.id);
            for (const f of rotation.fixtures) {
                const saved = matches.find(m => m.draw_id === draw.id && m.americano_fixture_key === f.id);
                const ids = [...f.one, ...f.two];
                fixtures.push({ ...saved, id: saved?.id || `${draw.id}:americano:${f.id}`, draw_id: draw.id, division_id: draw.division_id,
                    americano_fixture_key: f.id, format: 'americano', final: false, can_plan: true,
                    status: f.score ? 'completed' : saved?.status || 'pending', round_number: f.round, round_label: `Round ${f.round}`, bracket_position: f.wave,
                    court_name: saved?.court_name || `Court ${f.court}`, scheduled_start: saved?.scheduled_start || f.scheduled_start,
                    scheduled_end: saved?.scheduled_end || f.scheduled_end,
                    players: ids.flatMap(id => { const p = players.get(id); const registration = registrations.find(r => String(r.id) === String(id).replace(':partner', '')); const email = p?.email || (String(id).endsWith(':partner') ? registration?.partner_email : registration?.email); return [email ? `email:${email.trim().toLowerCase()}` : `name:${p?.name?.trim().toLowerCase() || id}`]; }),
                    label: [f.one, f.two].map(side => side.map(id => players.get(id)?.name || 'Player').join(' / ')).join(' vs '),
                    dependency_ids: (previousWaves.get(waves[waves.indexOf(f.round * 10000 + f.wave) - 1]) || []).map(id => matches.find(m => m.draw_id === draw.id && m.americano_fixture_key === id)?.id || `${draw.id}:americano:${id}`),
                });
            }
        }
        if (draw.format === 'group_knockout' && !fixtures.some(m => m.draw_id === draw.id && m.stage === 'knockout')) {
            const { mode = 'fixed', extras = 0 } = draw.scoring_rules?.qualification || {};
            const places = Number(draw.advancers_per_group);
            const groupSizes = new Map();
            for (const entry of entries) {
                if (entry.draw_id === draw.id && entry.group_id) groupSizes.set(entry.group_id, (groupSizes.get(entry.group_id) || 0) + 1);
            }
            const count = mode === 'fixed' ? Number(draw.group_count) * places
                : qualificationSize([...groupSizes.values()], mode, places, Number(extras)).total;
            if (!Number.isInteger(count) || count < 2) throw new Error('Confirm the number of group qualifiers before scheduling.');
            const source = fixtures.filter(m => m.draw_id === draw.id);
            const allPlayers = [...new Set(source.flatMap(m => m.players))];
            const provisional = generateKnockoutDraft(Array.from({ length: count }, (_, i) => ({ id: `qualifier-${i}`, team_name: `Qualifier ${i + 1}`, seed_number: i + 1 })), {
                plateMode: draw.scoring_rules?.plate_mode || 'none', placementPlayoff: draw.scoring_rules?.playoff_mode || 'none',
            });
            const idFor = key => `${draw.id}:future:${key}`;
            // Fixed qualifiers are seeded in standing order, then group ID order,
            // exactly as in generateElimination. Label the crossovers by the
            // first displayed group's position while retaining canonical keys.
            const groups = scheduleGroups.filter(group => group.draw_id === draw.id);
            const crossovers = groups.length === 2 && mode === 'fixed' && places === 4 && count === 8;
            const firstGroup = crossovers && groups[0].id < groups[1].id;
            const upcoming = new Map();
            for (const m of provisional.matches) {
                const opening = m.stage === 'knockout' && m.round_number === 1;
                const feeds = m.source_slots.filter(slot => slot.source_match_key);
                const entrants = opening ? Number(Boolean(m.entry_one)) + Number(Boolean(m.entry_two))
                    : feeds.filter(slot => upcoming.get(slot.source_match_key).entrants >= (slot.type === 'loser' ? 2 : 1)).length;
                const dependencies = opening ? source.map(match => match.id) : feeds.flatMap(slot => {
                    const feeder = upcoming.get(slot.source_match_key);
                    return feeder.entrants === 2 ? [idFor(slot.source_match_key)] : feeder.dependencies;
                });
                upcoming.set(m.key, { entrants, dependencies });
                let label = 'Pending qualification · ' + m.round_label;
                let displayOrder;
                if (crossovers && m.stage === 'knockout') {
                    if (opening) {
                        const seed = Number((firstGroup ? m.entry_one : m.entry_two).seed_number);
                        displayOrder = Math.ceil(seed / 2);
                        label = 'QF' + displayOrder + ' · ' + groups[0].name + ' #' + displayOrder + ' vs ' + groups[1].name + ' #' + (5 - displayOrder);
                    } else if (m.round_code === 'r2') {
                        displayOrder = firstGroup ? m.bracket_position : 3 - m.bracket_position;
                        label = displayOrder === 1 ? 'SF1 · Winner QF1 vs winner QF3' : 'SF2 · Winner QF2 vs winner QF4';
                    } else if (m.round_code === 'r1') label = 'Final · Winner SF1 vs winner SF2';
                }
                fixtures.push({ ...m, id: idFor(m.key), draw_id: draw.id, division_id: draw.division_id,
                    format: draw.format, draw_kind: draw.draw_kind,
                    virtual: true, can_plan: true, label, displayOrder,
                    players: allPlayers, status: entrants < 2 ? 'bye' : 'pending',
                    final: m.stage === 'knockout' && !m.winner_to_match_key,
                    dependency_ids: [...new Set(dependencies)],
                });
            }
        }
    }
    return fixtures;
}

export function scheduleIssues({ fixtures, assignments, playDays, settings }) {
    const issues = [];
    const rows = fixtures.filter(m => assignments[m.id] && m.status !== 'cancelled').map(m => ({ ...m, ...assignments[m.id] }));
    const byId = new Map(fixtures.map(m => [m.id, m]));
    const minimumRest = tournamentRestMinutes(playDays, settings) * minute;
    for (const m of rows) {
        if (!canMoveBooking(m)) continue;
        const start = Date.parse(m.scheduled_start), end = Date.parse(m.scheduled_end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) { issues.push(`${m.label}: invalid start or end time.`); continue; }
        const day = playDays.find(d => d.is_active && d.play_date === localDay(m.scheduled_start));
        if (!day || !courtNames(day).includes(m.court_name) || start < localStamp(day.play_date, day.start_time) || end > localStamp(day.play_date, day.end_time)) issues.push(`${m.label}: outside available courts or opening hours.`);
        if (settings.divisionDays?.[m.division_id]?.length && !settings.divisionDays[m.division_id].includes(localDay(m.scheduled_start))) issues.push(`${m.label}: this division cannot play on this day.`);
        if (m.group_id && settings.groupCourts?.[m.group_id] && settings.groupCourts[m.group_id] !== m.court_name) {
            issues.push((m.groupName || 'This group') + ' is assigned to ' + settings.groupCourts[m.group_id] + '. Change the group court or move this match back.');
        }
        if (m.not_before && start < Date.parse(m.not_before)) issues.push(`${m.label}: before the earliest allowed start.`);
        if (m.timedGames && end - start !== TIMED_GAMES.minutes * minute) issues.push(`${m.label}: timed games must last 30 minutes.`);
        else if (end - start < Number(m.match_duration_minutes || 0) * minute) issues.push(`${m.label}: below the minimum match duration.`);
        for (const dependency of m.dependency_ids || []) {
            const feeder = byId.get(dependency);
            if (feeder?.status === 'bye') continue;
            const slot = assignments[dependency];
            const ready = nextMinute(occupiedEnd(feeder, slot) + minimumRest);
            if (!slot && !RESOLVED.includes(feeder?.status)) issues.push(`${m.label}: schedule the earlier round first.`);
            else if (start < ready) issues.push(`${m.label} needs to start at or after ${localTime(iso(ready))} SAST on ${localDay(iso(ready))} to allow enough rest.`);
        }
        for (const other of rows) {
            if (canMoveBooking(other) && other.id <= m.id) continue;
            const shared = sharePlayers(m, other);
            const rest = shared ? restBetween(m, other, settings, minimumRest) : 0;
            if ((shared || m.court_name === other.court_name)
                && start < occupiedEnd(other, other) + rest && end + rest > occupiedStart(other, other)) issues.push(`${m.label} / ${other.label}: ${shared ? 'shared player or insufficient rest' : 'court overlap'}.`);
        }
    }
    return [...new Set(issues)];
}

export function canShiftPublishedBookings(fixtures, assignments) {
    if (!assignments || typeof assignments !== 'object' || Array.isArray(assignments)) return false;
    const matches = new Map(fixtures.map(match => [match.id, match]));
    const needsBooking = match => bookingMoveStates.includes(match.status) || match.status === 'in_progress';
    return fixtures.every(match => !needsBooking(match) || match.automatic_placement
        || (match.can_plan && Object.hasOwn(assignments, match.id)))
        && Object.entries(assignments).every(([id, booking]) => {
            const match = matches.get(id);
            const start = Date.parse(booking?.scheduled_start);
            const end = Date.parse(booking?.scheduled_end);
            if (!match || match.automatic_placement || ['bye', 'cancelled'].includes(match.status)
                || !booking?.court_name || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false;
            return canMoveBooking(match)
                || (match.court_name === booking.court_name && Date.parse(match.scheduled_start) === start && Date.parse(match.scheduled_end) === end);
        });
}

export function reviewBookingShift({ fixtures, assignments, playDays, settings, playDate, court, divisionId, from, minutes }) {
    const day = playDays.find(row => row.is_active && row.play_date === playDate);
    if (!day) throw new Error('Choose an active playing day.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(from)) throw new Error('Choose a valid time to start the shift.');
    const offset = Number(minutes);
    if (!Number.isInteger(offset) || !offset || Math.abs(offset) >= 24 * 60) {
        throw new Error('Enter a non-zero number of whole minutes within one day.');
    }

    const firstStart = localStamp(playDate, from);
    const moves = [];
    const next = { ...assignments };
    for (const match of fixtures) {
        const booking = assignments[match.id];
        if (!booking || !canMoveBooking(match)
            || (court && court !== booking.court_name) || (divisionId != null && String(match.division_id) !== String(divisionId))) continue;
        const start = Date.parse(booking.scheduled_start);
        const end = Date.parse(booking.scheduled_end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error(`${match.label}: refresh to check this booking’s times.`);
        if (localDay(booking.scheduled_start) !== playDate || start < firstStart) continue;

        const shiftedStart = iso(start + offset * minute);
        const shiftedEnd = iso(end + offset * minute);
        if (localDay(shiftedStart) !== playDate
            || Date.parse(shiftedStart) < localStamp(playDate, day.start_time)
            || Date.parse(shiftedEnd) > localStamp(playDate, day.end_time)) {
            throw new Error(`${match.label}: shift would move the booking outside the day’s available hours.`);
        }
        next[match.id] = { ...booking, scheduled_start: shiftedStart, scheduled_end: shiftedEnd, pinned: true };
        moves.push({
            id: match.id, label: match.label, court: booking.court_name,
            before: [booking.scheduled_start, booking.scheduled_end], after: [shiftedStart, shiftedEnd],
        });
    }
    if (!moves.length) throw new Error('No upcoming bookings match the selected courts, time and division.');
    const issues = scheduleIssues({ fixtures, assignments: next, playDays, settings });
    if (issues.length) throw new Error(issues[0]);
    moves.sort((left, right) => Date.parse(left.before[0]) - Date.parse(right.before[0]) || left.id.localeCompare(right.id));
    return { assignments: next, moves };
}

const compareFixtureOrder = (a, b) => a.round_number - b.round_number
    || String(a.division_id).localeCompare(String(b.division_id))
    || String(a.group_id || '').localeCompare(String(b.group_id || ''))
    || (a.displayOrder ?? a.bracket_position) - (b.displayOrder ?? b.bracket_position);

const fixtureRoundKey = match => `${match.draw_id}:${match.stage}:${match.round_number}`;

function canPlanFixtureRound(match, pinned) {
    return Boolean(match.draw_id && match.stage && Number.isInteger(Number(match.round_number)) && Number(match.round_number) > 0
        && fixedPairFormats.includes(match.format) && !match.americano_fixture_key
        && match.can_plan && canMoveBooking(match) && !pinned[match.id]);
}

/** Rounds with bookable matches, in the scheduler's default order. */
export function tournamentPlanningRounds(fixtures, divisions, pinned = {}) {
    const divisionNames = new Map(divisions.map(division => [division.id, division.name]));
    const rounds = new Map();
    for (const match of fixtures.filter(match => canPlanFixtureRound(match, pinned)).sort(compareFixtureOrder)) {
        const key = fixtureRoundKey(match);
        const existing = rounds.get(key);
        if (existing) {
            existing.matchCount++;
            continue;
        }
        const roundLabel = match.round_label || `Round ${match.round_number}`;
        const plate = { silver: 'Silver', bronze: 'Bronze' }[match.draw_kind];
        rounds.set(key, { key, divisionName: divisionNames.get(match.division_id) || 'Division',
            label: plate ? `${plate} · ${roundLabel}` : roundLabel, matchCount: 1 });
    }
    return [...rounds.values()];
}

function reviewedRoundPlan(roundPlan, fixtures, divisions, pinned, days) {
    if (!Array.isArray(roundPlan)) throw new Error('Review the round plan before generating the schedule.');
    const reviewed = new Map();
    if (!roundPlan.length) return reviewed;
    const available = new Map(tournamentPlanningRounds(fixtures, divisions, pinned).map(round => [round.key, round]));
    const activeDays = new Set(days.map(day => day.play_date));
    for (const row of roundPlan) {
        const round = available.get(row?.key);
        if (!round || reviewed.has(round.key)) throw new Error('The available rounds changed. Review round planning before generating the schedule.');
        const playDate = row.playDate ?? '';
        const earliestTime = row.earliestTime ?? '';
        const label = `${round.divisionName} · ${round.label}`;
        if (playDate !== '' && !activeDays.has(playDate)) throw new Error(`${label}: choose an active playing day.`);
        if (earliestTime !== '' && (typeof earliestTime !== 'string' || !validTime.test(earliestTime))) throw new Error(`${label}: choose a valid earliest start time.`);
        reviewed.set(round.key, { playDate, earliestTime, label, priority: reviewed.size });
    }
    return reviewed;
}

// A feeder inherits the earliest selected day of any round that needs it.
function roundDeadlines(fixturesById, preference) {
    const deadlines = new Map();
    for (const match of fixturesById.values()) {
        const date = preference(match)?.playDate;
        if (!date) continue;
        const upstream = [match.id];
        while (upstream.length) {
            const id = upstream.pop();
            if (deadlines.has(id) && deadlines.get(id) <= date) continue;
            deadlines.set(id, date);
            upstream.push(...(fixturesById.get(id)?.dependency_ids || []));
        }
    }
    return deadlines;
}

export function matchMinutes(match, settings) {
    const thirdPlace = match.stage === 'placement' && ['3_4', 'places_3_4_r1'].includes(match.round_code);
    const stage = match.stage === 'group' ? 'group' : thirdPlace ? 'r1' : match.round_code;
    const estimate = ['group_knockout', 'group_only'].includes(match.format) && settings.stageDurations?.[stage];
    return Number(match.match_duration_minutes || estimate || settings.divisionDurations?.[match.division_id] || settings.duration);
}

/** Deterministic placement around reserved finals and manually pinned bookings. */
export function generateTournamentSchedule(data, suppliedSettings, pinned = {}, roundPlan = [], options = {}) {
    const { allowExtension = false, keepBookings = false, now = 0, extendEarlierDays = false } = options;
    const previous = keepBookings ? data.schedule?.assignments || {} : {};
    const workflow = tournamentWorkflow(data);
    if (!workflow.canPlanSchedule) throw new Error(workflow.planningBlockers.map(b => b.message).join('; ') || 'Add divisions first.');
    if (Object.values(suppliedSettings?.stageDurations || {}).some(value => !Number.isInteger(value) || value < 1 || value > 1440)) {
        throw new Error('Enter 1 to 1,440 whole minutes for each stage.');
    }
    const settings = { ...defaultSettings(data.divisions), ...suppliedSettings };
    if (!Number.isInteger(Number(settings.duration)) || settings.duration < 1 || !Number.isInteger(Number(settings.rest)) || settings.rest < 0) throw new Error('Match duration must be positive and rest cannot be negative.');
    const finalsTime = settings.finalsTime ?? '';
    if (finalsTime !== '' && !validTime.test(finalsTime)) throw new Error('Choose a valid finals start time.');
    const namedRoles = activeDivisions(data.divisions)
        .filter(division => finalsTime || settings.divisionFinalTimes?.[division.id])
        .map(division => settings.divisionRoles?.[division.id])
        .filter(role => role && role !== 'other');
    if (new Set(namedRoles).size !== namedRoles.length) throw new Error('Assign each named finals role to only one active division.');
    const days = venueDays(data.playDays, data.draws).filter(d => d.is_active).sort((a, b) => a.play_date.localeCompare(b.play_date));
    if (!days.length) throw new Error('Add playing days and courts in Event details.');
    checkVenueCapacity(days);
    const minimumRest = tournamentRestMinutes(days, settings) * minute;
    const fixtures = tournamentFixtures(data);
    const fixturesById = new Map(fixtures.map(match => [match.id, match]));
    const reviewed = reviewedRoundPlan(roundPlan, fixtures, data.divisions, pinned, days);
    const preference = match => reviewed.size && canPlanFixtureRound(match, pinned) ? reviewed.get(fixtureRoundKey(match)) : undefined;
    const roundStart = (plan, day) => plan?.earliestTime ? localStamp(day.play_date, plan.earliestTime) : 0;
    const deadlines = roundDeadlines(fixturesById, preference);
    const required = fixtures.filter(canMoveBooking);
    if (required.some(m => !m.can_plan)) throw new Error('Resolve incomplete teams or byes in Draws before scheduling.');
    const assignments = {};
    for (const m of fixtures) {
        if (m.automatic_placement || ['bye', 'cancelled'].includes(m.status)) continue;
        if (canMoveBooking(m)) {
            if (pinned[m.id]) assignments[m.id] = pinned[m.id];
        } else if (m.scheduled_start && m.scheduled_end && m.court_name) {
            assignments[m.id] = { court_name: m.court_name, scheduled_start: m.scheduled_start, scheduled_end: m.scheduled_end, pinned: true };
        } else if (!RESOLVED.includes(m.status)) {
            throw new Error(`${m.label} has already started. Check its court and time before rescheduling.`);
        }
    }
    const last = days.at(-1);
    const finals = required.filter(m => m.final);
    const ladies = finals.find(m => settings.divisionRoles[m.division_id] === 'ladies_open');
    const orderedFinals = finals.filter(m => finalsTime || settings.divisionFinalTimes?.[m.division_id])
        .sort((a, b) => ['ladies_open', 'mens_advanced', 'mens_open', 'other'].indexOf(settings.divisionRoles[a.division_id] || 'other') - ['ladies_open', 'mens_advanced', 'mens_open', 'other'].indexOf(settings.divisionRoles[b.division_id] || 'other'));
    const duration = m => {
        const minutes = matchMinutes(m, settings);
        if (!Number.isInteger(minutes) || minutes < 1) throw new Error('Each division match duration must be a positive whole number.');
        const slot = previous[m.id];
        const length = slot && Date.parse(slot.scheduled_end) - Date.parse(slot.scheduled_start);
        return length > 0 && !m.timedGames ? Math.max(length, (m.match_duration_minutes || 0) * minute) : minutes * minute;
    };
    const fail = message => {
        const guidance = orderedFinals.length
            ? 'Open Advanced settings to change the finals time, playing hours or available courts. The finals programme has not been moved.'
            : 'Review the playing hours, match durations and available courts.';
        throw new Error(`${message} ${guidance}`);
    };
    // Jump directly to the end of each conflict. Five-minute polling can miss
    // valid gaps, particularly after an actual finish with seconds.
    const place = (m, day, courts, earliest, extend, strict = false) => {
        const date = day.play_date;
        const allowed = settings.divisionDays?.[m.division_id];
        if (allowed?.length && !allowed.includes(date)) return false;
        const closing = localStamp(date, day.end_time);
        const limit = extend ? localStamp(date, '23:59') : closing;
        const length = duration(m);
        const saved = previous[m.id];
        const first = nextMinute(Math.max(localStamp(date, day.start_time), earliest,
            Date.parse(m.not_before) || 0, Date.parse(saved?.scheduled_start) || 0, now));
        if (first + length > limit || (strict && first !== earliest)) return false;
        const blocks = [];
        for (const [id, slot] of Object.entries(assignments)) {
            const other = fixturesById.get(id);
            const shared = sharePlayers(m, other);
            const rest = shared ? restBetween(m, other, settings, minimumRest) : 0;
            const end = occupiedEnd(other, slot, now) + rest;
            const start = occupiedStart(other, slot) - rest;
            if (end > first && start < limit) blocks.push({ start, end, court: shared ? null : slot.court_name });
        }
        blocks.sort((a, b) => a.start - b.start);
        let best;
        const dedicated = m.group_id && settings.groupCourts?.[m.group_id];
        for (const court of courts) {
            if (dedicated && court !== dedicated) continue;
            let at = first;
            for (const block of blocks) {
                if (at + length <= block.start) break;
                if (block.court && block.court !== court) continue;
                if (at < block.end) at = nextMinute(block.end);
            }
            if (at + length > limit || (strict && at !== earliest)) continue;
            if (!best || at < best.at || (at === best.at && saved?.court_name === court)) best = { at, court };
            if (at === first && (!saved || saved.court_name === court)) break;
        }
        if (!best) return false;
        const end = iso(best.at + length);
        assignments[m.id] = { court_name: best.court, scheduled_start: iso(best.at), scheduled_end: end };
        return true;
    };
    for (const m of orderedFinals) {
        if (assignments[m.id]) continue;
        const role = settings.divisionRoles[m.division_id] || 'other';
        const override = settings.divisionFinalTimes?.[m.division_id];
        if (override && !validTime.test(override)) throw new Error('Choose a valid final time for each division.');
        const start = override ? localStamp(last.play_date, override) : localStamp(last.play_date, finalsTime) + (role === 'mens_open' && ladies ? duration(ladies) : 0);
        const courts = courtNames(last).filter(c => ['ladies_open', 'mens_open'].includes(role)
            ? c === settings.centreCourt : role === 'other' || c !== settings.centreCourt);
        // Other finals may follow the named programme; named finals and
        // explicit division overrides keep their existing time and day.
        const round = preference(m);
        const strict = role !== 'other' || Boolean(override);
        const earliestStart = roundStart(round, last);
        if ((round?.playDate && round.playDate !== last.play_date) || (strict && start < earliestStart)) {
            fail(`${round.label}: the round plan conflicts with the reserved final on ${last.play_date} at ${localTime(iso(start))}.`);
        }
        const placed = place(m, last, courts, Math.max(start, earliestStart), allowExtension, strict);
        if (!placed) {
            const name = data.divisions.find(d => d.id === m.division_id)?.name || 'Division';
            const conflict = Object.entries(assignments).find(([id, a]) => {
                const other = fixtures.find(f => f.id === id);
                return other && sharePlayers(m, other) && start < Date.parse(a.scheduled_end) + minimumRest && start + duration(m) + minimumRest > Date.parse(a.scheduled_start);
            });
            const reason = conflict ? (() => {
                const other = fixtures.find(f => f.id === conflict[0]);
                return ` It shares possible players with ${data.divisions.find(d => d.id === other.division_id)?.name || 'another division'} (${localTime(conflict[1].scheduled_start)}–${localTime(conflict[1].scheduled_end)}). Allow ${minimumRest / minute} minutes of rest between their matches. Set separate division final times.`;
            })() : ` It needs ${duration(m) / minute} minutes within ${last.start_time.slice(0, 5)}–${last.end_time.slice(0, 5)} on ${last.play_date}, an available court and an allowed division playing day.`;
            fail(`Cannot place ${name} final at ${localTime(iso(start))}.${reason}`);
        }
    }
    const priority = match => preference(match)?.priority ?? reviewed.size;
    const deadline = match => deadlines.get(match.id) || '9999-12-31';
    const bookedStart = match => Date.parse(previous[match.id]?.scheduled_start) || Infinity;
    // With no explicit preference, fill a dedicated court before a flexible
    // match can claim it and force an unnecessary extension.
    const dedicated = match => Boolean(match.group_id && settings.groupCourts?.[match.group_id]);
    const pending = required.filter(m => !assignments[m.id])
        .sort((a, b) => deadline(a).localeCompare(deadline(b)) || priority(a) - priority(b)
            || bookedStart(a) - bookedStart(b) || dedicated(b) - dedicated(a) || compareFixtureOrder(a, b));
    while (pending.length) {
        const index = pending.findIndex(m => (m.dependency_ids || []).every(id => assignments[id] || RESOLVED.includes(fixturesById.get(id)?.status)));
        if (index < 0) fail('A match has an unresolved or circular dependency.');
        const [m] = pending.splice(index, 1);
        const round = preference(m);
        const finishBy = deadlines.get(m.id);
        if (round?.playDate && finishBy && round.playDate > finishBy) {
            fail(`${round.label} is planned for ${round.playDate}, but it feeds a later round planned for ${finishBy}. Choose a different day for one of those rounds.`);
        }
        const earliest = Math.max(0, ...m.dependency_ids.map(id => occupiedEnd(fixturesById.get(id), assignments[id], now) + minimumRest));
        const eligible = days.filter(day => (!finishBy || day.play_date <= finishBy)
            && (!round?.playDate || round.playDate === day.play_date));
        const tryDay = (day, extend) => place(m, day, courtNames(day), Math.max(earliest, roundStart(round, day)), extend);
        // Use all confirmed days before proposing a later close on the last eligible day.
        const placed = eligible.some(day => tryDay(day, extendEarlierDays))
            || (allowExtension && !extendEarlierDays && eligible.reverse().some(day => tryDay(day, true)));
        if (!placed && allowExtension && !extendEarlierDays && days.length > 1) {
            // A feeder may have taken the last day's only slot. Try once more
            // with room on earlier days before asking for another playing date.
            return generateTournamentSchedule(data, suppliedSettings, pinned, roundPlan, { ...options, extendEarlierDays: true });
        }
        if (!placed && (round?.playDate || round?.earliestTime)) {
            const day = round.playDate ? ` on ${round.playDate}` : '';
            const floor = round.earliestTime ? ` from ${round.earliestTime}` : '';
            fail(`Not enough court time for ${round.label}${day}${floor}. Review this round's day or earliest start in round planning.`);
        }
        if (!placed && finishBy) fail(`Not enough court time for ${m.label} before a later round planned for ${finishBy}.`);
        if (!placed && allowExtension) {
            fail(`Not enough court time for ${m.label} before midnight. Add a playing day or make more courts available.`);
        }
        if (!placed && Object.keys(settings.groupCourts || {}).length && !settings.backToBackGroups) {
            fail(`Not enough court time for ${m.label}. To keep one court per group, allow back-to-back matches within a group or extend playing hours.`);
        }
        if (!placed) fail(`Not enough court time for ${m.label}.`);
    }
    const extensions = {};
    if (allowExtension) {
        for (const match of required) {
            const slot = assignments[match.id];
            const date = localDay(slot.scheduled_start);
            const day = days.find(day => day.play_date === date);
            const end = localTime(slot.scheduled_end);
            if (day && date === localDay(slot.scheduled_end) && end > (extensions[date] || day.end_time.slice(0, 5))) {
                extensions[date] = end;
            }
        }
    }
    const proposedDays = days.map(day => extensions[day.play_date] ? { ...day, end_time: extensions[day.play_date] } : day);
    const issues = scheduleIssues({ fixtures, assignments, playDays: proposedDays, settings });
    if (issues.length) fail(issues[0]);
    if (finalsTime === '') delete settings.finalsTime;
    return { assignments, fixtures, settings, extensions };
}

// A repair keeps advertised starts as lower bounds. New plans can use all the
// available space. Neither path edits match results or publishes a timetable.
export function planAutomaticSchedule(data, settings, pins, roundPlan, now = Date.now()) {
    const live = data.matches.some(m => m.actual_start || m.actual_finish || m.status === 'in_progress');
    const keepBookings = Boolean(data.schedule && (live || data.schedule.status === 'published'));
    const divisionDays = { ...settings.divisionDays };
    for (const [id, dates] of Object.entries(data.settings?.divisionDays || {})) {
        if (!dates.length) continue;
        const selected = divisionDays[id];
        divisionDays[id] = selected?.length ? dates.filter(date => selected.includes(date)) : dates;
        if (!divisionDays[id].length) throw new Error('Choose a playing day allowed by the division’s court availability.');
    }
    const groupIds = new Set(data.matches.map(m => m.group_id).filter(Boolean));
    const groupCourts = Object.fromEntries(Object.entries(settings.groupCourts || {}).filter(([id]) => groupIds.has(id)));
    const plan = generateTournamentSchedule(data, {
        ...settings, ...(settings.groupCourts && { groupCourts }), divisionDays, rest: Math.max(settings.rest ?? 10, data.settings?.rest ?? 0),
    }, pins, roundPlan, { allowExtension: true, keepBookings, now: live ? now : 0 });
    const upcoming = plan.fixtures.filter(canMoveBooking);
    const changes = upcoming.flatMap(match => {
        const before = data.schedule?.assignments?.[match.id];
        const after = plan.assignments[match.id];
        if (before?.court_name === after.court_name && Date.parse(before.scheduled_start) === Date.parse(after.scheduled_start)
            && Date.parse(before.scheduled_end) === Date.parse(after.scheduled_end)) return [];
        const division = data.divisions.find(row => row.id === match.division_id);
        const label = [division?.name, match.groupName, match.label].filter(Boolean).join(' · ');
        return [{ id: match.id, label, before, after }];
    }).sort((a, b) => Date.parse(a.after.scheduled_start) - Date.parse(b.after.scheduled_start));
    const finish = Math.max(...upcoming.map(m => Date.parse(plan.assignments[m.id].scheduled_end)));
    return { plan, changes, count: upcoming.length, finish: upcoming.length ? iso(finish) : null };
}
