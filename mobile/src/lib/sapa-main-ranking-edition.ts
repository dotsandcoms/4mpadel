export const SAPA_MAIN_RANKING_LIMIT = 10_000;
export const SAPA_RANKING_ID = 15809;
export const SAPA_MAIN_RANKINGS = {
 men: { rankingType: 3, ageGroup: 82 },
 women: { rankingType: 4, ageGroup: 83 },
} as const;

export type SapaMainRankingCategory = keyof typeof SAPA_MAIN_RANKINGS;

export const NATIVE_CIRCUIT_RANKINGS = {
 'broll-men': { rankingId: 16317, rankingType: 3, ageGroup: 82, organisation: 'Broll Pro Tour', label: 'Men' },
 'broll-women': { rankingId: 16317, rankingType: 4, ageGroup: 83, organisation: 'Broll Pro Tour', label: 'Women' },
 'grand-tour-men-35': { rankingId: 16482, rankingType: 3, ageGroup: 2, organisation: 'SA Grand Tour', label: 'Men Over 35' },
 'grand-tour-men-40': { rankingId: 16482, rankingType: 3, ageGroup: 3, organisation: 'SA Grand Tour', label: 'Men Over 40' },
 'grand-tour-men-45': { rankingId: 16482, rankingType: 3, ageGroup: 4, organisation: 'SA Grand Tour', label: 'Men Over 45' },
 'grand-tour-men-50': { rankingId: 16482, rankingType: 3, ageGroup: 5, organisation: 'SA Grand Tour', label: 'Men Over 50' },
 'grand-tour-men-55': { rankingId: 16482, rankingType: 3, ageGroup: 6, organisation: 'SA Grand Tour', label: 'Men Over 55' },
} as const;
export type NativeCircuitRankingCategory = keyof typeof NATIVE_CIRCUIT_RANKINGS;
const circuitCategories = Object.keys(NATIVE_CIRCUIT_RANKINGS) as NativeCircuitRankingCategory[];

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
 revision?: number;
 publication?: 'reviewed';
 rows: NativeSapaMainRankingRow[];
};

type NativeRankingPlayerEdition = { edition: string; revision?: number; row: NativeSapaMainRankingRow | null };
export type NativeSapaMainRankingPlayer = Record<SapaMainRankingCategory, NativeRankingPlayerEdition | null>;
export type NativeCircuitRankingEdition = Omit<NativeSapaMainRankingEdition, 'category'> & { category: NativeCircuitRankingCategory };
export type NativeCircuitRankingPlayer = Record<NativeCircuitRankingCategory, NativeRankingPlayerEdition | null>;

