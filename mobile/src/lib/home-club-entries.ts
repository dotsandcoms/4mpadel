import { supabase } from './supabase';
import type { ClubEntryOpening } from './home-activity';

export async function fetchHomeClubEntries(clubIds: ReadonlySet<string>): Promise<ClubEntryOpening[]> {
  const ids = [...clubIds];
  if (!ids.length) return [];
  const now = new Date();
  const from = new Date(now.getTime() - 7 * 86400000).toISOString();
  const rows: ClubEntryOpening[] = [];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const { data, error } = await supabase.from('calendar')
      .select('id,event_name,venue,registration_opens_at,registration_closes_at,poster_image_url,custom_image_url,image_url')
      .in('club_id', ids.slice(offset, offset + 100))
      .eq('is_visible', true).or('registration_access.eq.public,registration_access.is.null')
      .or('sanction_status.eq.approved,sanction_status.is.null')
      .or('event_status.is.null,event_status.not.in.(cancelled,canceled)')
      .gte('registration_opens_at', from).lte('registration_opens_at', now.toISOString())
      .or(`registration_closes_at.is.null,registration_closes_at.gt.${now.toISOString()}`)
      .order('registration_opens_at', { ascending: false }).limit(12);
    if (error) throw error;
    for (const event of data || []) {
      if (!event.registration_opens_at) continue;
      rows.push({ id: event.id, event_name: event.event_name, venue: event.venue,
        registration_opens_at: event.registration_opens_at, registration_closes_at: event.registration_closes_at,
        photo: event.poster_image_url || event.custom_image_url || event.image_url });
    }
  }
  return rows.sort((a, b) => b.registration_opens_at.localeCompare(a.registration_opens_at)).slice(0, 12);
}
