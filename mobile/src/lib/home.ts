import type { PlayerRow } from './profile';
import { calendarPublicationFilter, eventPromotionFilter, southAfricanEventDay } from './event-publication';
import {
  publishedSapaMainPosition, rankingRows, recalculatedSapaMainPosition, resolveSapaMainRanking,
  sapaMainCategory, withSapaMainRanking, type SapaPlayer,
} from './sapa-main-ranking';
import { loadProfilePoints } from './website/sapa-event-points';
import { profileRanking } from './profile-points';
import { joinedOne } from './query-result';
import type { PlayerMatch } from '@/lib/matches';
import { supabase } from '@/lib/supabase';
import { siteUrl } from '@/lib/site';
import { fetchEntryBalances } from '@/lib/entry-balances';
import type { EntryBalance } from '@/lib/events';
import { compareEventDates, formatMoney } from '@/lib/event-rules';
import { isRecentlyFinishedSpotlight, spotlightEventPhase } from './home-feed';
import { resultHighlights, resultPortraits, type ResultHighlight } from './home-results';

const CALENDAR_FIELDS =
  'id, event_name, start_date, end_date, start_time, end_time, event_status, city, venue, sapa_status, is_sapa_pro_tour, slug, registered_players, featured_event, is_spotlight, is_manual, is_quick_event, featured_live, live_youtube_url, registration_opens_at, registration_closes_at, rankedin_url, organiser_name, organiser_badge_text, points, entry_fee, category_fees, allow_payments, custom_image_url, poster_image_url, image_url';

const SPOTLIGHT_FIELDS = `${CALENDAR_FIELDS},sapa_rules_status,tournament_tag,tournament_divisions(age_category,is_active)` as const;

export type CalendarEvent = {
  id: number;
  event_name: string | null;
  start_date: string | null;
  end_date: string | null;
  start_time?: string | null;
  end_time?: string | null;
  event_status?: string | null;
  sapa_rules_status?: string | null;
  city: string | null;
  venue: string | null;
  sapa_status: string | null;
  is_sapa_pro_tour?: boolean;
  slug: string | null;
  registered_players: number | null;
  featured_event: boolean | null;
  is_spotlight: boolean | null;
  is_manual: boolean | null;
  is_quick_event?: boolean | null;
  featured_live: boolean | null;
  live_youtube_url: string | null;
  registration_opens_at: string | null;
  registration_closes_at: string | null;
  rankedin_url: string | null;
  organiser_name: string | null;
  organiser_badge_text: string | null;
  tournament_tag?: string | null;
  tournament_divisions?: { age_category: string | null; is_active: boolean | null }[] | null;
  points: number | string | null;
  entry_fee?: number | string | null;
  category_fees?: Record<string, unknown> | null;
  allow_payments?: boolean | null;
  fromSchedule?: boolean;
  isRegistered?: boolean;
  isPaid?: boolean;
  hasOutstandingPayment?: boolean;
  registrationKnown?: boolean;
  hasEntryBalance?: boolean;
  winnerName?: string | null;
  resultHighlight?: ResultHighlight | null;
  resultDivisions?: ResultHighlight[];
  custom_image_url?: string | null;
  poster_image_url?: string | null;
  image_url?: string | null;
};

export type ScheduleEntryCta = {
  label: string;
  action: 'register' | 'pay' | 'manage';
};

export type HomePlayer = {
  id: number;
  name: string | null;
  rank_label: string | null;
  points: number | null;
  sapa_main_label?: string | null;
  region: string | null;
  racket_brand: string | null;
  rankedin_id: string | null;
  category: string | null;
  image_url: string | null;
  license_type: string | null;
  paid_registration: boolean | null;
  winLoss: string | null;
  rankingChange?: number | null;
  contact_number?: string | null; gender?: string | null; nationality?: string | null;
  home_club?: string | null; bio?: string | null; court_side?: string | null; playing_hand?: string | null;
  club_id?: string | number | null;
};

export type ProfilePlayer = HomePlayer & Pick<PlayerRow, 'rankings' | 'match_form' | 'additional_images' | 'player_team' | 'skill_rating'>;

export type PendingKind = 'payment' | 'profile';

export type PendingAction = {
  key: string;
  kind: PendingKind;
  title: string;
  subtitle: string;
  detail: string;
  path: string;
  eventId?: number;
  balanceDue?: number;
};

export type HomeBundle = {
  player: HomePlayer | null;
  happeningNow: CalendarEvent[];
  featured: CalendarEvent[];
  recentResults: CalendarEvent[];
  upcomingSchedule: CalendarEvent[];
  pastSchedule: CalendarEvent[];
  upcomingMatches: PlayerMatch[];
  pastMatches: PlayerMatch[];
  pending: PendingAction[];
};

