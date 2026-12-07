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

export function splitPlayerCalendar(events, now = new Date()) {
    const today = new Date(now).setHours(0, 0, 0, 0);
    const upcoming = [];
    const past = [];
    for (const event of events) {
        if (!event.start_date || event.state === 2) continue;
        const end = new Date(event.end_date || event.start_date).setHours(23, 59, 59, 999);
        if (!Number.isFinite(end)) continue;
        if (event.state === 4 || ['completed', 'finished'].includes(event.event_status) || end < today) past.push(event);
        else upcoming.push(event);
    }
    const compare = (a, b) => new Date(a.start_date) - new Date(b.start_date);
    return { upcoming: upcoming.sort(compare), past: past.sort((a, b) => compare(b, a)) };
}
