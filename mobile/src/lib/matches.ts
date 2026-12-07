import { supabase } from '@/lib/supabase';
import { LIVE_AFTER_MS } from '@/lib/when';
import { calendarParticipationId } from './calendar-participation';
import { readArchivedPlayerHistory } from './player-match-archive';
import type { LeagueResultKind } from './player-completed-matches';
import { readArchivedPlayerParticipation } from './player-participation-archive';
import { mergePlayerUpcomingFixtures, providerTournamentFixtureId, readPlayerUpcomingFixtures, readUpcomingFixtureHandovers, type NativeFixtureFields } from './player-upcoming-fixtures';
import { rankedinEventId, readRankedinDrawArchive } from './event-draws';
import { excludeProviderTournaments, providerParticipationTournamentId, readTournamentHandovers } from './tournament-handovers';

const RANKEDIN_PROFILE =
  'https://api.rankedin.com/v1/player/playerprofileinfoasync';
const RANKEDIN_MATCHES = 'https://api.rankedin.com/v1/player/GetPlayerMatchesAsync';
const RANKEDIN_API = 'https://api.rankedin.com/v1';
const CACHE_MS = 5 * 60 * 1000;
const UPCOMING_PAGE_SIZE = 20;

export type MatchSide = {
  Name?: string | null;
  RankedinId?: string | null;
  CountryShort?: string | null;
  IsWinner?: boolean;
};

export type PlayerMatch = {
  ChallengeId?: number | string;
  MatchId?: number | string;
  EventUrl?: string | null;
  Info?: NativeFixtureFields & {
    EventName?: string | null;
    EventUrl?: string | null;
    TournamentId?: number | string | null;
    TeamLeagueId?: number | string | null;
    ClassName?: string | null;
    Date?: string | null;
    EventStartDate?: string | null;
    Challenger?: MatchSide;
    Challenger1?: MatchSide;
    Challenged?: MatchSide;
    Challenged1?: MatchSide;
    Court?: string | null;
    Location?: string | null;
    Venue?: string | null;
    IsWinner?: boolean;
    NativeResultId?: string;
    NativeRetired?: boolean;
    NativeResultKind?: LeagueResultKind;
    NativeResultFixtureId?: string;
  };
  Score?: {
    Score?: { Score1: number; Score2: number }[];
    IsSummary?: boolean;
  };
};

export type MatchLists = {
  upcoming: PlayerMatch[];
  past: PlayerMatch[];
  career?: { played: number; wins: number; losses: number };
  historyArchived?: boolean;
  nativeUpcomingAvailable?: boolean;
  upcomingIncomplete?: boolean;
};

const EMPTY: MatchLists = { upcoming: [], past: [] };
type LoadedMatches = { matches: MatchLists; upcomingAvailable: boolean; historyComplete: boolean; elapsedAgenda?: PlayerMatch[] };
type PendingMatchRequest = { result: Promise<LoadedMatches>; archived?: Promise<ArchivedTournamentHistory | null> };
const requests = new Map<string, PendingMatchRequest>();
const results = new Map<string, { value: LoadedMatches; fetchedAt: number }>();

type MatchOptions = {
  requireUpcoming?: boolean; includeHistory?: boolean; localPlayerId?: string | number | null;
  includeNativeUpcoming?: boolean; signal?: AbortSignal;
  onNativeUpcoming?: (matches: MatchLists) => void;
  onArchivedHistory?: (history: Pick<MatchLists, 'past' | 'career' | 'historyArchived'>) => void;
};

