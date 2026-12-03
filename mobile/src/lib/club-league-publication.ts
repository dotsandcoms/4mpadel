export type ClubLeagueEntry = { id: string; name: string; players: { name: string; providerId?: string; id?: string }[] };
export type ClubLeagueStanding = {
  entryId: string; position: number; wins?: number; draws?: number; losses?: number; played?: number;
  setsFor?: number; setsAgainst?: number; gamesFor?: number; gamesAgainst?: number;
};
export type ClubLeagueFixture = {
  id: string; homeId: string; awayId: string; status: 'played' | 'unplayed';
  sets?: { home: number; away: number }[]; scoreSummary?: { home: number; away: number }; dateLabel?: string; court?: string; startsAt?: string; durationMinutes?: number;
};
export type ClubLeaguePool = {
  id: string; name: string; entries: ClubLeagueEntry[]; standings: ClubLeagueStanding[]; fixtures: ClubLeagueFixture[];
};
export type ClubLeagueRound = {
  source: 'archive'; eventId: string; providerId: string; updatedAt: string;
  publication: {
    version: 1; leagueId: string; coverage: 'complete-published-round'; title: string;
    startsOn: string; endsOn: string; pointsStatus: 'not_linked' | 'unverified'; pools: ClubLeaguePool[];
  };
};

type CalendarLink = {
  id?: string | number; rankedin_id?: string | number | null; rankedin_url?: string | null;
  is_manual?: boolean | null; is_weekly?: boolean | null; is_league?: boolean | null; is_quick_event?: boolean | null; is_visible?: boolean | null;
  registration_access?: string | null; sanction_status?: string | null; event_status?: string | null;
};
type ClubLeagueScope = { eventId: string; providerId: string; url: string };
type Response = { data: unknown; error?: unknown };
type Request = PromiseLike<Response> & { abortSignal?: (signal: AbortSignal) => Request };
type Client = { rpc(name: 'get_public_club_league_round', args: { p_event: string; p_league: string }): Request };

function id(value: unknown) {
  const text = typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '';
  return /^[1-9]\d{0,18}$/.test(text) && (text.length < 19 || text <= '9223372036854775807') ? text : null;
}

