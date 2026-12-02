const LIMIT = 10_000;
const PUBLIC_PROVIDER_ID = /^R\d{9}$/;
const COVERAGE = 'complete-provider-feed';

type ReadClient = {
 rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error?: unknown }>;
};

export type PlayerRankingResultsScope = {
 providerId?: string | null;
 participantId?: string | number | null;
 organisationId?: string | number | null;
 ageGroup?: string | number | null;
 rankingType?: string | number | null;
 playerId?: string | number | null;
};

export type ArchivedRankingResult = {
 date: string;
 name: string;
 class: string;
 place: string;
 event_type: 'tournament' | 'team league';
 points: number;
 eventId?: string;
};

export type ArchivedPlayerRankingResults = {
 version: 1;
 coverage: typeof COVERAGE;
 providerId: string;
 participantId: string;
 organisationId: string;
 ageGroup: number;
 rankingType: number;
 edition: string;
 rank: number;
 points: number;
 bestCount: number;
 allCount: number;
 best8: ArchivedRankingResult[];
 allResults: ArchivedRankingResult[];
};

function object(value: unknown): Record<string, unknown> | null {
 return value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown>
  : null;
}

function identifier(value: unknown) {
 if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value))) return null;
 const id = String(value);
 return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807') ? id : null;
}

function nonnegative(value: unknown): value is number {
 return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function count(value: unknown): value is number {
 return nonnegative(value) && Number.isInteger(value) && value <= LIMIT;
}

function isCalendarDay(value: unknown): value is string {
 if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
 const timestamp = Date.parse(value + 'T00:00:00Z');
 return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function results(value: unknown, total: number): ArchivedRankingResult[] | null {
 if (!Array.isArray(value) || value.length !== total) return null;
 const decoded: ArchivedRankingResult[] = [];
 for (const item of value) {
  const result = object(item);
  if (!result) return null;
  const { date, name, class: division, place, event_type, points, eventId } = result;
  if (!isCalendarDay(date) || typeof name !== 'string' || !name.trim() || [...name].length > 300
   || typeof division !== 'string' || [...division].length > 300 || typeof place !== 'string' || [...place].length > 50
   || (event_type !== 'tournament' && event_type !== 'team league') || !nonnegative(points)
   || (eventId !== undefined && (typeof eventId !== 'string' || !identifier(eventId)))) return null;
  decoded.push({ date, name, class: division, place, event_type, points, ...(eventId !== undefined && { eventId }) });
 }
 return decoded;
}

function reconciles(best: ArchivedRankingResult[], all: ArchivedRankingResult[], points: number) {
 const counts = new Map<string, number>();
 for (const row of all) {
  const key = JSON.stringify(row);
  counts.set(key, (counts.get(key) ?? 0) + 1);
 }
 let sum = 0;
 for (const row of best) {
  const key = JSON.stringify(row);
  const remaining = counts.get(key) ?? 0;
  if (!remaining) return false;
  counts.set(key, remaining - 1);
  sum += row.points;
 }
 return Math.abs(sum - points) <= Math.max(points, 1) * 1e-9;
}

export async function readArchivedPlayerRankingResults(
 client: ReadClient,
 scope: PlayerRankingResultsScope,
): Promise<ArchivedPlayerRankingResults | null> {
 const providerId = scope.providerId?.trim().toUpperCase();
 const participantId = identifier(scope.participantId);
 const organisationId = identifier(scope.organisationId);
 const ageGroup = Number(identifier(scope.ageGroup));
 const rankingType = Number(identifier(scope.rankingType));
 const playerId = scope.playerId == null ? null : identifier(scope.playerId);
 if (!providerId || !PUBLIC_PROVIDER_ID.test(providerId) || !participantId || !organisationId
  || ageGroup < 1 || ageGroup > 2147483647 || rankingType < 1 || rankingType > 2147483647
  || (scope.playerId != null && !playerId)) return null;

 const { data, error } = await client.rpc('get_public_player_ranking_results', {
  p_provider_id: providerId, p_participant_id: participantId, p_organisation_id: organisationId,
  p_age_group: ageGroup, p_ranking_type: rankingType, p_player_id: playerId,
 });
 const errorCode = object(error)?.code;
 if (errorCode === 'PGRST202' || errorCode === '42883') return null;
 if (error) throw new Error('Could not read saved ranking results.');
 if (data === null) return null;
 const saved = object(data);
 if (!saved || saved.version !== 1 || saved.coverage !== COVERAGE
  || saved.providerId !== providerId || saved.participantId !== participantId || saved.organisationId !== organisationId
  || saved.ageGroup !== ageGroup || saved.rankingType !== rankingType || !isCalendarDay(saved.edition)
  || !nonnegative(saved.rank) || !Number.isSafeInteger(saved.rank) || saved.rank < 1 || !nonnegative(saved.points)
  || !count(saved.bestCount) || !count(saved.allCount) || saved.bestCount > saved.allCount) {
  throw new Error('Invalid saved ranking results edition.');
 }
 const best8 = results(saved.best8, saved.bestCount);
 const allResults = results(saved.allResults, saved.allCount);
 if (!best8 || !allResults || !reconciles(best8, allResults, saved.points)) {
  throw new Error('Incomplete saved ranking results edition.');
 }
 return { version: 1, coverage: COVERAGE, providerId, participantId, organisationId, ageGroup, rankingType,
  edition: saved.edition, rank: saved.rank, points: saved.points,
  bestCount: saved.bestCount, allCount: saved.allCount, best8, allResults };
}
