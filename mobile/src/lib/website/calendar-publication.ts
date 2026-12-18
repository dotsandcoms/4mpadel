// Only calendar listings and their details may show a pending host invitation.
// Other approved-event queries (checkout, draws, rankings) retain their own gates.
export const calendarPublicationFilter = [
  'sanction_status.eq.approved',
  'sanction_status.is.null',
  'and(sanction_status.eq.draft,sapa_rules_status.eq.pending,is_visible.eq.true,cancelled_at.is.null,or(event_status.eq.active,event_status.is.null))',
].join(',');
