import type { SupabaseClient } from '@supabase/supabase-js';

type RegistrationClient = Pick<SupabaseClient, 'auth' | 'rpc'>;
export type ClubRegistration = { eventId: string; round: number; entrySize: 1 | 2; open: boolean };
export type ClubRegistrationPlayer = { id: string; name: string };
export type ClubRegistrationAction = 'request' | 'accept' | 'decline' | 'withdraw';
const statuses = ['invited', 'pending', 'approved', 'declined', 'withdrawn'] as const;
type RequestStatus = typeof statuses[number];
export type ClubRegistrationRequest = {
  id: string; revision: number; status: RequestStatus; inviterId: string; players: ClubRegistrationPlayer[];
};
export type ClubRegistrationReceipt = {
  eventId: string; round: number; signupRevision: number; playerId: string; rostered: boolean; request: ClubRegistrationRequest | null;
};

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const key = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function call(client: RegistrationClient, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Reopen registration to continue.');
  const result = client.rpc(name, args);
  return signal && typeof result.abortSignal === 'function' ? result.abortSignal(signal) : result;
}

async function requireActor(client: RegistrationClient, actorId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Reopen registration to continue.');
  const { data, error } = await client.auth.getSession();
  if (signal?.aborted || error || !actorId || data?.session?.user?.id !== actorId) {
    throw new Error('Your account changed. Reopen registration to continue.');
  }
}

function player(value: unknown): ClubRegistrationPlayer {
  if (!record(value) || !key(value.id) || typeof value.name !== 'string'
      || !value.name.trim() || value.name.length > 300 || /[\u0000-\u001f\u007f]/.test(value.name)) {
    throw new Error('A Club League player could not be verified.');
  }
  return { id: value.id, name: value.name };
}

function readRequest(value: unknown) {
  if (!record(value) || !uuid(value.id) || !positive(value.revision) || !key(value.inviterId)
    || !statuses.includes(value.status as RequestStatus) || !Array.isArray(value.players)
    || value.players.length < 1 || value.players.length > 2 || (value.status === 'invited' && value.players.length !== 2)) {
    throw new Error('Your Club League request could not be verified.');
  }
  const players = value.players.map(player);
  if (new Set(players.map(person => person.id)).size !== players.length || !players.some(person => person.id === value.inviterId)) {
    throw new Error('Your Club League entry could not be verified.');
  }
  return { id: value.id, revision: value.revision, status: value.status as RequestStatus, inviterId: value.inviterId, players };
}

function readReceipt(value: unknown, eventId: string): ClubRegistrationReceipt {
  if (!record(value) || value.eventId !== eventId || !positive(value.round) || !positive(value.signupRevision)
    || !key(value.playerId) || typeof value.rostered !== 'boolean') {
    throw new Error('Your Club League registration could not be verified.');
  }
  const request = value.request === null ? null : readRequest(value.request);
  if (request && !request.players.some(person => person.id === value.playerId)) {
    throw new Error('The request does not include your Club League entry.');
  }
  return { eventId, round: value.round, signupRevision: value.signupRevision, playerId: value.playerId, rostered: value.rostered, request };
}

export function clubRegistrationActions(receipt: ClubRegistrationReceipt | null, registration: ClubRegistration): ClubRegistrationAction[] {
  if (!receipt || receipt.eventId !== registration.eventId || receipt.round !== registration.round) return [];
  const { request, playerId, rostered } = receipt;
  if (rostered) return [];
  if (!request || request.status === 'declined' || request.status === 'withdrawn') return registration.open ? ['request'] : [];
  if (request.status === 'invited') return request.inviterId === playerId ? ['withdraw'] : ['accept', 'decline'];
  if (request.status === 'pending') return ['withdraw'];
  return [];
}

export function clubRegistrationStatus(receipt: ClubRegistrationReceipt | null, registration: ClubRegistration): string {
  if (!receipt || receipt.eventId !== registration.eventId || receipt.round !== registration.round) return '';
  if (receipt.rostered) return 'You’re in the round roster.';
  const request = receipt.request;
  if (!request) return '';
  switch (request.status) {
    case 'invited': return request.inviterId === receipt.playerId ? 'Waiting for your partner to accept.' : 'You’ve been invited to play doubles.';
    case 'pending': return registration.entrySize === 2 && request.players.length === 1
      ? 'The organiser will help find a partner.' : 'Awaiting organiser review.';
    case 'approved': return 'Approved. The organiser will place you in a pool.';
    case 'declined': return 'This entry request was declined.';
    case 'withdrawn': return 'This entry request was withdrawn.';
  }
}

