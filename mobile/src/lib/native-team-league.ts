import type { EventDetail } from './events';
import { hasVerifiedNativeLeaguePools, type LeagueSeason } from './native-team-league-standings';
import { supabase } from './supabase';

const eventKey = (value: unknown) => /^[1-9]\d*$/.test(String(value ?? '')) ? String(value) : null;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const integer = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
export type LeagueEvent = Pick<EventDetail, 'id' | 'is_manual' | 'is_league' | 'is_weekly' | 'is_quick_event'
  | 'is_visible' | 'event_status' | 'sanction_status' | 'registration_access'>;

export function publicNativeLeagueEventKey(event: LeagueEvent) {
  return event.is_manual === true && event.is_league === true
    && event.is_weekly !== true && event.is_quick_event !== true
    && event.is_visible !== false && event.event_status !== 'cancelled'
    && (event.sanction_status == null || event.sanction_status === 'approved')
    && (event.registration_access ?? 'public') === 'public' ? eventKey(event.id) : null;
}

function readReceipt(value: unknown, eventId: string): LeagueSeason | null {
  if (!record(value) || eventKey(value.eventId) !== eventId || (value.state !== 'published' && value.state !== 'completed')
    || !integer(value.revision, 1, Number.MAX_SAFE_INTEGER) || !Array.isArray(value.teams) || !Array.isArray(value.fixtures)
    || !record(value.rules) || !integer(value.rules.gamesPerFixture, 1, 32)
    || ![value.rules.winPoints, value.rules.drawPoints, value.rules.lossPoints].every(points => integer(points, 0, 32767))) return null;
  const teamIds = new Set<string>();
  for (const team of value.teams) {
    if (!record(team) || !nonempty(team.id) || teamIds.has(team.id) || !nonempty(team.name) || !Array.isArray(team.players)
      || !team.players.every(player => record(player) && nonempty(player.id) && nonempty(player.name))) return null;
    teamIds.add(team.id);
  }
  const fixtureIds = new Set<string>();
  for (const fixture of value.fixtures) {
    if (!record(fixture) || !nonempty(fixture.id) || fixtureIds.has(fixture.id) || !integer(fixture.round, 1, 64)
      || !nonempty(fixture.homeTeamId) || !nonempty(fixture.awayTeamId) || fixture.homeTeamId === fixture.awayTeamId
      || !teamIds.has(fixture.homeTeamId) || !teamIds.has(fixture.awayTeamId)
      || (fixture.startsAt !== null && !nonempty(fixture.startsAt)) || (fixture.court !== null && !nonempty(fixture.court))
      || !Array.isArray(fixture.games)
      || !fixture.games.every(game => record(game) && Array.isArray(game.homePlayerIds) && game.homePlayerIds.every(nonempty)
        && Array.isArray(game.awayPlayerIds) && game.awayPlayerIds.every(nonempty)
        && Array.isArray(game.sets) && game.sets.every(set => Array.isArray(set) && set.length === 2 && set.every(gameCount => integer(gameCount, 0, 32767))))) return null;
    fixtureIds.add(fixture.id);
  }
  const season = value as LeagueSeason;
  return hasVerifiedNativeLeaguePools(season) ? season : null;
}

export async function fetchPublicNativeTeamLeague(event: LeagueEvent): Promise<LeagueSeason | null> {
  const id = publicNativeLeagueEventKey(event);
  if (!id) return null;
  try {
    const { data, error } = await supabase.rpc('get_public_native_team_league_with_pools', { p_event: id });
    if (error?.code === 'PGRST202' || error?.code === '42883') {
      const legacy = await supabase.rpc('get_public_native_team_league', { p_event: id });
      const season = legacy.error ? null : readReceipt(legacy.data, id);
      return season?.pools?.length ? null : season;
    }
    return !error && record(data) && Array.isArray(data.pools) ? readReceipt(data, id) : null;
  } catch {
    return null;
  }
}

export const eventDetailTabs = ['Overview', 'Activity', 'Players', 'Draws', 'Results', 'Media'] as const;
export type EventDetailTab = typeof eventDetailTabs[number];
export type TeamLeagueSection = 'Teams' | 'Fixtures' | 'Standings';
const leagueTabs: Partial<Record<EventDetailTab, TeamLeagueSection>> = { Players: 'Teams', Draws: 'Fixtures', Results: 'Standings' };

export function requestedEventDetailTab(tab: string | undefined, drawSelected: boolean): EventDetailTab {
  return eventDetailTabs.find(label => label === tab) ?? (drawSelected ? 'Draws' : 'Overview');
}

export function nativeLeagueSection(tab: EventDetailTab, season: LeagueSeason | null): TeamLeagueSection | null {
  return season ? leagueTabs[tab] ?? null : null;
}
