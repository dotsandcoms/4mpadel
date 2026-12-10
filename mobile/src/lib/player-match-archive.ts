import type { PlayerMatch, MatchLists } from './matches';

type ArchivePage = {
  source: 'archive';
  coverage: 'complete-provider-feed';
  playerId: string | number;
  rankedinId: string;
  snapshotId: string;
  updatedAt: string;
  total: number;
  matches: PlayerMatch[];
  career?: MatchLists['career'];
};
type ArchiveRequest = PromiseLike<{ data: unknown; error?: unknown }> & { abortSignal?: (signal: AbortSignal) => ArchiveRequest };
type ArchiveClient = { rpc(name: string, params: Record<string, unknown>): ArchiveRequest };
export type ArchivedPlayerHistory = Pick<ArchivePage, 'matches' | 'total' | 'updatedAt' | 'career'>;
const PAGE_SIZE = 100;

const matchIdentity = (match: PlayerMatch): string | null => {
  if (match?.ChallengeId && /^[1-9]\d*$/.test(String(match.ChallengeId))) return 'challenge:' + match.ChallengeId;
  if (match?.MatchId && /^[1-9]\d*$/.test(String(match.MatchId))) return 'match:' + match.MatchId;
  return null;
};

function archivePlayerIdentity(playerId?: number | string | null, linkedId?: string | null) {
  const rankedinId = linkedId?.trim().toUpperCase();
  const id = typeof playerId === 'number' && Number.isSafeInteger(playerId) ? String(playerId) : playerId;
  if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id)
    || (id.length === 19 && id > '9223372036854775807') || !rankedinId || !/^R\d{9}$/.test(rankedinId)) return null;
  return { id, rankedinId };
}

export async function readArchivedPlayerHistory(
  client: ArchiveClient, playerId?: number | string | null, linkedId?: string | null, signal?: AbortSignal, maxMatches = 10000,
): Promise<ArchivedPlayerHistory | null> {
  const identity = archivePlayerIdentity(playerId, linkedId);
  if (!identity) return null;
  const { id, rankedinId } = identity;
  let edition: ArchivePage | undefined;
  const matches: PlayerMatch[] = [];
  const identities = new Set<string>();
  try {
    for (let offset = 0; !edition || offset < Math.min(edition.total, maxMatches); offset += PAGE_SIZE) {
      if (signal?.aborted) return null;
      const request = client.rpc('get_public_player_rankedin_match_history', {
        p_player_id: id, p_rankedin_id: rankedinId, p_offset: offset, p_limit: PAGE_SIZE,
      });
      const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
      const page = data as ArchivePage | null;
      const pageId = typeof page?.playerId === 'number' && Number.isSafeInteger(page.playerId) ? String(page.playerId) : page?.playerId;
      if (signal?.aborted || error || page?.source !== 'archive' || page.coverage !== 'complete-provider-feed'
        || pageId !== id || page.rankedinId !== rankedinId
        || typeof page.snapshotId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(page.snapshotId)
        || typeof page.updatedAt !== 'string' || !Number.isFinite(Date.parse(page.updatedAt))
        || !Number.isSafeInteger(page.total) || page.total < 0 || page.total > 10000
        || !Array.isArray(page.matches) || page.matches.length !== Math.min(PAGE_SIZE, page.total - offset)
        || (edition && (page.total !== edition.total || page.snapshotId !== edition.snapshotId || page.updatedAt !== edition.updatedAt))) return null;

      for (const match of page.matches) {
        const identity = matchIdentity(match);
        if (!identity || identities.has(identity) || !match.Info?.EventName) return null;
        identities.add(identity);
        matches.push(match);
      }
      edition ??= page;
    }
  } catch {
    // The legacy path remains available while the archive is being populated.
    return null;
  }
  if (!edition) return null;
  const career = edition.career;
  const validCareer = career && [career.played, career.wins, career.losses].every(value => Number.isSafeInteger(value) && value >= 0)
    && career.played === edition.total && career.wins + career.losses === career.played;
  if (edition.total === 0 && !validCareer) return null;
  return { matches: matches.slice(0, maxMatches), total: edition.total, updatedAt: edition.updatedAt, ...(validCareer && { career }) };
}


type TournamentResultsPage = {
  source: 'archive';
  coverage: 'published-tournament-results';
  playerId: string;
  rankedinId: string;
  revision: string;
  total: number;
  matches: PlayerMatch[];
};

export function publishedTournamentMatchId(match: PlayerMatch) {
  const rawId = match?.MatchId;
  const id = typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId) : rawId;
  return typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) ? id : null;
}

