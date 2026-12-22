export const SAPA_RANKINGS_ORG = 15809;
export const MENS_40_CATEGORY = { id: 'mens40', label: 'Men Over 40' } as const;

type Mens40RankingRow = {
  id: string;
  playerId?: string;
  rankedinId?: string;
  participantId?: string;
  name: string;
  rank: number;
  points: number;
};
type Mens40RankingClient = {
  rpc: (name: 'get_public_mens_40_plus_rankings', args: { p_take: number }) =>
    PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

export async function readMens40Rankings(client: Mens40RankingClient): Promise<Mens40RankingRow[] | null> {
  const { data, error } = await client.rpc('get_public_mens_40_plus_rankings', { p_take: 1000 });
  if (error?.code === 'PGRST202' || (!error && data === null)) return null;
  if (error || !Array.isArray(data)) throw new Error('Men’s 40+ rankings are temporarily unavailable.');

  return data.map((row: unknown) => {
    if (row === null || typeof row !== 'object') throw new Error('Invalid Men’s 40+ rankings.');
    const { playerId, rankedinId, participantId, name, rank, points } = row as Mens40RankingRow;
    if ((playerId != null && (typeof playerId !== 'string' || !/^[1-9]\d*$/.test(playerId)))
      || (participantId != null && (typeof participantId !== 'string' || !/^[1-9]\d*$/.test(participantId)))
      || (rankedinId != null && (typeof rankedinId !== 'string' || !rankedinId.trim()))
      || (!playerId && !participantId && !rankedinId) || typeof name !== 'string' || !name.trim()
      || !Number.isSafeInteger(rank) || rank < 1 || !Number.isFinite(points) || points < 0) {
      throw new Error('Invalid Men’s 40+ rankings.');
    }
    const id = playerId ? `4m:${playerId}` : participantId ? `participant:${participantId}` : `rankedin:${rankedinId}`;
    return { id, name, rank, points, playerId: playerId ?? undefined,
      participantId: participantId ?? undefined, rankedinId: rankedinId ?? undefined };
  });
}

export type Mens40PointResult = {
  date: string; name: string; class: string; place: string; event_type: string; points: number; eventId?: string; counted: true;
};

type Mens40PlayerSnapshot = {
  playerId: string; rank: number; points: number; participantId?: string | null; details: Mens40PointResult[];
};

type Mens40PlayerClient = {
  rpc: (name: 'get_public_mens_40_plus_player', args: { p_player_id: string }) =>
    PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

export async function readMens40RankingPlayer(client: Mens40PlayerClient, playerId: string): Promise<Mens40PlayerSnapshot | null> {
  if (!/^[1-9]\d*$/.test(playerId)) throw new Error('Invalid 4M player ID.');
  const { data, error } = await client.rpc('get_public_mens_40_plus_player', { p_player_id: playerId });
  if (error?.code === 'PGRST202' || (!error && data === null)) return null;
  if (error || data === null || typeof data !== 'object') throw new Error('Men’s 40+ ranking details are temporarily unavailable.');
  const snapshot = data as Mens40PlayerSnapshot;
  if (snapshot.playerId !== playerId || !Number.isSafeInteger(snapshot.rank) || snapshot.rank < 1
    || !Number.isFinite(snapshot.points) || snapshot.points < 0 || !Array.isArray(snapshot.details)
    || (snapshot.participantId != null && (typeof snapshot.participantId !== 'string' || !/^[1-9]\d*$/.test(snapshot.participantId)))
    || snapshot.details.some(result => !result || typeof result.name !== 'string' || typeof result.date !== 'string'
      || typeof result.class !== 'string' || typeof result.place !== 'string' || typeof result.event_type !== 'string'
      || !Number.isFinite(result.points) || result.points < 0 || result.counted !== true)) {
    throw new Error('Invalid Men’s 40+ ranking details.');
  }
  return snapshot;
}

export function isSapaMens40RankingRow(row: Record<string, unknown> | null | undefined): boolean {
  if (!row) return false;
  const org = String(row.org ?? '').trim().toLowerCase();
  if (row.ranking_id != null ? Number(row.ranking_id) !== SAPA_RANKINGS_ORG : !['sapa', 'sapa ranking'].includes(org)) return false;
  if (row.ranking_type != null && Number(row.ranking_type) !== 3) return false;
  if (/women|ladies|mixed|singles/i.test(String(row.match_type ?? ''))) return false;
  if (row.age_group_id != null) return Number(row.age_group_id) === 3;
  const age = String(row.age_group ?? row.division ?? '').trim().toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');
  return ['men over 40', 'mens over 40', 'men 40+', 'mens 40+'].includes(age);
}
