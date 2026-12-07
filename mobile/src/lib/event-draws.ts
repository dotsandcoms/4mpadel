import { isRankedinClubLeague } from './club-league-publication';
import { canShowPublicEventCompetition, type PublicEventVisibility } from './public-event-competition';
import type { SupabaseClient } from '@supabase/supabase-js';

type DrawEvent = PublicEventVisibility & {
  id: number; is_manual?: boolean | null; rankedin_id?: string | null; rankedin_url?: string | null;
};
export type EventDrawSource = 'native' | 'rankedin';
export type EventDrawStatus = {
  source: EventDrawSource | 'none';
  hasDraw: boolean; hasResults: boolean; isFinished: boolean; isLive: boolean;
};
export const PUBLIC_NATIVE_DRAW_STATUSES = ['published', 'in_progress', 'completed'];

type ArchiveSummary = { classes: unknown[]; winners: unknown[]; hasResults: boolean };
type ArchivePoints = { rankingId: 15809; divisions: { name: string; rows: { position: string; players: string[]; points: number }[] }[] };
type ArchiveSection = { payload: unknown[] | ArchiveSummary | ArchivePoints | null; updatedAt: string; stale: false };
export type ArchivedRosterDivision = { classId: string; name: string; teams: {
  entryId: string; position: number; players: { name: string; rankedinId?: string; country?: string }[];
}[] };

export async function readRankedinDrawArchive(
  client: Partial<Pick<SupabaseClient, 'rpc'>>, eventId: number | string, providerId: string,
  section: 'summary' | 'classes' | 'matches' | 'draw' | 'points' | 'roster', choice?: { classId: string; stage: number; strength: number },
): Promise<ArchiveSection | null> {
  if (!client.rpc) return null;
  try {
    const operation = section === 'roster' ? 'get_rankedin_event_roster' : 'get_rankedin_event_publication';
    const { data, error } = await client.rpc(operation, {
      p_event: eventId, p_rankedin_id: providerId, ...(section !== 'roster' && { p_section: section }),
      ...(choice && { p_class_id: String(choice.classId), p_stage: choice.stage, p_strength: choice.strength }),
    });
    const payload = data?.payload;
    let valid;
    if (section === 'summary') valid = Array.isArray(payload?.classes) && Array.isArray(payload.winners) && typeof payload.hasResults === 'boolean';
    else if (section === 'points') valid = payload === null || payload?.rankingId === 15809 && Array.isArray(payload.divisions);
    else valid = Array.isArray(payload) || section === 'draw' && payload === null;
    if (!error && data?.source === 'archive' && data.section === section && String(data.eventId) === String(eventId)
      && data.providerId === providerId && typeof data.updatedAt === 'string' && valid) {
      return { payload, updatedAt: data.updatedAt, stale: false };
    }
  } catch {
    // The same caller continues to the legacy draw cache on older deployments.
  }
  return null;
}

export async function readArchivedEventRoster(client: Partial<Pick<SupabaseClient, 'rpc'>>, event: DrawEvent): Promise<ArchivedRosterDivision[] | null> {
  const providerId = rankedinEventId(event);
  if (event.is_manual || !providerId || !canShowPublicEventCompetition(event)) return null;
  const archive = await readRankedinDrawArchive(client, event.id, providerId, 'roster');
  return Array.isArray(archive?.payload) && archive.payload.length ? archive.payload as ArchivedRosterDivision[] : null;
}

