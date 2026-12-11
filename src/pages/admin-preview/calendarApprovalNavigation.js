export function calendarApprovalPath(eventId) {
  const params = new URLSearchParams({ calView: 'approvals' });
  if (eventId != null) params.set('reviewEvent', String(eventId));
  return `/admin-preview/calendar?${params}`;
}
