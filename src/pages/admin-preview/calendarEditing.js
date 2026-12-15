// Starting a new event requires a managed host, not just a list of assigned events.
export function calendarCreationHost(permissions, scopeId) {
  const assignments = permissions?.module_permissions?.['event-mgmt']?.allowedEvents;
  if (assignments != null && (!Array.isArray(assignments) || assignments.length)) return null;
  if (permissions?.role === 'custom' && !permissions.allowed_tabs?.includes('calendar')) return null;
  return permissions?.orgs?.find(org => org.id && scopeId === 'org:' + org.id &&
    org.status === 'approved' && ['owner', 'admin'].includes(org.member_role)) || null;
}

// Quick events use a separate live builder; never send them through EventBuilder.
// UI eligibility only: the shared editor still checks fresh permissions before save.
export function calendarEditMode(event, canManageEvents = false) {
  if (!event?.id) return null;
  if (String(event.id).startsWith('demo-')) return 'preview';
  if (event.event_status === 'cancelled') return null;
  if (!event.is_manual) {
    return canManageEvents && !event.is_quick_event && !(event.is_weekly && event.series_id) ? 'live-imported' : null;
  }
  if (event.is_quick_event) return canManageEvents ? 'live-quick' : null;
  return canManageEvents ? 'live' : null;
}
