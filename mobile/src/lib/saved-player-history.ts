import type { MatchLists, PlayerMatch } from './matches';
import { readArchivedPlayerHistory, readArchivedPlayerTournamentResults, readSavedLegacyPlayerHistory, mergePublishedTournamentResults } from './player-match-archive';
import { playerCompletedMatchRow, readPlayerCompletedMatches } from './player-completed-matches';

type HistoryClient = Parameters<typeof readArchivedPlayerHistory>[0];

function playedTime(match: PlayerMatch) {
  const value = match.Info?.Date ?? match.Info?.EventStartDate;
  if (!value) return NaN;
  const legacy = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}:\d{2}(?::\d{2})?))?$/);
  const date = legacy
    ? `${legacy[3]}-${legacy[2].padStart(2, '0')}-${legacy[1].padStart(2, '0')}T${(legacy[4] ?? '00:00').padStart(5, '0')}+02:00`
    : value;
  return Date.parse(date);
}

export async function readSavedPublicPlayerHistory(
  client: HistoryClient, playerId: string | number, rankedinId?: string | null, signal?: AbortSignal,
): Promise<MatchLists> {
  const [native, archive, reviewed] = await Promise.all([
    readPlayerCompletedMatches(client, playerId, signal).catch(() => null),
    readArchivedPlayerHistory(client, playerId, rankedinId, signal),
    readArchivedPlayerTournamentResults(client, playerId, rankedinId, signal),
  ]);
  if (signal?.aborted) return { upcoming: [], past: [] };
  const now = Date.now();
  const eligible = (match: PlayerMatch) => {
    const event = match.Info?.EventName?.trim().toLowerCase();
    const time = playedTime(match);
    return Boolean(event && event !== 'eventname' && (Number.isFinite(time) ? time <= now
      : !match.Info?.Date && !match.Info?.EventStartDate &&
        (match.Info?.NativeResultId || match.Info?.ArchivedTournamentResult)));
  };
  const archived = archive?.matches.filter(eligible) ?? [];
  // A malformed or future archive row invalidates completeness. Valid reviewed rows can still display.
  const complete = !!archive && archived.length === archive.total;
  const legacy = complete ? [] : await readSavedLegacyPlayerHistory(client, playerId, rankedinId, signal);
  if (signal?.aborted) return { upcoming: [], past: [] };
  const verified = mergePublishedTournamentResults(archived, reviewed.filter(eligible));
  const historical = complete ? verified : [...verified, ...legacy.filter(match => eligible(match) && !verified.some(row =>
    (row.MatchId != null && String(row.MatchId) === String(match.MatchId)) ||
    (row.ChallengeId != null && String(row.ChallengeId) === String(match.ChallengeId))))];
  const nativeRows = native?.matches.map(playerCompletedMatchRow).filter(eligible) ?? [];
  const historyCoverage = complete && historical.length === archive.total ? 'verified'
    : historical.length ? 'partial' : rankedinId ? 'unavailable' : undefined;
  const past = [...nativeRows, ...historical].sort((a, b) =>
    (playedTime(b) || 0) - (playedTime(a) || 0));
  return { upcoming: [], past, historyCoverage, career: historyCoverage === 'verified' ? archive?.career : undefined };
}
