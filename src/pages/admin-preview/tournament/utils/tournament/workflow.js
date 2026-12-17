export const RESOLVED = ['completed', 'walkover', 'retired', 'cancelled', 'bye'];
export const PUBLISHED = ['published', 'in_progress', 'completed'];
export const FORMATS = { knockout: 'Knockout', group_only: 'Round robin', group_knockout: 'Groups + knockout', americano: 'Americano', team_americano: 'Team Americano' };
export const activeDivisions = divisions => divisions.filter(d => d.is_active !== false && !['cancelled', 'archived'].includes(d.status));
export const canReviewTournamentFinish = (data, client, host) => data?.event?.is_visible === true
    && !data.event.is_league && !data.event.is_weekly && !data.event.is_quick_event
    && (host || data.capabilities.includes('corrections')) && typeof client.reviewTournamentFinish === 'function';
const PRIVATE_SCHEDULE_ACTIONS = {
    'missing-draw': 'create and save a draw',
    'refresh-draft': 'confirm preparation and save a fresh draw',
    'publish-other-draw': 'publish the remaining linked draw',
    'review-rotation-courts': 'review the private rotation court plan',
};

export function needsFreshDraw(draw, confirmation) {
    const revision = draw?.scoring_rules?.preparation_revision;
    return draw?.status === 'draft' && revision != null && Number(revision) !== Number(confirmation?.revision);
}

export function tournamentWorkflow({ divisions = [], draws = [], matches = [], confirmations = [], schedule = null, finalisations = [], privateSchedulePlanning, privateScheduleBlockers, tournamentFinish }) {
    const rows = activeDivisions(divisions).map(division => {
        const own = draws.filter(d => d.division_id === division.id && d.status !== 'archived');
        const main = own.find(d => d.draw_kind === 'main');
        const games = matches.filter(m => own.some(d => d.id === m.draw_id));
        const confirmation = confirmations.find(c => c.division_id === division.id);
        const published = Boolean(main && own.every(d => PUBLISHED.includes(d.status)));
        const complete = games.length > 0 && own.every(d => d.format !== 'group_knockout' || games.some(m => m.draw_id === d.id && m.stage === 'knockout')) && games.every(m => RESOLVED.includes(m.status));
        const finalised = finalisations.some(f => f.division_id === division.id && f.valid !== false);
        const rotationNeedsCompletion = main?.format === 'americano' && main.status !== 'completed';
        const staleDraft = needsFreshDraw(main, confirmation);
        return { division, main, games, published, complete, finalised, confirmation, rotationNeedsCompletion, staleDraft,
            players: Boolean(confirmation?.players_confirmed_at && confirmation?.players_valid !== false),
            seeds: Boolean(confirmation?.seeds_confirmed_at && confirmation?.seeds_valid !== false),
            format: Boolean(confirmation?.format_confirmed_at),
            resolved: games.filter(m => RESOLVED.includes(m.status)).length,
        };
    });
    const blockers = rows.filter(r => !r.published).map(r => ({ divisionId: r.division.id, workspace: 'draws', message: `${r.division.name}: ${r.main ? 'publish the draw' : 'create and publish a draw'}` }));
    const ready = rows.length > 0 && blockers.length === 0;
    const privatePlanning = privateSchedulePlanning === true && Array.isArray(privateScheduleBlockers);
    const planningBlockers = privatePlanning ? privateScheduleBlockers.map(({ divisionId, reason }) => {
        const row = rows.find(row => String(row.division.id) === String(divisionId));
        const name = row?.division.name || 'Division';
        if (row?.staleDraft) return { divisionId, workspace: 'draws', message: name + ' changed after the draw was saved. Regenerate the preview and save the draft.' };
        return { divisionId, workspace: 'draws', message: `${name}: ${PRIVATE_SCHEDULE_ACTIONS[reason] || 'review the saved draw'}` };
    }) : blockers.map(blocker => {
        const row = rows.find(item => item.division.id === blocker.divisionId);
        if (row.staleDraft) return { ...blocker, message: row.division.name + ' changed after the draw was saved. Regenerate the preview, review the pairings and save the draft.' };
        return blocker;
    });
    const canPlanSchedule = rows.length > 0 && (ready || (privatePlanning && !planningBlockers.length));
    const live = matches.some(m => m.status === 'in_progress' || (m.entry_one_id && m.entry_two_id && ['completed', 'walkover', 'retired'].includes(m.status)));
    const finished = typeof tournamentFinish?.finishedAt === 'string' && Number.isFinite(Date.parse(tournamentFinish.finishedAt));
    const finalised = rows.length > 0 && rows.every(row => row.finalised);
    const canFinalise = ready && rows.every(row => row.finalised || row.complete && !row.rotationNeedsCompletion);
    const finishAvailable = tournamentFinish?.finishedAt === null;
    let phase = live ? 'Live' : canPlanSchedule ? 'Schedule' : rows.length ? 'Prepare' : 'Setup';
    if (finished) phase = 'Complete';
    else if (finalised) phase = finishAvailable ? 'Review finish' : 'Results';
    else if (canFinalise) phase = finishAvailable ? 'Finalise divisions' : 'Results';
    const next = canPlanSchedule && !schedule ? { workspace: 'schedule', message: 'Plan the tournament schedule' }
        : canPlanSchedule && !ready ? { workspace: 'schedule', message: 'Review the private schedule and draws' }
        : planningBlockers[0] || (ready && schedule?.status !== 'published' ? { workspace: 'schedule', message: 'Review and publish the tournament schedule' } : { workspace: 'results', message: 'Open tournament live & results' });
    return { rows, blockers, planningBlockers, ready, privatePlanning, canPlanSchedule, phase, next };
}

export function inferFinalRole(division) {
    // Used once to prepopulate an editable persisted mapping, never during placement.
    const name = String(division.name || '').toLowerCase().replace(/[’']/g, '');
    if (/^(ladies|womens?)\s+open$/.test(name)) return 'ladies_open';
    if (/^mens?\s+open$/.test(name)) return 'mens_open';
    if (/^mens?\s+(advanced|challengers)(\s*\/.*)?$/.test(name)) return 'mens_advanced';
    return 'other';
}
export function defaultSettings(divisions = []) {
    return { finalsTime: '', centreCourt: 'Court 1', duration: 60, rest: 10,
        divisionRoles: Object.fromEntries(divisions.map(d => [d.id, inferFinalRole(d)])), divisionDays: {} };
}
