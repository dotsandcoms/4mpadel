export type ClubLeagueEntry = { id: string; name: string; players: { name: string; providerId?: string }[] };
export type ClubLeagueStanding = { entryId: string; position: number; wins?: number; draws?: number; losses?: number };
export type ClubLeagueFixture = {
  id: string; homeId: string; awayId: string; status: 'played' | 'unplayed';
  sets?: { home: number; away: number }[]; scoreSummary?: { home: number; away: number }; dateLabel?: string; court?: string;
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
  is_league?: boolean | null; is_quick_event?: boolean | null; is_visible?: boolean | null;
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