function clubLeagueUrl(value?: string | null) {
  return value?.trim().match(/^https?:\/\/(?:www\.)?rankedin\.com\/(?:[a-z-]+\/)?clubleague\/([1-9]\d*)(?=[/?#]|$)/i);
}

/** Identify a typed provider route even if an inconsistent saved ID blocks public archive access. */
export function isRankedinClubLeague(event?: CalendarLink | null) {
  return Boolean(clubLeagueUrl(event?.rankedin_url));
}

export function clubLeagueCalendarScope(event?: CalendarLink | null): ClubLeagueScope | null {
  const rawUrl = event?.rankedin_url?.trim();
  const route = clubLeagueUrl(rawUrl);
  const eventId = id(event?.id), providerId = id(route?.[1]);
  const saved = String(event?.rankedin_id ?? '').trim();
  if (!event || !rawUrl || !eventId || !providerId || (saved && saved !== providerId)
    || event.is_league === false || event.is_quick_event === true || event.is_visible === false
    || event.event_status === 'cancelled' || (event.sanction_status != null && event.sanction_status !== 'approved')
    || (event.registration_access ?? 'public') !== 'public') return null;
  const url = `https://www.rankedin.com${new URL(rawUrl).pathname}`;
  return clubLeagueUrl(url)?.[1] === providerId ? { eventId, providerId, url } : null;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Club League archive.');
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('Invalid Club League archive label.');
  }
  return value.trim();
}
function exactId(value: unknown): string {
  if (typeof value !== 'string' || !id(value)) throw new Error('Invalid Club League archive identity.');
  return value;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error('Invalid Club League archive score.');
  return value;
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Invalid Club League archive list.');
  return value;
}
function date(value: unknown): string {
  const day = text(value, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day) throw new Error('Invalid Club League archive date.');
  return day;
}

function decodePool(raw: unknown, fixtureIds: Set<string>): ClubLeaguePool {
  const source = object(raw);
  const rows = array(source.entries);
  if (rows.length < 2 || rows.length > 100) throw new Error('Incomplete Club League pool.');
  const entries = rows.map(rawEntry => {
    const entry = object(rawEntry);
    const players = array(entry.players).map(rawPlayer => {
      const player = object(rawPlayer);
      if (player.providerId !== undefined && (typeof player.providerId !== 'string' || !/^R\d{9}$/.test(player.providerId))) {
        throw new Error('Invalid Club League player identity.');
      }
      return { name: text(player.name, 150), ...(typeof player.providerId === 'string' && { providerId: player.providerId }) };
    });
    if (players.length < 1 || players.length > 2) throw new Error('Invalid Club League entry roster.');
    return { id: exactId(entry.id), name: text(entry.name, 300), players };
  });
  const entryIds = new Set(entries.map(entry => entry.id));
  const standings = array(source.standings).map(row => {
    const standing = object(row);
    return {
      entryId: exactId(standing.entryId), position: integer(standing.position, 1, entries.length),
      ...(standing.wins !== undefined && { wins: integer(standing.wins, 0, entries.length - 1) }),
      ...(standing.draws !== undefined && { draws: integer(standing.draws, 0, entries.length - 1) }),
      ...(standing.losses !== undefined && { losses: integer(standing.losses, 0, entries.length - 1) }),
    };
  });
  if (entryIds.size !== entries.length || standings.length !== entries.length
    || new Set(standings.map(row => row.entryId)).size !== entries.length
    || standings.some(row => !entryIds.has(row.entryId))) {
    throw new Error('Invalid Club League roster or standings scope.');
  }
  const fixtureRows = array(source.fixtures);
  if (fixtureRows.length !== entries.length * (entries.length - 1) / 2) throw new Error('Incomplete Club League fixtures.');
  const pairs = new Set<string>();
  const fixtures = fixtureRows.map((rawFixture): ClubLeagueFixture => {
    const fixture = object(rawFixture);
    const id = exactId(fixture.id), homeId = exactId(fixture.homeId), awayId = exactId(fixture.awayId);
    const pair = [homeId, awayId].sort().join(':');
    const { status } = fixture;
    const scoreForms = Number(fixture.sets !== undefined) + Number(fixture.scoreSummary !== undefined);
    if (fixtureIds.has(id) || pairs.has(pair) || !entryIds.has(homeId) || !entryIds.has(awayId) || homeId === awayId
      || (status !== 'played' && status !== 'unplayed') || scoreForms !== (status === 'played' ? 1 : 0)
      || (fixture.court !== undefined && fixture.dateLabel === undefined)) {
      throw new Error('Invalid Club League fixture scope.');
    }
    fixtureIds.add(id);
    pairs.add(pair);
    const decodeScore = (rawScore: unknown) => {
      const score = object(rawScore);
      return { home: integer(score.home, 0, 999), away: integer(score.away, 0, 999) };
    };
    const sets = fixture.sets === undefined ? undefined : array(fixture.sets).map(decodeScore);
    const scoreSummary = fixture.scoreSummary === undefined ? undefined : decodeScore(fixture.scoreSummary);
    if (sets && (sets.length < 1 || sets.length > 9)) throw new Error('Invalid Club League set scores.');
    return {
      id, homeId, awayId, status, ...(sets && { sets }), ...(scoreSummary && { scoreSummary }),
      ...(fixture.dateLabel !== undefined && { dateLabel: text(fixture.dateLabel, 100) }),
      ...(fixture.court !== undefined && { court: text(fixture.court, 160) }),
    };
  });
  return { id: exactId(source.id), name: text(source.name, 160), entries, standings, fixtures };
}

export async function readPublicClubLeagueRound(client: Client, scope: ClubLeagueScope, signal?: AbortSignal): Promise<ClubLeagueRound | null> {
  if (signal?.aborted) return null;
  try {
    const query = client.rpc('get_public_club_league_round', { p_event: scope.eventId, p_league: scope.providerId });
    const { data, error } = await (signal && query.abortSignal ? query.abortSignal(signal) : query);
    if (error || signal?.aborted || data == null) return null;
    const result = object(data), source = object(result.publication);
    const { pointsStatus } = source;
    const updatedAt = text(result.updatedAt, 50), startsOn = date(source.startsOn), endsOn = date(source.endsOn);
    if (result.source !== 'archive' || result.eventId !== scope.eventId || result.providerId !== scope.providerId
      || source.leagueId !== scope.providerId || source.version !== 1 || source.coverage !== 'complete-published-round'
      || !/(Z|[+-]\d\d:\d\d)$/.test(updatedAt) || !Number.isFinite(Date.parse(updatedAt))
      || endsOn < startsOn || (pointsStatus !== 'not_linked' && pointsStatus !== 'unverified')) return null;
    const poolRows = array(source.pools);
    if (poolRows.length < 1 || poolRows.length > 100) return null;
    const fixtureIds = new Set<string>();
    const pools = poolRows.map(row => decodePool(row, fixtureIds));
    if (new Set(pools.map(pool => pool.id)).size !== pools.length) return null;
    return {
      source: 'archive', eventId: scope.eventId, providerId: scope.providerId, updatedAt,
      publication: { version: 1, leagueId: scope.providerId, coverage: 'complete-published-round',
        title: text(source.title, 300), startsOn, endsOn, pointsStatus, pools },
    };
  } catch {
    return null;
  }
}

export function clubLeaguePool(round: ClubLeagueRound, requested?: string | null) {
  return round.publication.pools.find(pool => pool.id === requested) ?? round.publication.pools[0];
}

export function clubLeagueFixtureScore(fixture: ClubLeagueFixture) {
  if (fixture.scoreSummary) return `Result ${fixture.scoreSummary.home}–${fixture.scoreSummary.away}`;
  return fixture.sets?.map(({ home, away }) => `${home}–${away}`).join(' · ') || null;
}

export function clubLeaguePointsLabel(round: ClubLeagueRound) {
  return round.publication.pointsStatus === 'not_linked'
    ? 'No ranking points are linked to this round.' : 'Ranking points are unverified for this round.';
}

export type NativeClubLeagueSeason = {
  source: 'native'; eventId: string; revision: number; promoteCount: number;
  rounds: { number: number; state: 'published' | 'completed'; pools: ClubLeaguePool[] }[];
};
export type PublicClubLeague = ClubLeagueRound | NativeClubLeagueSeason;
type NativeMethod = 'get_public_native_club_league' | 'get_public_cancelled_native_club_league';
type NativeClient = { rpc(name: NativeMethod, args: { p_event: string }): Request };

export function publicNativeClubLeagueEventId(event?: CalendarLink | null) {
  return event?.is_manual === true && event.is_league === true && event.is_weekly !== true
    && event.is_quick_event !== true && event.is_visible !== false && event.event_status !== 'cancelled'
    && !String(event.rankedin_id ?? '').trim() && !event.rankedin_url?.trim()
    && (event.sanction_status == null || event.sanction_status === 'approved')
    && (event.registration_access ?? 'public') === 'public' ? id(event.id) : null;
}

export function cancelledNativeClubLeagueEventId(event?: CalendarLink | null) {
  return event?.event_status === 'cancelled' && event.is_manual === true && event.is_league === true
    && event.is_weekly !== true && event.is_quick_event !== true
    && !String(event.rankedin_id ?? '').trim() && !event.rankedin_url?.trim() ? id(event.id) : null;
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function nativeId(value: unknown) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error('Invalid Club League identity.');
  return value;
}

function nativeClubPool(raw: unknown, fixtureIds: Set<string>): ClubLeaguePool {
  const source = object(raw);
  const entries = array(source.entries).map(value => {
    const entry = object(value);
    const players = array(entry.players).map(value => {
      const player = object(value);
      return { id: exactId(player.id), name: text(player.name, 150) };
    });
    if (players.length < 1 || players.length > 2 || new Set(players.map(player => player.id)).size !== players.length) {
      throw new Error('Invalid Club League pair.');
    }
    return { id: nativeId(entry.id), name: text(entry.name, 303), players };
  });
  const entryIds = new Set(entries.map(entry => entry.id));
  if (entryIds.size !== entries.length || entries.length < 2 || entries.length > 24) throw new Error('Invalid Club League pool.');
  const standings = array(source.standings).map(value => {
    const row = object(value);
    const wins = integer(row.wins, 0, entries.length - 1), losses = integer(row.losses, 0, entries.length - 1);
    const played = integer(row.played, 0, entries.length - 1);
    if (wins + losses !== played) throw new Error('Invalid Club League standing.');
    return {
      entryId: nativeId(row.entryId), position: integer(row.position, 1, entries.length), wins, losses, played,
      setsFor: integer(row.setsFor, 0, 9999), setsAgainst: integer(row.setsAgainst, 0, 9999),
      gamesFor: integer(row.gamesFor, 0, 99999), gamesAgainst: integer(row.gamesAgainst, 0, 99999),
    };
  });
  if (standings.length !== entries.length || new Set(standings.map(row => row.entryId)).size !== entries.length
    || standings.some(row => !entryIds.has(row.entryId))) throw new Error('Invalid Club League standings scope.');
  const pairs = new Set<string>();
  const fixtures = array(source.fixtures).map((value): ClubLeagueFixture => {
    const row = object(value), id = nativeId(row.id), homeId = nativeId(row.homeId), awayId = nativeId(row.awayId);
    const pair = [homeId, awayId].sort().join(':');
    const { status } = row;
    if (fixtureIds.has(id) || pairs.has(pair) || homeId === awayId || !entryIds.has(homeId) || !entryIds.has(awayId)
      || (status !== 'played' && status !== 'unplayed') || (status === 'played') !== (row.sets != null)
      || row.scoreSummary != null || row.dateLabel != null) throw new Error('Invalid Club League fixture scope.');
    fixtureIds.add(id);
    pairs.add(pair);
    const sets = row.sets == null ? undefined : array(row.sets).map(value => {
      const score = object(value);
      return { home: integer(score.home, 0, 32767), away: integer(score.away, 0, 32767) };
    });
    if (sets && (sets.length < 1 || sets.length > 9)) throw new Error('Invalid Club League set scores.');
    const { startsAt, court, durationMinutes } = row;
    const hasBooking = startsAt != null || court != null || durationMinutes != null;
    if (hasBooking && (typeof startsAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(startsAt)
      || !Number.isFinite(Date.parse(startsAt)))) throw new Error('Invalid Club League booking.');
    const booking = hasBooking ? { startsAt: startsAt as string, court: text(court, 120), durationMinutes: integer(durationMinutes, 1, 1440) } : {};
    return { id, homeId, awayId, status, ...(sets && { sets }), ...booking };
  });
  if (fixtures.length !== entries.length * (entries.length - 1) / 2) throw new Error('Incomplete Club League fixtures.');
  return { id: nativeId(source.id), name: text(source.name, 120), entries, standings, fixtures };
}

async function readNativeClubLeague(client: NativeClient, eventId: string | null, method: NativeMethod,
  signal?: AbortSignal): Promise<NativeClubLeagueSeason | null> {
  if (!eventId || id(eventId) !== eventId || signal?.aborted) return null;
  try {
    const request = client.rpc(method, { p_event: eventId });
    const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
    if (error || data == null || signal?.aborted) return null;
    const source = object(data);
    if (source.source !== 'native' || source.eventId !== eventId) return null;
    const revision = integer(source.revision, 1, Number.MAX_SAFE_INTEGER);
    const promoteCount = integer(source.promoteCount, 0, 3);
    const fixtureIds = new Set<string>();
    const rounds = array(source.rounds).map((value): NativeClubLeagueSeason['rounds'][number] => {
      const round = object(value);
      if (round.state !== 'published' && round.state !== 'completed') throw new Error('Club League round is not published.');
      if (method === 'get_public_cancelled_native_club_league' && round.state !== 'completed') throw new Error('The historical Club League round is incomplete.');
      const poolRows = array(round.pools);
      if (!poolRows.length || poolRows.length > 16) throw new Error('Invalid Club League round pools.');
      const pools = poolRows.map(pool => nativeClubPool(pool, fixtureIds));
      if (new Set(pools.map(pool => pool.id)).size !== pools.length) throw new Error('Duplicate Club League pool.');
      return { number: integer(round.number, 1, Number.MAX_SAFE_INTEGER), state: round.state, pools };
    }).sort((a, b) => b.number - a.number);
    if (!rounds.length || new Set(rounds.map(round => round.number)).size !== rounds.length) return null;
    return { source: 'native', eventId, revision, promoteCount, rounds };
  } catch {
    return null;
  }
}

export function readPublicNativeClubLeague(client: NativeClient, eventId: string | null, signal?: AbortSignal) {
  return readNativeClubLeague(client, eventId, 'get_public_native_club_league', signal);
}

export function readPublicCancelledNativeClubLeague(client: NativeClient, eventId: string | null, signal?: AbortSignal) {
  return readNativeClubLeague(client, eventId, 'get_public_cancelled_native_club_league', signal);
}

export type ClubLeagueLink = { round?: string | null; pool?: string | null; match?: string | null };

export function clubLeagueSelection(season: PublicClubLeague, link: ClubLeagueLink = {}) {
  const { round: roundId, pool: poolId, match: matchId } = link;
  const linked = (pool: ClubLeaguePool) => pool.fixtures.some(fixture => fixture.id === matchId);
  const round = season.source === 'native'
    ? season.rounds.find(round => round.pools.some(linked)) ?? season.rounds.find(round => String(round.number) === roundId) ?? season.rounds[0]
    : null;
  const pools = season.source === 'archive' ? season.publication.pools : round!.pools;
  const pool = pools.find(linked) ?? pools.find(pool => pool.id === poolId) ?? pools[0];
  return { roundNumber: round?.number ?? null, pool, pools };
}

export function clubLeagueHasFixture(season: PublicClubLeague | null | undefined, matchId?: string | null) {
  if (!season || !matchId) return false;
  return clubLeagueSelection(season, { match: matchId }).pool.fixtures.some(fixture => fixture.id === matchId);
}

const leagueDate = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
});

export function clubLeagueFixtureBooking(fixture: ClubLeagueFixture) {
  const dateLabel = fixture.startsAt ? `${leagueDate.format(new Date(fixture.startsAt))} SAST` : fixture.dateLabel;
  return [dateLabel || 'Date not published', fixture.court, fixture.durationMinutes ? `${fixture.durationMinutes} min` : null].filter(Boolean).join(' · ');
}
