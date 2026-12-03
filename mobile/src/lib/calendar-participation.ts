const clubStatuses = ['invitation_received', 'invitation_sent', 'pending', 'approved', 'rostered'] as const;
export type ClubCalendarStatus = typeof clubStatuses[number];

export type CalendarParticipation = {
  eventId: string;
  kind: 'league' | 'tournament';
  status: 'pending' | 'registered';
  paid?: boolean;
  teamName?: string;
  clubStatus?: ClubCalendarStatus;
};

const clubStatusLabels: Record<ClubCalendarStatus, string> = {
  invitation_received: 'Doubles invitation received',
  invitation_sent: 'Awaiting partner',
  pending: 'Entry awaiting review',
  approved: 'Entry approved',
  rostered: 'Club League roster confirmed',
};

export function clubCalendarStatusLabel(status?: ClubCalendarStatus) {
  return status ? clubStatusLabels[status] : null;
}

export function clubCalendarCtaLabel(status: ClubCalendarStatus) {
  if (status === 'rostered') return 'View Club League fixtures';
  if (status === 'invitation_received') return 'Review invitation';
  return 'Check Club League entry';
}

type ParticipationResponse = { data: unknown; error?: unknown };
type ParticipationRequest = PromiseLike<ParticipationResponse> & {
  abortSignal?: (signal: AbortSignal) => ParticipationRequest;
};
type ParticipationClient = {
  rpc(name: 'get_my_calendar_participation'): ParticipationRequest;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function calendarParticipationId(value: unknown): string | null {
  if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value))) return null;
  const id = String(value);
  return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807') ? id : null;
}

function decodeParticipation(raw: unknown): CalendarParticipation {
  const row = record(raw);
  const id = calendarParticipationId(row?.eventId);
  const clubStatus = row?.clubStatus as ClubCalendarStatus | undefined;
  if (!id || typeof row?.eventId !== 'string' || (row.kind !== 'league' && row.kind !== 'tournament')
    || (row.status !== 'registered' && (row.status !== 'pending' || row.kind !== 'league'))
    || (row.paid !== undefined && (typeof row.paid !== 'boolean' || row.kind !== 'tournament'))
    || (row.teamName !== undefined && (typeof row.teamName !== 'string' || !row.teamName.trim()
      || [...row.teamName].length > 300 || row.kind !== 'league'))
    || (clubStatus !== undefined && (!clubStatuses.includes(clubStatus) || row.kind !== 'league'
      || row.status !== (clubStatus === 'rostered' ? 'registered' : 'pending')))) {
    throw new Error('Invalid 4M event participation.');
  }
  return {
    eventId: id, kind: row.kind, status: row.status,
    ...(typeof row.paid === 'boolean' && { paid: row.paid }),
    ...(typeof row.teamName === 'string' && { teamName: row.teamName }),
    ...(clubStatus !== undefined && { clubStatus }),
  };
}

export async function readMyCalendarParticipation(client: ParticipationClient, signal?: AbortSignal): Promise<CalendarParticipation[] | null> {
  if (signal?.aborted) return null;
  const request = client.rpc('get_my_calendar_participation');
  const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
  if (signal?.aborted) return null;
  const code = record(error)?.code;
  if (code === 'PGRST202' || code === '42883') return null;
  if (error) throw new Error('Your 4M event participation could not be loaded.');
  const rows = record(data)?.events;
  if (!Array.isArray(rows)) throw new Error('Invalid 4M event participation.');
  const events = rows.map(decodeParticipation);
  if (new Set(events.map(event => event.eventId)).size !== events.length) {
    throw new Error('Duplicate 4M event participation.');
  }
  return events;
}
