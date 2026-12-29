/** National summary statistics must never use the editable active-ranking fields. */
export type SapaPlayer = { rankings?: unknown; gender?: unknown; category?: unknown };
type Row = Record<string, unknown>;
export type SapaMainCategory = 'men' | 'women';
export type SapaMainPosition = { category: SapaMainCategory; rank: number; points: number };
export type SapaMainRanking = { row: Row; label: 'SAPA Men-Main' | 'SAPA Women-Main'; gender: SapaMainCategory; rank: number | null; points: number | null };
const text = (value: unknown) => String(value ?? '').trim().toLowerCase();
const genderOf = (value: unknown): 'men' | 'women' | null => {
  const label = text(value);
  if (/\b(women|woman|ladies|lady|female)\b/.test(label)) return 'women';
  if (/\b(men|man|male)\b/.test(label)) return 'men';
  return null;
};
const number = (value: unknown) => {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null;
  const parsed = Number(String(value).replace(/^#/, ''));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

export function rankingRows(value: unknown): Row[] {
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return []; } }
  return Array.isArray(value) ? value.filter((row): row is Row => !!row && typeof row === 'object' && !Array.isArray(row)) : [];
}

function rowGender(row: Row): 'men' | 'women' | null {
  // Numeric provider identity takes precedence over a potentially stale label.
  if (row.ranking_id != null && Number(row.ranking_id) !== 15809) return null;
  if (row.ranking_id == null && !['sapa ranking', 'sapa'].includes(text(row.org))) return null;
  const age = text(row.age_group || row.division);
  const id = row.age_group_id == null ? null : Number(row.age_group_id);
  const gender = id === 82 ? 'men' : id === 83 ? 'women' : id != null ? null : age === 'men-main' ? 'men' : age === 'women-main' ? 'women' : null;
  if (!gender) return null;
  if (age && age !== `${gender}-main`) return null;
  if (row.ranking_type != null && Number(row.ranking_type) !== (gender === 'men' ? 3 : 4)) return null;
  const match = text(row.match_type);
  if (match && match !== 'doubles' && match !== `${gender}-doubles`) return null;
  return gender;
}

/** Unknown/ambiguous identities stay unavailable rather than borrowing another circuit or gender. */
export function resolveSapaMainRanking(player: SapaPlayer | null | undefined): SapaMainRanking | null {
  if (!player) return null;
  const candidates = rankingRows(player.rankings).map(row => ({ row, gender: rowGender(row) })).filter(item => item.gender != null);
  const explicit = genderOf(player.gender) || genderOf(player.category);
  const genders = new Set(candidates.map(item => item.gender));
  const gender = explicit || (genders.size === 1 ? candidates[0].gender : null);
  if (!gender) return null;
  const position = resolveDoublesPosition(candidates.filter(item => item.gender === gender).map(item => item.row), gender);
  return position && { ...position, gender, label: gender === 'men' ? 'SAPA Men-Main' : 'SAPA Women-Main' };
}

/** Pass rows from a single SAPA category. Reject conflicting copies of the same position. */
export function resolveDoublesPosition(candidates: Row[], gender: SapaMainCategory) {
  const doubles = candidates.filter(row => text(row.match_type) === `${gender}-doubles`);
  const rows = doubles.length ? doubles : candidates.filter(row => !text(row.match_type) || text(row.match_type) === 'doubles');
  if (!rows.length) return null;
  const signatures = new Set(rows.map(row => `${number(row.rank)}:${number(row.points)}`));
  if (signatures.size !== 1) return null;
  const row = rows[0], rank = number(row.rank);
  return { row, rank: rank && Number.isInteger(rank) ? rank : null, points: number(row.points) };
}

/** Read projection only: preferences and the original ranking breakdown remain intact. */
export function withSapaMainRanking<T extends SapaPlayer>(player: T) {
  const main = resolveSapaMainRanking(player);
  return { ...player, rank_label: main?.rank != null ? String(main.rank) : null, points: main?.points ?? null, sapa_main_label: main?.label ?? null };
}

export function sapaMainCategory(player: SapaPlayer): SapaMainCategory | undefined {
  return genderOf(player.gender) || genderOf(player.category) || resolveSapaMainRanking(player)?.gender;
}

function record(value: unknown): Row | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
}

function editionDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function rankingPosition(playerId: string, category: SapaMainCategory, value: unknown): SapaMainPosition | undefined {
  const row = record(value);
  if (!row || row.playerId !== playerId) return undefined;
  const { rank, points } = row;
  if (typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank <= 0
    || typeof points !== 'number' || !Number.isFinite(points) || points < 0) return undefined;
  return { category, rank, points };
}

/** Null represents an active reviewed edition without a row for this player. */
export function publishedSapaMainPosition(playerId: string, category: SapaMainCategory, response: unknown) {
  const edition = record(record(response)?.[category]);
  if (!edition || !editionDate(edition.edition)) return undefined;
  const { row } = edition;
  if (row === null) return null;
  return rankingPosition(playerId, category, row);
}

/** A reviewed edition takes priority, even when the player is explicitly unranked. */
export async function fetchSapaMainPosition(
  client: { rpc(name: string, args: Record<string, string>): PromiseLike<{ data: unknown; error: unknown }> },
  player: SapaPlayer & { id: number | string },
): Promise<SapaMainPosition | null | undefined> {
  const category = sapaMainCategory(player);
  const playerId = String(player.id);
  if (!category || !/^[1-9]\d{0,18}$/.test(playerId) || (typeof player.id === 'number' && !Number.isSafeInteger(player.id))) return undefined;
  const read = async (name: string, params: Record<string, string>) => {
    try {
      const response = await client.rpc(name, params);
      return response.error ? null : response.data;
    } catch {
      return null;
    }
  };
  const reviewed = await read('get_public_native_sapa_main_ranking_player', { p_player_id: playerId });
  const published = publishedSapaMainPosition(playerId, category, reviewed);
  if (published !== undefined) return published;
  const recalculated = await read('get_public_sapa_profile_position', { p_player_id: playerId, p_category: category });
  return recalculatedSapaMainPosition(playerId, category, recalculated);
}

export function recalculatedSapaMainPosition(playerId: string, category: SapaMainCategory, response: unknown) {
  const row = record(response);
  if (row?.category !== category || !editionDate(row.edition)) return undefined;
  return rankingPosition(playerId, category, row);
}

type Standing = {
  playerId?: string; rankedinId?: string; participantId?: string;
  name: string; rank: number; points: number; change?: number | null;
};
type Standings = { category: SapaMainCategory; edition: string; revision?: number; publication: 'reviewed' | 'calculated'; rows: Standing[] };
type StandingsClient = {
  rpc(name: 'get_public_sapa_main_standings', args: { p_category: SapaMainCategory; p_player_ids?: string[] }):
    PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

/** An empty reviewed roster is authoritative. Only an older backend lacks this RPC. */
export async function readSapaMainStandings(client: StandingsClient, category: SapaMainCategory, playerIds?: string[]): Promise<Standings | null> {
  const { data, error } = await client.rpc('get_public_sapa_main_standings', {
    p_category: category, ...(playerIds && { p_player_ids: playerIds }),
  });
  if (error?.code === 'PGRST202') return null;
  const board = data as Standings | null;
  const unavailable = new Error('SAPA standings are temporarily unavailable.');
  if (error || board?.category !== category || !editionDate(board.edition)
    || !['reviewed', 'calculated'].includes(board.publication) || !Array.isArray(board.rows)
    || (board.publication === 'reviewed' && (!Number.isSafeInteger(board.revision) || !board.revision || board.revision < 1))) throw unavailable;
  const exactId = (id: unknown) => typeof id === 'string' && /^[1-9]\d*$/.test(id);
  const requested = playerIds && new Set(playerIds);
  const seen = new Set<string>();
  for (const row of board.rows) {
    if (!row || typeof row.name !== 'string' || !row.name.trim()
      || !Number.isSafeInteger(row.rank) || row.rank < 1 || !Number.isFinite(row.points) || row.points < 0
      || (row.playerId != null && !exactId(row.playerId)) || (row.participantId != null && !exactId(row.participantId))
      || (row.rankedinId != null && (typeof row.rankedinId !== 'string' || !row.rankedinId.trim()))
      || (row.change != null && !Number.isSafeInteger(row.change))
      || (!row.playerId && (!row.participantId || board.publication === 'reviewed'))
      || (requested && (!row.playerId || !requested.has(row.playerId)))) throw unavailable;
    const key = row.playerId ? '4m:' + row.playerId : 'participant:' + row.participantId;
    if (seen.has(key)) throw unavailable;
    seen.add(key);
  }
  return board;
}
