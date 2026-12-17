export { eventPublicationLabel as organisationPortalEventStatus } from '../../mobile/src/lib/event-publication.ts';

export function readOrganisationPortalTarget(search) {
    const params = new URLSearchParams(search);
    if (params.get('tab') !== 'organisations' || params.get('view') !== 'host') return null;
    const event = params.get('editEvent');
    const eventId = /^[1-9]\d*$/.test(event || '') ? event : null;
    return {
        organisation: params.get('org'),
        eventId,
        showEvents: Boolean(eventId) || params.get('section') === 'events',
    };
}

export function resolveOrganisationPortalMembership(permissions, organisation) {
    if (!organisation) return permissions?.org ?? null;
    const memberships = [...(permissions?.orgs ?? []), permissions?.org];
    return memberships.find(org => org?.status === 'approved' && (org.id === organisation || org.slug === organisation)) ?? null;
}

export function findOrganisationPortalEditorEvent(target, membership, events, permissions) {
    if (!target?.eventId || !membership) return null;
    const role = membership.member_role || (membership.id === permissions?.org?.id ? permissions?.orgRole : null);
    if (permissions?.role !== 'super_admin' && !['owner', 'admin'].includes(role)) return null;
    return events.find(event => event.organisation_id === membership.id && String(event.id) === target.eventId) ?? null;
}

export function pendingOrganisationEvents(client, fields, sort) {
    const field = ['event_name', 'sapa_status', 'federation_sanction_status'].includes(sort?.field) ? sort.field : 'created_at';
    return client.from('calendar').select(fields, { count: 'exact' })
        .eq('sanction_status', 'pending')
        .not('organisation_id', 'is', null)
        .or('event_status.is.null,event_status.neq.cancelled')
        .order(field, { ascending: sort?.ascending === true, nullsFirst: false })
        .order('id', { ascending: false });
}

export function organisationReviewPath(eventId) {
    const portal = '/admin?tab=organisations';
    return eventId == null ? portal : portal + '&reviewEvent=' + encodeURIComponent(eventId);
}

export function organisationReviewNotification(event) {
    return {
        id: 'event_approval_' + event.id,
        type: 'event_approval',
        eventId: event.event_id_text ?? String(event.id),
        title: 'Event pending approval',
        subtitle: [event.event_name, event.organisations?.name].filter(Boolean).join(' · '),
        timeAgo: 'Awaiting review',
        link: organisationReviewPath(event.id),
    };
}