export async function readPublicClubRegistration(client: RegistrationClient, eventId: string, signal?: AbortSignal): Promise<ClubRegistration | null> {
  if (!key(eventId)) throw new Error('Choose a Club League event.');
  const { data, error } = await call(client, 'get_public_native_club_league_registration', { p_event: eventId }, signal);
  if (signal?.aborted) throw new Error('Reopen registration to continue.');
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw new Error('Club League registration could not be loaded.');
  if (data === null) return null;
  if (!record(data) || data.eventId !== eventId || !positive(data.round)
    || (data.entrySize !== 1 && data.entrySize !== 2) || typeof data.open !== 'boolean') {
    throw new Error('Club League registration could not be verified.');
  }
  return { eventId, round: data.round, entrySize: data.entrySize, open: data.open };
}

export async function readMyClubRegistration(client: RegistrationClient, eventId: string, actorId: string,
  signal?: AbortSignal): Promise<ClubRegistrationReceipt | null> {
  if (!key(eventId)) throw new Error('Choose a Club League event.');
  await requireActor(client, actorId, signal);
  const { data, error } = await call(client, 'get_my_native_club_league_registration', { p_event: eventId }, signal);
  await requireActor(client, actorId, signal);
  if (error) throw new Error('Your Club League request could not be loaded.');
  return data === null ? null : readReceipt(data, eventId);
}

export async function findClubRegistrationPartners(client: RegistrationClient, registration: ClubRegistration, actorId: string,
  query: string, signal?: AbortSignal): Promise<ClubRegistrationPlayer[]> {
  const name = query.trim();
  if (!key(registration.eventId) || !positive(registration.round) || registration.entrySize !== 2 || !registration.open
    || name.length < 2 || name.length > 80) return [];
  await requireActor(client, actorId, signal);
  const { data, error } = await call(client, 'search_native_club_league_partners', {
    p_event: registration.eventId, p_round: registration.round, p_query: name,
  }, signal);
  await requireActor(client, actorId, signal);
  if (error || !Array.isArray(data) || data.length > 25) throw new Error('Partner search could not be loaded.');
  const players = data.map(player);
  if (new Set(players.map(person => person.id)).size !== players.length) throw new Error('Partner search could not be verified.');
  return players;
}

export async function saveClubRegistration(client: RegistrationClient, registration: ClubRegistration, receipt: ClubRegistrationReceipt,
  actorId: string, action: ClubRegistrationAction, partnerId: string | null, signal?: AbortSignal): Promise<ClubRegistrationReceipt> {
  const current = receipt.request;
  if (!clubRegistrationActions(receipt, registration).includes(action)
    || (partnerId !== null && (action !== 'request' || registration.entrySize !== 2 || !key(partnerId) || partnerId === receipt.playerId))) {
    throw new Error('Review your latest Club League request before continuing.');
  }
  await requireActor(client, actorId, signal);
  const { data, error } = await call(client, 'save_my_native_club_league_registration', {
    p_event: registration.eventId, p_round: registration.round, p_expected_signup_revision: receipt.signupRevision,
    p_request: current?.id ?? null, p_expected_revision: current?.revision ?? 0, p_action: action, p_partner: partnerId,
  }, signal);
  await requireActor(client, actorId, signal);
  if (error?.code === '40001') throw new Error('Your request or round changed. Reload your request and review it again.');
  if (error) throw new Error('Your Club League request could not be saved. Reload to check its latest status.');
  const saved = readReceipt(data, registration.eventId);
  const confirmed = saved.request;
  const status = { request: partnerId ? 'invited' : 'pending', accept: 'pending', decline: 'declined', withdraw: 'withdrawn' }[action];
  const expectedPlayers = action === 'request' ? [receipt.playerId, ...(partnerId ? [partnerId] : [])] : current?.players.map(person => person.id);
  const matches = confirmed && expectedPlayers && confirmed.players.length === expectedPlayers.length
    && confirmed.players.every(person => expectedPlayers.includes(person.id));
  if (!confirmed || saved.round !== receipt.round || saved.signupRevision !== receipt.signupRevision || saved.playerId !== receipt.playerId
    || saved.rostered || confirmed.status !== status || !matches
    || confirmed.inviterId !== (action === 'request' ? receipt.playerId : current?.inviterId)
    || (confirmed.id === current?.id ? confirmed.revision !== current.revision + 1 : action !== 'request' || confirmed.revision !== 1)) {
    throw new Error('Reload your Club League request to verify whether it was saved.');
  }
  return saved;
}
