import { excludeProviderTournaments, rankedinTournamentReference, readTournamentHandovers, type TournamentHandoverResolution } from './tournament-handovers';

type FixtureKind = 'tournament' | 'league';
type FixtureStatus = 'scheduled' | 'live';

export type PlayerUpcomingFixture = {
 id: string;
 kind: FixtureKind;
 eventId: string;
 providerEventId?: string;
 eventName: string;
 divisionName?: string;
 roundLabel?: string;
 startsAt: string;
 status: FixtureStatus;
 court?: string;
 venue?: string;
 teamOne: string[];
 teamTwo: string[];
 playerTeam: 1 | 2;
};

export type PlayerUpcomingFixtures = { playerId: string; fixtures: PlayerUpcomingFixture[] };

export type NativeFixtureFields = {
 NativeEventId?: string;
 NativeFixtureId?: string;
 NativeFixtureKind?: FixtureKind;
 NativeFixtureStatus?: FixtureStatus;
 NativeDivisionName?: string;
 NativeRoundLabel?: string;
 NativeProviderEventId?: string;
};

type MatchSide = { Name?: string | null };
type MatchWithFixture = {
 MatchId?: number | string;
 EventUrl?: string | null;
 Info?: NativeFixtureFields & {
  Date?: string | null;
  EventName?: string | null;
  EventUrl?: string | null;
  TournamentId?: number | string | null;
  TeamLeagueId?: number | string | null;
  ClassName?: string | null;
  Challenger?: MatchSide;
  Challenger1?: MatchSide;
  Challenged?: MatchSide;
  Challenged1?: MatchSide;
  Court?: string | null;
  Venue?: string | null;
 };
};

type FixtureResponse = { data: unknown; error?: unknown };
type FixtureRequest = PromiseLike<FixtureResponse> & { abortSignal?: (signal: AbortSignal) => FixtureRequest };
type FixtureClient = {
 rpc(name: 'get_public_player_upcoming_fixtures', args: { p_player_id: string }): FixtureRequest;
};

function record(value: unknown): Record<string, unknown> | null {
 return value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown>
  : null;
}

function exactId(value: unknown) {
 if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value))) return null;
 const id = String(value);
 return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807') ? id : null;
}

function text(value: unknown): value is string {
 return typeof value === 'string' && value.trim().length > 0 && [...value].length <= 300;
}

function names(value: unknown): value is string[] {
 return Array.isArray(value) && value.length >= 1 && value.length <= 2 && value.every(text);
}

function decodeFixture(raw: unknown): PlayerUpcomingFixture {
 const fixture = record(raw);
 if (!fixture) throw new Error('Invalid published player fixture.');
 const { id, kind, eventId, providerEventId, eventName, divisionName, roundLabel, startsAt, status, court, venue,
  teamOne, teamTwo, playerTeam } = fixture;
 if (!text(id) || !/^[a-z\d:_.-]+$/i.test(id) || (kind !== 'tournament' && kind !== 'league')
  || typeof eventId !== 'string' || !exactId(eventId)
  || (providerEventId != null && (typeof providerEventId !== 'string' || !exactId(providerEventId)))
  || !text(eventName) || ![divisionName, roundLabel, court, venue].every(value => value == null || text(value))
  || typeof startsAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(startsAt)
  || !Number.isFinite(Date.parse(startsAt))
  || (status !== 'scheduled' && status !== 'live')
  || !names(teamOne) || !names(teamTwo) || (playerTeam !== 1 && playerTeam !== 2)
  || (kind === 'league' && (teamOne.length !== 1 || teamTwo.length !== 1))) {
  throw new Error('Invalid published player fixture.');
 }
 return { id, kind, eventId, eventName, startsAt, status, teamOne, teamTwo, playerTeam,
  ...(typeof providerEventId === 'string' && { providerEventId }),
  ...(typeof divisionName === 'string' && { divisionName }), ...(typeof roundLabel === 'string' && { roundLabel }),
  ...(typeof court === 'string' && { court }), ...(typeof venue === 'string' && { venue }) };
}

