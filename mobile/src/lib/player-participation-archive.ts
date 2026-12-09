const PAGE_SIZE = 100;
const MAX_EVENTS = 10000;
const archiveRpc = 'get_public_player_rankedin_participation';

type ArchiveResponse = { data: unknown; error?: unknown };
type ArchiveRequest = PromiseLike<ArchiveResponse> & { abortSignal?: (signal: AbortSignal) => ArchiveRequest };
type ArchiveClient = {
  rpc(name: typeof archiveRpc, args: { p_player_id: string; p_rankedin_id: string; p_offset: number; p_limit: number }): ArchiveRequest;
};

export type ArchivedParticipationEvent = {
  providerId: string;
  kind: 'tournament' | 'teamleague' | 'clubleague';
  name: string;
  startDate: string;
  endDate: string | null;
  poolId?: string;
  calendarId?: string;
};

export type ArchivedPlayerParticipation = {
  providerPlayerId: string;
  snapshotId: string;
  projectionId: string;
  updatedAt: string;
  total: number;
  events: ArchivedParticipationEvent[];
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function exactId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
    && (value.length < 19 || value <= '9223372036854775807');
}

function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function decodeEvent(value: unknown): ArchivedParticipationEvent | null {
  const row = record(value);
  if (!row) return null;
  const { providerId, kind, name, startDate, endDate, poolId, calendarId } = row;
  if (!exactId(providerId)
    || (kind !== 'tournament' && kind !== 'teamleague' && kind !== 'clubleague')
    || typeof name !== 'string' || !name.trim() || [...name].length > 300
    || !calendarDate(startDate) || (endDate != null && (!calendarDate(endDate) || endDate < startDate))
    || (poolId != null && !exactId(poolId)) || (calendarId != null && !exactId(calendarId))) return null;
  return { providerId, kind, name, startDate, endDate: endDate ?? null,
    ...(poolId != null && { poolId }), ...(calendarId != null && { calendarId }) };
}

export async function readArchivedPlayerParticipation(
  client: ArchiveClient, playerId?: string | number | null, linkedId?: string | null, signal?: AbortSignal,
): Promise<ArchivedPlayerParticipation | null> {
  const id = typeof playerId === 'number' && Number.isSafeInteger(playerId) ? String(playerId) : playerId;
  const rankedinId = linkedId?.trim().toUpperCase();
  if (!exactId(id) || !rankedinId || !/^R\d{9}$/.test(rankedinId)) return null;

  let edition: ArchivedPlayerParticipation | null = null;
  const events: ArchivedParticipationEvent[] = [];
  const identities = new Set<string>();
  try {
    for (let offset = 0; !edition || offset < edition.total; offset += PAGE_SIZE) {
      if (signal?.aborted) return null;
      const request = client.rpc(archiveRpc, {
        p_player_id: id, p_rankedin_id: rankedinId, p_offset: offset, p_limit: PAGE_SIZE,
      });
      const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
      const page = record(data);
      if (signal?.aborted || error || !page || page.source !== 'archive' || page.coverage !== 'complete-provider-feed'
        || page.playerId !== id || page.rankedinId !== rankedinId) return null;
      const { providerPlayerId, snapshotId, projectionId, updatedAt, total } = page;
      if (!exactId(providerPlayerId)
        || typeof snapshotId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(snapshotId)
        || typeof projectionId !== 'string' || !/^[0-9a-f]{32}$/.test(projectionId)
        || typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))
        || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || total > MAX_EVENTS
        || !Array.isArray(page.events) || page.events.length !== Math.min(PAGE_SIZE, total - offset)
        || (edition && (edition.providerPlayerId !== providerPlayerId || edition.snapshotId !== snapshotId
          || edition.projectionId !== projectionId || edition.updatedAt !== updatedAt || edition.total !== total))) return null;

      for (const raw of page.events) {
        const event = decodeEvent(raw);
        if (!event) return null;
        const key = `${event.kind}:${event.providerId}`;
        if (identities.has(key)) return null;
        identities.add(key);
        events.push(event);
      }
      edition ??= { providerPlayerId, snapshotId, projectionId, updatedAt, total, events };
    }
  } catch {
    return null;
  }
  return edition;
}
