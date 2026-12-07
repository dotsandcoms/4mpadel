import { calendarParticipationId, clubCalendarCtaLabel, clubCalendarStatusLabel, readMyCalendarParticipation,
  type CalendarParticipation } from './calendar-participation';
import { withSapaMainRanking } from './sapa-main-ranking';
import { fetchHomeRankingChange, fetchNativeSapaPlayerStanding } from '@/lib/rankings';
import { joinedOne } from './query-result';
import { fetchPlayerMatches, type PlayerMatch } from '@/lib/matches';
import { supabase } from '@/lib/supabase';
import { siteUrl } from '@/lib/site';
import { fetchEntryBalances } from '@/lib/entry-balances';
import { canPayReviewedDivisionBalance } from './entry-balance-contract';
import type { EntryBalance } from '@/lib/events';
import { formatMoney } from '@/lib/event-rules';
import { resultHighlights, resultPortraits, type ResultHighlight } from './home-results';
import { readPublishedEventWinnerEvidence } from './published-event-winners';
import { rankedinEventId, type EventDrawSource } from './event-draws';

const CALENDAR_FIELDS =
  'id, event_name, start_date, end_date, city, venue, sapa_status, slug, registered_players, featured_event, is_spotlight, is_manual, featured_live, live_youtube_url, registration_opens_at, registration_closes_at, registration_access, rankedin_id, rankedin_url, organiser_name, organiser_badge_text, points, entry_fee, category_fees, allow_payments, custom_image_url, poster_image_url, image_url';
const RESULT_CALENDAR_FIELDS = `${CALENDAR_FIELDS}, event_status, is_league, is_visible, sanction_status`;

const RANKEDIN_PROFILE =
  'https://api.rankedin.com/v1/player/playerprofileinfoasync';

export type CalendarEvent = {
  id: number;
  event_name: string | null;
  start_date: string | null;
  end_date: string | null;
  city: string | null;
  venue: string | null;
  sapa_status: string | null;
  slug: string | null;
  registered_players: number | null;
  featured_event: boolean | null;
  is_spotlight: boolean | null;
  is_manual: boolean | null;
  featured_live: boolean | null;
  live_youtube_url: string | null;
  registration_opens_at: string | null;
  registration_closes_at: string | null;
  registration_access?: string | null;
  rankedin_id?: string | null;
  rankedin_url: string | null;
  organiser_name: string | null;
  organiser_badge_text: string | null;
  points: number | string | null;
  entry_fee?: number | string | null;
  category_fees?: Record<string, unknown> | null;
  allow_payments?: boolean | null;
  fromSchedule?: boolean;
  participation?: CalendarParticipation;
  participationOnly?: boolean;
  is_league?: boolean | null;
  is_visible?: boolean | null;
  sanction_status?: string | null;
  event_status?: string | null;
  isRegistered?: boolean;
  isPaid?: boolean;
  hasOutstandingPayment?: boolean;
  registrationKnown?: boolean;
  hasEntryBalance?: boolean;
  hasEntryBalanceReview?: boolean;
  winnerName?: string | null;
  resultHighlight?: ResultHighlight | null;
  resultDivisions?: ResultHighlight[];
  resultSource?: EventDrawSource;
  custom_image_url?: string | null;
  poster_image_url?: string | null;
  image_url?: string | null;
};

export type ScheduleEntryCta = {
  label: string;
  action: 'register' | 'pay' | 'manage' | 'view';
};

