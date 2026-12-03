export const SAPA_MAIN_RANKING_LIMIT = 10_000;
export const SAPA_RANKING_ID = 15809;
export const SAPA_MAIN_RANKINGS = {
 men: { rankingType: 3, ageGroup: 82 },
 women: { rankingType: 4, ageGroup: 83 },
} as const;

export type SapaMainRankingCategory = keyof typeof SAPA_MAIN_RANKINGS;

export const NATIVE_SAPA_SEED_SOURCES = {
 'fourm:sapa-main:men': 'men',
 'fourm:sapa-main:women': 'women',
} as const;

export function nativeSapaSeedCategory(source: unknown): SapaMainRankingCategory | null {
 if (source === 'fourm:sapa-main:men' || source === 'fourm:sapa-main:women') {
  return NATIVE_SAPA_SEED_SOURCES[source];
 }
 return null;
}

export type SapaMainRankingRow = {
 providerId: string;
 participantId: string;
 name: string;
 rank: number;
 points: number;
 change: number | null;
};

export type SapaMainRankingEdition = {
 category: SapaMainRankingCategory;
 edition: string;
 verifiedAt: string;
 sourceCount: number;
 rows: SapaMainRankingRow[];
};

export type NativeSapaMainRankingRow = Pick<SapaMainRankingRow, 'name' | 'rank' | 'points' | 'change'> & {
 playerId: string;
};

export type NativeSapaMainRankingEdition = Omit<SapaMainRankingEdition, 'rows'> & {
 rows: NativeSapaMainRankingRow[];
};

type NativeSapaMainPlayerEdition = { edition: string; row: NativeSapaMainRankingRow | null };
export type NativeSapaMainRankingPlayer = Record<SapaMainRankingCategory, NativeSapaMainPlayerEdition | null>;

type RankingRequest = PromiseLike<{ data: unknown; error: { code?: string } | null }> & {
 abortSignal?: (signal: AbortSignal) => RankingRequest;
};

type EditionClient = {
 rpc: (
  functionName: 'get_public_sapa_main_ranking_edition',
  args: { p_category: SapaMainRankingCategory; p_take: number },
 ) => RankingRequest;
};

type NativeEditionClient = {
 rpc: (
  functionName: 'get_public_native_sapa_main_ranking_edition',
  args: { p_category: SapaMainRankingCategory; p_take: number },
 ) => RankingRequest;
};

type NativePlayerClient = {
 rpc: (
  functionName: 'get_public_native_sapa_main_ranking_player',
  args: { p_player_id: string },
 ) => RankingRequest;
};

type PlayerClient = {
 rpc: (
  functionName: 'get_public_sapa_main_ranking_player',
  args: { p_category: SapaMainRankingCategory; p_edition: string; p_provider_id: string; p_participant_id: string },
 ) => RankingRequest;
};

export class SapaMainRankingRpcUnavailable extends Error {
 constructor() {
  super('The verified SAPA Main rankings endpoint is unavailable.');
  this.name = 'SapaMainRankingRpcUnavailable';
 }
}

export function sapaMainRankingCategory(
 rankingId: number | string | null | undefined,
 rankingType: number | string,
 ageGroup: number | string,
): SapaMainRankingCategory | null {
 if (Number(rankingId) !== SAPA_RANKING_ID) return null;
 const type = Number(rankingType);
 const age = Number(ageGroup);
 if (type === SAPA_MAIN_RANKINGS.men.rankingType && age === SAPA_MAIN_RANKINGS.men.ageGroup) return 'men';
 if (type === SAPA_MAIN_RANKINGS.women.rankingType && age === SAPA_MAIN_RANKINGS.women.ageGroup) return 'women';
 return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
 return value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown>
  : null;
}

