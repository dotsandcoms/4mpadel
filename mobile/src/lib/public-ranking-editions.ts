import { isRankingIdentity, isSapaRankingDate, nativeCircuitRankingCategory, readNativeCircuitRankingEdition,
  readPreferredSapaMainRankingEdition, sapaMainRankingCategory, toSapaMainRankedinRows } from './sapa-main-ranking-edition';

type RankingCacheClient = {
  from(table: 'rankedin_cache'): {
    select(columns: 'payload'): {
      in(column: 'url', urls: string[]): PromiseLike<{ data: { payload: unknown }[] | null; error: unknown }>;
    };
  };
};
type RankingClient = Parameters<typeof readPreferredSapaMainRankingEdition>[0]
  & Parameters<typeof readNativeCircuitRankingEdition>[0] & RankingCacheClient;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function cachedEdition(payload: unknown, organisation: number, type: number, age: number) {
  const { Payload, TotalCount } = object(payload);
  const total = Number(TotalCount);
  if (!Array.isArray(Payload) || !Payload.length || Payload.length > 1000
    || !Number.isSafeInteger(total) || total < Payload.length) return null;
  const providers = new Set<string>();
  const participants = new Set<string>();
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Africa/Johannesburg' });
  let edition = '';
  let previousRank = 1;
  const rows = [];
  for (const raw of Payload) {
    const row = object(raw);
    const participant = object(row.Participant);
    const points = object(row.ParticipantPoints);
    const providerId = row.RankedinId;
    const participantId = typeof participant.Id === 'number' && Number.isSafeInteger(participant.Id)
      ? String(participant.Id) : participant.Id;
    const date = typeof points.RankingDate === 'string' ? points.RankingDate.slice(0, 10) : '';
    if (!isSapaRankingDate(date) || date > today || (edition && date !== edition)
      || typeof providerId !== 'string' || !/^R[0-9]+$/.test(providerId) || providers.has(providerId)
      || !isRankingIdentity(participantId) || participants.has(participantId)
      || Number(participant.OrganisationRankingId) !== organisation || Number(participant.MatchTypeId) !== type
      || Number(points.AgeGroup) !== age || String(points.RankingParticipantId) !== participantId
      || typeof row.Name !== 'string' || !row.Name.trim() || row.Name.trim() === 'Name'
      || typeof row.Standing !== 'number' || !Number.isSafeInteger(row.Standing)
      || row.Standing < previousRank || (!edition && row.Standing !== 1) || row.Standing > total
      || typeof points.Points !== 'number' || !Number.isFinite(points.Points) || points.Points < 0) return null;
    edition = date;
    previousRank = row.Standing;
    providers.add(providerId);
    participants.add(participantId);
    rows.push({
      Name: row.Name.trim(), RankedinId: providerId, Standing: row.Standing,
      StandingDiff: typeof row.StandingDiff === 'number' && Number.isSafeInteger(row.StandingDiff) ? row.StandingDiff : null,
      EditionDate: date, Coverage: total === Payload.length ? 'saved' as const : 'partial' as const,
      SourceCount: total,
      Participant: { Id: participantId, OrganisationRankingId: organisation, MatchTypeId: type },
      ParticipantPoints: { Points: points.Points, AgeGroup: age, RankingParticipantId: participantId, RankingDate: points.RankingDate },
    });
  }
  return { edition, rows };
}

export async function readPublishedRankingRows(
  client: RankingClient, organisation: number | string, type: number, age: number, take: number,
) {
  const org = Number(organisation);
  const sapa = sapaMainRankingCategory(org, type, age);
  const circuit = nativeCircuitRankingCategory(org, type, age);
  if (!sapa && !circuit) return [];
  const publication = sapa ? await readPreferredSapaMainRankingEdition(client, sapa, take) : null;
  if (publication?.source === 'saved') return toSapaMainRankedinRows(publication.edition);
  const native = publication?.edition ?? (circuit ? await readNativeCircuitRankingEdition(client, circuit, take) : null);
  if (native?.publication === 'reviewed' && native.revision !== undefined) return native.rows.map(row => ({
    Name: row.name, Standing: row.rank, StandingDiff: row.change,
    Participant: { Id: row.playerId }, ParticipantPoints: { Points: row.points },
    LocalPlayerId: row.playerId, EditionDate: native.edition,
  }));

  // These are database keys for saved first pages. Never request the URL.
  const key = `https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=${org}&rankingType=${type}&ageGroup=${age}&weekFromNow=0&language=en&skip=0&take=1000`;
  const { data, error } = await client.from('rankedin_cache').select('payload').in('url', [key, key + '&_4m_cache_version=2']);
  if (error) throw new Error('Saved rankings could not be loaded.');
  const editions = (data ?? []).flatMap(row => cachedEdition(row.payload, org, type, age) ?? [])
    .sort((a, b) => b.edition.localeCompare(a.edition) || b.rows.length - a.rows.length);
  return editions[0]?.rows.slice(0, take) ?? [];
}