export async function fetchPlayerMatches(rankedinId?: string | null, options?: MatchOptions): Promise<MatchLists> {
  const provider = fetchVerifiedProviderMatches(rankedinId, options);
  if (options?.localPlayerId == null || options.includeNativeUpcoming === false) {
    const result = await provider;
    if (options?.signal?.aborted) return EMPTY;
    if (rankedinId && options?.requireUpcoming && !result.upcomingAvailable) throw new Error('The published match schedule could not be loaded.');
    return result.matches;
  }

  const [saved, legacy] = await Promise.allSettled([
    readPlayerUpcomingFixtures(supabase, options.localPlayerId, options.signal).then(native => {
      if (native?.fixtures.length && !options.signal?.aborted) {
        options.onNativeUpcoming?.({ ...EMPTY, upcoming: mergePlayerUpcomingFixtures(native, []), nativeUpcomingAvailable: true });
      }
      return native;
    }),
    provider,
  ]);
  if (options.signal?.aborted) return EMPTY;
  const native = saved.status === 'fulfilled' ? saved.value : null;
  const previous = legacy.status === 'fulfilled' ? legacy.value : null;
  const unavailable = saved.status === 'rejected' || !!rankedinId && !previous?.upcomingAvailable || previous?.matches.upcomingIncomplete;
  if (!native && !previous?.upcomingAvailable && (legacy.status === 'rejected'
    || (saved.status === 'rejected' && !rankedinId) || (options.requireUpcoming && unavailable))) {
    throw new Error('The published match schedule could not be loaded.');
  }
  return {
    ...(previous?.matches ?? EMPTY),
    upcoming: mergePlayerUpcomingFixtures(native, previous?.matches.upcoming ?? []),
    ...(native && { nativeUpcomingAvailable: true }),
    ...(unavailable && { upcomingIncomplete: true }),
  };
}

async function fetchVerifiedProviderMatches(rankedinId?: string | null, options?: MatchOptions): Promise<LoadedMatches> {
  const result = await fetchProviderPlayerMatches(rankedinId, options);
  if (options?.signal?.aborted) return { matches: EMPTY, upcomingAvailable: false, historyComplete: true };
  const agenda = result.elapsedAgenda || [];
  const resolution = await readUpcomingFixtureHandovers(supabase, [...result.matches.upcoming, ...agenda], options?.signal);
  if (options?.signal?.aborted) return { matches: EMPTY, upcomingAvailable: false, historyComplete: true };
  if (!resolution.handovers.size && !resolution.unverified.size && !agenda.length) return result;
  const incomplete = result.matches.upcoming.some(match => {
    const id = providerTournamentFixtureId(match);
    return id !== null && resolution.unverified.has(id);
  });
  return { ...result, matches: {
    ...result.matches,
    upcoming: mergePlayerUpcomingFixtures(null, result.matches.upcoming, resolution),
    past: agenda.length ? mergePast(result.matches.past, mergePlayerUpcomingFixtures(null, agenda, resolution)) : result.matches.past,
    ...(incomplete && { upcomingIncomplete: true }),
  } };
}

async function fetchProviderPlayerMatches(rankedinId?: string | null, options?: MatchOptions): Promise<LoadedMatches> {
  if (!rankedinId) return { matches: EMPTY, upcomingAvailable: false, historyComplete: true };
  const includeHistory = options?.includeHistory !== false;
  if (includeHistory && options?.localPlayerId != null) {
    const history = await readArchivedPlayerHistory(supabase, options.localPlayerId, rankedinId, options.signal);
    if (options.signal?.aborted) return { matches: EMPTY, upcomingAvailable: false, historyComplete: true };
    if (history) {
      const archived = { past: history.matches, career: history.career, historyArchived: true };
      options.onArchivedHistory?.(archived);
      const schedule = await fetchProviderPlayerMatches(rankedinId, { includeHistory: false });
      return { ...schedule, historyComplete: true, matches: { ...archived, upcoming: schedule.matches.upcoming } };
    }
  }
  const localPlayerId = includeHistory ? calendarParticipationId(options?.localPlayerId) : null;
  const requestKey = `${rankedinId}:${includeHistory ? 'all' : 'upcoming'}:${localPlayerId ?? ''}`;
  const saved = results.get(requestKey);
  if (saved && Date.now() - saved.fetchedAt < CACHE_MS) return saved.value;

  let request = requests.get(requestKey);
  if (!request) {
    const archived = localPlayerId ? readArchivedTournamentHistory(rankedinId, localPlayerId).catch(() => null) : undefined;
    const result = loadPlayerMatches(rankedinId, includeHistory, archived).then(value => {
      if (value.historyComplete && value.upcomingAvailable) {
        results.set(requestKey, { value, fetchedAt: Date.now() });
        if (results.size > 24) results.delete(results.keys().next().value!);
      }
      return value;
    }).finally(() => requests.delete(requestKey));
    request = { result, archived };
    requests.set(requestKey, request);
  }

  let finished = false;
  if (options?.onArchivedHistory && request.archived) {
    void request.archived.then(history => {
      if (!finished && !options.signal?.aborted && history?.matches.length) {
        options.onArchivedHistory?.({ past: mergePast(history.matches, []) });
      }
    }).catch(() => {});
  }
  try {
    return await request.result;
  } finally {
    finished = true;
  }
}

