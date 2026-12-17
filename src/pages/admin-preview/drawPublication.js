const changed = 'The tournament or account changed. Refresh and review the draw again.';

// Quick Events can publish draws without entering the ranking workflow.
export function canRequestDrawPublication(event, { canOperateHostDraw, assignedDrawScoring, tournamentWorkspaces = [] }) {
  return event.is_manual === true && !event.is_league && !event.is_weekly
    && !event.cancelled_at && event.event_status !== 'cancelled'
    && (canOperateHostDraw || assignedDrawScoring || tournamentWorkspaces.includes('draws'));
}

export function createPublicationRequest(client, { userId, scopeId, hostEvent, isCurrent = () => true }) {
  if (!userId || !client?.rpc || import.meta.env?.VITE_ADMIN_REHEARSAL === true) return undefined;
  return async function request(eventId, choice, active) {
    const organisation = hostEvent?.organisationId ?? null;
    const valid = () => isCurrent() && active() && (hostEvent
      ? organisation && scopeId === 'org:' + organisation && String(hostEvent.id) === String(eventId)
      : scopeId === 'all');
    if (!valid()) throw new Error(changed);
    if (choice) {
      const { data, error } = await client.auth.getUser();
      if (error || data?.user?.id !== userId || !valid()) throw new Error(changed);
    }
    const { data, error } = await client.rpc('tm_draw_publication', {
      p_event: eventId, p_organisation: organisation,
      ...(choice && { p_draw: choice.id, p_review: choice.review, p_notify: choice.notify }),
    });
    if (!valid()) throw new Error(changed);
    if (error) throw new Error(['PGRST202', '42883'].includes(error.code)
      ? 'Draw publishing is unavailable on this connection.' : error.message);
    if (data?.eventId !== String(eventId) || data.organisationId !== organisation
      || typeof data.available !== 'boolean' || !Array.isArray(data.draws)
      || data.draws.some(d => !d.id || !d.division_id || !['draft', 'published', 'in_progress'].includes(d.status)
        || typeof d.notify !== 'boolean' || !/^[a-f0-9]{32}$/.test(d.review)
        || !Number.isSafeInteger(d.matches) || (d.matches && d.status === 'draft' && !Array.isArray(d.pairings)))) {
      throw new Error(changed);
    }
    if (choice && !data.draws.some(d => d.id === choice.id && d.division_id === choice.division_id
      && d.status !== 'draft' && d.notify === choice.notify)) throw new Error(changed);
    return data;
  };
}