const EMPTY: HomeBundle = {
  player: null,
  happeningNow: [],
  featured: [],
  recentResults: [],
  upcomingSchedule: [],
  pastSchedule: [],
  upcomingMatches: [],
  pastMatches: [],
  pending: [],
};

const AUTO_RESULT_TIERS = new Set(['gold', 'super gold', 's gold', 'major']);

// My Entries and Help only need the signed-in player's schedule and balances.
export async function fetchAccountSchedule(email: string) {
  const [schedule, payments] = await Promise.all([fetchSchedule(email, true), fetchPendingPayments(email)]);
  const withBalance = withEntryBalances(payments);
  return { upcomingSchedule: schedule.upcoming.map(withBalance), pastSchedule: schedule.past.map(withBalance) };
}

export async function fetchPendingActions(email?: string | null, strict = false): Promise<PendingAction[]> {
  const normalised = email?.trim().toLowerCase() ?? '';
  if (!normalised) return [];
  const [player, payments] = await Promise.all([
    fetchPlayer(normalised, strict),
    fetchPendingPayments(normalised, strict),
  ]);
  return [...payments, ...profileGaps(player)];
}

export async function fetchSearchEvents(strict = false, upcomingOnly = false): Promise<CalendarEvent[]> {
  try {
    const from = new Date();
    from.setDate(from.getDate() - 45);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date());
    let query = supabase
      .from('calendar')
      .select(CALENDAR_FIELDS)
      .or(calendarPublicationFilter)
      .neq('is_visible', false);
    query = upcomingOnly
      ? query.or(`end_date.gte.${today},and(end_date.is.null,start_date.gte.${today})`)
      : query.gte('start_date', isoDate(from));
    const { data, error } = await query.order('start_date', { ascending: true }).limit(120);
    if (error && strict) throw error;
    if (error || !data) return [];
    return await enrichManualCounts(data as CalendarEvent[]);
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

export function filterSearchEvents(events: CalendarEvent[], query: string): CalendarEvent[] {
  const q = query.trim().toLowerCase();
  if (!q) return events.slice(0, 8);
  return events.filter((event) => {
    const hay = [event.event_name, event.city, event.venue, event.sapa_status]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

export function greetingForNow(now = new Date()) {
  const hour = now.getHours();
  if (hour < 12) return 'Good Morning';
  if (hour < 18) return 'Good Afternoon';
  return 'Good Evening';
}

export function firstNameOf(name?: string | null) {
  const part = name?.trim().split(/\s+/)[0];
  return part || null;
}

export function eventPath(event: Pick<CalendarEvent, 'id' | 'slug'>) {
  return `/calendar/${event.slug || event.id}`;
}

export function eventWebUrl(event: Pick<CalendarEvent, 'id' | 'slug'>) {
  return siteUrl(eventPath(event));
}

export function eventLocation(event: Pick<CalendarEvent, 'venue' | 'city'>) {
  return [event.venue, event.city].filter(Boolean).join(', ');
}

/** SAPA tier hero bundled with the app so the featured card never waits on the site. */
export function featuredBackgroundSource(
  event: Pick<CalendarEvent, 'sapa_status' | 'event_name'>
) {
  const status = (event.sapa_status || '').toLowerCase();
  const name = (event.event_name || '').toLowerCase();
  if (status === 'major' || name.includes('major')) {
    return require('@/assets/images/events/major_bg.jpg');
  }
  if (status === 'super gold' || status === 's gold' || name.includes('super gold')) {
    return require('@/assets/images/events/super_gold_bg.jpg');
  }
  if (status === 'gold' || name.includes('gold')) {
    return require('@/assets/images/events/gold_bg.jpg');
  }
  if (status === 'silver' || name.includes('silver')) {
    return require('@/assets/images/events/silver_bg.jpg');
  }
  if (status === 'bronze' || name.includes('bronze')) {
    return require('@/assets/images/events/bronze_bg.jpg');
  }
  if (
    status === 'special event' ||
    status === 'key event' ||
    status === 'fip event' ||
    name.includes('special')
  ) {
    return require('@/assets/images/events/special_event_bg.jpg');
  }
  return require('@/assets/images/events/social_bg.jpg');
}

/** Same rules as website `resolveScheduleEntryCta`. */
export function resolveScheduleEntryCta(event: CalendarEvent): ScheduleEntryCta {
  if (event.hasEntryBalance) return { label: 'Pay balance', action: 'manage' };
  if (event.fromSchedule && !event.isRegistered) return { label: 'Register', action: 'register' };
  const hasFee =
    Number(event.entry_fee) > 0
    || (event.category_fees && Object.keys(event.category_fees).length > 0);
  const needsPay = event.isPaid !== true && Boolean(hasFee) && event.allow_payments === true;
  if (needsPay) return { label: 'Pay Now', action: 'pay' };
  return { label: 'Manage Entry', action: 'manage' };
}

export function featuredCtaLabel(event: Pick<CalendarEvent, 'registration_opens_at' | 'registration_closes_at'>, now = Date.now()) {
  const opens = event.registration_opens_at ? Date.parse(event.registration_opens_at) : NaN;
  const closes = event.registration_closes_at ? Date.parse(event.registration_closes_at) : NaN;
  if (Number.isFinite(opens) && opens > now) return 'View';
  if (Number.isFinite(closes) && closes <= now) return 'View';
  return 'Register';
}

/** Men's Open champions from the RankedIn winners cache, same as the website. */
export function mensOpenWinner(winners: unknown): string | null {
  let list: {
    CategoryName?: string;
    className?: string;
    Winner?: { Name?: string | null } | null;
    winners?: string | null;
  }[] | null = null;

  if (Array.isArray(winners)) {
    list = winners;
  } else if (typeof winners === 'string') {
    try {
      const parsed = JSON.parse(winners) as unknown;
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      return null;
    }
  }
  if (!list) return null;

  const match = list.find((row) => {
    const cat = (row.CategoryName || row.className || '').toLowerCase();
    return cat.includes('men') && !cat.includes('wom') && cat.includes('open');
  });
  const name = match?.Winner?.Name || match?.winners;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}

export function parseDay(iso: string | null | undefined) {
  if (!iso) return null;
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

export function startOfToday() {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return now;
}

export function isoDate(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function eventDayParts(iso: string | null) {
  const date = parseDay(iso);
  if (!date) return { day: '–', month: '', weekday: '' };
  return {
    day: String(date.getDate()),
    month: new Intl.DateTimeFormat('en-GB', { month: 'short' }).format(date).toUpperCase(),
    weekday: new Intl.DateTimeFormat('en-GB', { weekday: 'short' }).format(date).toUpperCase(),
  };
}

export function formatEventRange(startIso: string | null, endIso: string | null) {
  const start = parseDay(startIso);
  if (!start) return '';
  const end = parseDay(endIso);
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric' });
  const month = new Intl.DateTimeFormat('en-GB', { month: 'short' });
  if (!end || startIso === endIso) {
    return `${day.format(start)} ${month.format(start)}`.toUpperCase();
  }
  if (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()) {
    return `${day.format(start)}–${day.format(end)} ${month.format(start)}`.toUpperCase();
  }
  return `${day.format(start)} ${month.format(start)} – ${day.format(end)} ${month.format(end)}`.toUpperCase();
}

export function isEventFinished(event: Pick<CalendarEvent, 'start_date' | 'end_date'>, now = new Date()) {
  const end = parseDay(event.end_date || event.start_date);
  if (!end) return false;
  end.setHours(23, 59, 59, 999);
  return end < now;
}

export function isEventLive(event: Pick<CalendarEvent, 'start_date' | 'end_date'>, now = startOfToday()) {
  const start = parseDay(event.start_date);
  if (!start) return false;
  start.setHours(0, 0, 0, 0);
  const end = parseDay(event.end_date || event.start_date) ?? start;
  end.setHours(23, 59, 59, 999);
  return now.getTime() >= start.getTime() && now.getTime() <= end.getTime();
}

async function fetchSapaMainPosition(player: SapaPlayer & { id: number | string }) {
  const category = sapaMainCategory(player);
  const playerId = String(player.id);
  if (!category || !/^[1-9]\d{0,18}$/.test(playerId) || (typeof player.id === 'number' && !Number.isSafeInteger(player.id))) return undefined;
  const read = async (name: string, params: Record<string, string>) => {
    try {
      const response = await supabase.rpc(name, params);
      return response.error ? null : response.data;
    } catch {
      return null;
    }
  };
  const reviewed = await read('get_public_native_sapa_main_ranking_player', { p_player_id: playerId });
  const published = publishedSapaMainPosition(playerId, category, reviewed);
  if (published !== undefined) return published;
  const recalculated = await read('get_public_sapa_profile_position', { p_player_id: playerId, p_category: category });
  return recalculatedSapaMainPosition(playerId, category, recalculated);
}

export async function fetchPlayer(email: string, strict = false): Promise<Omit<ProfilePlayer, 'winLoss'> | null> {
  try {
    const { data, error } = await supabase
      .from('players')
      .select(
        'id, name, rank_label, points, region, racket_brand, rankedin_id, category, gender, rankings, image_url, license_type, paid_registration, contact_number, nationality, home_club, club_id, bio, court_side, playing_hand, match_form, additional_images, player_team, skill_rating'
      )
      .ilike('email', email.trim().replace(/[\\%_]/g, '\\$&'))
      .maybeSingle();
    if (error && strict) throw error;
    if (error || !data) return null;
    const profile = withSapaMainRanking(data) as Omit<ProfilePlayer, 'winLoss'>;
    if (!data.id) return profile;
    const [awards, position] = await Promise.all([
      loadProfilePoints(supabase, String(data.id)).catch(() => []),
      fetchSapaMainPosition(data),
    ]);
    // players.points already includes confirmed awards. Rebuild the breakdown
    // from the independent provider row so an award is never counted twice.
    const rows = rankingRows(data.rankings);
    const base = resolveSapaMainRanking({ ...data, rankings: rows })?.row ?? null;
    const awarded = profileRanking(base, awards, Date.now());
    let displayed = awarded;
    if (awarded && awarded !== base) profile.points = Number(awarded.points);
    if (position) {
      const division = position.category === 'men' ? 'Men-Main' : 'Women-Main';
      profile.rank_label = String(position.rank);
      profile.points = position.points;
      profile.sapa_main_label = `SAPA ${division}`;
      displayed = { age_group: division, ...awarded, rank: position.rank, points: position.points };
    } else if (position === null) {
      profile.rank_label = null;
      if (awarded) displayed = { ...awarded, rank: undefined };
    }
    if (!displayed || displayed === base) return profile;
    const rankings = base ? rows.map(row => row === base ? displayed : row)
      : [{ org: 'SAPA ranking', ...displayed }, ...rows];
    return { ...profile, rankings } as Omit<ProfilePlayer, 'winLoss'>;
  } catch (error) {
    if (strict) throw error;
    return null;
  }
}

export async function fetchHappeningNow(strict = false): Promise<CalendarEvent[]> {
  try {
    const today = startOfToday();
    const date = isoDate(today);

    const { data, error } = await supabase
      .from('calendar')
      .select(CALENDAR_FIELDS)
      .neq('is_visible', false)
      .or('sanction_status.eq.approved,sanction_status.is.null')
      .or('event_status.is.null,event_status.not.in.(cancelled,canceled)')
      .or('sapa_status.is.null,sapa_status.not.ilike.bronze')
      .lte('start_date', date)
      .or(`end_date.gte.${date},and(end_date.is.null,start_date.gte.${date})`)
      .order('start_date', { ascending: false })
      .limit(20);

    if (error && strict) throw error;
    if (error || !data) return [];
    const live = (data as CalendarEvent[]).filter(event =>
      event.sapa_status?.trim().toLowerCase() !== 'bronze' && isEventLive(event, today));
    return (await enrichManualCounts(live)).sort(byFeaturedThenDate);
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

export function selectSpotlightEvents(events: CalendarEvent[], now = Date.now()): CalendarEvent[] {
  const unique = [...new Map(events.map(event => [event.id, event])).values()];
  const ordered = unique.filter(event => !/^(cancelled|canceled)$/i.test(event.event_status?.trim() || ''))
    .sort((a, b) => a.start_date === b.start_date
      ? (a.start_time || '').localeCompare(b.start_time || '') || a.id - b.id : compareEventDates(a, b));
  const active = ordered.filter(event => event.start_date && spotlightEventPhase(event, now) !== 'finished');
  const pinned = active.filter(event => event.is_spotlight);
  const next = active.filter(event => event.is_sapa_pro_tour && spotlightEventPhase(event, now) === 'upcoming').slice(0, 3);
  const featured = active.filter(event => event.featured_event);
  const finished = ordered.filter(event => event.sapa_rules_status !== 'pending' && isRecentlyFinishedSpotlight(event, now)).reverse();
  return [...new Map([...pinned, ...next, ...featured, ...finished].map(event => [event.id, event])).values()];
}

export function eventCardTags(event: Pick<CalendarEvent, 'tournament_tag' | 'tournament_divisions' | 'sapa_status'>) {
  // Open or unspecified divisions mean the age restriction isn't event-wide.
  const ages = event.tournament_divisions?.filter(division => division.is_active !== false)
    .map(division => division.age_category?.trim()) ?? [];
  const age = ages[0];
  const tags: string[] = [];
  if (age && !/^(none|open)$/i.test(age) && ages.every(value => value?.toLowerCase() === age.toLowerCase())) {
    tags.push(age);
  }
  const series = event.tournament_tag?.trim();
  if (series && !/^(none|internal)$/i.test(series) && !(series.toLowerCase() === 'sapa' && event.sapa_status)) {
    tags.push(series);
  }
  return [...new Map(tags.map(tag => [tag.toLowerCase(), tag])).values()];
}

export async function fetchFeatured(strict = false): Promise<CalendarEvent[]> {
  try {
    const now = Date.now();
    const today = southAfricanEventDay(now), yesterday = southAfricanEventDay(now - 86400000);
    const time = new Date(now + 7200000).toISOString().slice(11, 19);
    const visible = () => supabase.from('calendar').select(SPOTLIGHT_FIELDS)
      .or('registration_access.neq.private,registration_access.is.null')
      .or('event_status.is.null,event_status.not.in.(cancelled,canceled)')
      .eq('is_visible', true);
    const [tour, featured, finished] = await Promise.all([
      visible().or(calendarPublicationFilter).eq('is_sapa_pro_tour', true)
        .or(`start_date.gt.${today},and(start_date.eq.${today},start_time.gt.${time})`)
        .order('start_date').order('start_time', { nullsFirst: true }).order('id').limit(3),
      visible().or(calendarPublicationFilter).or('featured_event.eq.true,is_spotlight.eq.true').or(eventPromotionFilter(yesterday))
        .order('start_date').order('id'),
      visible().or('sanction_status.eq.approved,sanction_status.is.null').or(eventPromotionFilter(yesterday)).lte('start_date', today)
        .or(`end_date.lte.${today},end_date.is.null`)
        .order('end_date', { ascending: false, nullsFirst: false }).order('start_date', { ascending: false }).limit(30),
    ]);
    if (strict && (tour.error || featured.error || finished.error)) throw tour.error || featured.error || finished.error;
    return await enrichManualCounts(selectSpotlightEvents([
      ...(tour.data || []), ...(featured.data || []), ...(finished.data || []),
    ] as CalendarEvent[], now));
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

export async function fetchRecentResults(strict = false): Promise<CalendarEvent[]> {
  try {
    const responses = await Promise.all([
      supabase
        .from('calendar')
        .select(CALENDAR_FIELDS)
        .or('featured_result.eq.true,show_in_recent_results.eq.true')
        .or('sanction_status.eq.approved,sanction_status.is.null')
        .neq('is_visible', false)
        .order('start_date', { ascending: false })
        .limit(10),
      supabase
        .from('calendar')
        .select(CALENDAR_FIELDS)
        .in('sapa_status', ['Gold', 'Super Gold', 'S Gold', 'Major'])
        .or('sanction_status.eq.approved,sanction_status.is.null')
        .neq('is_visible', false)
        .order('start_date', { ascending: false })
        .limit(30),
    ]);

    if (strict) {
      const failed = responses.find(response => response.error);
      if (failed?.error) throw failed.error;
    }
    const [{ data: flagged }, { data: autoTiers }] = responses;
    const byId = new Map<number, CalendarEvent>();
    (flagged as CalendarEvent[] | null)?.forEach((event) => byId.set(event.id, event));
    (autoTiers as CalendarEvent[] | null)
      ?.filter(
        (event) =>
          AUTO_RESULT_TIERS.has((event.sapa_status || '').toLowerCase()) && isEventFinished(event)
      )
      .forEach((event) => {
        if (!byId.has(event.id)) byId.set(event.id, event);
      });

    const merged = [...byId.values()]
      .sort((a, b) => (b.start_date || '').localeCompare(a.start_date || ''))
      .slice(0, 10);

    if (!merged.length) return [];

    return await withPublishedResults(merged);
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

/** One read path for Home previews and the native all-winners sheet. */
async function withPublishedResults(events: CalendarEvent[], strict = false): Promise<CalendarEvent[]> {
  let winnersByEvent = new Map<number, unknown>();
  try {
    const { data: cache, error } = await supabase
      .from('rankedin_results_cache')
      .select('event_id, winners')
      .eq('has_results', true)
      .in(
        'event_id',
        events.map((event) => event.id)
      );
    if (error && strict) throw error;
    for (const row of cache ?? []) {
      const id = (row as { event_id?: number }).event_id;
      if (typeof id === 'number') {
        winnersByEvent.set(id, (row as { winners?: unknown }).winners);
      }
    }
  } catch (error) {
    if (strict) throw error;
    winnersByEvent = new Map();
  }

  const highlights = new Map(events.map(event => [event.id, resultHighlights(winnersByEvent.get(event.id))]));
  const names = [...new Set([...highlights.values()].flatMap(results => results.flatMap(result => result.winners.map(player => player.name))))];
  let portraits: { id: number; name: string | null; image_url: string | null }[] = [];
  if (names.length) {
    // Batch only the public portraits needed by these published results.
    for (let offset = 0; offset < names.length; offset += 60) {
      try {
        const { data, error } = await supabase.from('players_public').select('id, name, image_url').in('name', names.slice(offset, offset + 60));
        if (!error) portraits.push(...(data ?? []));
      } catch { /* Published winner names remain usable when portraits are offline. */ }
    }
  }
  return events.map((event) => {
    const divisions = (highlights.get(event.id) ?? []).map(result => resultPortraits(result, portraits));
    return { ...event, winnerName: divisions[0]?.winners.map(player => player.name).join(' & ') ?? null,
      resultHighlight: divisions[0] ?? null, resultDivisions: divisions };
  });
}

/** Fallback for a reopened sheet; ordinary Home taps reuse its account-scoped cache. */
export async function fetchEventWinners(eventId: number): Promise<CalendarEvent | null> {
  if (!Number.isSafeInteger(eventId) || eventId <= 0) return null;
  const { data, error } = await supabase.from('calendar').select(CALENDAR_FIELDS)
    .eq('id', eventId).or('sanction_status.eq.approved,sanction_status.is.null')
    .neq('is_visible', false).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return (await withPublishedResults([data as CalendarEvent], true))[0] ?? null;
}

export type RegistrationState = { isRegistered: boolean; isPaid: boolean; hasOutstandingPayment: boolean };

/** Aggregate all divisions; an outstanding entry takes precedence over a paid one. */
export function registrationStates(rows: Array<{ event_id: number; email?: string | null; payment_status?: string | null; partner_payment_status?: string | null }>, paidParticipants: Array<{ event_id: number | null }>, email: string) {
  const states = new Map<number, RegistrationState>();
  for (const row of rows) {
    const state = states.get(row.event_id) ?? { isRegistered: true, isPaid: false, hasOutstandingPayment: false };
    const status = String(row.email?.trim().toLowerCase() === email.trim().toLowerCase() ? row.payment_status ?? '' : row.partner_payment_status ?? '').toLowerCase();
    state.isPaid ||= status === 'paid';
    state.hasOutstandingPayment ||= ['pending', 'failed', 'unpaid'].includes(status);
    states.set(row.event_id, state);
  }
  for (const row of paidParticipants) {
    if (!row.event_id) continue;
    const state = states.get(row.event_id) ?? { isRegistered: true, isPaid: false, hasOutstandingPayment: false };
    state.isPaid = true;
    states.set(row.event_id, state);
  }
  return states;
}

export function resolveFeaturedCta(event: CalendarEvent, now = Date.now()): { label: string; action: 'register' | 'pay' | 'manage' | 'view' | 'matches' | 'results' } {
  if (event.sapa_rules_status === 'pending') return { label: 'View event', action: 'view' };
  const phase = spotlightEventPhase(event, now);
  if (phase === 'finished') return { label: 'View results', action: 'results' };
  if (phase === 'live') return { label: 'View matches', action: 'matches' };
  if (event.hasEntryBalance) return { label: 'Pay balance', action: 'manage' };
  if (event.registrationKnown !== true) return { label: 'View event', action: 'view' };
  if (event.isRegistered) {
    if (event.hasOutstandingPayment && event.allow_payments === true) return { label: 'Complete payment', action: 'pay' };
    return { label: 'View my entry', action: 'manage' };
  }
  if (featuredCtaLabel(event, now) === 'View') return { label: 'View event', action: 'view' };
  return { label: 'Register', action: 'register' };
}

export async function fetchSchedule(email: string, strict = false) {
  try {
    const responses = await Promise.all([
      supabase
        .from('player_schedule_events')
        .select(`event_id, calendar(${CALENDAR_FIELDS})`)
        .ilike('user_email', email),
      supabase
        .from('event_registrations')
        .select(
          `event_id, email, partner_email, payment_status, partner_payment_status, status, calendar(${CALENDAR_FIELDS})`
        )
        .or(`email.ilike.${email},partner_email.ilike.${email}`),
      supabase
        .from('tournament_participants')
        .select('event_id')
        .ilike('email', email)
        .eq('is_paid', true),
    ]);

    if (strict) {
      const failed = responses.find(response => response.error);
      if (failed?.error) throw failed.error;
    }
    const [{ data: scheduled }, { data: entries }, { data: participants }] = responses;
    const regs = (entries ?? []).filter(row => !/^(withdrawn|cancelled|canceled)$/i.test(row.status?.trim() ?? ''));
    // An old paid participant record must not restore a withdrawn entry.
    const inactive = new Set((entries ?? []).map(row => row.event_id));
    for (const row of regs) inactive.delete(row.event_id);
    const paidParts = (participants ?? []).filter(row => row.event_id && !inactive.has(row.event_id));
    const registrationByEvent = responses.some(response => response.error)
      ? null
      : registrationStates(regs, paidParts, email);
    const byId = new Map<number, CalendarEvent>();
    const scheduledIds = new Set<number>();
    const registeredIds = new Set<number>();
    const paidIds = new Set<number>();

    for (const row of scheduled ?? []) {
      const cal = joinedOne<CalendarEvent>(row.calendar);
      if (!cal?.id) continue;
      scheduledIds.add(cal.id);
      byId.set(cal.id, cal);
    }

    for (const row of regs) {
      const cal = joinedOne<CalendarEvent>(row.calendar);
      if (!cal?.id) continue;
      registeredIds.add(cal.id);
      const isRegistrant = row.email?.trim().toLowerCase() === email.trim().toLowerCase();
      const status = isRegistrant ? row.payment_status : row.partner_payment_status;
      if (String(status || '').toLowerCase() === 'paid') paidIds.add(cal.id);
      byId.set(cal.id, cal);
    }

    for (const row of paidParts) {
      if (row.event_id) paidIds.add(row.event_id);
    }

    // Some paid players have only a participant record, without a bookmark
    // or a registration row that embeds the event.
    const missing = [...paidIds].filter(id => !byId.has(id));
    for (let offset = 0; offset < missing.length; offset += 100) {
      const result = await supabase.from('calendar').select(CALENDAR_FIELDS)
        .in('id', missing.slice(offset, offset + 100)).neq('is_visible', false)
        .or('sanction_status.eq.approved,sanction_status.is.null');
      if (result.error && strict) throw result.error;
      for (const event of result.data ?? []) byId.set(event.id, event as CalendarEvent);
    }

    const upcoming: CalendarEvent[] = [];
    const past: CalendarEvent[] = [];
    for (const event of byId.values()) {
      const tagged: CalendarEvent = {
        ...event,
        fromSchedule: scheduledIds.has(event.id),
        isRegistered: registeredIds.has(event.id) || paidIds.has(event.id),
        isPaid: paidIds.has(event.id),
      };
      if (isEventFinished(tagged)) past.push(tagged);
      else upcoming.push(tagged);
    }
    upcoming.sort((a, b) => (a.start_date || '').localeCompare(b.start_date || ''));
    past.sort((a, b) => (b.start_date || '').localeCompare(a.start_date || ''));
    return { upcoming, past, registrationByEvent };
  } catch (error) {
    if (strict) throw error;
    return { upcoming: [] as CalendarEvent[], past: [] as CalendarEvent[], registrationByEvent: null };
  }
}

function filled(value?: string | null) {
  return Boolean(value?.trim());
}

export function profileGaps(player: Omit<HomePlayer, 'winLoss'> | null): PendingAction[] {
  if (!player) return [];
  const actions: PendingAction[] = [];
  if (!filled(player.region)) {
    actions.push({
      key: 'profile_region',
      kind: 'profile',
      title: 'Region missing',
      subtitle: 'Select your home region.',
      detail: 'Complete your profile',
      path: '/edit-profile',
    });
  }
  if (!filled(player.racket_brand)) {
    actions.push({
      key: 'profile_racket',
      kind: 'profile',
      title: 'Racket brand missing',
      subtitle: 'Select your racket brand.',
      detail: 'Complete your profile',
      path: '/edit-profile',
    });
  }
  return actions;
}

export function withEntryBalances(payments: PendingAction[]) {
  const balanceEvents = new Set(payments.filter(p => p.balanceDue && p.balanceDue > 0).map(p => p.eventId));
  return (event: CalendarEvent): CalendarEvent => balanceEvents.has(event.id)
    ? { ...event, isPaid: false, hasOutstandingPayment: true, hasEntryBalance: true } : event;
}

export async function fetchPendingPayments(email: string, strict = false): Promise<PendingAction[]> {
  try {
    const address = email.trim().toLowerCase();
    if (!address) return [];
    const literalEmail = address.replace(/[\\%_]/g, '\\$&');
    const { data, error } = await supabase
      .from('event_registrations')
      .select(
        `id, event_id, email, partner_email, payment_status, partner_payment_status, division, division_id, calendar(id, event_name, slug, start_date)`
      )
      .or(`email.ilike.${literalEmail},partner_email.ilike.${literalEmail}`)
      .neq('status', 'withdrawn');

    if (error && strict) throw error;
    if (error || !data) return [];

    // Doubles entries have reciprocal records. The user's primary entry is
    // authoritative; a partner's cached status must not add a second reminder.
    const normalise = (value: string | null | undefined) => value?.trim().toLowerCase() ?? '';
    const ownRows = data.filter(row => normalise(row.email) === address);
    const registrations = data.filter(row => {
      if (normalise(row.email) === address) return true;
      if (normalise(row.partner_email) !== address) return false;
      return !ownRows.some(own => {
        if (String(own.event_id) !== String(row.event_id)) return false;
        if (own.division_id && row.division_id) return own.division_id === row.division_id;
        return !!normalise(row.division) && normalise(own.division) === normalise(row.division);
      });
    });

    const balances = new Map<string, EntryBalance>();
    const failedEvents = new Set<number>();
    const eventIds = [...new Set(registrations.filter(row => normalise(row.email) === address && row.payment_status === 'paid').map(row => Number(row.event_id)))];
    // One authenticated summary per event, bounded to avoid a request burst.
    for (let offset = 0; offset < eventIds.length; offset += 3) {
      await Promise.all(eventIds.slice(offset, offset + 3).map(async id => {
        try { for (const balance of await fetchEntryBalances(id)) balances.set(String(balance.registrationId), balance); }
        catch { failedEvents.add(id); }
      }));
    }
    const today = startOfToday();
    const actions: PendingAction[] = [];

    for (const row of registrations) {
      const cal = joinedOne<Pick<CalendarEvent, 'id' | 'event_name' | 'slug' | 'start_date'>>(row.calendar);
      const start = parseDay(cal?.start_date);
      const isRegistrant = normalise(row.email) === address;
      const status = isRegistrant ? row.payment_status : row.partner_payment_status;
      const balance = isRegistrant && status === 'paid' ? balances.get(String(row.id)) : undefined;
      if (balance?.known && balance.due != null && balance.due > 0) {
        actions.push({ key: `balance_${row.id}`, kind: 'payment', title: 'Pay outstanding balance',
          subtitle: cal?.event_name || 'Tournament',
          detail: `${row.division ? `${row.division} · ` : ''}${formatMoney(balance.paid || 0)} paid · ${formatMoney(balance.due)} outstanding`,
          eventId: Number(row.event_id), balanceDue: balance.due,
          path: `/events/pay-balance?registrationId=${encodeURIComponent(row.id)}` });
        continue;
      }
      if (isRegistrant && status === 'paid' && failedEvents.has(Number(row.event_id))) {
        actions.push({ key: `balance_check_${row.id}`, kind: 'payment', title: 'Check entry balance', subtitle: cal?.event_name || 'Tournament',
          detail: 'Balance could not be verified. Tap to retry.', eventId: Number(row.event_id),
          path: `/events/pay-balance?registrationId=${encodeURIComponent(row.id)}` });
        continue;
      }
      if (start && start < today) continue;
      if (!['pending', 'failed', 'unpaid'].includes(String(status || '').toLowerCase())) continue;

      actions.push({
        key: `pay_${row.id}`,
        eventId: Number(row.event_id),
        kind: 'payment',
        title: 'Complete payment',
        subtitle: cal?.event_name || 'Tournament',
        detail: [row.division, 'Payment outstanding'].filter(Boolean).join(' · '),
        path: `/events/register?id=${row.event_id}&mode=pay`,
      });
    }

    return actions;
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

async function enrichManualCounts(events: CalendarEvent[]): Promise<CalendarEvent[]> {
  const manualIds = events.filter((event) => event.is_manual).map((event) => event.id);
  if (!manualIds.length) return events;

  const { data: regs } = await supabase
    .from('event_registrations_public')
    .select('event_id, full_name, partner_name')
    .in('event_id', manualIds);

  if (!regs) return events;

  const counts: Record<number, Set<string>> = {};
  for (const reg of regs as Array<{
    event_id: number;
    full_name: string | null;
    partner_name: string | null;
  }>) {
    if (!counts[reg.event_id]) counts[reg.event_id] = new Set();
    if (reg.full_name) counts[reg.event_id].add(reg.full_name.toLowerCase());
    if (reg.partner_name) counts[reg.event_id].add(reg.partner_name.toLowerCase());
  }

  return events.map((event) =>
    event.is_manual
      ? { ...event, registered_players: counts[event.id]?.size ?? 0 }
      : event
  );
}

function byFeaturedThenDate(a: CalendarEvent, b: CalendarEvent) {
  if (a.featured_event && !b.featured_event) return -1;
  if (!a.featured_event && b.featured_event) return 1;
  return (a.start_date || '').localeCompare(b.start_date || '');
}

export { EMPTY as EMPTY_HOME };
