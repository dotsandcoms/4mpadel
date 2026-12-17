export const CAPABILITIES = {
    settings: 'Event settings', players: 'Players & eligibility', seeds: 'Seeding & formats',
    draws: 'Draws & publication', schedule: 'Schedule & publication', results: 'Enter results',
    corrections: 'Correct results & finalise', finance: 'Finances', access: 'Manage access',
};
export const ROLE_PRESETS = {
    administrator: { label: 'Tournament administrator', capabilities: Object.keys(CAPABILITIES) },
    operations: { label: 'Draw & schedule operator', capabilities: ['settings', 'players', 'seeds', 'draws', 'schedule'] },
    results: { label: 'Results operator', capabilities: ['results'] },
    finance: { label: 'Finance operator', capabilities: ['finance'] },
};
export const WORKSPACES = [
    ['overview', 'Overview', null], ['details', 'Event details', 'settings'],
    ['players', 'Players', 'players'], ['divisions', 'Divisions', 'seeds'],
    ['draws', 'Draws', 'draws'], ['schedule', 'Schedule', 'schedule'],
    ['results', 'Results', 'results'], ['messaging', 'Messaging', null],
    ['help', 'Help requests', null], ['finances', 'Finances', 'finance'],
    ['activity', 'Activity log', null], ['access', 'Access', 'access'],
];
export const can = (capabilities, capability) => capabilities?.includes(capability) || false;
export const canEditCourtAvailability = capabilities => can(capabilities, 'settings') || can(capabilities, 'host_schedule_settings');
export const visibleWorkspaces = (capabilities, canMessage = false, canHelp = false) => WORKSPACES.filter(([id, , capability]) => {
    // Messaging and Help have their own access checks, independent of tournament roles.
    if (id === 'messaging') return canMessage;
    if (id === 'help') return canHelp;
    return !capability || can(capabilities, capability) || (id === 'results' && can(capabilities, 'corrections'))
        || (id === 'players' && can(capabilities, 'host_players_review')) || (id === 'details' && canEditCourtAvailability(capabilities));
});
export const defaultWorkspace = capabilities => capabilities.length === 1 && capabilities[0] === 'results' ? 'results' : 'overview';

export function eventTournamentWorkspaces(permissions, scopeId, event) {
    if (scopeId !== 'all' || !event?.is_manual || !event.id) return [];
    const caps = permissions?.role === 'super_admin' ? Object.keys(CAPABILITIES)
        : permissions?.tournamentAssignments?.find(row => String(row.id) === String(event.id))?.capabilities || [];
    return visibleWorkspaces(caps).map(([id]) => id).filter(id => ['draws', 'schedule', 'results'].includes(id));
}

export function tournamentDivisionForLink(divisions, requested) {
    return requested ? divisions.find(division => String(division.id) === requested)?.id : undefined;
}
