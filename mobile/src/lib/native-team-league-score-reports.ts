import type { SupabaseClient } from '@supabase/supabase-js';
import { getTeamLeagueGameResult, type LeagueFixture, type LeagueGame, type LeagueSeason } from './native-team-league-standings';

type ScoreClient = Pick<SupabaseClient, 'auth' | 'rpc'>;
type ScoreReportStatus = 'pending' | 'declined' | 'approved' | 'superseded';
export type TeamLeagueScoreReport = {
  id: string; fixtureId: string; teamId: string; revision: number; status: ScoreReportStatus; games: LeagueGame[];
};
export type TeamLeagueScoreReview = {
  eventId: string; fixtureId: string; teamId: string; seasonRevision: number; open: boolean; submission: TeamLeagueScoreReport | null;
};

const editableStatuses: ReadonlySet<ScoreReportStatus> = new Set(['pending', 'declined', 'superseded']);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const revision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const statuses: ReadonlySet<unknown> = new Set(['pending', 'declined', 'approved', 'superseded']);
const id = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');

export class TeamLeagueScoreSubmissionConflict extends Error {
  readonly code = '40001';
  constructor() { super('The fixture or score report changed. Reload the fixtures and review the report again.'); }
}

function fixtureScope(season: LeagueSeason, fixture: LeagueFixture) {
  const eventId = String(season.eventId);
  const current = season.fixtures.find(item => item.id === fixture.id);
  if (!id(eventId) || (typeof season.eventId === 'number' && !Number.isSafeInteger(season.eventId)) || !uuid(fixture.id)
    || !current || current.homeTeamId === current.awayTeamId || current.homeTeamId !== fixture.homeTeamId
    || current.awayTeamId !== fixture.awayTeamId) throw new Error('Open the exact Team League fixture to report its score.');
  return { eventId, fixture: current };
}

function scoreGames(candidate: unknown, season: LeagueSeason, fixture: LeagueFixture, fromForm: boolean): LeagueGame[] {
  const { fixture: current } = fixtureScope(season, fixture);
  const gameCount = season.rules.gamesPerFixture;
  if (!Number.isSafeInteger(gameCount) || gameCount < 1 || gameCount > 32 || !Array.isArray(candidate) || candidate.length !== gameCount) {
    throw new Error('Enter every doubles game in this fixture.');
  }
  const roster = (teamId: string) => new Set(season.teams.find(team => team.id === teamId)?.players.map(player => player.id));
  const home = roster(current.homeTeamId), away = roster(current.awayTeamId);
  return Array.from(candidate, (game, index) => {
    const number = index + 1;
    const pair = (value: unknown, players: Set<string>) => {
      const ids: unknown[] = Array.isArray(value) ? Array.from(value) : [];
      if (ids.length !== 2 || ids[0] === ids[1] || !ids.every((player): player is string => id(player) && players.has(player))) {
        throw new Error(`Choose two different players from each roster for game ${number}.`);
      }
      return ids;
    };
    const homePlayerIds = pair(game?.homePlayerIds, home);
    const awayPlayerIds = pair(game?.awayPlayerIds, away);
    const rows: unknown[] = Array.isArray(game?.sets) ? game.sets : [];
    const blank = (value: unknown) => typeof value === 'string' && value.trim() === '';
    const used = fromForm && rows.length === 3 && Array.isArray(rows[2]) && rows[2].length === 2
      && rows[2].every(blank) ? rows.slice(0, 2) : rows;
    const sets = Array.from(used, row => Array.isArray(row) ? Array.from(row, value => (
      fromForm && typeof value === 'string' && /^\d{1,5}$/.test(value.trim()) ? Number(value) : value
    )) : row);
    if (!getTeamLeagueGameResult(sets)) throw new Error(`Enter a completed best-of-three score for game ${number}.`);
    return { homePlayerIds, awayPlayerIds, sets: sets as LeagueGame['sets'] };
  });
}

export function reviewTeamLeagueScoreGames(candidate: unknown, season: LeagueSeason, fixture: LeagueFixture): LeagueGame[] {
  return scoreGames(candidate, season, fixture, true);
}

