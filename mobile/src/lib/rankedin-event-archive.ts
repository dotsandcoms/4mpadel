import type { SupabaseClient } from '@supabase/supabase-js';

type ArchiveEvent = {
  id: number | string;
  is_visible?: boolean | null;
  is_league?: boolean | null;
  event_status?: string | null;
  registration_access?: string | null;
  sanction_status?: string | null;
  end_date?: string | null;
  start_date?: string | null;
};
export type ArchivedRosterDivision = { classId: string; name: string; teams: {
  entryId: string; position: number; players: { name: string; rankedinId?: string; country?: string }[];
}[] };
type Points = { rankingId: 15809; divisions: { name: string; rows: {
  position: string; players: string[]; points: number;
}[] }[] };
type Sections = {
  summary: { classes: unknown[]; winners: unknown[]; hasResults: boolean };
  classes: unknown[];
  matches: unknown[];
  draw: unknown[] | null;
  points: Points | null;
  roster: ArchivedRosterDivision[];
};
type DrawSelection = { classId: string; stage: number; strength: number };
const positiveId = (value: unknown) => /^[1-9]\d*$/.test(String(value ?? ''));
const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' });

export function rankedinEventReference(event: { rankedin_id?: string | null; rankedin_url?: string | null }) {
  const id = String(event.rankedin_id ?? '').trim();
  if (positiveId(id)) return id;
  return event.rankedin_url?.match(/^https?:\/\/(?:www\.)?rankedin\.com\/(?:[a-z-]+\/)?tournament\/([1-9]\d*)(?:[/?#]|$)/i)?.[1] ?? null;
}

export function mayReadHistoricalEventArchive(event: ArchiveEvent | null | undefined, providerId: string) {
  if (!event || !positiveId(event.id) || !positiveId(providerId)
    || (typeof event.id === 'number' && !Number.isSafeInteger(event.id))
    || event.is_visible === false || event.event_status === 'cancelled' || event.is_league
    || (event.registration_access && event.registration_access !== 'public')
    || (event.sanction_status && event.sanction_status !== 'approved')) return false;
  if (event.event_status === 'finished' || event.event_status === 'completed') return true;
  const end = event.end_date ?? event.start_date;
  return Boolean(end && /^\d{4}-\d{2}-\d{2}$/.test(end) && end < localDay.format(new Date()));
}

export async function readRankedinEventArchive<Section extends keyof Sections>(
  client: Partial<Pick<SupabaseClient, 'rpc'>>, event: ArchiveEvent | null | undefined,
  providerId: string, section: Section, selection?: DrawSelection,
): Promise<{ payload: Sections[Section]; updatedAt: string } | null> {
  if (!client.rpc || !event || !mayReadHistoricalEventArchive(event, providerId)) return null;
  if (section === 'draw') {
    if (!selection || !positiveId(selection.classId)
      || ![selection.stage, selection.strength].every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  } else if (selection) return null;

  try {
    const name = section === 'roster' ? 'get_rankedin_event_roster' : 'get_rankedin_event_publication';
    const { data, error } = await client.rpc(name, {
      p_event: event.id,
      p_rankedin_id: providerId,
      ...(section !== 'roster' && { p_section: section }),
      ...(selection && { p_class_id: String(selection.classId), p_stage: selection.stage, p_strength: selection.strength }),
    });
    if (error || data?.source !== 'archive' || data.section !== section || String(data.eventId) !== String(event.id)
      || data.providerId !== providerId || typeof data.updatedAt !== 'string' || !Number.isFinite(Date.parse(data.updatedAt))) return null;
    const payload = data.payload;
    let valid;
    if (section === 'summary') {
      valid = Array.isArray(payload?.classes) && Array.isArray(payload.winners) && typeof payload.hasResults === 'boolean';
    } else if (section === 'points') {
      valid = payload === null || (payload?.rankingId === 15809 && Array.isArray(payload.divisions));
    } else {
      valid = Array.isArray(payload) || (section === 'draw' && payload === null);
    }
    return valid ? { payload, updatedAt: data.updatedAt } : null;
  } catch {
    return null;
  }
}
