export const FOUR_M_RANKINGS_ORG = '4m';
export const MENS_40_CATEGORY = { id: 'mens40', label: 'Men’s 40+' } as const;

type Mens40RankingRow = { playerId: string; name: string; rank: number; points: number };
type Mens40RankingClient = {
  rpc: (name: 'get_public_mens_40_plus_rankings', args: { p_take: number }) =>
    PromiseLike<{ data: unknown; error: unknown }>;
};

export async function readMens40Rankings(client: Mens40RankingClient): Promise<Mens40RankingRow[]> {
  const { data, error } = await client.rpc('get_public_mens_40_plus_rankings', { p_take: 1000 });
  if (error || !Array.isArray(data)) throw new Error('Men’s 40+ rankings are temporarily unavailable.');

  return data.map((row: unknown) => {
    if (row === null || typeof row !== 'object') throw new Error('Invalid Men’s 40+ rankings.');
    const { playerId, name, rank, points } = row as Mens40RankingRow;
    if (typeof playerId !== 'string' || !/^[1-9]\d*$/.test(playerId) || typeof name !== 'string' || !name.trim()
      || !Number.isSafeInteger(rank) || rank < 1 || !Number.isSafeInteger(points) || points < 0) {
      throw new Error('Invalid Men’s 40+ rankings.');
    }
    return { playerId, name, rank, points };
  });
}
