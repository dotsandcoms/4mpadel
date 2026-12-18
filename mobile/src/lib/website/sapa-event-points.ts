export type EventAward = {
  eventId: string;
  eventName: string;
  divisionId: string;
  division: string;
  date: string;
  position: string;
  points: number;
};

type PointsClient = {
  rpc: (name: 'sapa_profile_event_points', args: { p_player_id: string }) => PromiseLike<{ data: unknown; error: unknown }>;
};

export async function loadProfilePoints(client: PointsClient, playerId: string): Promise<EventAward[]> {
  if (!/^[1-9]\d*$/.test(playerId)) return [];
  const { data, error } = await client.rpc('sapa_profile_event_points', { p_player_id: playerId });
  if (error || !Array.isArray(data) || data.some(row => !row?.eventId || !row.divisionId
    || typeof row.eventName !== 'string' || typeof row.division !== 'string'
    || typeof row.date !== 'string' || typeof row.position !== 'string'
    || !Number.isFinite(row.points) || row.points < 0)) {
    throw new Error('Could not load SAPA event points.');
  }
  return data;
}

export function awardDetails(row: EventAward) {
  return [row.division, row.position, row.date].filter(Boolean).join(' · ');
}
