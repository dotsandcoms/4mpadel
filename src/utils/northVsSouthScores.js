// nvs_scores is keyed by the challenge ID, separately from the tournament ID.
export const northVsSouth2026ChallengeId = '6404918';
const scorePeriods = ['overall', 'friday', 'saturday', 'sunday'];

export async function readNorthVsSouth2026Scores(client, signal) {
  const { data, error } = await client.from('nvs_scores')
    .select('id,scores')
    .eq('id', northVsSouth2026ChallengeId)
    .abortSignal(signal)
    .maybeSingle();

  if (error || data?.id !== northVsSouth2026ChallengeId) return [];

  return scorePeriods.flatMap(period => {
    const { north, south } = data.scores?.[period] ?? {};
    return [north, south].every(score => Number.isSafeInteger(score) && score >= 0)
      ? [{ period, north, south }]
      : [];
  });
}
