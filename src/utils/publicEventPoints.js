export async function readPublishedEventPoints(client, eventId, signal) {
    const request = client.rpc('get_event_points_sheet', { p_event: eventId });
    const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
    const divisions = data == null ? [] : data.divisions;
    if (error || !Array.isArray(divisions) || divisions.some(division => typeof division?.name !== 'string'
        || !Array.isArray(division.rows) || division.rows.some(row => typeof row?.position !== 'string'
            || !Array.isArray(row.players) || row.players.some(player => typeof player !== 'string')
            || !Number.isFinite(row.points)))) {
        throw new Error('Could not load awarded points');
    }
    return divisions.filter(division => division.rows.length > 0);
}
