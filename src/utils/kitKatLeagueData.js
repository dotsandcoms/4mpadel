export const KIT_KAT_LEAGUE_ID = 940;
export const KIT_KAT_POOL_ID = 12616;

const kitKatTabs = { players: 'teams', draws: 'fixtures', results: 'standings' };

export function kitKatCompetitionPath(tab) {
    return Object.hasOwn(kitKatTabs, tab) ? `/tournaments/kit-kat-league?tab=${kitKatTabs[tab]}` : null;
}

export function kitKatCompetitionTab(tab) {
    return Object.values(kitKatTabs).includes(tab) ? tab : 'teams';
}

export async function readKitKatCalendarSeason(client, event) {
    if (event?.is_manual !== false || event.is_league !== true || event.is_quick_event || event.is_weekly
        || event.is_visible !== true || event.cancelled_at || (event.registration_access ?? 'public') !== 'public'
        || (event.sanction_status ?? 'approved') !== 'approved'
        || ['draft', 'pending', 'private', 'unlisted', 'withdrawn', 'cancelled', 'canceled', 'archived'].includes(event.event_status?.toLowerCase())
        || (event.rankedin_id != null && String(event.rankedin_id).trim() !== String(KIT_KAT_LEAGUE_ID))) return null;

    const link = event.rankedin_url?.trim();
    const match = link?.match(/^(?:https:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?teamleague\/([1-9]\d*)(?=[/?#]|$)/i);
    if (match?.[1] !== String(KIT_KAT_LEAGUE_ID)) return null;

    const pools = [...new URL(link, 'https://www.rankedin.com').searchParams]
        .filter(([key]) => key.toLowerCase() === 'pool');
    if (pools.length > 1 || (pools.length && pools[0][1] !== String(KIT_KAT_POOL_ID))) return null;
    return readKitKatSeason(client);
}

export function leaguePlayerId(url) {
    const path = typeof url === 'string' && url.match(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/(R\d{9})(?=[/?#]|$)/i);
    return path?.[1]?.toUpperCase() || null;
}

export async function readKitKatSeason(client) {
    try {
        const { data, error } = await client.rpc('get_public_team_league_season', {
            p_league: KIT_KAT_LEAGUE_ID, p_pool: KIT_KAT_POOL_ID,
        });
        if (error || data?.source !== 'archive' || data.leagueId !== String(KIT_KAT_LEAGUE_ID)
            || data.poolId !== String(KIT_KAT_POOL_ID) || data.coverage !== 'complete-published-season'
            || !Array.isArray(data.teams) || data.teams.length !== 8 || data.board?.Standings?.ScoresViewModels?.length !== 8
            || data.board?.MatchesSectionModel?.Rounds?.length !== 7 || !data.games) return null;
        const fixtures = data.board.MatchesSectionModel.Rounds.flatMap(round => round.Matches);
        const ids = new Set(fixtures.map(match => String(match.MatchId)));
        if (fixtures.length !== 28 || ids.size !== 28 || Object.keys(data.games).length !== ids.size
            || ![...ids].every(id => Array.isArray(data.games[id]) && data.games[id].length === 4)) return null;
        return data;
    } catch {
        return null;
    }
}