type RankingRequest = PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> & {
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

const CIRCUIT_EDITION_RPC = 'get_public_native_circuit_ranking_edition';
const CIRCUIT_PLAYER_RPC = 'get_public_native_circuit_ranking_player';
type NativeCircuitEditionClient = {
 rpc: (functionName: typeof CIRCUIT_EDITION_RPC, args: { p_category: NativeCircuitRankingCategory; p_take: number }) => RankingRequest;
};
type NativeCircuitPlayerClient = {
 rpc: (functionName: typeof CIRCUIT_PLAYER_RPC, args: { p_player_id: string }) => RankingRequest;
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

/** To match a published edition, use exact IDs even if a saved label has drifted. */
export function nativeSapaMainRankingCategoryFromStoredIds(ranking: unknown): SapaMainRankingCategory | null {
 const row = asRecord(ranking);
 if (!row || /\bsingles?\b/.test(normalizedRankingLabel(row.match_type))) return null;
 const type = rankingIdValue(row.ranking_type);
 const age = rankingIdValue(row.age_group_id);
 return type === null || age === null ? null : sapaMainRankingCategory(rankingIdValue(row.ranking_id), type, age);
}

export function nativeCircuitRankingCategory(
 rankingId: number | string | null | undefined,
 rankingType: number | string | null | undefined,
 ageGroup: number | string | null | undefined,
): NativeCircuitRankingCategory | null {
 const id = Number(rankingId);
 const type = Number(rankingType);
 const age = Number(ageGroup);
 return circuitCategories.find(category => {
  const circuit = NATIVE_CIRCUIT_RANKINGS[category];
  return circuit.rankingId === id && circuit.rankingType === type && circuit.ageGroup === age;
 }) ?? null;
}

/** Read a stored circuit scope from its IDs or the labels used by older doubles imports. */
export function nativeCircuitRankingCategoryFromStoredRanking(ranking: unknown): NativeCircuitRankingCategory | null {
 const row = asRecord(ranking);
 if (!row) return null;
 const { ranking_id, ranking_type, age_group_id } = row;
 const organisation = normalizedRankingLabel(row.org);
 const ageLabel = normalizedRankingLabel(row.age_group ?? row.division);
 const match = normalizedRankingLabel(row.match_type);
 const exact = nativeCircuitRankingCategory(rankingIdValue(ranking_id), rankingIdValue(ranking_type), rankingIdValue(age_group_id));
 if (exact) return /\bsingles?\b/.test(match) ? null : exact;

 return circuitCategories.find(category => {
  const circuit = NATIVE_CIRCUIT_RANKINGS[category];
  const gender = circuit.rankingType === 4 ? 'women' : 'men';
  const standardAge = category.startsWith('broll-') ? `${gender} main` : normalizedRankingLabel(circuit.label);
  const isDoubles = match === 'doubles' || match === `${gender} doubles`;
  return (ranking_id == null ? organisation === normalizedRankingLabel(circuit.organisation) : Number(rankingIdValue(ranking_id)) === circuit.rankingId)
   && (ranking_type == null ? isDoubles : Number(rankingIdValue(ranking_type)) === circuit.rankingType && (!match || isDoubles))
   && (age_group_id == null ? ageLabel === standardAge : Number(rankingIdValue(age_group_id)) === circuit.ageGroup);
 }) ?? null;
}

function normalizedRankingLabel(value: unknown) {
 return typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, ' ') : '';
}

function rankingIdValue(value: unknown) {
 return typeof value === 'string' || typeof value === 'number' ? value : null;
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

export function isRankingIdentity(value: unknown): value is string {
 return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
}

export function isRankingRevision(value: unknown): value is number {
 return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

function nativeRevision(value: unknown, label: string) {
 const revision = asRecord(value)?.revision;
 if (revision === undefined) return {};
 if (!isRankingRevision(revision)) throw new Error(`Invalid ${label} ranking revision.`);
 return { revision };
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

function normalizeNativeRankingRow(value: unknown, label: string): NativeSapaMainRankingRow {
 const row = asRecord(value);
 if (!row || !isRankingIdentity(row.playerId)) throw new Error(`Invalid ${label} ranking row.`);
 return { playerId: row.playerId, ...normalizeRankingFields(row, label) };
}

function normalizeRankingFields({ name, rank, points, change }: Record<string, unknown>, label = 'SAPA Main') {
 if (typeof name !== 'string' || !name.trim() || [...name.trim()].length > 300
   || typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1 || rank > 2147483647
   || typeof points !== 'number' || !Number.isFinite(points) || points < 0
   || (change !== null && (typeof change !== 'number' || !Number.isInteger(change) || change < -2147483648 || change > 2147483647))) {
  throw new Error(`Invalid ${label} ranking row.`);
 }
 return { name: name.trim(), rank, points, change };
}

async function readRankingResponse(request: RankingRequest, signal?: AbortSignal) {
 const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
 if (error?.code === 'PGRST202' || error?.code === '42883') throw new SapaMainRankingRpcUnavailable();
 if (error) throw new Error('Could not read the verified SAPA Main rankings.');
 return data;
}

function rankingEditionFields<Category extends string>(
 data: unknown,
 category: Category,
 take: number,
 minimumCount: number,
 label = 'SAPA Main',
) {
 const snapshot = asRecord(data);
 if (!snapshot || snapshot.category !== category || !isSapaRankingDate(snapshot.edition)
   || typeof snapshot.verifiedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.verifiedAt))
   || typeof snapshot.sourceCount !== 'number' || !Number.isSafeInteger(snapshot.sourceCount)
   || snapshot.sourceCount < minimumCount || snapshot.sourceCount > SAPA_MAIN_RANKING_LIMIT
   || !Array.isArray(snapshot.rows) || snapshot.rows.length !== Math.min(take, snapshot.sourceCount)) {
  throw new Error(`Invalid ${label} ranking edition.`);
 }
 return {
  category,
  edition: snapshot.edition,
  verifiedAt: snapshot.verifiedAt,
  sourceCount: snapshot.sourceCount,
  rows: snapshot.rows as unknown[],
 };
}

function validateEditionRequest(take: number, label = 'SAPA Main') {
 if (!Number.isSafeInteger(take) || take < 1 || take > SAPA_MAIN_RANKING_LIMIT) {
  throw new Error(`Invalid ${label} rankings request.`);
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
 return { ...edition, ...nativeRevision(data, 'SAPA Main'),
  ...(asRecord(data)?.publication === 'reviewed' ? { publication: 'reviewed' as const } : {}),
  rows: normalizeNativeRankingRows(edition.rows, 'SAPA Main') };
}

type PreferredSapaMainEdition =
 | { source: 'native'; edition: NativeSapaMainRankingEdition & { revision: number } }
 | { source: 'saved'; edition: SapaMainRankingEdition };

export async function readPreferredSapaMainRankingEdition(
 client: NativeEditionClient & EditionClient, category: SapaMainRankingCategory, take: number, signal?: AbortSignal,
): Promise<PreferredSapaMainEdition | null> {
 const native = await readNativeSapaMainRankingEdition(client, category, take, signal);
 if (native?.publication === 'reviewed' && native.revision !== undefined) {
  return { source: 'native', edition: { ...native, revision: native.revision } };
 }
 try {
  const saved = await readSapaMainRankingEdition(client, category, take, signal);
  return saved ? { source: 'saved', edition: saved } : null;
 } catch (error) {
  if (!signal?.aborted && error instanceof SapaMainRankingRpcUnavailable) return null;
  throw error;
 }
}

function normalizeNativeRankingRows(values: unknown[], label: string): NativeSapaMainRankingRow[] {
 const playerIds = new Set<string>();
 let previousRank = 1;
 // A player can cease to be public after publication. The remaining rows keep their published ranks.
 return values.map(value => {
  const row = normalizeNativeRankingRow(value, label);
  if (row.rank < previousRank || playerIds.has(row.playerId)) {
   throw new Error(`Invalid ${label} ranking order or identity.`);
  }
  playerIds.add(row.playerId);
  previousRank = row.rank;
  return row;
 });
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
 return {
  men: normalizeNativePlayerEdition(snapshot.men, playerId, 'SAPA Main'),
  women: normalizeNativePlayerEdition(snapshot.women, playerId, 'SAPA Main'),
 };
}

function normalizeNativePlayerEdition(value: unknown, playerId: string, label: string): NativeRankingPlayerEdition | null {
 if (value === null) return null;
 const edition = asRecord(value);
 if (!edition || !isSapaRankingDate(edition.edition)) throw new Error(`Invalid ${label} ranking player response.`);
 const row = edition.row === null ? null : normalizeNativeRankingRow(edition.row, label);
 if (row && row.playerId !== playerId) throw new Error(`Invalid ${label} ranking player response.`);
 return { edition: edition.edition, ...nativeRevision(edition, label), row };
}

const CIRCUIT_RPC_UNAVAILABLE = Symbol();

async function readCircuitRankingResponse(
 request: RankingRequest,
 routine: typeof CIRCUIT_EDITION_RPC | typeof CIRCUIT_PLAYER_RPC,
 signal?: AbortSignal,
) {
 const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
 checkRankingRequest(signal);
 if (error) {
  const missingRoutine = new RegExp(`^function (?:public\\.)?${routine}\\([^)]*\\) does not exist\\.?$`);
  if (error.code === 'PGRST202' || (error.code === '42883' && missingRoutine.test(error.message ?? ''))) {
   return CIRCUIT_RPC_UNAVAILABLE;
  }
  throw new Error('Could not read the published circuit rankings.');
 }
 return data;
}

export async function readNativeCircuitRankingEdition(
 client: NativeCircuitEditionClient,
 category: NativeCircuitRankingCategory,
 take: number,
 signal?: AbortSignal,
): Promise<NativeCircuitRankingEdition | null> {
 validateEditionRequest(take, 'circuit');
 if (!Object.hasOwn(NATIVE_CIRCUIT_RANKINGS, category)) throw new Error('Invalid circuit rankings request.');
 checkRankingRequest(signal);
 const data = await readCircuitRankingResponse(client.rpc(CIRCUIT_EDITION_RPC, {
  p_category: category, p_take: take,
 }), CIRCUIT_EDITION_RPC, signal);
 if (data === CIRCUIT_RPC_UNAVAILABLE || data === null) return null;
 const edition = rankingEditionFields(data, category, take, 0, 'circuit');
 return { ...edition, ...nativeRevision(data, 'circuit'), rows: normalizeNativeRankingRows(edition.rows, 'circuit') };
}

export async function readNativeCircuitRankingPlayer(
 client: NativeCircuitPlayerClient,
 playerId: string,
 signal?: AbortSignal,
): Promise<NativeCircuitRankingPlayer> {
 if (!isRankingIdentity(playerId)) throw new Error('Invalid circuit ranking player request.');
 checkRankingRequest(signal);
 const data = await readCircuitRankingResponse(client.rpc(CIRCUIT_PLAYER_RPC, {
  p_player_id: playerId,
 }), CIRCUIT_PLAYER_RPC, signal);
 const snapshot = asRecord(data);
 if (data !== CIRCUIT_RPC_UNAVAILABLE && !snapshot) throw new Error('Invalid circuit ranking player response.');
 return Object.fromEntries(circuitCategories.map(category => [
  category, snapshot ? normalizeNativePlayerEdition(snapshot[category], playerId, 'circuit') : null,
 ])) as NativeCircuitRankingPlayer;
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
