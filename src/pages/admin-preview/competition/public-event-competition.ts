export type PublicEventVisibility = {
  is_visible?: boolean | null;
  event_status?: string | null;
  cancelled_at?: string | null;
  registration_access?: string | null;
  sanction_status?: string | null;
};

const privateStatuses = new Set(['draft', 'pending', 'private', 'withdrawn', 'cancelled', 'canceled']);

export function canShowPublicEventCompetition(event: PublicEventVisibility | null | undefined): boolean {
  return Boolean(event && event.is_visible !== false && event.cancelled_at == null
    && !privateStatuses.has((event.event_status ?? '').toLowerCase())
    && (!event.registration_access || event.registration_access === 'public')
    && (!event.sanction_status || event.sanction_status === 'approved'));
}
