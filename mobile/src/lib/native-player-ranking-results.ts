import {
 NATIVE_CIRCUIT_RANKINGS, SAPA_MAIN_RANKINGS, isRankingIdentity, isRankingRevision, isSapaRankingDate,
 type NativeCircuitRankingCategory, type SapaMainRankingCategory,
} from './sapa-main-ranking-edition';

export type NativeRankingCategory = SapaMainRankingCategory | NativeCircuitRankingCategory;
export type NativeRankingResultsScope = { category: NativeRankingCategory; revision: number; playerId: string };
export type NativeRankingResult = {
 eventId: string; divisionId: string; eventName: string; division: string; date: string;
 position: string; points: number; counted: boolean; source: 'native' | 'archive';
 tier: string | null; eventType: 'tournament' | 'team_league';
};
export type NativePlayerRankingResults = NativeRankingResultsScope & {
 edition: string; breakdownRevision: number; rank: number; points: number; results: NativeRankingResult[];
};

const rpcName = 'get_public_native_ranking_breakdown';
type Response = { data: unknown; error: { code?: string; message?: string } | null };
type Request = PromiseLike<Response> & { abortSignal?: (signal: AbortSignal) => PromiseLike<Response> };
type Client = { rpc: (name: typeof rpcName, args: { p_category: NativeRankingCategory; p_edition_revision: number; p_player_id: string }) => Request };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const invalidEdition = 'The ranking results did not match this 4M edition.';

const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const pointsValue = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const label = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());

export const isNativeRankingCategory = (value: unknown): value is NativeRankingCategory => typeof value === 'string'
 && (Object.hasOwn(SAPA_MAIN_RANKINGS, value) || Object.hasOwn(NATIVE_CIRCUIT_RANKINGS, value));

export const nativeRankingCountedLabel = (category: NativeRankingCategory) => Object.hasOwn(SAPA_MAIN_RANKINGS, category) ? 'Best 8' : 'Counted results';

function normalizeResult(value: unknown, edition: string): NativeRankingResult {
 const row = record(value);
 if (!row) throw new Error(invalidEdition);
 const { eventId, divisionId, eventName, divisionName, eventDate, position, points, counted, source, tier, eventType } = row;
 if (!isRankingIdentity(eventId) || typeof divisionId !== 'string'
   || !((source === 'native' && (uuid.test(divisionId) || (eventType === 'team_league' && divisionId === 'team:season')))
     || (source === 'archive' && divisionId.startsWith('archive:') && isRankingIdentity(divisionId.slice(8))))
   || !label(eventName) || !label(divisionName) || !isSapaRankingDate(eventDate) || eventDate > edition || !label(position)
   || !pointsValue(points) || typeof counted !== 'boolean' || (source !== 'native' && source !== 'archive')
   || (tier !== null && !label(tier)) || (eventType !== 'tournament' && eventType !== 'team_league')) throw new Error(invalidEdition);
 return { eventId, divisionId, eventName, division: divisionName, date: eventDate, position, points, counted, source, tier, eventType };
}

export async function readNativePlayerRankingResults(client: Client, scope: NativeRankingResultsScope, signal?: AbortSignal): Promise<NativePlayerRankingResults | null> {
 if (!isNativeRankingCategory(scope.category) || !isRankingRevision(scope.revision) || !isRankingIdentity(scope.playerId)) throw new Error(invalidEdition);
 signal?.throwIfAborted();
 const request = client.rpc(rpcName, { p_category: scope.category, p_edition_revision: scope.revision, p_player_id: scope.playerId });
 const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
 signal?.throwIfAborted();
 if (error?.code === 'PGRST202' || (error?.code === '42883' && error.message?.includes(rpcName))) return null;
 if (error) throw new Error('Could not load the published ranking results.');
 if (data === null) return null;
 const row = record(data);
 if (!row || row.version !== 1 || row.category !== scope.category || row.editionRevision !== scope.revision || row.playerId !== scope.playerId
   || !isSapaRankingDate(row.edition) || !isRankingRevision(row.revision) || !isRankingRevision(row.rank)
   || !pointsValue(row.points) || !Array.isArray(row.rows)) throw new Error(invalidEdition);
 const edition = row.edition;
 const results = row.rows.map(value => normalizeResult(value, edition));
 const seen = new Set(results.map(result => `${result.eventId}:${result.divisionId}`));
 const counted = results.filter(result => result.counted);
 const total = counted.reduce((sum, result) => sum + result.points, 0);
 if (seen.size !== results.length || (Object.hasOwn(SAPA_MAIN_RANKINGS, scope.category) && counted.length > 8)
   || !Number.isFinite(total) || Math.abs(total - row.points) > Math.max(row.points, 1) * 1e-9) throw new Error(invalidEdition);
 return { ...scope, edition, breakdownRevision: row.revision, rank: row.rank, points: row.points, results };
}

const trophyTiers = ['Major', 'Super Gold', 'Gold', 'Silver', 'Bronze', 'Other'];

export function nativeRankingTrophies(results: NativeRankingResult[]) {
 const wins = new Map<string, string>();
 for (const row of results) {
  if (row.eventType !== 'tournament' || !/^1(?:st)?$/i.test(row.position.trim()) || wins.has(row.eventId)) continue;
  const level = row.tier?.trim().toLowerCase();
  const tier = level === 's gold' ? 'Super Gold' : trophyTiers.find(tier => tier.toLowerCase() === level) ?? 'Other';
  wins.set(row.eventId, tier);
 }
 const counts = new Map<string, number>();
 for (const tier of wins.values()) counts.set(tier, (counts.get(tier) ?? 0) + 1);
 return trophyTiers.map(tier => ({ tier, count: counts.get(tier) ?? 0 })).filter(item => item.count > 0);
}
