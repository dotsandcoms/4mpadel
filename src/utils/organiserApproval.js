// Keep in sync with public.enforce_event_sanctioning. Unknown tiers need review.
const tierKey = value => String(value ?? '').trim().toLowerCase();
export const requires4MReview = tier => !['', 'none', 'bronze', 'silver'].includes(tierKey(tier));

export function organiserApproval(tier, previous, mode = 'publish') {
    const unchanged = previous && tierKey(previous.sapa_status) === tierKey(tier);
    if (unchanged && previous.sanction_status === 'approved') return 'approved';
    if (unchanged && previous.sanction_status === 'rejected' && mode === 'draft') return 'rejected';
    if (unchanged && ['pending', 'rejected'].includes(previous.sanction_status)) return 'pending';
    if (!requires4MReview(tier)) return 'approved';
    return mode === 'draft' ? 'draft' : 'pending';
}

export function applyOrganiserApproval(payload, previous, mode) {
    const tier = payload.sapa_status ?? previous?.sapa_status;
    payload.sanction_status = organiserApproval(tier, previous, mode);
    if (payload.sanction_status !== 'approved') payload.is_visible = false;
    // The real actor may be 4M staff using the organisation workspace.
    if (payload.sanction_status !== 'rejected' && payload.federation_sanction_status !== 'rejected') payload.rejection_notes = null;
}

export function pendingHostEvents(events, organisationId) {
    const hosts = Array.isArray(organisationId) ? organisationId : [organisationId];
    return events.filter(event => event.organisation_id && hosts.includes(event.organisation_id) && event.sanction_status === 'pending'
        && event.event_status !== 'cancelled' && !event.cancelled_at);
}
