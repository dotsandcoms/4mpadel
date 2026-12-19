import { canOpenGroupQualification } from './utils/tournament/draws.js';
import { localTime, tournamentRestMinutes } from './utils/tournament/scheduling.js';
import { RESOLVED } from './utils/tournament/workflow.js';

const RESOLVED_GROUP = ['completed', 'walkover', 'retired'];
const RANKED_MODES = ['all', 'best_placed'];

// The guide and the confirmation form must agree on what counts as a saved result.
export function groupStageReview(data, draw) {
    const matches = data.matches.filter(match => match.draw_id === draw.id && match.stage === 'group');
    const entries = new Map(data.entries.filter(entry => entry.draw_id === draw.id).map(entry => [entry.id, entry]));
    const standings = data.standings.filter(standing => standing.draw_id === draw.id);
    const groupSizes = new Map();
    for (const entry of entries.values()) groupSizes.set(entry.group_id, (groupSizes.get(entry.group_id) || 0) + 1);
    const groupIds = [...groupSizes.keys()].filter(Boolean).sort();
    const groupMatchIds = new Set(matches.map(match => match.id));
    const matchSets = data.sets.filter(set => groupMatchIds.has(set.match_id));
    const rules = draw.scoring_rules || {};
    const mode = rules.qualification?.mode || 'fixed';
    const rankedMode = RANKED_MODES.includes(mode);
    const places = Number(draw.advancers_per_group);
    const extras = Number(rules.qualification?.extras || 0);
    const unsupportedQualification = mode !== 'fixed' && !rankedMode;
    const hasPlacement = (Array.isArray(rules.plate_mode) ? rules.plate_mode.length > 0 : Boolean(rules.plate_mode && rules.plate_mode !== 'none'))
        || Boolean(rules.playoff_mode && rules.playoff_mode !== 'none');
    const bookingReview = data.groupPlacementReservations?.[draw.id];
    const expectedPairings = [...groupSizes.values()].reduce((total, size) => total + size * (size - 1) / 2, 0);
    const distinctPairings = new Set(matches.map(match => JSON.stringify([match.entry_one_id, match.entry_two_id].sort())));
    const completeGroups = groupIds.length > 0 && groupIds.length === Number(draw.group_count) && groupIds.length === groupSizes.size
        && [...groupSizes.values()].every(size => size >= (mode === 'all' ? 1 : 2))
        && matches.length === expectedPairings && distinctPairings.size === matches.length && groupMatchIds.size === matches.length
        && matches.every(match => Boolean(match.group_id) && match.entry_one_id !== match.entry_two_id
            && entries.get(match.entry_one_id)?.group_id === match.group_id && entries.get(match.entry_two_id)?.group_id === match.group_id);
    const remaining = matches.filter(match => !RESOLVED_GROUP.includes(match.status)
        || ![match.entry_one_id, match.entry_two_id].includes(match.winner_entry_id));
    const resultCount = matches.length - remaining.length;
    const resolved = completeGroups && resultCount === matches.length;
    const qualifiers = groupIds.map(groupId => standings
        .filter(standing => standing.group_id === groupId && standing.position <= places)
        .sort((first, second) => first.position - second.position));
    const validFixed = Number.isInteger(places) && places > 0 && groupIds.length * places >= 2
        && !standings.some(standing => standing.requires_manual_resolution)
        && qualifiers.every((group, i) => group.length === places && group.every((row, j) =>
            row.position === j + 1 && entries.get(row.entry_id)?.group_id === groupIds[i]))
        && new Set(qualifiers.flat().map(row => row.entry_id)).size === places * groupIds.length;
    return { matches, entries, standings, groupIds, matchSets, rules, mode, rankedMode, places, extras,
        unsupportedQualification, hasPlacement, bookingReview, completeGroups, resultCount, remaining, resolved, qualifiers, validFixed };
}