export async function readArchivedPlayerTournamentResults(
  client: ArchiveClient, playerId?: number | string | null, linkedId?: string | null, signal?: AbortSignal,
): Promise<PlayerMatch[]> {
  const identity = archivePlayerIdentity(playerId, linkedId);
  if (!identity) return [];
  const { id, rankedinId } = identity;
  let edition: TournamentResultsPage | undefined;
  const matches: PlayerMatch[] = [];
  const seen = new Set<string>();
  try {
    for (let offset = 0; !edition || offset < edition.total; offset += PAGE_SIZE) {
      if (signal?.aborted) return [];
      const request = client.rpc('get_public_player_archived_tournament_results', {
        p_player_id: id, p_rankedin_id: rankedinId, p_offset: offset, p_limit: PAGE_SIZE,
      });
      const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
      const page = data as TournamentResultsPage | null;
      if (signal?.aborted || error || page?.source !== 'archive' || page.coverage !== 'published-tournament-results'
        || page.playerId !== id || page.rankedinId !== rankedinId
        || typeof page.revision !== 'string' || !/^[0-9a-f]{32}$/.test(page.revision)
        || !Number.isSafeInteger(page.total) || page.total < 0 || page.total > 10000
        || !Array.isArray(page.matches) || page.matches.length !== Math.min(PAGE_SIZE, page.total - offset)
        || (edition && (page.total !== edition.total || page.revision !== edition.revision))) return [];

      for (const match of page.matches) {
        const matchId = publishedTournamentMatchId(match);
        const info = match?.Info;
        const eventName = info?.EventName;
        if (typeof match?.MatchId !== 'string' || !matchId || seen.has(matchId)
          || typeof eventName !== 'string' || !eventName.trim() || eventName === 'EventName'
          || (info?.Date != null && (typeof info.Date !== 'string' || !info.Date.trim()))
          || (info?.EventStartDate != null && (typeof info.EventStartDate !== 'string'
            || !/^\d{4}-\d{2}-\d{2}$/.test(info.EventStartDate) || !Number.isFinite(Date.parse(info.EventStartDate))))
          || (info?.IsWinner !== undefined && typeof info.IsWinner !== 'boolean')
          || !Array.isArray(match.Score?.Score) || !match.Score.Score.length
          || typeof match.Score.IsSummary !== 'boolean' || match.Score.Score.some(set =>
            !set || ![set.Score1, set.Score2].every(value => Number.isSafeInteger(value) && value >= 0))) return [];
        seen.add(matchId);
        matches.push({ ...match, Info: { ...info, ArchivedTournamentResult: true } });
      }
      edition ??= page;
    }
  } catch {
    return [];
  }
  return matches;
}

export function mergePublishedTournamentResults(legacy: PlayerMatch[], archive: PlayerMatch[]) {
  if (!archive.length) return legacy;
  const saved = new Map(archive.map(match => [publishedTournamentMatchId(match), match]));
  const retained = legacy.map(match => {
    const id = publishedTournamentMatchId(match);
    const archivedMatch = id ? saved.get(id) : undefined;
    if (!archivedMatch) return match;
    saved.delete(id);
    return {
      ...match,
      Info: {
        ...match.Info,
        ...(!match.Info?.Date && archivedMatch.Info?.Date ? { Date: archivedMatch.Info.Date } : {}),
        ...(match.Info?.EventStartDate == null && archivedMatch.Info?.EventStartDate
          ? { EventStartDate: archivedMatch.Info.EventStartDate } : {}),
      },
      ...(match.Score?.Score?.length ? {} : { Score: archivedMatch.Score }),
    };
  });
  return [...retained, ...saved.values()];
}

const archivedEventDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'Africa/Johannesburg' });
export function archivedTournamentDateLabel(info?: PlayerMatch['Info']) {
  if (info?.Date) return info.Date;
  if (!info?.ArchivedTournamentResult || !info.EventStartDate) return '';
  const timestamp = Date.parse(info.EventStartDate);
  return Number.isFinite(timestamp) ? 'Event date · ' + archivedEventDate.format(timestamp) : '';
}

export async function readSavedLegacyPlayerHistory(
  client: ArchiveClient, playerId: string | number, linkedId?: string | null, signal?: AbortSignal,
): Promise<PlayerMatch[]> {
  const identity = archivePlayerIdentity(playerId, linkedId);
  if (!identity || signal?.aborted) return [];
  try {
    const request = client.rpc('get_public_player_saved_match_history', {
      p_player_id: identity.id, p_rankedin_id: identity.rankedinId,
    });
    const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
    const receipt = data as { playerId?: string; rankedinId?: string; coverage?: string; matches?: PlayerMatch[] } | null;
    if (signal?.aborted || error || receipt?.playerId !== identity.id || receipt.rankedinId !== identity.rankedinId
      || receipt.coverage !== 'partial' || !Array.isArray(receipt.matches) || receipt.matches.length > 10000) return [];
    return receipt.matches;
  } catch {
    return [];
  }
}
