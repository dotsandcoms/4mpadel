import type { SupabaseClient } from '@supabase/supabase-js';
import type { LeaguePlayer, LeagueSeason } from './native-team-league-standings';

type CaptainClient = Pick<SupabaseClient, 'auth' | 'rpc'>;
type CaptainPair = [string, string];
export type CaptainFixture = {
  id: string; round: number; startsAt: string; court: string; opponentName: string;
  editable: boolean; revision: number; pairs: CaptainPair[] | null;
};
export type CaptainLineups = {
  eventId: string; teamId: string; teamName: string; gamesPerFixture: number;
  roster: LeaguePlayer[]; fixtures: CaptainFixture[];
};

const id = (value: unknown) => /^[1-9]\d*$/.test(String(value ?? '')) ? String(value) : null;
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export class CaptainLineupConflict extends Error {
  readonly code = '40001';
  constructor() { super('This line-up changed. Reload the saved line-up and review it again.'); }
}

async function verifyActor(client: CaptainClient, actorId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Reopen the league to continue.');
  const { data, error } = await client.auth.getUser();
  if (error || !actorId || data?.user?.id !== actorId || signal?.aborted) {
    throw new Error('Your signed-in account changed. Reopen the league to continue.');
  }
}

function rpc(client: CaptainClient, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const request = client.rpc(name, args);
  return signal && typeof request.abortSignal === 'function' ? request.abortSignal(signal) : request;
}

export function reviewCaptainPairs(pairs: unknown, roster: LeaguePlayer[], gameCount: number): CaptainPair[] {
  const players = new Set(roster.map(player => id(player.id)));
  if (!Array.isArray(pairs) || pairs.length !== gameCount) throw new Error('Choose a pair for every game.');
  return Array.from(pairs, (pair, index) => {
    const [first, second] = Array.isArray(pair) ? pair.map(id) : [];
    if (pair?.length !== 2 || !first || !second || first === second || !players.has(first) || !players.has(second)) {
      throw new Error(`Choose two different players from your team for Game ${index + 1}.`);
    }
    return [first, second];
  });
}

function verifiedLineups(data: unknown, eventId: string, season: LeagueSeason): CaptainLineups {
  const invalid = () => new Error('Could not verify your captain line-ups for this league.');
  const gameCount = season.rules.gamesPerFixture;
  if (!object(data) || id(data.eventId) !== eventId || !uuid(data.teamId) || typeof data.teamName !== 'string'
    || data.gamesPerFixture !== gameCount || !Number.isInteger(gameCount) || gameCount < 1 || gameCount > 32
    || !Array.isArray(data.players) || !Array.isArray(data.fixtures)) throw invalid();
  const team = season.teams.find(item => item.id === data.teamId);
  if (!team || team.name !== data.teamName) throw invalid();

  const publicPlayers = new Map(team.players.map(player => [id(player.id), player.name]));
  const roster = data.players.map((player: unknown): LeaguePlayer => {
    if (!object(player) || typeof player.name !== 'string') throw invalid();
    const playerKey = id(player.id);
    if (!playerKey || publicPlayers.get(playerKey) !== player.name) throw invalid();
    return { id: playerKey, name: player.name };
  });
  if (roster.length !== publicPlayers.size || new Set(roster.map(player => player.id)).size !== roster.length) throw invalid();

  const opponents = new Map(season.teams.map(item => [item.id, item.name]));
  const publicFixtures = new Map(season.fixtures.filter(fixture => [fixture.homeTeamId, fixture.awayTeamId].includes(team.id))
    .map(fixture => [fixture.id, fixture]));
  const seen = new Set<string>();
  const fixtures = data.fixtures.map((fixture: unknown): CaptainFixture => {
    if (!object(fixture) || !uuid(fixture.id) || seen.has(fixture.id)) throw invalid();
    const known = publicFixtures.get(fixture.id);
    const opponent = known && opponents.get(known.homeTeamId === team.id ? known.awayTeamId : known.homeTeamId);
    if (!known || !opponent || !known.startsAt || !known.court || fixture.round !== known.round
      || fixture.opponentName !== opponent || fixture.court !== known.court || typeof fixture.editable !== 'boolean'
      || typeof fixture.startsAt !== 'string' || !Number.isFinite(Date.parse(fixture.startsAt))
      || Date.parse(fixture.startsAt) !== Date.parse(known.startsAt) || typeof fixture.revision !== 'number'
      || !Number.isSafeInteger(fixture.revision) || fixture.revision < 0 || (fixture.revision === 0) !== (fixture.pairs === null)) {
      throw invalid();
    }
    seen.add(fixture.id);
    return { id: fixture.id, round: known.round, startsAt: fixture.startsAt, court: known.court, opponentName: opponent,
      editable: fixture.editable && known.games.length === 0, revision: fixture.revision,
      pairs: fixture.pairs === null ? null : reviewCaptainPairs(fixture.pairs, roster, gameCount) };
  });
  if (fixtures.length !== publicFixtures.size) throw invalid();
  return { eventId, teamId: team.id, teamName: team.name, gamesPerFixture: gameCount, roster, fixtures };
}

export async function readVerifiedCaptainLineups(client: CaptainClient, season: LeagueSeason | null,
  actorId: string | null, signal?: AbortSignal): Promise<CaptainLineups | null> {
  const eventId = id(season?.eventId);
  if (season?.state !== 'published' || !eventId || !actorId) return null;
  await verifyActor(client, actorId, signal);
  const { data, error } = await rpc(client, 'get_my_native_team_league_lineups', { p_event: eventId }, signal);
  await verifyActor(client, actorId, signal);
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw new Error('Could not load your captain line-ups. Try again.');
  return data === null ? null : verifiedLineups(data, eventId, season);
}

export async function readCaptainLineups(client: CaptainClient, season: LeagueSeason | null, actorId: string | null, signal?: AbortSignal) {
  try { return await readVerifiedCaptainLineups(client, season, actorId, signal); }
  catch { return null; }
}

export async function saveCaptainLineup(client: CaptainClient, captain: CaptainLineups, fixture: CaptainFixture,
  candidate: unknown, actorId: string, signal?: AbortSignal): Promise<CaptainFixture> {
  const pairs = reviewCaptainPairs(candidate, captain.roster, captain.gamesPerFixture);
  const known = captain.fixtures.find(item => item.id === fixture.id);
  if (!fixture.editable || known?.editable === false) throw new Error('This fixture is closed for captain line-ups.');
  if (!known || fixture.round !== known.round || fixture.startsAt !== known.startsAt || fixture.court !== known.court
    || fixture.opponentName !== known.opponentName) throw new Error('Choose one of your current league fixtures.');
  await verifyActor(client, actorId, signal);
  const { data, error } = await rpc(client, 'save_my_native_team_league_lineup', {
    p_event: captain.eventId, p_fixture: fixture.id, p_expected_revision: fixture.revision, p_pairs: pairs,
  }, signal);
  await verifyActor(client, actorId, signal);
  if (error?.code === '40001') throw new CaptainLineupConflict();
  if (error) throw new Error(error.message || 'The line-up could not be saved.');

  const unchanged = JSON.stringify(pairs) === JSON.stringify(fixture.pairs);
  const expected = unchanged ? fixture.revision : fixture.revision + 1;
  if (!object(data) || id(data.eventId) !== captain.eventId || data.teamId !== captain.teamId || data.fixtureId !== fixture.id
    || data.revision !== expected || JSON.stringify(data.pairs) !== JSON.stringify(pairs)) {
    throw new Error('The saved line-up could not be verified. Reload it before retrying.');
  }
  return { ...fixture, revision: expected, pairs };
}