function verifyReview(data: unknown, season: LeagueSeason, fixture: LeagueFixture): TeamLeagueScoreReview {
  const { eventId, fixture: current } = fixtureScope(season, fixture);
  const invalid = () => new Error('Could not verify the score report for this fixture.');
  if (!object(data) || data.eventId !== eventId || data.fixtureId !== current.id || !uuid(data.teamId)
    || ![current.homeTeamId, current.awayTeamId].includes(data.teamId)
    || !revision(data.seasonRevision) || typeof data.open !== 'boolean') throw invalid();
  if (data.seasonRevision !== season.revision) throw new TeamLeagueScoreSubmissionConflict();
  if (data.open && current.games.length) throw invalid();

  const raw = data.submission;
  let submission: TeamLeagueScoreReport | null = null;
  if (raw !== null) {
    if (!object(raw) || !uuid(raw.id) || raw.fixtureId !== current.id || raw.teamId !== data.teamId
      || !revision(raw.revision) || !statuses.has(raw.status) || !Array.isArray(raw.games)) throw invalid();
    const status = raw.status as ScoreReportStatus;
    let games: LeagueGame[] = [];
    if (status !== 'superseded') {
      try { games = scoreGames(raw.games, season, current, false); } catch { throw invalid(); }
    }
    submission = { id: raw.id, fixtureId: current.id, teamId: data.teamId, revision: raw.revision, status, games };
  }
  return { eventId, fixtureId: current.id, teamId: data.teamId, seasonRevision: data.seasonRevision, open: data.open, submission };
}

async function verifyActor(client: ScoreClient, actorId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Reopen the league to continue.');
  const { data, error } = await client.auth.getUser();
  if (signal?.aborted || error || !actorId || data?.user?.id !== actorId) {
    throw new Error('Your signed-in account changed. Reopen the league to continue.');
  }
}

function rpc(client: ScoreClient, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const query = client.rpc(name, args);
  return signal && typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
}

export async function readOwnTeamLeagueScoreSubmission(client: ScoreClient, season: LeagueSeason, fixture: LeagueFixture,
  actorId: string, signal?: AbortSignal): Promise<TeamLeagueScoreReview | null> {
  if (season.state !== 'published' || !actorId) return null;
  const { eventId, fixture: current } = fixtureScope(season, fixture);
  await verifyActor(client, actorId, signal);
  const { data, error } = await rpc(client, 'get_my_native_team_league_score_submission',
    { p_event: eventId, p_fixture: current.id }, signal);
  await verifyActor(client, actorId, signal);
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw new Error('Could not load the score report. Try again.');
  return data === null ? null : verifyReview(data, season, current);
}

export async function saveOwnTeamLeagueScoreSubmission(client: ScoreClient, season: LeagueSeason, fixture: LeagueFixture,
  review: TeamLeagueScoreReview, candidate: unknown, actorId: string, signal?: AbortSignal): Promise<TeamLeagueScoreReview> {
  const current = verifyReview(review, season, fixture);
  if (season.state !== 'published' || !current.open || (current.submission && !editableStatuses.has(current.submission.status))) {
    throw new Error('This fixture is closed for score reports.');
  }
  const games = reviewTeamLeagueScoreGames(candidate, season, fixture);
  const expected = current.submission?.revision ?? 0;
  await verifyActor(client, actorId, signal);
  const { data, error } = await rpc(client, 'save_my_native_team_league_score_submission', {
    p_event: current.eventId, p_fixture: current.fixtureId, p_expected_season_revision: current.seasonRevision,
    p_expected_revision: expected, p_games: games,
  }, signal);
  await verifyActor(client, actorId, signal);
  if (error?.code === '40001') throw new TeamLeagueScoreSubmissionConflict();
  if (error) throw new Error(error.message || 'The score report could not be saved.');

  const saved = verifyReview(data, season, fixture);
  if (!saved.open || saved.teamId !== current.teamId || saved.submission?.status !== 'pending' || saved.submission.revision !== expected + 1
    || (current.submission && saved.submission.id !== current.submission.id)
    || JSON.stringify(saved.submission.games) !== JSON.stringify(games)) {
    throw new Error('Could not verify the saved report. Reload it before retrying.');
  }
  return saved;
}