export function isSapaRankingDate(value: unknown): value is string {
 if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
 const timestamp = Date.parse(value + 'T00:00:00Z');
 return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function normalizeSapaMainRankingRows(values: unknown[]): SapaMainRankingRow[] {
 const providerIds = new Set<string>();
 const participantIds = new Set<string>();
 let previousRank = 1;

 return values.map((value, index) => {
  const row = normalizeSapaMainRankingRow(value);
  if (row.rank < previousRank || (index === 0 && row.rank !== 1)
    || providerIds.has(row.providerId) || participantIds.has(row.participantId)) {
   throw new Error('Invalid SAPA Main ranking order or identity.');
  }
  providerIds.add(row.providerId);
  participantIds.add(row.participantId);
  previousRank = row.rank;
  return row;
 });
}

function isRankingIdentity(value: unknown): value is string {
 return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
}

function normalizeSapaMainRankingRow(value: unknown): SapaMainRankingRow {
 const row = asRecord(value);
 if (!row) throw new Error('Invalid SAPA Main ranking row.');
 const { providerId, participantId } = row;
 if (typeof providerId !== 'string' || !/^R\d+$/.test(providerId) || !isRankingIdentity(participantId)) {
  throw new Error('Invalid SAPA Main ranking row.');
 }
 return { providerId, participantId, ...normalizeRankingFields(row) };
}

function normalizeNativeSapaMainRankingRow(value: unknown): NativeSapaMainRankingRow {
 const row = asRecord(value);
 if (!row || !isRankingIdentity(row.playerId)) throw new Error('Invalid SAPA Main ranking row.');
 return { playerId: row.playerId, ...normalizeRankingFields(row) };
}

function normalizeRankingFields({ name, rank, points, change }: Record<string, unknown>) {
 if (typeof name !== 'string' || !name.trim() || [...name.trim()].length > 300
   || typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1 || rank > 2147483647
   || typeof points !== 'number' || !Number.isFinite(points) || points < 0
   || (change !== null && (typeof change !== 'number' || !Number.isInteger(change) || change < -2147483648 || change > 2147483647))) {
  throw new Error('Invalid SAPA Main ranking row.');
 }
 return { name: name.trim(), rank, points, change };
}

async function readRankingResponse(request: RankingRequest, signal?: AbortSignal) {
 const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
 if (error?.code === 'PGRST202' || error?.code === '42883') throw new SapaMainRankingRpcUnavailable();
 if (error) throw new Error('Could not read the verified SAPA Main rankings.');
 return data;
}

function rankingEditionFields(
 data: unknown,
 category: SapaMainRankingCategory,
 take: number,
 minimumCount: number,
) {
 const snapshot = asRecord(data);
 if (!snapshot || snapshot.category !== category || !isSapaRankingDate(snapshot.edition)
   || typeof snapshot.verifiedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.verifiedAt))
   || typeof snapshot.sourceCount !== 'number' || !Number.isSafeInteger(snapshot.sourceCount)
   || snapshot.sourceCount < minimumCount || snapshot.sourceCount > SAPA_MAIN_RANKING_LIMIT
   || !Array.isArray(snapshot.rows) || snapshot.rows.length !== Math.min(take, snapshot.sourceCount)) {
  throw new Error('Invalid SAPA Main ranking edition.');
 }
 return {
  category,
  edition: snapshot.edition,
  verifiedAt: snapshot.verifiedAt,
  sourceCount: snapshot.sourceCount,
  rows: snapshot.rows as unknown[],
 };
}

function validateEditionRequest(take: number) {
 if (!Number.isSafeInteger(take) || take < 1 || take > SAPA_MAIN_RANKING_LIMIT) {
  throw new Error('Invalid SAPA Main rankings request.');
 }
}

function checkRankingRequest(signal?: AbortSignal) {
 if (signal?.aborted) throw new Error('The ranking request was cancelled.');
}

export async function readSapaMainRankingEdition(
 client: EditionClient,
 category: SapaMainRankingCategory,
 take: number,
 signal?: AbortSignal,
): Promise<SapaMainRankingEdition | null> {
 validateEditionRequest(take);
 const data = await readRankingResponse(client.rpc('get_public_sapa_main_ranking_edition', {
  p_category: category, p_take: take,
 }), signal);
 if (data === null) return null;
 const edition = rankingEditionFields(data, category, take, 1);
 return { ...edition, rows: normalizeSapaMainRankingRows(edition.rows) };
}

