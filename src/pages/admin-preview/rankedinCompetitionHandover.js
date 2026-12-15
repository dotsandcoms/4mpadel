export async function readRankedinCompetitionHandover(client, providerId) {
    const { data, error } = await client.rpc('get_public_event_competition_handover', { p_provider_id: providerId });
    const missing = error?.code === 'PGRST202' || (error?.code === '42883'
        && /^function (?:public\.)?get_public_event_competition_handover\([^)]*\) does not exist\b/i.test(error.message ?? ''));
    if (missing) return null;
    if (error) throw error;
    if (data !== null && !['moved', 'unavailable'].includes(data?.status)) {
        throw new Error('Could not verify the moved tournament.');
    }
    return data;
}

export const isRankedinCompetitionHandoverConflict = error => error?.code === '23514'
    && error.message === 'This RankedIn tournament has already moved to 4M.';
