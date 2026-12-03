import { fetchOrganisationClubs, publicPhoto, publicUrl } from './clubs';
import { localDay, plainText } from './event-rules';
import { supabase } from './supabase';

const eventFields = 'id,event_name,start_date,end_date,venue,city,sapa_status,custom_image_url,poster_image_url,image_url';

async function fetchOrganisationEvents(id: string, signal: AbortSignal, recent: boolean) {
  const today = localDay(new Date());
  const comparison = recent ? 'lt' : 'gte';
  const { data, error } = await supabase.from('calendar').select(eventFields)
    .eq('organisation_id', id).neq('is_visible', false)
    .or('sanction_status.eq.approved,sanction_status.is.null')
    .or(`end_date.${comparison}.${today},and(end_date.is.null,start_date.${comparison}.${today})`)
    .order('start_date', { ascending: !recent }).order('id').limit(12).abortSignal(signal);
  if (error) throw error;
  return (data ?? []).map(row => ({
    id: row.id as number,
    name: row.event_name || 'Padel event',
    start: row.start_date as string | null,
    end: row.end_date as string | null,
    location: [row.venue, row.city].filter(Boolean).join(' · '),
    tier: row.sapa_status as string | null,
    image: publicPhoto(row.custom_image_url) || publicPhoto(row.poster_image_url) || publicPhoto(row.image_url),
  }));
}

async function fetchOrganisationAlbums(id: string, signal: AbortSignal) {
  const { data, error } = await supabase.from('albums').select('id,title,cover_image_url,album_date')
    .eq('organisation_id', id).eq('is_active', true).is('parent_album_id', null)
    .order('is_featured', { ascending: false, nullsFirst: false }).order('album_date', { ascending: false, nullsFirst: false })
    .order('id').limit(8).abortSignal(signal);
  if (error) throw error;
  return (data ?? []).map(row => ({ id: String(row.id), title: row.title || 'Album', cover: publicPhoto(row.cover_image_url), date: row.album_date as string | null }));
}

export async function fetchOrganisationProfile(slug: string, signal: AbortSignal) {
  if (typeof slug !== 'string' || !/^[a-z\d][a-z\d_-]{0,199}$/i.test(slug)) return null;
  const { data, error } = await supabase.from('organisations')
    .select('id,name,about,org_type,coverage,logo_url,cover_image_url,verified,sapa_sanctioned,website_url')
    .eq('slug', slug).eq('status', 'approved').abortSignal(signal).maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const related = await Promise.allSettled([
    fetchOrganisationEvents(data.id, signal, false), fetchOrganisationEvents(data.id, signal, true),
    fetchOrganisationClubs(data.id, signal), fetchOrganisationAlbums(data.id, signal),
  ]);
  const [upcoming, recent, clubs, albums] = related;
  return {
    name: data.name as string,
    about: plainText(data.about),
    subtitle: [data.org_type, data.coverage].filter(Boolean).join(' · '),
    logo: publicPhoto(data.logo_url),
    cover: publicPhoto(data.cover_image_url),
    verified: data.verified === true,
    sapaSanctioned: data.sapa_sanctioned === true,
    website: publicUrl(data.website_url),
    upcoming: upcoming.status === 'fulfilled' ? upcoming.value : [],
    recent: recent.status === 'fulfilled' ? recent.value : [],
    clubs: clubs.status === 'fulfilled' ? clubs.value : [],
    albums: albums.status === 'fulfilled' ? albums.value : [],
    incomplete: related.some(result => result.status === 'rejected'),
  };
}

export type OrganisationProfile = NonNullable<Awaited<ReturnType<typeof fetchOrganisationProfile>>>;