export async function readNativeSapaMainRankingEdition(
 client: NativeEditionClient,
 category: SapaMainRankingCategory,
 take: number,
 signal?: AbortSignal,
): Promise<NativeSapaMainRankingEdition | null> {
 validateEditionRequest(take);
 checkRankingRequest(signal);
 let data: unknown;
 try {
  data = await readRankingResponse(client.rpc('get_public_native_sapa_main_ranking_edition', {
   p_category: category, p_take: take,
  }), signal);
 } catch (error) {
  if (!signal?.aborted && error instanceof SapaMainRankingRpcUnavailable) return null;
  throw error;
 }
 checkRankingRequest(signal);
 if (data === null) return null;
 const edition = rankingEditionFields(data, category, take, 0);
 const playerIds = new Set<string>();
 let previousRank = 1;
 // A player can cease to be public after publication. The remaining rows keep their published ranks.
 const rows = edition.rows.map(value => {
  const row = normalizeNativeSapaMainRankingRow(value);
  if (row.rank < previousRank || playerIds.has(row.playerId)) {
   throw new Error('Invalid SAPA Main ranking order or identity.');
  }
  playerIds.add(row.playerId);
  previousRank = row.rank;
  return row;
 });
 return { ...edition, rows };
}

export async function readNativeSapaMainRankingPlayer(
 client: NativePlayerClient,
 playerId: string,
 signal?: AbortSignal,
): Promise<NativeSapaMainRankingPlayer> {
 if (!isRankingIdentity(playerId)) throw new Error('Invalid SAPA Main ranking player request.');
 checkRankingRequest(signal);
 let data: unknown;
 try {
  data = await readRankingResponse(client.rpc('get_public_native_sapa_main_ranking_player', { p_player_id: playerId }), signal);
 } catch (error) {
  if (!signal?.aborted && error instanceof SapaMainRankingRpcUnavailable) return { men: null, women: null };
  throw error;
 }
 checkRankingRequest(signal);
 const snapshot = asRecord(data);
 if (!snapshot) throw new Error('Invalid SAPA Main ranking player response.');
 const parseEdition = (value: unknown) => {
  if (value === null) return null;
  const edition = asRecord(value);
  if (!edition || !isSapaRankingDate(edition.edition)) throw new Error('Invalid SAPA Main ranking player response.');
  const row = edition.row === null ? null : normalizeNativeSapaMainRankingRow(edition.row);
  if (row && row.playerId !== playerId) throw new Error('Invalid SAPA Main ranking player response.');
  return { edition: edition.edition, row };
 };
 return { men: parseEdition(snapshot.men), women: parseEdition(snapshot.women) };
}

export async function readSapaMainRankingPlayer(
 client: PlayerClient,
 category: SapaMainRankingCategory,
 edition: string,
 providerId: string,
 participantId: string,
): Promise<SapaMainRankingRow | null> {
 if (!isSapaRankingDate(edition) || !/^R\d+$/.test(providerId) || !isRankingIdentity(participantId)) {
  throw new Error('Invalid SAPA Main ranking player request.');
 }
 const data = await readRankingResponse(client.rpc('get_public_sapa_main_ranking_player', {
  p_category: category, p_edition: edition, p_provider_id: providerId, p_participant_id: participantId,
 }));
 if (data === null) return null;
 const row = normalizeSapaMainRankingRow(data);
 if (row.providerId !== providerId || row.participantId !== participantId) {
  throw new Error('Invalid SAPA Main ranking player response.');
 }
 return row;
}

export function toSapaMainRankedinRows(edition: SapaMainRankingEdition) {
 const { rankingType, ageGroup } = SAPA_MAIN_RANKINGS[edition.category];
 return edition.rows.map(row => ({
  RankedinId: row.providerId,
  Name: row.name,
  Standing: row.rank,
  StandingDiff: row.change,
  EditionDate: edition.edition,
  ParticipantUrl: '/en/player/' + row.providerId,
  Participant: { Id: row.participantId, OrganisationRankingId: SAPA_RANKING_ID, MatchTypeId: rankingType },
  ParticipantPoints: {
   RankingParticipantId: row.participantId,
   Points: row.points,
   AgeGroup: ageGroup,
   RankingDate: edition.edition + 'T00:00:00',
  },
 }));
}
