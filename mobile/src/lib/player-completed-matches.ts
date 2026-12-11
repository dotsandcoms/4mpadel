import type { PlayerMatch } from './matches';

type TeamSlot = 1 | 2;
export type CompletedMatchScore = [number, number];
export type LeagueResultKind = 'team-league' | 'club-league';

export type PlayerCompletedMatch = {
  id: string;
  kind?: LeagueResultKind;
  fixtureId?: string;
  eventId: string;
  eventName: string;
  divisionName: string;
  roundLabel: string | null;
  playedAt: string | null;
  teamOne: string[];
  teamTwo: string[];
  playerTeam: TeamSlot;
  winnerTeam: TeamSlot;
  retired: boolean;
  sets: CompletedMatchScore[];
  resultSummary: CompletedMatchScore | null;
};

export type PlayerCompletedMatches = { playerId: string; matches: PlayerCompletedMatch[] };

type ResultResponse = { data: unknown; error?: unknown };
type ResultRequest = PromiseLike<ResultResponse> & { abortSignal?: (signal: AbortSignal) => ResultRequest };
type ResultClient = {
  rpc(name: 'get_public_player_competition_results' | 'get_public_player_completed_matches', args: { p_player_id: string }): ResultRequest;
};

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function exactId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
    && (value.length < 19 || value <= '9223372036854775807');
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isTeam(value: unknown): value is string[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 2 && value.every(isText);
}

function isScore(value: unknown): value is CompletedMatchScore {
  return Array.isArray(value) && value.length === 2 && value.every(score => Number.isInteger(score) && score >= 0 && score <= 32767);
}

function isResultIdentity(id: string, kind: unknown, fixtureId: unknown) {
  if (kind === undefined) return fixtureId === undefined && uuid.test(id);
  if (typeof fixtureId !== 'string' || !uuid.test(fixtureId)) return false;
  if (kind === 'club-league') return id === fixtureId;
  return kind === 'team-league' && id.startsWith(`${fixtureId}:`) && /^[1-9]\d?$/.test(id.slice(fixtureId.length + 1));
}

function decodeMatch(raw: unknown): PlayerCompletedMatch {
  const match = record(raw);
  if (!match) throw new Error('Invalid 4M match result.');
  const { id, kind, fixtureId, eventId, eventName, divisionName, roundLabel, playedAt, teamOne, teamTwo,
    playerTeam, winnerTeam, retired, sets, resultSummary } = match;
  if (typeof id !== 'string' || !isResultIdentity(id, kind, fixtureId) || !exactId(eventId)
    || !isText(eventName) || !isText(divisionName) || (roundLabel !== null && !isText(roundLabel))
    || (playedAt !== null && (typeof playedAt !== 'string' || !timestamp.test(playedAt) || !Number.isFinite(Date.parse(playedAt))))
    || !isTeam(teamOne) || !isTeam(teamTwo) || (playerTeam !== 1 && playerTeam !== 2)
    || (winnerTeam !== 1 && winnerTeam !== 2) || typeof retired !== 'boolean'
    || !Array.isArray(sets) || !sets.every(isScore) || (resultSummary !== null && !isScore(resultSummary))) {
    throw new Error('Invalid 4M match result.');
  }
  const league = kind === 'club-league' || kind === 'team-league';
  return { id, ...(league && { kind, fixtureId: String(fixtureId) }), eventId, eventName, divisionName, roundLabel, playedAt, teamOne, teamTwo,
    playerTeam, winnerTeam, retired, sets, resultSummary };
}

export async function readPlayerCompletedMatches(
  client: ResultClient, playerId?: string | number | null, signal?: AbortSignal,
): Promise<PlayerCompletedMatches | null | undefined> {
  const id = typeof playerId === 'number' && Number.isSafeInteger(playerId) ? String(playerId) : playerId;
  if (!exactId(id) || signal?.aborted) return null;
  const read = (name: Parameters<ResultClient['rpc']>[0]) => {
    const request = client.rpc(name, { p_player_id: id });
    return signal && request.abortSignal ? request.abortSignal(signal) : request;
  };
  const missingRoutine = (error: unknown) => ['PGRST202', '42883'].some(code => record(error)?.code === code);
  let response = await read('get_public_player_competition_results');
  if (!signal?.aborted && missingRoutine(response.error)) response = await read('get_public_player_completed_matches');
  if (signal?.aborted) return null;
  const { data, error } = response;
  // Only a missing RPC can fall back to the older reader. A null receipt is authoritative.
  if (missingRoutine(error)) return undefined;
  if (error) throw new Error('The 4M match results could not be loaded.');
  if (data === null) return null;
  const result = record(data);
  if (result?.playerId !== id || !Array.isArray(result.matches) || result.matches.length > 20) {
    throw new Error('Invalid 4M match history.');
  }
  const matches = result.matches.map(decodeMatch);
  const identities = new Set(matches.map(match => match.id));
  const times = matches.map(match => match.playedAt === null ? -Infinity : Date.parse(match.playedAt));
  if (identities.size !== matches.length || times.some((time, index) => index > 0 && time > times[index - 1])) {
    throw new Error('Invalid 4M match history order or identity.');
  }
  return { playerId: id, matches };
}
export function playerCompletedMatchRow(result: PlayerCompletedMatch): PlayerMatch {
  const [first, firstPartner] = result.teamOne;
  const [second, secondPartner] = result.teamTwo;
  const summary = !result.sets.length && result.resultSummary;
  const scores = summary ? [summary] : result.sets;
  return {
    MatchId: result.id,
    Info: {
      EventName: result.eventName, Date: result.playedAt,
      Challenger: { Name: first, IsWinner: result.winnerTeam === 1 },
      Challenged: { Name: second, IsWinner: result.winnerTeam === 2 },
      ...(firstPartner && { Challenger1: { Name: firstPartner } }),
      ...(secondPartner && { Challenged1: { Name: secondPartner } }),
      IsWinner: result.winnerTeam === result.playerTeam,
      NativeEventId: result.eventId, NativeResultId: result.id, NativeDivisionName: result.divisionName,
      NativeRoundLabel: result.roundLabel ?? undefined, NativeRetired: result.retired,
      ...(result.kind && { NativeResultKind: result.kind, NativeResultFixtureId: result.fixtureId }),
    },
    Score: { Score: scores.map(([Score1, Score2]) => ({ Score1, Score2 })), IsSummary: Boolean(summary) },
  };
}