/** Registration in 4M does not determine where the tournament's draw lives. */
export function rankedinEventId(event: DrawEvent): string | null {
  if (isRankedinClubLeague(event)) return null;
  const id = String(event.rankedin_id ?? '').trim();
  if (id && /^[1-9]\d*$/.test(id)) return id;
  return event.rankedin_url?.match(/^https?:\/\/(?:www\.)?rankedin\.com\/(?:[a-z-]+\/)?tournament\/([1-9]\d*)(?:[/?#]|$)/i)?.[1] ?? null;
}

export function eventDrawSource(event: DrawEvent): EventDrawStatus['source'] {
  if (!canShowPublicEventCompetition(event) || isRankedinClubLeague(event)) return 'none';
  if (rankedinEventId(event)) return 'rankedin';
  return event.is_manual ? 'native' : 'none';
}

export function hasPublishedRankedinDraw(classes: unknown): boolean {
  return Array.isArray(classes) && classes.some(row => row && (row.IsPublished || row.ShowDraws)
    && Array.isArray(row.TournamentDraws) && row.TournamentDraws.length > 0);
}

export async function loadPublishedNativeDraws(client: Pick<SupabaseClient, 'from'>, eventId: number) {
  const { data, error } = await client.from('draws').select('id, status').eq('event_id', eventId).in('status', PUBLIC_NATIVE_DRAW_STATUSES);
  if (error) throw error;
  return data ?? [];
}

/** Both clients consume the shared cache; no per-device provider requests. */
export async function loadEventDrawStatus(client: Pick<SupabaseClient, 'from'> & Partial<Pick<SupabaseClient, 'rpc'>>, event: DrawEvent, requestedSource?: EventDrawSource): Promise<EventDrawStatus> {
  const source = eventDrawSource(event);
  const empty = { source, hasDraw: false, hasResults: false, isFinished: false, isLive: false };
  if (source === 'none') return empty;
  if (event.is_manual && (source === 'native' || requestedSource !== 'rankedin')) {
    const draws = await loadPublishedNativeDraws(client, event.id);
    if (draws.length || source === 'native' || requestedSource === 'native') {
      const started = draws.length ? await client.from('draw_matches').select('id', { count: 'exact', head: true }).in('draw_id', draws.map(row => row.id)).in('status', ['in_progress', 'completed', 'walkover', 'retired']) : { count: 0, error: null };
      if (started.error) throw started.error;
      return { source: 'native', hasDraw: draws.length > 0, hasResults: draws.some(row => row.status === 'completed'), isFinished: draws.length > 0 && draws.every(row => row.status === 'completed'), isLive: (started.count ?? 0) > 0 };
    }
  }
  const id = rankedinEventId(event)!;
  const archive = await readRankedinDrawArchive(client, event.id, id, 'summary');
  if (archive?.payload && 'classes' in archive.payload) {
    return { ...empty, hasDraw: hasPublishedRankedinDraw(archive.payload.classes), hasResults: archive.payload.hasResults, isFinished: true };
  }
  const [summary, classes] = await Promise.all([
    client.from('rankedin_results_cache').select('has_draw, has_results, classes, last_synced_at').eq('event_id', event.id).maybeSingle(),
    client.from('rankedin_cache').select('payload, updated_at').eq('url', `https://api.rankedin.com/v1/tournament/GetClassesAndDrawNamesAsync/?tournamentId=${id}`).maybeSingle(),
  ]);
  if (summary.error && classes.error) throw summary.error;
  const summaryRow = summary.error ? null : summary.data;
  const classesRow = classes.error ? null : classes.data;
  // Empty provider responses cannot erase a known draw. A newer, populated
  // response can publish or withdraw a draw without waiting for result syncing.
  const usableClasses = Array.isArray(classesRow?.payload) && classesRow.payload.length > 0;
  const classTime = Date.parse(classesRow?.updated_at ?? '') || 0;
  const summaryTime = Date.parse(summaryRow?.last_synced_at ?? '') || 0;
  const hasDraw = usableClasses && (!summaryRow || classTime >= summaryTime)
    ? hasPublishedRankedinDraw(classesRow!.payload)
    : !!summaryRow?.has_draw || hasPublishedRankedinDraw(summaryRow?.classes);
  if (!summaryRow && !usableClasses && (summary.error || classes.error)) throw summary.error ?? classes.error;
  return { ...empty, hasDraw, hasResults: !!summaryRow?.has_results };
}

export function eventDrawPath(event: { id: number; slug?: string | null }, source: EventDrawStatus['source'], results = false): string {
  const route = source === 'native' ? 'native-draws' : results ? 'results' : 'draws';
  return `/${route}/${event.slug || event.id}`;
}
