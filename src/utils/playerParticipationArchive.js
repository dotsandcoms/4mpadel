const providerEventTypes = { tournament: 4, teamleague: 3, clubleague: 2 };

export function rankedinEventTier(name) {
    const title = (name || '').toLowerCase();
    if (title.includes('fip')) return 'FIP event';
    if (title.includes('super gold') || title.includes('s gold') || title.includes('sgold')) return 'Super Gold';
    if (title.includes('major')) return 'Major';
    if (title.includes('gold')) return 'Gold';
    if (title.includes('bronze')) return 'Bronze';
    if (title.includes('key')) return 'Key Event';
    return 'None';
}

export function archivedParticipationEvents(receipt) {
    return receipt.events.map(event => ({
        id: event.providerId, eventId: event.providerId, event_name: event.name, sapa_status: rankedinEventTier(event.name),
        start_date: event.startDate, end_date: event.endDate ?? event.startDate, state: 4,
        ...(event.calendarId && { calendarId: event.calendarId }),
        providerUrl: `https://www.rankedin.com/en/${event.kind}/${event.providerId}${event.poolId ? `?pool=${event.poolId}` : ''}`,
        providerType: providerEventTypes[event.kind],
    }));
}