function fixtureIdentity(fixture: PlayerUpcomingFixture) {
 return `4m:${fixture.kind}:${fixture.eventId}:${fixture.id}`;
}

export async function readPlayerUpcomingFixtures(
 client: FixtureClient,
 playerId?: string | number | null,
 signal?: AbortSignal,
): Promise<PlayerUpcomingFixtures | null> {
 const id = exactId(playerId);
 if (!id || signal?.aborted) return null;
 const request = client.rpc('get_public_player_upcoming_fixtures', { p_player_id: id });
 const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
 if (signal?.aborted) return null;
 const code = record(error)?.code;
 if (code === 'PGRST202' || code === '42883') return null;
 if (error) throw new Error('The 4M match schedule could not be loaded.');
 if (data === null) return null;
 const result = record(data);
 const rows = result?.fixtures;
 if (result?.playerId !== id || !Array.isArray(rows) || rows.length > 200) {
  throw new Error('Invalid published player schedule.');
 }
 const fixtures = rows.map(decodeFixture);
 const keys = new Set(fixtures.map(fixtureIdentity));
 if (keys.size !== fixtures.length || fixtures.some((fixture, index) =>
  index > 0 && Date.parse(fixture.startsAt) < Date.parse(fixtures[index - 1].startsAt))) {
  throw new Error('Invalid published player schedule order or identity.');
 }
 return { playerId: id, fixtures };
}

function adaptFixture(fixture: PlayerUpcomingFixture): MatchWithFixture {
 const [myTeam, opponents] = fixture.playerTeam === 1
  ? [fixture.teamOne, fixture.teamTwo] : [fixture.teamTwo, fixture.teamOne];
 return {
  MatchId: fixtureIdentity(fixture),
  Info: {
   EventName: fixture.eventName, Date: fixture.startsAt, Court: fixture.court, Venue: fixture.venue,
   NativeEventId: fixture.eventId, NativeFixtureId: fixture.id, NativeFixtureKind: fixture.kind, NativeFixtureStatus: fixture.status,
   NativeDivisionName: fixture.divisionName, NativeRoundLabel: fixture.roundLabel, NativeProviderEventId: fixture.providerEventId,
   Challenger: { Name: myTeam[0] }, Challenged: { Name: opponents[0] },
   ...(myTeam[1] && { Challenger1: { Name: myTeam[1] } }),
   ...(opponents[1] && { Challenged1: { Name: opponents[1] } }),
  },
 };
}

