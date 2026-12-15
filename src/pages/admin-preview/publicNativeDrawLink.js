import { adminPublicLink } from '../../utils/adminPublicLinks.js';
import { canShowPublicEventCompetition } from './competition/public-event-competition.ts';

const publishedStatuses = ['published', 'in_progress', 'completed'];

export function publishedNativeDrawUrl(event, draws, divisions) {
  const slug = typeof event?.slug === 'string' ? event.slug.trim() : '';
  if (!event?.is_manual || !slug || !Number.isSafeInteger(Number(event.id)) || Number(event.id) <= 0
    || !canShowPublicEventCompetition(event)) return null;

  const publicDraw = draws.some(draw => {
    if (String(draw.event_id) !== String(event.id) || !publishedStatuses.includes(draw.status)) return false;
    const division = divisions?.find(row => row.id != null && String(row.id) === String(draw.division_id));
    if (divisions && !division) return false;
    // Older projections may omit these fields. Any available cancellation or
    // conflicting parent metadata still blocks the public link.
    return [division, draw.tournament_divisions].every(row => !row || (row.cancelled_at == null
      && (row.event_id == null || String(row.event_id) === String(event.id))
      && (row.id == null || String(row.id) === String(draw.division_id))));
  });
  return publicDraw ? adminPublicLink('/native-draws/' + encodeURIComponent(slug)) : null;
}