export type HomePlayer = {
  id: number;
  player_id_text?: string;
  name: string | null;
  rank_label: string | null;
  points: number | null;
  sapa_main_label?: string | null;
  rankings?: unknown;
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
  needsBalanceReview?: boolean;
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

type HomeBundleOptions = {
  strictSchedule?: boolean;
  deferPlayerExtras?: boolean;
  includeWinLoss?: boolean;
  onPlayer?: (player: HomePlayer | null) => void;
};

export async function fetchHomeBundle(email?: string | null, options?: HomeBundleOptions): Promise<HomeBundle> {
  const normalised = email?.trim().toLowerCase() ?? '';

  const [player, happeningNow, featured, recentResults, schedule, payments] =
    await Promise.all([
      normalised ? fetchPlayer(normalised).then(value => {
        options?.onPlayer?.(value ? { ...value, winLoss: null } : null);
        return value;
      }) : Promise.resolve(null),
      fetchHappeningNow(),
      fetchFeatured(),
      fetchRecentResults(),
      normalised ? fetchSchedule(normalised, options?.strictSchedule) : Promise.resolve({ upcoming: [], past: [], registrationByEvent: new Map<number, RegistrationState>() }),
      normalised ? fetchPendingPayments(normalised) : Promise.resolve([] as PendingAction[]),
    ]);

  const pending = [...payments, ...profileGaps(player)];
  const balanceEvents = new Set(payments.filter(p => p.balanceDue && p.balanceDue > 0).map(p => p.eventId));
  const reviewEvents = new Set(payments.filter(p => p.needsBalanceReview).map(p => p.eventId));
  const withBalance = (event: CalendarEvent): CalendarEvent => {
    if (balanceEvents.has(event.id)) return { ...event, isPaid: false, hasOutstandingPayment: true, hasEntryBalance: true };
    if (reviewEvents.has(event.id)) return { ...event, isPaid: false, hasOutstandingPayment: true, hasEntryBalanceReview: true };
    return event;
  };

  let winLoss: string | null = null;
  let currentPlayer = player;
  let upcomingMatches: PlayerMatch[] = [];
  let pastMatches: PlayerMatch[] = [];
  if (player && !options?.deferPlayerExtras) {
    const extras = await fetchHomePlayerExtras({ ...player, winLoss: null }, options?.includeWinLoss !== false);
    winLoss = extras.winLoss;
    currentPlayer = { ...player, ...extras.ranking };
    upcomingMatches = extras.upcomingMatches;
    pastMatches = extras.pastMatches;
  }

  return {
    player: currentPlayer ? { ...currentPlayer, winLoss } : null,
    happeningNow,
    featured: featured.map(event => withBalance({
      ...event,
      ...(schedule.registrationByEvent?.get(event.id) ?? { isRegistered: false, isPaid: false, hasOutstandingPayment: false }),
      registrationKnown: schedule.registrationByEvent !== null,
    })),
    recentResults,
    upcomingSchedule: schedule.upcoming.map(withBalance),
    pastSchedule: schedule.past.map(withBalance),
    upcomingMatches,
    pastMatches,
    pending,
  };
}

async function fetchHomePlayerRanking(player: HomePlayer) {
  try {
    const native = await fetchNativeSapaPlayerStanding({ ...player, id: player.player_id_text ?? player.id });
    if (native) return {
      rank_label: native.row ? String(native.row.rank) : null,
      points: native.row?.points ?? null,
      rankingChange: native.row?.change ?? null,
    };
    return {
      rank_label: player.rank_label, points: player.points,
      rankingChange: player.rankedin_id ? await fetchHomeRankingChange(player) : null,
    };
  } catch {
    return { rank_label: null, points: null, rankingChange: null };
  }
}

export async function fetchHomePlayerExtras(player: HomePlayer, includeWinLoss = true) {
  const [winLoss, matches, ranking] = await Promise.all([
    includeWinLoss && player.rankedin_id ? fetchWinLoss(player.rankedin_id) : Promise.resolve(null),
    fetchPlayerMatches(player.rankedin_id, { localPlayerId: player.player_id_text ?? player.id }).catch(() => ({ upcoming: [], past: [] })),
    fetchHomePlayerRanking(player),
  ]);
  return {
    winLoss,
    ranking,
    upcomingMatches: matches.upcoming,
    pastMatches: matches.past,
  };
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
    const visibility = 'or(sanction_status.eq.approved,sanction_status.is.null)';
    let query = supabase
      .from('calendar')
      .select(CALENDAR_FIELDS)
      .or(upcomingOnly ? `and(${visibility},or(end_date.gte.${today},and(end_date.is.null,start_date.gte.${today})))` : 'sanction_status.eq.approved,sanction_status.is.null')
      .neq('is_visible', false);
    if (!upcomingOnly) query = query.gte('start_date', isoDate(from));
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

export function isMyCalendarEntry(event: CalendarEvent) {
  return event.isRegistered === true || event.participation?.status === 'pending';
}

export function calendarParticipationParams(event: CalendarEvent) {
  const entry = event.participation;
  if (!entry || entry.eventId !== calendarParticipationId(event.id)) return null;
  if (entry.clubStatus) {
    if (event.hasEntryBalance || event.hasOutstandingPayment) return { id: entry.eventId };
    return entry.clubStatus === 'rostered'
      ? { id: entry.eventId, tab: 'Draws' }
      : { id: entry.eventId, signup: '1' };
  }
  return { id: entry.eventId, ...(entry.kind === 'league' && entry.status === 'pending' && { signup: '1' }) };
}

export function calendarParticipationLabel(event: CalendarEvent) {
  const entry = event.participation;
  if (!entry) return null;
  if (entry.clubStatus) return [clubCalendarStatusLabel(entry.clubStatus), entry.teamName].filter(Boolean).join(' · ');
  if (entry.status === 'pending') return entry.teamName ? `Team request pending · ${entry.teamName}` : 'Team request pending';
  if (entry.kind === 'league') return entry.teamName ? `Team confirmed · ${entry.teamName}` : 'Team confirmed';
  return event.participationOnly ? event.isPaid ? 'Entry paid' : 'Entry confirmed' : null;
}

/** Same rules as website `resolveScheduleEntryCta`. */
export function resolveScheduleEntryCta(event: CalendarEvent): ScheduleEntryCta {
  if (event.hasEntryBalance) return { label: 'Pay balance', action: 'manage' };
  if (event.hasEntryBalanceReview) return { label: 'Check entry balance', action: 'manage' };
  if (event.participation?.clubStatus && !event.hasOutstandingPayment) {
    return { label: clubCalendarCtaLabel(event.participation.clubStatus), action: 'view' };
  }
  if (event.participationOnly) return { label: event.participation?.status === 'pending' ? 'View team request' : 'View event', action: 'view' };
  if (event.fromSchedule && !event.isRegistered) return { label: 'Register', action: 'register' };
  const hasFee =
    Number(event.entry_fee) > 0
    || (event.category_fees && Object.keys(event.category_fees).length > 0);
  const needsPay = event.isPaid !== true && Boolean(hasFee) && event.allow_payments === true;
  if (needsPay) return { label: 'Pay Now', action: 'pay' };
  return { label: 'Manage Entry', action: 'manage' };
}

export function featuredCtaLabel(event: Pick<CalendarEvent, 'registration_opens_at' | 'registration_closes_at'>) {
  const now = Date.now();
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

export async function fetchPlayer(email: string, strict = false): Promise<Omit<HomePlayer, 'winLoss'> | null> {
  try {
    const { data, error } = await supabase
      .from('players')
      .select(
        'id, player_id_text:id::text, name, rank_label, points, region, racket_brand, rankedin_id, category, gender, rankings, image_url, license_type, paid_registration, contact_number, nationality, home_club, club_id, bio, court_side, playing_hand'
      )
      .ilike('email', email.trim().replace(/[\\%_]/g, '\\$&'))
      .maybeSingle();
    if (error && strict) throw error;
    if (error || !data) return null;
    return withSapaMainRanking(data) as Omit<HomePlayer, 'winLoss'>;
  } catch (error) {
    if (strict) throw error;
    return null;
  }
}

async function fetchWinLoss(rankedinId: string): Promise<string | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(
      `${RANKEDIN_PROFILE}?rankedinId=${encodeURIComponent(rankedinId)}&language=en`,
      { signal: ctrl.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      Statistics?: { WinLossDoublesCurrentYear?: string };
    };
    return json?.Statistics?.WinLossDoublesCurrentYear ?? null;
  } catch {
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
      .lte('start_date', date)
      .or(`end_date.gte.${date},and(end_date.is.null,start_date.gte.${date})`)
      .order('start_date', { ascending: false })
      .limit(20);

    if (error && strict) throw error;
    if (error || !data) return [];
    const rows = await enrichManualCounts(data as CalendarEvent[]);
    return rows.filter((event) => isEventLive(event, today)).sort(byFeaturedThenDate);
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

/** Show up to five featured events, with spotlight events first. */
export function selectSpotlightEvents(featured: CalendarEvent[]): CalendarEvent[] {
  const byDate = (a: CalendarEvent, b: CalendarEvent) => (a.start_date || '').localeCompare(b.start_date || '');
  const curated = featured.filter(event => event.featured_event || event.is_spotlight)
    .sort((a, b) => Number(!!b.is_spotlight) - Number(!!a.is_spotlight) || byDate(a, b));
  const unique = new Map<number, CalendarEvent>();
  for (const event of curated) {
    if (!unique.has(event.id)) unique.set(event.id, event);
  }
  return [...unique.values()].slice(0, 5);
}

export async function fetchFeatured(strict = false): Promise<CalendarEvent[]> {
  try {
    const today = isoDate(new Date());
    const { data, error } = await supabase
      .from('calendar')
      .select(CALENDAR_FIELDS)
      .or('featured_event.eq.true,is_spotlight.eq.true')
      .or('sanction_status.eq.approved,sanction_status.is.null')
      .or(`start_date.gte.${today},end_date.gte.${today}`)
      .neq('is_visible', false)
      .order('is_spotlight', { ascending: false, nullsFirst: false })
      .order('start_date', { ascending: true })
      .limit(5);
    if (error && strict) throw error;
    if (error || !data) return [];
    const rows = selectSpotlightEvents(data as CalendarEvent[]);
    return await enrichManualCounts(rows);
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
        .select(RESULT_CALENDAR_FIELDS)
        .or('featured_result.eq.true,show_in_recent_results.eq.true')
        .or('sanction_status.eq.approved,sanction_status.is.null')
        .neq('is_visible', false)
        .order('start_date', { ascending: false })
        .limit(10),
      supabase
        .from('calendar')
        .select(RESULT_CALENDAR_FIELDS)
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

    return await withPublishedResults(merged, strict);
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

/** One read path for Home previews and the native all-winners sheet. */
async function withPublishedResults(events: CalendarEvent[], strict = false): Promise<CalendarEvent[]> {
  const { evidence, legacyEvents } = await readPublishedEventWinnerEvidence(supabase, events, strict);
  const legacyById = new Map(legacyEvents.map(event => [event.id, rankedinEventId(event)]));
  const winnersByEvent = new Map<number, unknown>([...evidence].map(([id, result]) => [id, result.winners]));
  try {
    const { data: cache, error } = legacyById.size ? await supabase
      .from('rankedin_results_cache')
      .select('event_id, rankedin_id, winners')
      .eq('has_results', true)
      .in('event_id', [...legacyById.keys()]) : { data: [], error: null };
    if (error) throw error;
    for (const row of cache ?? []) {
      const { event_id: id, rankedin_id: cachedId, winners } = row as { event_id?: number; rankedin_id?: string | null; winners?: unknown };
      if (typeof id === 'number' && legacyById.has(id) && (!legacyById.get(id) || String(cachedId) === legacyById.get(id))) {
        winnersByEvent.set(id, winners);
      }
    }
  } catch (error) {
    if (strict && ![...evidence.values()].some(result => result.winners.length)) throw error;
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
      resultHighlight: divisions[0] ?? null, resultDivisions: divisions,
      resultSource: evidence.get(event.id)?.source === 'native' ? 'native' : 'rankedin' };
  });
}

/** Fallback for a reopened sheet; ordinary Home taps reuse its account-scoped cache. */
export async function fetchEventWinners(eventId: number): Promise<CalendarEvent | null> {
  if (!Number.isSafeInteger(eventId) || eventId <= 0) return null;
  const { data, error } = await supabase.from('calendar').select(RESULT_CALENDAR_FIELDS)
    .eq('id', eventId).or('sanction_status.eq.approved,sanction_status.is.null')
    .neq('is_visible', false).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return (await withPublishedResults([data as CalendarEvent], true))[0] ?? null;
}

export type RegistrationState = { isRegistered: boolean; isPaid: boolean; hasOutstandingPayment: boolean; participation?: CalendarParticipation; participationOnly?: boolean };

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

export function resolveFeaturedCta(event: CalendarEvent): ScheduleEntryCta {
  if (event.hasEntryBalance) return { label: 'Pay balance', action: 'manage' };
  if (event.hasEntryBalanceReview) return { label: 'Check entry balance', action: 'manage' };
  if (isEventFinished(event)) return { label: 'View results', action: 'view' };
  if (event.participationOnly || (event.participation?.clubStatus && !event.hasOutstandingPayment)) return resolveScheduleEntryCta(event);
  if (event.registrationKnown !== true) return { label: 'View event', action: 'view' };
  if (event.isRegistered) {
    if (event.hasOutstandingPayment && event.allow_payments === true) return { label: 'Complete payment', action: 'pay' };
    return { label: 'View my entry', action: 'manage' };
  }
  if (featuredCtaLabel(event) === 'View') return { label: 'View event', action: 'view' };
  return { label: 'Register', action: 'register' };
}

// The participation RPC acts on the authenticated user, independently of the legacy email queries.
async function readScheduleParticipation(email: string, signal?: AbortSignal) {
  try {
    const { data, error } = await supabase.auth.getSession();
    const actor = data.session?.user;
    if (signal?.aborted || error || !actor || actor.email?.trim().toLowerCase() !== email.trim().toLowerCase()) return [];
    const participation = await readMyCalendarParticipation(supabase, signal);
    const current = await supabase.auth.getSession();
    return !signal?.aborted && !current.error && current.data.session?.user.id === actor.id ? participation : [];
  } catch {
    return [];
  }
}

function isPublicParticipationEvent(event: CalendarEvent, entry: CalendarParticipation) {
  return event.is_visible !== false && (!event.sanction_status || event.sanction_status === 'approved')
    && (!event.registration_access || event.registration_access === 'public') && event.event_status !== 'cancelled'
    && (event.is_league == null || event.is_league === (entry.kind === 'league'))
    && (!entry.clubStatus || (event.is_manual === true && !event.rankedin_id && !event.rankedin_url));
}

export async function fetchSchedule(email: string, strict = false, signal?: AbortSignal) {
  try {
    const [saved, registrations, participation] = await Promise.all([
      supabase.from('player_schedule_events').select(`event_id, calendar(${CALENDAR_FIELDS})`).ilike('user_email', email),
      supabase.from('event_registrations')
        .select(`event_id, email, partner_email, payment_status, partner_payment_status, calendar(${CALENDAR_FIELDS})`)
        .or(`email.ilike.${email},partner_email.ilike.${email}`).neq('status', 'withdrawn'),
      readScheduleParticipation(email, signal),
    ]);
    const legacyPaid = participation === null
      ? await supabase.from('tournament_participants').select('event_id').ilike('email', email).eq('is_paid', true)
      : null;
    const failed = saved.error || registrations.error || legacyPaid?.error;
    if (strict && failed) throw failed;
    if (signal?.aborted) throw new Error('The schedule request ended.');

    const legacyStates = registrationStates(registrations.data ?? [], legacyPaid?.data ?? [], email);
    const participantStates = new Map(legacyStates);
    const byId = new Map<number, CalendarEvent>();
    const scheduledIds = new Set<number>();
    for (const row of saved.data ?? []) {
      const event = joinedOne<CalendarEvent>(row.calendar);
      if (!event?.id) continue;
      scheduledIds.add(event.id);
      byId.set(event.id, event);
    }
    for (const row of registrations.data ?? []) {
      const event = joinedOne<CalendarEvent>(row.calendar);
      if (event?.id) byId.set(event.id, event);
    }

    const firstParty = new Map((participation ?? []).flatMap(entry => {
      const id = Number(entry.eventId);
      return Number.isSafeInteger(id) && calendarParticipationId(id) === entry.eventId ? [[id, entry] as const] : [];
    }));
    const missing = [...firstParty.keys()].filter(id => !byId.has(id));
    for (let start = 0; start < missing.length && !signal?.aborted; start += 50) {
      const scope = missing.slice(start, start + 50);
      const query = supabase.from('calendar').select(`${CALENDAR_FIELDS}, is_league, is_visible, sanction_status, event_status`).in('id', scope)
        .neq('is_visible', false).or('sanction_status.eq.approved,sanction_status.is.null')
        .or('registration_access.eq.public,registration_access.is.null')
        .or('event_status.neq.cancelled,event_status.is.null');
      const { data, error } = await (signal ? query.abortSignal(signal) : query);
      if (error) continue;
      const expected = new Set(scope);
      for (const row of data ?? []) {
        const event = row as CalendarEvent;
        const entry = firstParty.get(event.id);
        if (expected.has(event.id) && entry && isPublicParticipationEvent(event, entry)) byId.set(event.id, event);
      }
    }
    if (signal?.aborted) throw new Error('The schedule request ended.');

    const registeredIds = new Set((registrations.data ?? []).map(row => row.event_id));
    for (const [id, entry] of firstParty) {
      const event = byId.get(id);
      if (!event || !isPublicParticipationEvent(event, entry)) continue;
      if (registeredIds.has(id)) {
        const legacy = legacyStates.get(id);
        if (legacy && (entry.status === 'registered' || entry.clubStatus)) participantStates.set(id, { ...legacy, participation: entry });
        continue;
      }
      participantStates.set(id, {
        isRegistered: entry.status === 'registered', isPaid: entry.paid === true, hasOutstandingPayment: false,
        participation: entry, participationOnly: true,
      });
    }

    const upcoming: CalendarEvent[] = [];
    const past: CalendarEvent[] = [];
    for (const event of byId.values()) {
      const entry = participantStates.get(event.id);
      const tagged: CalendarEvent = {
        ...event, ...entry, fromSchedule: scheduledIds.has(event.id),
        isRegistered: entry?.participationOnly ? entry.isRegistered : registeredIds.has(event.id),
        isPaid: entry?.isPaid === true,
      };
      if (tagged.event_status === 'completed' || tagged.event_status === 'finished' || isEventFinished(tagged)) past.push(tagged);
      else upcoming.push(tagged);
    }
    upcoming.sort((a, b) => (a.start_date || '').localeCompare(b.start_date || ''));
    past.sort((a, b) => (b.start_date || '').localeCompare(a.start_date || ''));
    return { upcoming, past, registrationByEvent: failed ? null : participantStates };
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
    const reviewedEvents = new Set<number>();
    const createsPaymentAction = (value: string | null) => ['pending', 'failed', 'unpaid'].includes(String(value || '').toLowerCase());
    const eventIds = [...new Set(registrations.filter(row => normalise(row.email) === address
      && (row.payment_status === 'paid' || createsPaymentAction(row.payment_status))).map(row => Number(row.event_id)))];
    // One authenticated summary per event, bounded to avoid a request burst.
    for (let offset = 0; offset < eventIds.length; offset += 3) {
      await Promise.all(eventIds.slice(offset, offset + 3).map(async id => {
        try {
          for (const balance of await fetchEntryBalances(id)) {
            balances.set(String(balance.registrationId), balance);
            if (balance.reviewedDivisionMove) reviewedEvents.add(id);
          }
        }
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
      const balance = isRegistrant ? balances.get(String(row.id)) : undefined;
      const canPayBalance = balance?.reviewedDivisionMove ? canPayReviewedDivisionBalance(balance) : status === 'paid';
      if (canPayBalance && balance?.known && balance.due != null && balance.due > 0) {
        actions.push({ key: `balance_${row.id}`, kind: 'payment', title: 'Pay outstanding balance',
          subtitle: cal?.event_name || 'Tournament',
          detail: `${row.division ? `${row.division} · ` : ''}${formatMoney(balance.paid || 0)} paid · ${formatMoney(balance.due)} outstanding`,
          eventId: Number(row.event_id), balanceDue: balance.due,
          path: `/events/pay-balance?registrationId=${encodeURIComponent(row.id)}` });
        continue;
      }
      if (balance?.reviewedDivisionMove) {
        if (balance.paymentReference || status !== 'paid' || Number(balance.due) > 0) actions.push({ key: `balance_review_${row.id}`, kind: 'payment',
          title: balance.paymentReference ? 'Check payment status' : 'Check entry balance', subtitle: cal?.event_name || 'Tournament',
          detail: balance.paymentReference ? 'A saved payment attempt is available on your entry.' : 'Contact the organiser about your reviewed division move.',
          eventId: Number(row.event_id), needsBalanceReview: true, path: `/calendar/${row.event_id}` });
        continue;
      }
      if (isRegistrant && status === 'paid' && failedEvents.has(Number(row.event_id))) {
        actions.push({ key: `balance_check_${row.id}`, kind: 'payment', title: 'Check entry balance', subtitle: cal?.event_name || 'Tournament',
          detail: 'Balance could not be verified. Tap to retry.', eventId: Number(row.event_id), needsBalanceReview: true,
          path: `/events/pay-balance?registrationId=${encodeURIComponent(row.id)}` });
        continue;
      }
      if (start && start < today) continue;
      if (!createsPaymentAction(status)) continue;
      if (isRegistrant && failedEvents.has(Number(row.event_id))) {
        actions.push({ key: `balance_retry_${row.id}`, kind: 'payment', title: 'Check entry balance',
          subtitle: cal?.event_name || 'Tournament', detail: 'Balance could not be verified. Tap to retry.',
          eventId: Number(row.event_id), needsBalanceReview: true, path: `/calendar/${row.event_id}` });
        continue;
      }

      actions.push({
        key: `pay_${row.id}`,
        eventId: Number(row.event_id),
        kind: 'payment',
        title: 'Complete payment',
        subtitle: cal?.event_name || 'Tournament',
        detail: [row.division, 'Payment outstanding'].filter(Boolean).join(' · '),
        path: reviewedEvents.has(Number(row.event_id)) ? `/calendar/${row.event_id}` : `/events/register?id=${row.event_id}&mode=pay`,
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