async function loadPlayerMatches(rankedinId: string, includeHistory: boolean, archived?: PendingMatchRequest['archived']): Promise<LoadedMatches> {
  const cache = readCache(rankedinId);
  const readProfile = async () => {
    if (!includeHistory && (await cache).upcomingFresh) return null;
    return fetchJson(`${RANKEDIN_PROFILE}?rankedinId=${encodeURIComponent(rankedinId)}&language=en`).catch(() => null);
  };
  const [cached, profile] = await Promise.all([
    cache,
    readProfile(),
  ]);
  const career = careerStatistics(profile?.Statistics);
  // The shared website cache may contain only the latest five tournaments.
  const historyFresh = cached.pastFresh && career !== undefined && cached.past.length >= career.played;
  const live = cached.upcomingFresh && (!includeHistory || historyFresh)
    ? {}
    : await fetchLive(profile, !cached.upcomingFresh, includeHistory && !historyFresh);
  const directComplete = live.past !== undefined && (career ? live.past.length >= career.played : live.past.length > 0);
  const needsFallback = includeHistory && !historyFresh && !directComplete;
  // Keep complete direct history responsive when the optional archive read is still pending.
  const discovered = needsFallback ? await fetchTournamentHistory(profile, archived).catch(() => undefined)
    : archived ? (await Promise.race([archived, null]))?.matches : undefined;
  const restored = discovered?.length ? preservePublishedScores(discovered, live.past ?? []) : live.past;
  const upcoming = live.upcoming ?? cached.upcoming;
  // An empty/placeholder history response must not erase previously published results.
  const past = restored?.length ? preservePublishedScores(restored, cached.past) : cached.past;
  const now = Date.now();
  return {
    matches: { upcoming: splitUpcoming(upcoming, now), past: includeHistory ? mergePast(past, []) : [], career },
    // Keep elapsed schedule rows separate until the fresh handover lookup has checked their source.
    elapsedAgenda: includeHistory ? upcoming.filter(match => isRealMatch(match) && !isUpcomingMatch(match, now)) : [],
    upcomingAvailable: live.upcoming !== undefined || cached.upcomingAvailable,
    // Recheck participation and each publication after a reconstructed history.
    historyComplete: !includeHistory || ((historyFresh || directComplete) && !discovered?.length),
  };
}

function careerStatistics(stats?: Record<string, unknown>): MatchLists['career'] {
  const record = (value: unknown) => typeof value === 'string' ? value.match(/^(\d+)\s*-\s*(\d+)$/) : null;
  const doubles = record(stats?.CareerWinLossDoubles);
  const singles = record(stats?.CareerWinLossSingles);
  if (!doubles && !singles) return undefined;
  const wins = Number(doubles?.[1] ?? 0) + Number(singles?.[1] ?? 0);
  const losses = Number(doubles?.[2] ?? 0) + Number(singles?.[2] ?? 0);
  return { played: wins + losses, wins, losses };
}

function sameMatch(first: PlayerMatch, second: PlayerMatch) {
  const firstId = first.ChallengeId ? `challenge:${first.ChallengeId}` : first.MatchId ? `match:${first.MatchId}` : null;
  const secondId = second.ChallengeId ? `challenge:${second.ChallengeId}` : second.MatchId ? `match:${second.MatchId}` : null;
  return firstId && secondId ? firstId === secondId : matchKey(first, 0) === matchKey(second, 0);
}

function preservePublishedScores(live: PlayerMatch[], saved: PlayerMatch[]) {
  const merged = live.map(match => {
    if (match.Score?.Score?.length) return match;
    const candidates = saved.filter(old => sameMatch(old, match));
    return candidates.length === 1 && candidates[0].Score?.Score?.length
      ? { ...match, Score: candidates[0].Score }
      : match;
  });
  return [...merged, ...saved.filter(old => !live.some(match => sameMatch(old, match)))];
}

export function parseMatchDate(dateStr?: string | null) {
  if (!dateStr) return new Date(0);
  const raw = String(dateStr).trim();
  if (raw.includes('T') || /^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const iso = new Date(raw);
    return Number.isNaN(iso.getTime()) || iso.getFullYear() <= 1 ? new Date(0) : iso;
  }
  const match = raw.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (match) {
    const [, day, month, year, hours = '0', mins = '0', secs = '0'] = match;
    return new Date(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hours),
      Number(mins),
      Number(secs)
    );
  }
  const fallback = new Date(raw);
  return Number.isNaN(fallback.getTime()) ? new Date(0) : fallback;
}

