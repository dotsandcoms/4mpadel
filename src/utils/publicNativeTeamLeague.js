import { hasVerifiedNativeLeaguePools } from './nativeTeamLeagueStandings.js';

const eventKey = id => /^[1-9]\d*$/.test(String(id ?? '')) ? String(id) : null;

export function publicTeamLeagueEventId(event) {
    return event?.is_manual === true && event.is_league === true && event.is_weekly !== true && event.is_quick_event !== true
        && event.is_visible !== false && event.event_status !== 'cancelled'
        && (event.sanction_status == null || event.sanction_status === 'approved')
        && (event.registration_access ?? 'public') === 'public' ? eventKey(event.id) : null;
}

export async function readPublicNativeTeamLeague(client, eventId, signal) {
    const id = eventKey(eventId);
    if (!id || signal?.aborted) return null;
    try {
        const read = name => {
            const query = client.rpc(name, { p_event: id });
            return signal && typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
        };
        let { data, error } = await read('get_public_native_team_league_with_pools');
        if (signal?.aborted) return null;
        const legacy = ['PGRST202', '42883'].includes(error?.code);
        if (legacy) ({ data, error } = await read('get_public_native_team_league'));
        if (error || signal?.aborted || eventKey(data?.eventId) !== id
            || !['published', 'completed'].includes(data.state)
            || !Number.isSafeInteger(data.revision) || data.revision < 1
            || !data.rules || (legacy ? data.pools?.length : !Array.isArray(data.pools)) || !hasVerifiedNativeLeaguePools(data)) return null;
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
