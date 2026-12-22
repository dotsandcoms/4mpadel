export type EventAward = {
  eventId: string;
  eventName: string;
  divisionId: string;
  division: string;
  date: string;
  position: string;
  points: number;
  rankingScope?: 'mens-40-plus' | 'sapa-main';
};

type PointsClient = {
  rpc: (name: 'sapa_profile_event_points' | 'sapa_profile_award_history', args: { p_player_id: string }) => PromiseLike<{ data: unknown; error: unknown }>;
};

export async function loadProfilePoints(client: PointsClient, playerId: string, includeHistory = false): Promise<EventAward[]> {
  if (!/^[1-9]\d*$/.test(playerId)) return [];
  const rpc = includeHistory ? 'sapa_profile_award_history' : 'sapa_profile_event_points';
  const { data, error } = await client.rpc(rpc, { p_player_id: playerId });
  if (error || !Array.isArray(data) || data.some(row => !row?.eventId || !row.divisionId
    || typeof row.eventName !== 'string' || typeof row.division !== 'string'
    || typeof row.date !== 'string' || typeof row.position !== 'string'
    || !Number.isFinite(row.points) || row.points < 0
    || (includeHistory && row.rankingScope !== 'mens-40-plus' && row.rankingScope !== 'sapa-main'))) {
    throw new Error('Could not load SAPA event points.');
  }
  return data;
}

export function awardDetails(row: EventAward) {
  return [row.division, row.position, row.date].filter(Boolean).join(' · ');
}
