const maxAwardBatchSize = 50;

export async function loadLatestPlayerSapaAwards(client, playerIds, signal) {
  const awards = new Map();
  for (let offset = 0; offset < playerIds.length; offset += maxAwardBatchSize) {
    if (signal.aborted) return new Map();
    const batch = playerIds.slice(offset, offset + maxAwardBatchSize);
    const request = client.rpc('admin_latest_player_sapa_awards', { p_player_ids: batch });
    const { data, error } = await (typeof request.abortSignal === 'function' ? request.abortSignal(signal) : request);
    if (signal.aborted) return new Map();
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('Could not verify SAPA awards.');
    const expected = new Set(batch);
    for (const row of data) {
      if (!expected.has(row?.playerId) || awards.has(row.playerId) || typeof row.eventName !== 'string'
        || !row.eventName.trim() || !Number.isFinite(row.points) || row.points < 0) {
        throw new Error('Could not verify SAPA awards.');
      }
      awards.set(row.playerId, row);
    }
  }
  return awards;
}
