export const KIT_KAT_LEAGUE_ID = 940;
export const KIT_KAT_POOL_ID = 12616;

const competitionTabs = { players: 'teams', draws: 'fixtures', results: 'standings' } as const;
const calendarTab = { teams: 'Players', fixtures: 'Draws', standings: 'Results' } as const;
const leagueRoute = /^(?:https:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?teamleague\/940(?:\/[a-z0-9_-]+)?\/?(?:\?([^#\s\\]*))?(?:#[^\s\\]*)?$/i;

export function kitKatCompetitionPath(tab?: string | null) {
  const key = tab?.toLowerCase() ?? '';
  return Object.hasOwn(competitionTabs, key)
    ? `/tournaments/kit-kat-league?tab=${competitionTabs[key as keyof typeof competitionTabs]}` : null;
}

export function kitKatCompetitionTab(tab?: string | null) {
  return Object.values(competitionTabs).find(value => value === tab) ?? 'teams';
}

export function kitKatCompetitionSection(tab: string) {
  const key = tab.toLowerCase();
  if (!Object.hasOwn(competitionTabs, key)) return undefined;
  const section = competitionTabs[key as keyof typeof competitionTabs];
  return section[0].toUpperCase() + section.slice(1);
}

export function kitKatCalendarTab(tab?: string | null) {
  const key = tab?.toLowerCase() ?? '';
  if (Object.hasOwn(competitionTabs, key)) return calendarTab[competitionTabs[key as keyof typeof competitionTabs]];
  return Object.hasOwn(calendarTab, key) ? calendarTab[key as keyof typeof calendarTab] : undefined;
}

export function leaguePlayerId(url: unknown) {
  const path = typeof url === 'string' && url.match(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/(R\d{9})(?=[/?#]|$)/i);
  return path ? path[1].toUpperCase() : undefined;
}

type CalendarKitKatEvent = {
  is_manual?: boolean | null; is_league?: boolean | null; is_quick_event?: boolean | null; is_weekly?: boolean | null;
  is_visible?: boolean | null; cancelled_at?: string | null; registration_access?: string | null; sanction_status?: string | null;
  event_status?: string | null; rankedin_id?: string | number | null; rankedin_url?: string | null;
};

export function isKitKatSourceLink(value: unknown) {
  return typeof value === 'string' && leagueRoute.test(value.trim());
}

function isKitKatCalendarEvent(event?: CalendarKitKatEvent | null) {
  if (event?.is_manual !== false || event.is_league !== true || event.is_quick_event || event.is_weekly
    || event.is_visible !== true || event.cancelled_at || (event.registration_access ?? 'public') !== 'public'
    || (event.sanction_status ?? 'approved') !== 'approved'
    || ['draft', 'pending', 'private', 'unlisted', 'withdrawn', 'cancelled', 'canceled', 'archived'].includes(event.event_status?.toLowerCase() ?? '')
    || (event.rankedin_id != null && String(event.rankedin_id).trim() !== String(KIT_KAT_LEAGUE_ID))) return false;

  const match = event.rankedin_url?.trim().match(leagueRoute);
  if (!match) return false;
  // React Native's URL parsers handle repeated equals signs differently from browsers.
  const pools: string[] = [];
  try {
    for (const field of (match[1] ?? '').split('&')) {
      const equal = field.indexOf('=');
      const key = equal < 0 ? field : field.slice(0, equal);
      if (decodeURIComponent(key).toLowerCase() === 'pool') {
        pools.push(equal < 0 ? '' : decodeURIComponent(field.slice(equal + 1)));
      }
    }
    return !pools.length || pools.length === 1 && pools[0] === String(KIT_KAT_POOL_ID);
  } catch {
    return false;
  }
}

type ArchiveRecord = Record<string, unknown>;
type KitKatSeason = {
  teams: ArchiveRecord[];
  board: { MatchesSectionModel: { Rounds: { Matches: ArchiveRecord[] }[] } };
};
type ArchiveClient = {
  rpc(name: 'get_public_team_league_season', args: { p_league: number; p_pool: number }): PromiseLike<{ data: unknown; error?: unknown }>;
};

const record = (value: unknown): value is ArchiveRecord => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());
const id = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function verifiedScore(value: unknown) {
  return record(value) && whole(value.FirstParticipantScore) && whole(value.SecondParticipantScore);
}

function verifiedGame(value: unknown): value is ArchiveRecord & { Id: string } {
  if (!record(value) || !id(value.Id) || !record(value.Challenger) || !record(value.Challenged) || !record(value.MatchResult)) return false;
  const { Score, IsFirstParticipantWinner } = value.MatchResult;
  return [value.Challenger, value.Challenged].every(side => text(side.Name) && text(side.Player2Name))
    && typeof IsFirstParticipantWinner === 'boolean' && verifiedScore(Score)
    && record(Score) && Array.isArray(Score.DetailedScoring) && Score.DetailedScoring.every(verifiedScore);
}

function verifiedSeason(value: unknown): value is KitKatSeason {
  if (!record(value) || value.source !== 'archive' || value.leagueId !== String(KIT_KAT_LEAGUE_ID)
    || value.poolId !== String(KIT_KAT_POOL_ID) || value.coverage !== 'complete-published-season'
    || !Array.isArray(value.teams) || value.teams.length !== 8 || !record(value.board) || !record(value.games)) return false;
  const { Standings, MatchesSectionModel } = value.board;
  if (!record(Standings) || !Array.isArray(Standings.ScoresViewModels) || Standings.ScoresViewModels.length !== 8
    || !record(MatchesSectionModel) || !Array.isArray(MatchesSectionModel.Rounds) || MatchesSectionModel.Rounds.length !== 7
    || Object.keys(value.games).length !== 28) return false;

  const teams = new Map<string, string>();
  for (const team of value.teams) {
    if (!record(team) || !id(team.Id) || teams.has(team.Id) || !text(team.Name) || !Array.isArray(team.Players) || !team.Players.length
      || !team.Players.every(player => record(player) && text(player.Name) && leaguePlayerId(player.Url) && typeof player.IsCaptain === 'boolean')) return false;
    teams.set(team.Id, team.Name);
  }

  const standingsIds = new Set<string>();
  for (const row of Standings.ScoresViewModels) {
    if (!record(row) || !id(row.ParticipantId) || !teams.has(row.ParticipantId) || standingsIds.has(row.ParticipantId)
      || teams.get(row.ParticipantId) !== row.ParticipantName || !whole(row.Standing) || row.Standing < 1 || row.Standing > 8
      || row.Played !== 7 || !whole(row.Wins) || !whole(row.Draws) || !whole(row.Losses)
      || row.Wins + row.Draws + row.Losses !== row.Played || !whole(row.MatchPoints)) return false;
    standingsIds.add(row.ParticipantId);
  }

  const roundIds = new Set<number>();
  const matchIds = new Set<string>();
  const matchPairs = new Set<string>();
  const gameIds = new Set<string>();
  for (const round of MatchesSectionModel.Rounds) {
    if (!record(round) || !whole(round.RoundNumber) || round.RoundNumber < 1 || round.RoundNumber > 7 || roundIds.has(round.RoundNumber)
      || !Array.isArray(round.Matches) || round.Matches.length !== 4) return false;
    roundIds.add(round.RoundNumber);
    const roundTeamIds = new Set<string>();
    for (const match of round.Matches) {
      if (!record(match) || !id(match.MatchId) || matchIds.has(match.MatchId) || !record(match.Details)
        || ![match.Details.Date, match.Details.Time, match.Details.LocationName].every(detail => detail == null || text(detail))) return false;
      const sides = [];
      for (const side of [match.Team1, match.Team2]) {
        if (!record(side) || !id(side.Id) || !teams.has(side.Id) || roundTeamIds.has(side.Id)
          || teams.get(side.Id) !== side.Name || !whole(side.Result)) return false;
        sides.push(side.Id);
        roundTeamIds.add(side.Id);
      }
      const pair = sides.sort().join(':');
      if (matchPairs.has(pair)) return false;
      matchPairs.add(pair);
      matchIds.add(match.MatchId);
      const games = value.games[match.MatchId];
      if (!Array.isArray(games) || games.length !== 4) return false;
      for (const game of games) {
        if (!verifiedGame(game) || gameIds.has(game.Id)) return false;
        gameIds.add(game.Id);
      }
    }
  }
  return true;
}

export async function readKitKatSeason(client: ArchiveClient): Promise<KitKatSeason | null> {
  try {
    const { data, error } = await client.rpc('get_public_team_league_season', { p_league: KIT_KAT_LEAGUE_ID, p_pool: KIT_KAT_POOL_ID });
    return !error && verifiedSeason(data) ? data : null;
  } catch {
    return null;
  }
}

export async function readKitKatCalendarSeason(client: ArchiveClient, event?: CalendarKitKatEvent | null) {
  return isKitKatCalendarEvent(event) ? readKitKatSeason(client) : null;
}
