import { resolveEventWorkspace } from '../../utils/adminCalendarScope.js';

export function sapaHostAgreementPath(eventId, organisationId) {
  const params = new URLSearchParams({ calendarEvent: eventId, org: organisationId });
  return `/admin/calendar?${params}`;
}

export function canRespondToSapaHostAgreement(permissions, organisationId, eventId) {
  if (!organisationId || !permissions?.orgs?.some(org =>
    String(org.id) === String(organisationId) && org.status === 'approved'
    && ['owner', 'admin'].includes(org.member_role) && !org.legacy_owner)) return false;
  const access = resolveEventWorkspace(permissions, `org:${organisationId}`, 'calendar');
  return Boolean(access && (!access.allowedEvents.length || access.allowedEvents.includes(Number(eventId))));
}
