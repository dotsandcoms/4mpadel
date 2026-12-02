import type { SupabaseClient } from '@supabase/supabase-js';

type ProposalClient = Pick<SupabaseClient, 'auth' | 'rpc'>;
export type ClubTimeProposal = {
  fixtureId: string; revision: number; startsAt: string; status: 'pending' | 'agreed'; fromMySide: boolean;
};
export type ClubTimeProposals = {
  eventId: string; round: number | null; seasonRevision: number;
  fixtures: { fixtureId: string; revision: number; proposal: ClubTimeProposal | null }[];
};
type ClubTimeReceipt = {
  eventId: string; round: number; seasonRevision: number; proposal: ClubTimeProposal;
};

const SAST_OFFSET = 2 * 60 * 60 * 1000;
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;
const timeFormat = /^\d{2}:\d{2}$/;
const instantFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const fixtureKey = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const eventKey = (value: string) => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const revision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const positive = (value: unknown): value is number => revision(value) && value > 0;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const formatter = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short',
  year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function clubProposalStart(date: string, time: string): string | null {
  if (!dateFormat.test(date) || !timeFormat.test(time)) return null;
  const fields = `${date}T${time}`;
  const local = new Date(`${fields}:00.000Z`);
  if (!Number.isFinite(local.getTime()) || local.toISOString().slice(0, 16) !== fields) return null;
  return new Date(local.getTime() - SAST_OFFSET).toISOString();
}

function instant(value: unknown): value is string {
  return typeof value === 'string' && instantFormat.test(value)
    && clubProposalStart(value.slice(0, 10), value.slice(11, 16)) !== null
    && Number.isFinite(Date.parse(value));
}

export function clubProposalFields(startsAt: string) {
  if (!instant(startsAt)) return { date: '', time: '' };
  const local = new Date(Date.parse(startsAt) + SAST_OFFSET).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
}

export function clubProposalTime(startsAt: string) {
  return instant(startsAt) ? `${formatter.format(Date.parse(startsAt))} SAST` : '';
}

export function clubTimeProposalStatus(proposal: ClubTimeProposal) {
  if (proposal.status === 'agreed') return 'Time agreed · court pending';
  return proposal.fromMySide ? 'Awaiting opponents' : 'Time proposed by opponents';
}

export class ClubTimeProposalDateError extends Error {
  constructor() { super('Choose a date within this Club League event.'); }
}

function proposalReceipt(value: unknown): ClubTimeProposal {
  if (!object(value) || !fixtureKey(value.fixtureId) || !positive(value.revision) || !instant(value.startsAt)
      || (value.status !== 'pending' && value.status !== 'agreed') || typeof value.fromMySide !== 'boolean') {
    throw new Error('The match-time proposal could not be verified.');
  }
  return { fixtureId: value.fixtureId, revision: value.revision, startsAt: value.startsAt, status: value.status, fromMySide: value.fromMySide };
}

async function verifyActor(client: ProposalClient, actorId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Reopen the fixture to continue.');
  const { data, error } = await client.auth.getSession();
  if (signal?.aborted || error || !actorId || data?.session?.user?.id !== actorId) {
    throw new Error('Your account changed. Reopen the fixture to continue.');
  }
}

function request(client: ProposalClient, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const query = client.rpc(name, args);
  return signal && typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
}

export async function readClubTimeProposals(client: ProposalClient, eventId: string, actorId: string,
  signal?: AbortSignal): Promise<ClubTimeProposals | null> {
  if (!eventKey(eventId)) throw new Error('Open a Club League event to check its match times.');
  await verifyActor(client, actorId, signal);
  const { data, error } = await request(client, 'get_my_native_club_time_proposals', { p_event: eventId }, signal);
  await verifyActor(client, actorId, signal);
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw new Error('Match-time proposals could not be loaded.');
  if (!object(data) || data.eventId !== eventId || !Array.isArray(data.fixtures) || !revision(data.seasonRevision)
    || (data.round === null ? data.fixtures.length > 0 : !positive(data.round) || !positive(data.seasonRevision))) {
    throw new Error('The match-time proposals could not be verified.');
  }
  const seen = new Set<string>();
  const fixtures = data.fixtures.map((row: unknown) => {
    if (!object(row) || !fixtureKey(row.fixtureId) || !revision(row.revision) || seen.has(row.fixtureId)) {
      throw new Error('A match-time proposal could not be verified.');
    }
    seen.add(row.fixtureId);
    const proposal = row.proposal === null ? null : proposalReceipt(row.proposal);
    if (proposal && (proposal.fixtureId !== row.fixtureId || proposal.revision !== row.revision)) {
      throw new Error('The proposal no longer matches the fixture.');
    }
    return { fixtureId: row.fixtureId, revision: row.revision, proposal };
  });
  return { eventId, round: data.round as number | null, seasonRevision: data.seasonRevision, fixtures };
}

export async function saveClubTimeProposal(client: ProposalClient, eventId: string, actorId: string, round: number,
  seasonRevision: number, fixtureId: string, expectedRevision: number, action: 'propose' | 'agree',
  startsAt: string | null, signal?: AbortSignal): Promise<ClubTimeReceipt> {
  if (!eventKey(eventId) || !positive(round) || !positive(seasonRevision) || !fixtureKey(fixtureId) || !revision(expectedRevision)
    || (action === 'propose' ? !instant(startsAt) : action !== 'agree' || startsAt !== null || !positive(expectedRevision))) {
    throw new Error('Review the fixture and its proposed time.');
  }
  await verifyActor(client, actorId, signal);
  const { data, error } = await request(client, 'save_my_native_club_time_proposal', {
    p_event: eventId, p_fixture: fixtureId, p_expected_revision: expectedRevision,
    p_expected_season_revision: seasonRevision, p_action: action, p_starts_at: startsAt,
  }, signal);
  await verifyActor(client, actorId, signal);
  if (error?.code === '40001') throw new Error('This match or proposed time changed. Reload the match time and review it again.');
  if (error?.code === '22023' && error.message === 'Choose a date within this Club League event.') throw new ClubTimeProposalDateError();
  if (error) throw new Error('The match time could not be saved. Reload to check the latest proposal.');
  const reload = 'Reload the match time to check whether your response was saved.';
  if (!object(data) || data.eventId !== eventId || data.round !== round || data.seasonRevision !== seasonRevision) throw new Error(reload);
  const proposal = proposalReceipt(data.proposal);
  if (proposal.fixtureId !== fixtureId || proposal.revision !== expectedRevision + 1
    || (action === 'propose' ? proposal.status !== 'pending' || !proposal.fromMySide || Date.parse(proposal.startsAt) !== Date.parse(startsAt ?? '')
      : proposal.status !== 'agreed' || proposal.fromMySide)) throw new Error(reload);
  return { eventId, round, seasonRevision, proposal };
}
