import { joinedOne } from './query-result';
import { supabase } from './supabase';

export const SAPA_NAME = 'South African Padel Association';
// Public enquiry address published by the SAPA chairperson in the 2027 programme announcement.
export const SAPA_PUBLIC_EMAIL = 'info@sapadel.co.za';

export type SapaFederation = {
  id: string;
  name: string;
  logo_url: string | null;
  contact_email: string | null;
  contact_phone: string | null;
};

export type SapaCalendarEvent = {
  id: number;
  slug: string | null;
  event_name: string | null;
  venue: string | null;
  city: string | null;
  start_date: string | null;
  end_date: string | null;
  event_dates: string | null;
  sapa_status: string | null;
  event_status: string | null;
  clubs: unknown;
};

export const sapaSeasonDay = (date: Date) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date);

export async function fetchSapaFederation(): Promise<SapaFederation | null> {
  const { data, error } = await supabase.from('federations')
    .select('id, name, logo_url, contact_email, contact_phone')
    .eq('slug', 'sapa').eq('status', 'published').maybeSingle();
  if (error) throw error;
  return data;
}

export async function fetchSapaCalendar(federationId: string, today: string): Promise<SapaCalendarEvent[]> {
  const rows: SapaCalendarEvent[] = [];
  for (let offset = 0; ; offset += 200) {
    const { data, error } = await supabase.from('calendar')
      .select('id, slug, event_name, venue, city, start_date, end_date, event_dates, sapa_status, event_status, clubs!calendar_club_id_fkey(province)')
      .eq('federation_id', federationId).eq('federation_sanction_status', 'approved')
      .or('is_visible.is.null,is_visible.eq.true')
      .or('sanction_status.eq.approved,sanction_status.is.null')
      .or('is_weekly.is.null,is_weekly.eq.false')
      .or(`start_date.gte.${today},start_date.is.null`)
      .order('start_date', { ascending: true, nullsFirst: false }).order('id')
      .range(offset, offset + 199);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 200) break;
  }
  return rows.filter(event => !/^(cancelled|canceled|completed|finished)$/i.test(event.event_status?.trim() || ''));
}

const tierNames: Record<string, string> = {
  bronze: 'Bronze', silver: 'Silver', gold: 'Gold', 's gold': 'Super Gold', 'super gold': 'Super Gold',
  platinum: 'Platinum', major: 'Major',
};

export function sapaEventTier(event: SapaCalendarEvent) {
  const tier = event.sapa_status?.trim();
  return tier && tier.toLowerCase() !== 'none' ? tierNames[tier.toLowerCase()] || tier : '';
}

const cityProvinces: Record<string, string> = {
  johannesburg: 'Gauteng', sandton: 'Gauteng', pretoria: 'Gauteng', centurion: 'Gauteng',
  midrand: 'Gauteng', benoni: 'Gauteng', 'kempton park': 'Gauteng',
  'cape town': 'Western Cape', stellenbosch: 'Western Cape', paarl: 'Western Cape',
  durban: 'KwaZulu-Natal', ballito: 'KwaZulu-Natal', umhlanga: 'KwaZulu-Natal',
  bloemfontein: 'Free State', gqeberha: 'Eastern Cape', 'port elizabeth': 'Eastern Cape',
};

export function sapaEventRegion(event: SapaCalendarEvent) {
  const city = event.city?.trim() || '';
  return joinedOne<{ province: string | null }>(event.clubs)?.province?.trim() || cityProvinces[city.toLowerCase()] || city;
}

export function sapaCalendarSeasons(events: SapaCalendarEvent[], today: string) {
  const publishedYears = events.map(event => event.start_date?.slice(0, 4) || event.event_dates?.match(/\b20\d{2}\b/)?.[0]);
  const years = [...new Set(publishedYears.filter((year): year is string => !!year))].sort();
  return years.length ? years : [today.slice(0, 4)];
}

export function sapaEventSeason(event: SapaCalendarEvent, defaultSeason: string) {
  return event.start_date?.slice(0, 4) || event.event_dates?.match(/\b20\d{2}\b/)?.[0] || defaultSeason;
}
