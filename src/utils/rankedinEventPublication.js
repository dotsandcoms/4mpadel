export async function readArchivedRankedinPublication(client, event, providerId, section, draw) {
    if (typeof client.rpc !== 'function' || !event?.id || !/^[1-9]\d*$/.test(String(providerId))
        || event.is_visible === false || event.event_status === 'cancelled' || event.is_league
        || (event.registration_access && event.registration_access !== 'public')
        || (event.sanction_status && event.sanction_status !== 'approved')) return null;
    if (!['finished', 'completed'].includes(event.event_status)
        && (event.end_date || event.start_date) && Date.parse(event.end_date || event.start_date) > Date.now()) return null;

    try {
        const { data, error } = await client.rpc('get_rankedin_event_publication', {
            p_event: event.id, p_rankedin_id: String(providerId), p_section: section,
            ...(draw && { p_class_id: String(draw.classId), p_stage: draw.stage, p_strength: draw.strength }),
        });
        const payload = data?.payload;
        const valid = section === 'summary'
            ? Array.isArray(payload?.classes) && Array.isArray(payload.winners) && typeof payload.hasResults === 'boolean'
            : Array.isArray(payload) || section === 'draw' && payload === null;
        if (!error && data?.source === 'archive' && String(data.eventId) === String(event.id)
            && data.providerId === String(providerId) && data.section === section && valid) return data;
    } catch {
        // Events without this RPC or a verified archive still use the legacy reader.
    }
    return null;
}