export function matchKey(match: PlayerMatch, index: number) {
  const info = match.Info || {};
  if (info.NativeEventId && info.NativeFixtureId) return `4m:${info.NativeEventId}:${info.NativeFixtureKind}:${info.NativeFixtureId}`;
  if (info.NativeEventId && info.NativeResultId) return `4m:${info.NativeEventId}:result:${info.NativeResultId}`;
  return `${info.EventName || 'match'}|${info.Date || ''}|${info.Challenger?.Name || ''}|${info.Challenged?.Name || ''}|${info.Challenger1?.Name || ''}|${info.Challenged1?.Name || ''}|${index}`;
}

export function isMatchWinner(match: PlayerMatch) {
  const info = match.Info || {};
  if (info.IsWinner !== undefined) return info.IsWinner;
  return info.Challenger?.IsWinner;
}

function isRealMatch(match: PlayerMatch) {
  const name = match.Info?.EventName;
  return Boolean(name && name !== 'EventName');
}

function isUpcomingMatch(match: PlayerMatch, now: number) {
  return parseMatchDate(match.Info?.Date).getTime() + LIVE_AFTER_MS >= now;
}

function splitUpcoming(matches: PlayerMatch[], now: number) {
  return matches
    .filter(isRealMatch)
    .filter(match => isUpcomingMatch(match, now))
    .sort((a, b) => parseMatchDate(a.Info?.Date).getTime() - parseMatchDate(b.Info?.Date).getTime());
}

function mergePast(past: PlayerMatch[], upcoming: PlayerMatch[]) {
  const now = Date.now();
  const list = past.filter(isRealMatch);
  const keys = new Set(list.map((match) => matchKey(match, 0)));
  upcoming.filter(isRealMatch).forEach((match) => {
    if (isUpcomingMatch(match, now)) return;
    const key = matchKey(match, 0);
    if (keys.has(key)) return;
    keys.add(key);
    list.push(match);
  });
  return list.sort(
    (a, b) => parseMatchDate(b.Info?.Date).getTime() - parseMatchDate(a.Info?.Date).getTime()
  );
}

export function mergePlayerCompletedMatches(native: PlayerMatch[], history: PlayerMatch[]) {
  if (!native.length) return history;
  const resultIds = new Set(native.map(match => match.MatchId));
  const supplemental = history.filter(match => match.MatchId == null || !resultIds.has(match.MatchId));
  return mergePast([...native, ...supplemental], []);
}

type CachedMatches = MatchLists & { upcomingFresh: boolean; pastFresh: boolean; upcomingAvailable: boolean };
const EMPTY_CACHE: CachedMatches = { ...EMPTY, upcomingFresh: false, pastFresh: false, upcomingAvailable: false };

async function readCache(rankedinId: string): Promise<CachedMatches> {
  try {
    const { data, error } = await supabase
      .from('player_matches')
      .select('upcoming_matches, past_matches, upcoming_matches_updated_at, past_matches_updated_at, updated_at')
      .eq('rankedin_id', rankedinId)
      .maybeSingle();
    if (error || !data) return EMPTY_CACHE;
    const upcoming = validList(data.upcoming_matches);
    const past = validList(data.past_matches);
    return {
      upcoming: upcoming || [], past: past || [], upcomingAvailable: upcoming !== null,
      // The shared cache records the first page without pagination metadata.
      upcomingFresh: upcoming !== null && upcoming.length === data.upcoming_matches.length
        && upcoming.length < UPCOMING_PAGE_SIZE && isFresh(data.upcoming_matches_updated_at || data.updated_at),
      pastFresh: past !== null && isFresh(data.past_matches_updated_at || data.updated_at),
    };
  } catch {
    return EMPTY_CACHE;
  }
}

function validList(payload: unknown): PlayerMatch[] | null {
  if (!Array.isArray(payload)) return null;
  const matches = payload.filter(match => match && isRealMatch(match));
  return payload.length && !matches.length ? null : matches;
}

function isFresh(stamp?: string | null) {
  if (!stamp) return false;
  const age = Date.now() - Date.parse(stamp);
  return Number.isFinite(age) && age >= 0 && age < CACHE_MS;
}

