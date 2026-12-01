const eventKey = id => /^[1-9]\d*$/.test(String(id ?? '')) ? String(id) : null;

export function publicTeamLeagueEventId(event) {
    return event?.is_manual === true && event.is_league === true && event.is_weekly !== true && event.is_quick_event !== true
        && event.is_visible !== false && event.event_status !== 'cancelled' ? eventKey(event.id) : null;
}

export async function readPublicNativeTeamLeague(client, eventId, signal) {
    const id = eventKey(eventId);
    if (!id || signal?.aborted) return null;
    try {
        const query = client.rpc('get_public_native_team_league', { p_event: id });
        const { data, error } = await (signal && typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query);
        if (error || signal?.aborted || eventKey(data?.eventId) !== id
            || !['published', 'completed'].includes(data.state)
            || !Number.isSafeInteger(data.revision) || data.revision < 1
            || !Array.isArray(data.teams) || !Array.isArray(data.fixtures) || !data.rules) return null;
        return data;
    } catch {
        return null;
    }
}

const competitionTabs = { players: 'league-teams', draws: 'league-fixtures', results: 'league-standings' };
const legacyTabs = Object.fromEntries(Object.entries(competitionTabs).map(([tab, leagueTab]) => [leagueTab, tab]));

export function eventCompetitionTab(tab, hasLeague) {
    const tabs = hasLeague ? competitionTabs : legacyTabs;
    return Object.hasOwn(tabs, tab) ? tabs[tab] : tab;
}