function groupStep(data, draw, host) {
    const { matches, resultCount, remaining, completeGroups, resolved, places, groupIds, standings, validFixed, bookingReview, hasPlacement } =
        groupStageReview(data, draw);
    const count = groupIds.length * places;
    const opening = count === 8 ? 'quarterfinals' : count === 4 ? 'semifinals' : count === 2 ? 'final' : 'knockout bracket';
    const progress = resultCount + ' of ' + matches.length + ' group results saved';
    if (!completeGroups) return { kind: 'blocked', title: 'Check the group fixtures',
        message: 'Each pair must play every other pair in its group once. Review the draw before continuing.', target: 'draws' };
    if (!resolved) {
        const court = remaining.length === 1 && remaining[0].court_name;
        return { kind: 'play', title: progress, message: court
            ? 'Save the last result on ' + court + ' to review the ' + opening + '.'
            : 'Select a court, press Start when play begins, then Enter result. After the last score, review the ' + opening + ' here.' };
    }
    if (standings.some(row => row.requires_manual_resolution)) {
        const canResolve = host || (!data.event.is_quick_event && data.capabilities.includes('corrections'));
        return { kind: canResolve ? 'ties' : 'blocked', title: 'Resolve tied positions before the ' + opening,
            message: progress + (canResolve ? '. Check the tied teams, put them in finishing order and record the reason.'
                : '. Ask the host organisation owner or admin to resolve the tie in Results.') };
    }
    if (!validFixed) return { kind: 'blocked', title: 'Check the group standings',
        message: progress + '. Refresh to load every qualifying position before confirming the ' + opening + '.' };
    if ((hasPlacement || (host && data.hostSchedule)) && !bookingReview?.token) return {
        kind: 'blocked', title: 'Refresh the reserved courts', message: 'Refresh to check the latest court bookings before confirming the ' + opening + '.' };
    const starts = Object.values(bookingReview?.fixtures || {}).filter(slot => slot.published)
        .map(slot => Date.parse(slot.scheduled_start)).filter(Number.isFinite);
    const first = Math.min(...starts);
    const bookedTime = Number.isFinite(first) && localTime(new Date(first).toISOString());
    const rest = Math.max(tournamentRestMinutes(data.playDays || [], data.settings), Number(data.schedule?.settings?.rest || 0));
    const lastFinish = Math.max(...matches.filter(m => m.status !== 'walkover')
        .map(m => Date.parse(m.actual_finish || m.scheduled_end)).filter(Number.isFinite));
    const delay = Math.ceil((lastFinish + rest * 60000 - first) / 60000);
    if (delay > 0) return { kind: 'blocked', title: 'Allow the full break before the ' + opening, target: 'schedule',
        message: 'Use Shift bookings from ' + bookedTime + ' SAST. Move the remaining matches at least ' + delay
            + (delay === 1 ? ' minute' : ' minutes') + ' later, check closing time and publish the revised schedule. Then return here.' };
    return { kind: 'review', opening, title: 'Group stage complete', message: progress + '. Check the standings and confirm the '
        + opening + ' to unlock the next matches.' + (bookedTime ? ' Play is scheduled for ' + bookedTime + ' SAST.' : '') };
}

function knockoutStep(data, draw, games, host) {
    const pending = games.filter(m => !RESOLVED.includes(m.status))
        .sort((a, b) => a.round_number - b.round_number);
    if (!pending.length) {
        // Older Quick Event backends only offer draw completion.
        if (!host || !data.event.is_quick_event || data.tournamentFinish) return null;
        return draw.status === 'completed' ? { kind: 'done', title: 'Draw complete', message: 'All results have been recorded.' }
            : { kind: 'finish', title: 'All results saved', message: 'Review the results, then select Mark draw complete.' };
    }
    const next = pending.find(m => m.entry_one_id && m.entry_two_id);
    if (!next) return { kind: 'blocked', title: 'Check the preceding results',
        message: 'The next match needs two confirmed pairs. Review the previous round and refresh.' };
    const round = games.filter(m => m.stage === next.stage && m.round_number === next.round_number && m.round_code === next.round_code
        && !['bye', 'cancelled'].includes(m.status));
    const played = round.filter(m => RESOLVED.includes(m.status)).length;
    const final = next.stage === 'knockout' && !next.winner_to_match_id;
    return { kind: 'play', title: (next.round_label || 'Knockout') + ' · ' + played + ' of ' + round.length + ' results saved',
        message: 'Select a court, press Start and enter each result.'
            + (final ? ' Review all scores after the final.' : ' Winners advance automatically.') };
}

// Scope guidance to the operator's current event and the active, published main draws.
export function matchDaySteps(data, workflow, host) {
    if (!data || data.tournamentFinish?.finishedAt || !data.event.is_visible
        || !data.capabilities.includes('draws') || (!host && !data.capabilities.includes('results'))) return [];
    return workflow.rows.flatMap(({ division, main, games, finalised }) => {
        if (finalised || main?.format !== 'group_knockout' || String(main.event_id) !== String(data.event.id)
            || (main.scoring_rules?.qualification?.mode || 'fixed') !== 'fixed'
            || !['published', 'in_progress', 'completed'].includes(main.status)) return [];
        const own = games.filter(game => game.draw_id === main.id);
        const step = own.some(m => m.stage === 'knockout') ? knockoutStep(data, main, own, host)
            : canOpenGroupQualification(data, main, host) && groupStep(data, main, host);
        return step ? [{ ...step, draw: main, division }] : [];
    });
}