function providerEvent(match: MatchWithFixture) {
 const info = match.Info;
 const route = [info?.EventUrl, match.EventUrl].find(value => typeof value === 'string' && value.trim());
 const matched = route?.trim().match(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?(tournament|teamleague)\/([1-9]\d*)(?=[/?#]|$)/i);
 if (matched) return [matched[1].toLowerCase() === 'tournament' ? 'tournament' : 'league', matched[2]];
 const tournament = exactId(info?.TournamentId);
 if (tournament) return ['tournament', tournament];
 const league = exactId(info?.TeamLeagueId);
 return league ? ['league', league] : null;
}

export function providerTournamentFixtureId(match: MatchWithFixture): string | null {
 const info = match.Info;
 if (info?.NativeFixtureId || exactId(info?.TeamLeagueId)) return null;
 const urls = [info?.EventUrl, match.EventUrl].filter((url): url is string => typeof url === 'string' && Boolean(url.trim()));
 const id = rankedinTournamentReference(info?.TournamentId, urls[0], true);
 return id && urls.every(url => rankedinTournamentReference(info?.TournamentId, url) === id) ? id : null;
}

export function readUpcomingFixtureHandovers(
 client: Parameters<typeof readTournamentHandovers>[0], existing: MatchWithFixture[], signal?: AbortSignal,
) {
 return readTournamentHandovers(client, existing.flatMap(match => providerTournamentFixtureId(match) ?? []), signal);
}

const normalize = (value: unknown) => typeof value === 'string'
 ? value.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ') : '';

function teams(one: (string | null | undefined)[], two: (string | null | undefined)[]) {
 const sides = [one, two].map(side => side.map(normalize).filter(Boolean).sort().join('\0'));
 return sides.every(Boolean) ? sides.sort() : null;
}

function providerMatchIdentity(match: MatchWithFixture) {
 const info = match.Info;
 const event = providerEvent(match);
 const pair = teams([info?.Challenger?.Name, info?.Challenger1?.Name], [info?.Challenged?.Name, info?.Challenged1?.Name]);
 return event && pair ? JSON.stringify([...event, pair]) : null;
}

function nativeProviderMatchIdentity(fixture: PlayerUpcomingFixture) {
 const pair = teams(fixture.teamOne, fixture.teamTwo);
 return fixture.providerEventId && pair ? JSON.stringify([fixture.kind, fixture.providerEventId, pair]) : null;
}

function matchTime(match: MatchWithFixture) {
 const value = match.Info?.Date;
 if (typeof value !== 'string' || !value.trim()) return Number.POSITIVE_INFINITY;
 const raw = value.trim();
 const local = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
 const date = local
  ? `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}T${(local[4] ?? '0').padStart(2, '0')}:${local[5] ?? '00'}:${local[6] ?? '00'}+02:00`
  : raw;
 const timestamp = Date.parse(date);
 return Number.isFinite(timestamp) ? timestamp : Number.POSITIVE_INFINITY;
}

type Candidate<T> = { items: T[]; byDate: Map<number, number> };

function group<T>(items: T[], keyOf: (item: T) => string | null, timeOf: (item: T) => number) {
 const grouped = new Map<string, Candidate<T>>();
 for (const item of items) {
  const key = keyOf(item);
  if (!key) continue;
  const bucket: Candidate<T> = grouped.get(key) ?? { items: [], byDate: new Map() };
  const time = timeOf(item);
  bucket.items.push(item);
  bucket.byDate.set(time, (bucket.byDate.get(time) ?? 0) + 1);
  grouped.set(key, bucket);
 }
 return grouped;
}

function sameDivision(fixture: PlayerUpcomingFixture, match: MatchWithFixture) {
 const division = normalize(match.Info?.ClassName);
 return !division || !fixture.divisionName || division === normalize(fixture.divisionName);
}

export function mergePlayerUpcomingFixtures<T extends MatchWithFixture>(
 native: PlayerUpcomingFixtures | null,
 existing: T[],
 handovers?: TournamentHandoverResolution,
): (T | MatchWithFixture)[] {
 const visible = excludeProviderTournaments(existing, handovers, providerTournamentFixtureId);
 if (!native?.fixtures.length) return visible;
 const from4M = group(native.fixtures, nativeProviderMatchIdentity, row => Date.parse(row.startsAt));
 const fromProvider = group(visible, providerMatchIdentity, matchTime);
 const nativeIds = new Set(native.fixtures.map(fixtureIdentity));
 const remaining = visible.filter(match => {
  if (match.MatchId != null && nativeIds.has(String(match.MatchId))) return false;
  const key = providerMatchIdentity(match);
  if (!key) return true;
  const local = from4M.get(key);
  const imported = fromProvider.get(key);
  if (!local || !imported) return true;
  // A single exact fixture can move times. Repeated pairings require the same kickoff.
  if (imported.items.length === 1 && local.items.length === 1) return !sameDivision(local.items[0], match);
  const time = matchTime(match);
  if (imported.byDate.get(time) !== 1 || local.byDate.get(time) !== 1) return true;
  return !local.items.some(fixture => Date.parse(fixture.startsAt) === time && sameDivision(fixture, match));
 });
 return [...native.fixtures.map(adaptFixture), ...remaining].sort((a, b) => matchTime(a) - matchTime(b));
}
