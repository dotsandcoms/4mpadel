import { publicNativeLeagueEventKey, type LeagueEvent } from './native-team-league';
import { supabase } from './supabase';

export type LeagueRegistration = { eventId: string; open: boolean; teams: { id: string; name: string }[] };
export type LeagueSignupCheck = { kind: 'legacy' | 'unavailable' }
  | { kind: 'club'; eventId: string }
  | { kind: 'configured'; registration: LeagueRegistration };
const statuses = ['none', 'pending', 'approved', 'declined', 'withdrawn', 'rostered'] as const;
type RegistrationStatus = typeof statuses[number];
export type LeagueRequest = { eventId: string; status: RegistrationStatus; teamId: string | null; revision: number };
export type LeagueRequestAction = 'request' | 'withdraw';

const teamKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sameEvent = (id: unknown, eventId: string) => (typeof id === 'number' || typeof id === 'string') && String(id) === eventId;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export async function readPublicLeagueRegistration(event: LeagueEvent): Promise<LeagueSignupCheck> {
  const eventId = publicNativeLeagueEventKey(event);
  if (!eventId) return { kind: 'legacy' };
  try {
    const { data, error } = await supabase.rpc('get_public_native_team_league_registration', { p_event: eventId });
    if (error?.code === 'PGRST202' || error?.code === '42883') return { kind: 'legacy' };
    if (error) return { kind: 'unavailable' };
    if (data === null) return { kind: 'legacy' };
    if (!record(data) || !sameEvent(data.eventId, eventId) || typeof data.open !== 'boolean' || !Array.isArray(data.teams)) return { kind: 'unavailable' };
    if (data.format !== undefined) {
      return data.format === 'club' && data.open === false && data.teams.length === 0
        ? { kind: 'club', eventId } : { kind: 'unavailable' };
    }
    const ids = new Set<string>(), teams: LeagueRegistration['teams'] = [];
    for (const team of data.teams) {
      if (!record(team) || typeof team.id !== 'string' || !teamKey.test(team.id) || ids.has(team.id)
        || typeof team.name !== 'string' || !team.name.trim()) return { kind: 'unavailable' };
      ids.add(team.id);
      teams.push({ id: team.id, name: team.name });
    }
    if (data.open && !teams.length) return { kind: 'unavailable' };
    return { kind: 'configured', registration: { eventId, open: data.open, teams } };
  } catch {
    return { kind: 'unavailable' };
  }
}

function readRequest(data: unknown, eventId: string): LeagueRequest {
  if (!record(data) || !sameEvent(data.eventId, eventId)
    || !statuses.includes(data.status as RegistrationStatus)
    || typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 0
    || (data.status === 'none' ? data.teamId !== null || data.revision !== 0
      : typeof data.teamId !== 'string' || !teamKey.test(data.teamId) || (data.status !== 'rostered' && data.revision < 1))) {
    throw new Error('Your team request could not be confirmed. Check your latest status.');
  }
  return { eventId, status: data.status as RegistrationStatus, teamId: typeof data.teamId === 'string' ? data.teamId : null, revision: data.revision };
}

async function requireActor(actorId: string, signal: AbortSignal) {
  if (signal.aborted) throw new Error('This request is no longer active.');
  const { data, error } = await supabase.auth.getSession();
  if (error || signal.aborted || data.session?.user.id !== actorId) throw new Error('Your account changed. Sign in to review your team request.');
}

export async function fetchMyLeagueRequest(registration: LeagueRegistration, actorId: string, signal: AbortSignal): Promise<LeagueRequest | null> {
  await requireActor(actorId, signal);
  const { data, error } = await supabase.rpc('get_my_native_team_league_registration', { p_event: registration.eventId }).abortSignal(signal);
  await requireActor(actorId, signal);
  if (error) throw new Error('Could not load your team request. Please try again.');
  return data === null ? null : readRequest(data, registration.eventId);
}

export function canRequestLeagueTeam(registration: LeagueRegistration, request: LeagueRequest) {
  return request.eventId === registration.eventId && registration.open
    && ['none', 'declined', 'withdrawn'].includes(request.status) && registration.teams.length > 0;
}

export async function saveMyLeagueRequest(registration: LeagueRegistration, request: LeagueRequest, actorId: string,
  action: LeagueRequestAction, teamId: string | null, signal: AbortSignal): Promise<LeagueRequest> {
  const requesting = action === 'request';
  if (request.eventId !== registration.eventId || (requesting
    ? !canRequestLeagueTeam(registration, request) || !registration.teams.some(team => team.id === teamId)
    : request.status !== 'pending' || teamId !== null)) throw new Error('Check your latest team request before making changes.');
  await requireActor(actorId, signal);
  const { data, error } = await supabase.rpc('save_my_native_team_league_registration', {
    p_event: registration.eventId, p_team: teamId, p_expected_revision: request.revision, p_action: action,
  }).abortSignal(signal);
  await requireActor(actorId, signal);
  if (error) throw new Error(error.code === '40001' ? 'Your request changed. Check your latest status before trying again.'
    : 'This team request could not be saved. Check your latest status.');
  const saved = readRequest(data, registration.eventId);
  if (saved.revision !== request.revision + 1 || (requesting ? saved.status !== 'pending' || saved.teamId !== teamId
    : saved.status !== 'withdrawn' || saved.teamId !== request.teamId)) {
    throw new Error('Your team request could not be confirmed. Check your latest status.');
  }
  return saved;
}
