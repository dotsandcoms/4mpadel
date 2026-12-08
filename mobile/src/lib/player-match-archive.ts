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

export async function readArchivedPlayerHistory(
  client: ArchiveClient, playerId?: number | string | null, linkedId?: string | null, signal?: AbortSignal, maxMatches = 10000,
): Promise<ArchivedPlayerHistory | null> {
  const rankedinId = linkedId?.trim().toUpperCase();
  const id = typeof playerId === 'number' && Number.isSafeInteger(playerId) ? String(playerId) : playerId;
  if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id)
    || (id.length === 19 && id > '9223372036854775807') || !rankedinId || !/^R\d{9}$/.test(rankedinId)) return null;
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
