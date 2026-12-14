export const addTournamentEntryAction = 'add-tournament-entry';
export const manageTournamentEntryAction = 'manage-tournament-entry';

export function isTournamentEntryOpen(division, eventClosesAt) {
    if (!division || division.is_active === false || division.cancelled_at) return false;
    const closesAt = division.entries_close_at ?? eventClosesAt;
    return !closesAt || Date.parse(closesAt) > Date.now();
}

export function addTournamentEntryHref(eventId, divisionId) {
    const params = new URLSearchParams({ event: eventId, tab: 'registrations', action: addTournamentEntryAction, division: divisionId });
    return `/admin-preview/event?${params}`;
}

export function manageTournamentEntryHref(eventId, divisionId, registrationId) {
    const params = new URLSearchParams({
        event: eventId, tab: 'registrations', action: manageTournamentEntryAction, division: divisionId, registration: registrationId,
    });
    return `/admin-preview/event?${params}`;
}
