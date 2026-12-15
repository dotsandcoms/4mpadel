type MovedTournament = { status: 'moved'; eventId: string; slug: string | null };
export type TournamentHandover = MovedTournament | { status: 'unavailable' };
export type TournamentHandoverResolution = { handovers: Map<string, TournamentHandover>; unverified: Set<string> };

type HandoverResponse = { data: unknown; error?: unknown };
type HandoverRequest = PromiseLike<HandoverResponse> & { abortSignal?: (signal: AbortSignal) => HandoverRequest };
type HandoverClient = { rpc?: (method: string, args: Record<string, unknown>) => HandoverRequest };

const batchMethod = 'get_public_event_competition_handovers';
const singleMethod = 'get_public_event_competition_handover';
const rankedinTournament = /^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?tournament\/([1-9]\d{0,18})(?=[/?#]|$)/i;

function exactId(value: unknown) {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value))) return null;
  const id = String(value);
  return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807') ? id : null;
}

export function rankedinTournamentReference(id: unknown, url: unknown, knownTournament = false): string | null {
  const explicit = id == null ? null : exactId(id);
  if (id != null && explicit === null) return null;
  if (typeof url === 'string' && url.trim()) {
    const linked = exactId(rankedinTournament.exec(url.trim())?.[1]);
    return linked && (!explicit || explicit === linked) ? linked : null;
  }
  return knownTournament ? explicit : null;
}

export function providerParticipationTournamentId(row: { id?: unknown; providerUrl?: unknown; providerType?: unknown }): string | null {
  const kind = String(row.providerType ?? '');
  if (kind === '2' || kind === '3') return null;
  return rankedinTournamentReference(row.id, row.providerUrl, kind === '4');
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function decodeHandover(value: unknown): TournamentHandover | null {
  const row = record(value);
  if (row?.status === 'unavailable') return { status: 'unavailable' };
  if (row?.status !== 'moved' || typeof row.eventId !== 'string' || !exactId(row.eventId)
    || (row.slug !== null && (typeof row.slug !== 'string' || !row.slug.trim()))) return null;
  return { status: 'moved', eventId: row.eventId, slug: row.slug };
}

function isMissing(error: unknown, method: string) {
  const details = record(error);
  return details?.code === 'PGRST202' || (details?.code === '42883'
    && typeof details.message === 'string' && details.message.includes(method) && details.message.includes('does not exist'));
}

export async function readTournamentHandover(client: HandoverClient, providerId: string, signal?: AbortSignal) {
  if (!client.rpc || exactId(providerId) !== providerId) return null;
  try {
    if (signal?.aborted) return { status: 'unavailable' } as const;
    const request = client.rpc(singleMethod, { p_provider_id: providerId });
    const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
    if (signal?.aborted) return { status: 'unavailable' } as const;
    if (isMissing(error, singleMethod) || (!error && data === null)) return null;
    if (!error) return decodeHandover(data) ?? { status: 'unavailable' } as const;
  } catch {
    // Without a verified answer, an old bookmark cannot safely choose a source.
  }
  return { status: 'unavailable' } as const;
}

export function isPublicMovedTournament(value: unknown, eventId: string): boolean {
  const event = record(value);
  if (!event) return false;
  const rowId = exactId(event.event_id_text ?? event.id);
  const status = String(event.event_status ?? '').trim().toLowerCase();
  return rowId === eventId && event.is_manual === true && event.is_visible !== false
    && !event.is_league && !event.is_quick_event && event.cancelled_at == null
    && !event.rankedin_id && !event.rankedin_url
    && !['draft', 'pending', 'private', 'unlisted', 'withdrawn', 'cancelled', 'canceled', 'archived'].includes(status)
    && (event.registration_access ?? 'public') === 'public'
    && (event.sanction_status ?? 'approved') === 'approved';
}

type ProviderFixture = {
  EventUrl?: unknown;
  Info?: { EventUrl?: unknown; TournamentId?: unknown; TeamLeagueId?: unknown;
    NativeFixtureId?: unknown; NativeEventId?: unknown; ArchivedTournamentResult?: unknown };
};

export function providerTournamentFixtureId(match: ProviderFixture) {
  const info = match.Info;
  if (info?.NativeFixtureId || info?.NativeEventId || info?.ArchivedTournamentResult || exactId(info?.TeamLeagueId)) return null;
  const urls = [info?.EventUrl, match.EventUrl].filter((url): url is string => typeof url === 'string' && Boolean(url.trim()));
  const id = rankedinTournamentReference(info?.TournamentId, urls[0], true);
  return id && urls.every(url => rankedinTournamentReference(info?.TournamentId, url) === id) ? id : null;
}

export async function keepCurrentProviderFixtures<T extends ProviderFixture>(
  client: HandoverClient, fixtures: T[], signal?: AbortSignal,
): Promise<T[]> {
  const handovers = await readTournamentHandovers(client, fixtures.flatMap(match => providerTournamentFixtureId(match) ?? []), signal);
  return signal?.aborted ? [] : excludeProviderTournaments(fixtures, handovers, providerTournamentFixtureId);
}

export async function readTournamentHandovers(
  client: HandoverClient, providerIds: Iterable<string>, signal?: AbortSignal,
): Promise<TournamentHandoverResolution> {
  const ids = [...new Set([...providerIds].filter(exactId))];
  const handovers = new Map<string, TournamentHandover>();
  const unverified = new Set<string>();
  if (!client.rpc || !ids.length) return { handovers, unverified };

  const request = async (method: string, args: Record<string, unknown>): Promise<HandoverResponse> => {
    try {
      if (signal?.aborted) throw new Error('The tournament lookup was cancelled.');
      const pending = client.rpc!(method, args);
      const response = await (signal && pending.abortSignal ? pending.abortSignal(signal) : pending);
      if (signal?.aborted) throw new Error('The tournament lookup was cancelled.');
      return response;
    } catch (error) {
      return { data: null, error: error || new Error('The tournament lookup failed.') };
    }
  };
  const acceptSingle = (id: string, response: HandoverResponse) => {
    if (!response.error && response.data === null) return;
    const receipt = !response.error && decodeHandover(response.data);
    if (receipt) handovers.set(id, receipt);
    else unverified.add(id);
  };

  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    const { data, error } = await request(batchMethod, { p_provider_ids: batch });
    if (offset === 0 && isMissing(error, batchMethod)) {
      const first = await request(singleMethod, { p_provider_id: ids[0] });
      if (isMissing(first.error, singleMethod)) break;
      acceptSingle(ids[0], first);
      // During deployment, installations with the original endpoint can still verify each exact event.
      for (let index = 1; index < ids.length; index += 12) {
        await Promise.all(ids.slice(index, index + 12).map(async id => {
          acceptSingle(id, await request(singleMethod, { p_provider_id: id }));
        }));
      }
      break;
    }
    const receipt = !error && record(data);
    if (!receipt || Object.keys(receipt).some(id => !batch.includes(id))) {
      batch.forEach(id => unverified.add(id));
      continue;
    }
    for (const [id, value] of Object.entries(receipt)) {
      const handover = decodeHandover(value);
      if (handover) handovers.set(id, handover);
      else unverified.add(id);
    }
  }
  return { handovers, unverified };
}

export function excludeProviderTournaments<T>(
  items: T[], resolution: TournamentHandoverResolution | undefined, getTournamentId: (item: T) => string | null,
): T[] {
  if (!resolution || (!resolution.handovers.size && !resolution.unverified.size)) return items;
  return items.filter(item => {
    const id = getTournamentId(item);
    return !id || (!resolution.handovers.has(id) && !resolution.unverified.has(id));
  });
}