async function fetchJson(url: string, headers?: Record<string, string>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    if (!response.ok) throw new Error(`RankedIn returned ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

type RankedInProfile = { Id?: number; Header?: { PlayerId?: number }; Statistics?: Record<string, unknown> };

async function fetchLive(profile: RankedInProfile | null, upcoming: boolean, past: boolean): Promise<Partial<MatchLists>> {
  try {
    const internalId = profile?.Id || profile?.Header?.PlayerId;
    if (!internalId) return {};
    const layout = await fetchJson(`${RANKEDIN_API}/player/getlayoutinfoasync?language=en`).catch(() => null);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (layout?.AnonymousToken) headers['x-anonymous-token'] = layout.AnonymousToken;
    const load = async (history: boolean) => {
      try {
        return await fetchPages<PlayerMatch>(`${RANKEDIN_MATCHES}?playerid=${internalId}&takehistory=${history}&language=en`, history ? 40 : UPCOMING_PAGE_SIZE, headers, validList,
          match => String(match.ChallengeId || match.MatchId || matchKey(match, 0)));
      } catch { return undefined; }
    };
    const [upcomingList, directHistory] = await Promise.all([
      upcoming ? load(false) : undefined,
      past ? load(true) : undefined,
    ]);
    return { upcoming: upcomingList, past: directHistory };
  } catch {
    return {};
  }
}

async function fetchPages<T>(url: string, take: number, headers: Record<string, string> | undefined, validate: (value: unknown) => T[] | null, key: (value: T) => string): Promise<T[]> {
  const rows = new Map<string, T>();
  for (let skip = 0; ; ) {
    const data = await fetchJson(`${url}&skip=${skip}&take=${take}`, headers);
    const page = validate(data.Payload);
    if (page === null) throw new Error('RankedIn returned placeholder data.');
    const previousSize = rows.size;
    page.forEach(row => rows.set(key(row), row));
    const pageSize = data.Payload.length;
    const hasMore = data.HasMore ?? (typeof data.TotalCount === 'number' ? skip + pageSize < data.TotalCount : pageSize === take);
    if (!page.length || !hasMore) return [...rows.values()];
    if (rows.size === previousSize) throw new Error('RankedIn repeated a match history page.');
    skip += pageSize;
  }
}

type PlayerEvent = { Id: number | string; Name: string; StartDate?: string; Link?: string; Type?: number | string; calendarId?: string };
type TournamentSide = {
  Name?: string; Player2Name?: string; Player1Id?: number | string; Player2Id?: number | string;
  Player1Url?: string; Id?: number | string; EventParticipantId?: number | string;
};
type TournamentScore = {
  FirstParticipantScore?: number; SecondParticipantScore?: number; IsFirstParticipantWinner?: boolean;
  WinnerParticipantId?: number | string;
  DetailedScoring?: Array<{ FirstParticipantScore: number; SecondParticipantScore: number }>;
};
type TournamentMatch = {
  Id: number | string; Date?: string; Court?: string; Challenger?: TournamentSide; Challenged?: TournamentSide;
  ShowResult?: boolean; Cancellation?: boolean;
  MatchResult?: { IsPlayed?: boolean; IsFirstParticipantWinner?: boolean; HasCancellation?: boolean; WinnerParticipantId?: number | string; Score?: TournamentScore };
};

type TournamentPayload = { Matches?: TournamentMatch[] | { Matches?: TournamentMatch[] } } | TournamentPayload[];

function tournamentMatches(data: TournamentPayload | null): TournamentMatch[] {
  if (Array.isArray(data)) return data.flatMap(section => tournamentMatches(section));
  const matches = data?.Matches;
  if (Array.isArray(matches)) return matches;
  if (Array.isArray(matches?.Matches)) return matches.Matches;
  throw new Error('Published tournament matches could not be loaded.');
}

function historyTournamentId(event: PlayerEvent) {
  return providerParticipationTournamentId({ id: event.Id, providerUrl: event.Link, providerType: event.Type });
}

async function readHistoricalCalendarIds(events: PlayerEvent[]) {
  const ids = [...new Set(events.flatMap(event => historyTournamentId(event) ?? []))];
  const calendarIds = new Map<string, number | null>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    const { data, error } = await supabase.from('calendar')
      .select('id, rankedin_id, rankedin_url').in('rankedin_id', batch).eq('is_visible', true);
    if (error) continue;
    for (const event of data ?? []) {
      const providerId = rankedinEventId(event);
      if (providerId && batch.includes(providerId) && Number.isSafeInteger(event.id) && event.id > 0) {
        calendarIds.set(providerId, calendarIds.has(providerId) ? null : event.id);
      }
    }
  }
  return calendarIds;
}

async function archivedTournamentMatches(eventId: number | string, providerId: string): Promise<TournamentMatch[] | null> {
  const archive = await readRankedinDrawArchive(supabase, eventId, providerId, 'matches');
  return Array.isArray(archive?.payload) ? archive.payload as TournamentMatch[] : null;
}

function playerTournamentResults(event: PlayerEvent, fixtures: TournamentMatch[], playerId: string, archived = false) {
  const includesPlayer = (side?: TournamentSide) => [side?.Player1Id, side?.Player2Id].some(id => calendarParticipationId(id) === playerId);
  return fixtures.flatMap(fixture => {
    if (fixture?.MatchResult?.IsPlayed !== true || fixture.ShowResult === false || !calendarParticipationId(fixture.Id)) return [];
    const onFirst = includesPlayer(fixture.Challenger);
    if (onFirst === includesPlayer(fixture.Challenged)) return [];
    const match = normalizeTournamentMatch(event, fixture, onFirst);
    if (archived && (fixture.Cancellation || fixture.MatchResult.HasCancellation || !match.Score?.Score?.length
      || match.Score.Score.some(set => ![set.Score1, set.Score2].every(value => Number.isSafeInteger(value) && value >= 0)))) return [];
    return [match];
  });
}

async function pastTournamentEvents(events: PlayerEvent[]) {
  const elapsed = events.filter(event => parseMatchDate(event.StartDate).getTime() <= Date.now());
  const handovers = await readTournamentHandovers(supabase, elapsed.flatMap(event => historyTournamentId(event) ?? []));
  return excludeProviderTournaments(elapsed, handovers, historyTournamentId);
}

async function mapHistoricalEvents<T>(events: PlayerEvent[], load: (event: PlayerEvent) => Promise<T>) {
  const results = new Array<T | null>(events.length).fill(null);
  let nextEvent = 0;
  await Promise.all(Array.from({ length: Math.min(3, events.length) }, async () => {
    while (nextEvent < events.length) {
      const index = nextEvent++;
      try {
        results[index] = await load(events[index]);
      } catch { /* A failed event must not discard results from the other events. */ }
    }
  }));
  return results;
}

async function readPublishedTournamentResults(event: PlayerEvent, calendarId: string | number | null | undefined, providerPlayerId: string) {
  const providerId = historyTournamentId(event);
  const archive = providerId && calendarId ? await archivedTournamentMatches(calendarId, providerId) : null;
  return archive === null ? null : playerTournamentResults(event, archive, providerPlayerId, true);
}

function uniqueTournamentMatches(matches: PlayerMatch[]) {
  return [...new Map(matches.map(match => [String(match.ChallengeId), match])).values()];
}

type ArchivedTournamentHistory = { providerPlayerId: string; matches: PlayerMatch[]; uncovered: PlayerEvent[] };

async function readArchivedTournamentHistory(rankedinId: string, localPlayerId: string): Promise<ArchivedTournamentHistory | null> {
  const saved = await readArchivedPlayerParticipation(supabase, localPlayerId, rankedinId);
  if (!saved) return null;
  const events = await pastTournamentEvents(saved.events.flatMap(event => event.kind === 'tournament' ? [{
    Id: event.providerId, Type: 4, Name: event.name, StartDate: event.startDate, calendarId: event.calendarId,
  }] : []));
  const publications = await mapHistoricalEvents(events, event => readPublishedTournamentResults(event, event.calendarId, saved.providerPlayerId));
  return {
    providerPlayerId: saved.providerPlayerId,
    matches: uniqueTournamentMatches(publications.flatMap(rows => rows ?? [])),
    uncovered: events.filter((_, index) => publications[index] === null),
  };
}

async function fetchLiveTournamentResults(event: PlayerEvent, providerPlayerId: string) {
  const eventId = encodeURIComponent(String(event.Id));
  const fixtures = tournamentMatches(await fetchJson(`${RANKEDIN_API}/tournament/GetMatchesSectionAsync?Id=${eventId}&LanguageCode=en&IsReadonly=true`));
  const teamFixtures = fixtures.filter(match => match.Challenger?.Player1Url?.includes('/team/') || match.Challenged?.Player1Url?.includes('/team/'));
  for (const team of teamFixtures) {
    try {
      fixtures.push(...tournamentMatches(await fetchJson(`${RANKEDIN_API}/tournament/GetTournamentTeamsMatchesAsync?tournamentId=${eventId}&challengeId=${encodeURIComponent(String(team.Id))}&language=en`)));
    } catch { /* Keep other published results when a team draw is unavailable. */ }
  }
  return playerTournamentResults(event, fixtures, providerPlayerId);
}

async function fetchTournamentHistory(profile: RankedInProfile | null, archived?: PendingMatchRequest['archived']): Promise<PlayerMatch[]> {
  const saved = await archived;
  if (saved) {
    const live = await mapHistoricalEvents(saved.uncovered, event => fetchLiveTournamentResults(event, saved.providerPlayerId));
    return uniqueTournamentMatches([...live.flatMap(rows => rows ?? []), ...saved.matches]);
  }
  const internalId = calendarParticipationId(profile?.Id || profile?.Header?.PlayerId);
  if (!internalId) return [];

  const events = await fetchPages<PlayerEvent>(`${RANKEDIN_API}/player/ParticipatedEventsAsync?playerId=${internalId}&language=en`, 100, undefined,
    value => Array.isArray(value) ? value.filter(event => event?.Id && event?.Name) : null, event => `${event.Type ?? ''}:${event.Id}`);
  const past = await pastTournamentEvents(events);
  const calendarIds = await readHistoricalCalendarIds(past).catch(() => null);
  const matches = await mapHistoricalEvents(past, async event => {
    const providerId = historyTournamentId(event);
    const published = await readPublishedTournamentResults(event, providerId ? calendarIds?.get(providerId) : null, internalId);
    return published?.length ? published : fetchLiveTournamentResults(event, internalId);
  });
  return uniqueTournamentMatches(matches.flatMap(rows => rows ?? []));
}

function normalizeTournamentMatch(event: PlayerEvent, match: TournamentMatch, onFirst: boolean): PlayerMatch {
  const tournamentId = historyTournamentId(event);
  const score = match.MatchResult?.Score;
  // Team-match result flags can disagree with the published individual score.
  const winnerId = calendarParticipationId(match.MatchResult?.WinnerParticipantId ?? score?.WinnerParticipantId);
  const won = (side?: TournamentSide) => winnerId !== null
    && [side?.Id, side?.EventParticipantId, side?.Player1Id].some(id => calendarParticipationId(id) === winnerId);
  const firstSideWon = won(match.Challenger);
  const firstWon = firstSideWon !== won(match.Challenged) ? firstSideWon : score?.IsFirstParticipantWinner
    ?? (score?.FirstParticipantScore != null && score?.SecondParticipantScore != null && score.FirstParticipantScore !== score.SecondParticipantScore
      ? score.FirstParticipantScore > score.SecondParticipantScore : match.MatchResult?.IsFirstParticipantWinner);
  const matchDate = parseMatchDate(match.Date);
  const start = event.StartDate ?? '';
  const date = matchDate.getTime() ? matchDate : parseMatchDate(/^\d{4}-\d{2}-\d{2}$/.test(start) ? `${start}T00:00:00` : start);
  const label = date.getTime() ? `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}` : '';
  const detailed = score?.DetailedScoring;
  const sets = detailed?.length ? detailed.map(set => ({ Score1: set.FirstParticipantScore, Score2: set.SecondParticipantScore }))
    : score?.FirstParticipantScore != null && score?.SecondParticipantScore != null ? [{ Score1: score.FirstParticipantScore, Score2: score.SecondParticipantScore }] : [];
  return {
    ChallengeId: match.Id,
    Info: {
      EventName: event.Name, EventStartDate: event.StartDate, Date: label, Court: match.Court,
      ...(tournamentId && { TournamentId: tournamentId }),
      Challenger: { Name: match.Challenger?.Name, IsWinner: firstWon }, Challenger1: { Name: match.Challenger?.Player2Name },
      Challenged: { Name: match.Challenged?.Name, IsWinner: firstWon === undefined ? undefined : !firstWon }, Challenged1: { Name: match.Challenged?.Player2Name },
      IsWinner: firstWon === undefined ? undefined : onFirst ? firstWon : !firstWon,
    },
    Score: { Score: sets, IsSummary: !detailed?.length && sets.length > 0 },
  };
}
