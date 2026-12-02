import type { SupabaseClient } from '@supabase/supabase-js';
import type { NativeClubLeagueSeason } from './club-league-publication';
import { getTeamLeagueGameResult } from './native-team-league-standings';

type ScoreClient = Pick<SupabaseClient, 'auth' | 'rpc'>;
const statuses = ['pending', 'approved', 'declined', 'superseded'] as const;
type ScoreStatus = typeof statuses[number];
export type ClubScoreProposal = { id: string; fixtureId: string; revision: number; sets: number[][] };
export type ClubScoreSubmission = ClubScoreProposal & { status: ScoreStatus };
export type ClubScoreSubmissions = { eventId: string; round: number | null; fixtures: { fixtureId: string; submission: ClubScoreSubmission | null }[] };
export type ClubScoreConfirmations = { eventId: string; round: number | null; submissions: ClubScoreProposal[] };
export type ClubScoreConfirmationReceipt = {
  eventId: string; round: number; seasonRevision: number; submission: ClubScoreProposal & { status: 'approved' };
};

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const eventKey = (value: string) => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const revision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const positiveRevision = (value: unknown): value is number => revision(value) && value > 0;
const missingEndpoint = (code?: string) => code === 'PGRST202' || code === '42883';

export function clubScoreSets(values: readonly (readonly string[])[]): number[][] {
  const rows = values.length === 3 && values[2].length === 2 && values[2].every(value => value.trim() === '')
    ? values.slice(0, 2) : values;
  if (rows.length < 2 || rows.length > 3 || rows.some(row => row.length !== 2 || row.some(value => !/^\d{1,5}$/.test(value.trim())))) {
    throw new Error('Enter both scores for each set played.');
  }
  const sets = rows.map(row => row.map(value => Number(value)));
  if (!getTeamLeagueGameResult(sets)) throw new Error('Enter two set wins for one side using completed padel scores.');
  return sets;
}

export function clubScoreSubmissionStatus(status: ScoreStatus) {
  return {
    pending: 'Awaiting confirmation',
    approved: 'Score published',
    declined: 'Returned by the organiser',
    superseded: 'This submission is closed.',
  }[status];
}

export class ClubScoreSubmissionConflict extends Error {
  readonly code = '40001';
  constructor() { super('This fixture or submission changed. Reload your latest score and try again.'); }
}

function scoreProposal(value: unknown): ClubScoreProposal {
  if (!object(value) || !uuid(value.fixtureId) || !uuid(value.id) || !positiveRevision(value.revision) || !getTeamLeagueGameResult(value.sets)) {
    throw new Error('The score report could not be verified.');
  }
  return { id: value.id, fixtureId: value.fixtureId, revision: value.revision, sets: value.sets as number[][] };
}

function receipt(value: unknown, fixtureId: string): ClubScoreSubmission {
  const proposal = scoreProposal(value);
  if (proposal.fixtureId !== fixtureId || !object(value) || !statuses.includes(value.status as ScoreStatus)) {
    throw new Error('The saved score could not be verified.');
  }
  return { ...proposal, status: value.status as ScoreStatus };
}

async function verifyActor(client: ScoreClient, actorId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Reopen the fixture to continue.');
  const { data, error } = await client.auth.getSession();
  if (signal?.aborted || error || !actorId || data?.session?.user?.id !== actorId) throw new Error('Your account changed. Reopen the fixture to continue.');
}

function rpc(client: ScoreClient, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const query = client.rpc(name, args);
  return signal && typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
}

export async function readOwnClubScoreSubmissions(client: ScoreClient, eventId: string, actorId: string, signal?: AbortSignal): Promise<ClubScoreSubmissions | null> {
  if (!eventKey(eventId)) throw new Error('Open a Club League event to check its scores.');
  await verifyActor(client, actorId, signal);
  const { data, error } = await rpc(client, 'get_my_native_club_score_submissions', { p_event: eventId }, signal);
  await verifyActor(client, actorId, signal);
  if (missingEndpoint(error?.code)) return null;
  if (error) throw new Error('Your score submissions could not be loaded.');
  if (!object(data) || data.eventId !== eventId || !Array.isArray(data.fixtures)
    || (data.round === null ? data.fixtures.length > 0 : !revision(data.round) || data.round < 1)) {
    throw new Error('The Club League score list could not be verified.');
  }
  const fixtureIds = new Set<string>();
  const submissionIds = new Set<string>();
  const fixtures = data.fixtures.map((row: unknown) => {
    if (!object(row) || !uuid(row.fixtureId) || fixtureIds.has(row.fixtureId)) throw new Error('A Club League fixture could not be verified.');
    fixtureIds.add(row.fixtureId);
    const submission = row.submission === null ? null : receipt(row.submission, row.fixtureId);
    if (submission) {
      if (submissionIds.has(submission.id)) throw new Error('A Club League score was returned twice.');
      submissionIds.add(submission.id);
    }
    return { fixtureId: row.fixtureId, submission };
  });
  return { eventId, round: typeof data.round === 'number' ? data.round : null, fixtures };
}

export async function saveOwnClubScoreSubmission(client: ScoreClient, eventId: string, actorId: string,
  fixtureId: string, expectedRevision: number, sets: number[][], signal?: AbortSignal): Promise<ClubScoreSubmission> {
  if (!eventKey(eventId) || !uuid(fixtureId) || !revision(expectedRevision) || !getTeamLeagueGameResult(sets)) {
    throw new Error('Review the fixture and the completed set scores.');
  }
  await verifyActor(client, actorId, signal);
  const { data, error } = await rpc(client, 'save_my_native_club_score_submission', {
    p_event: eventId, p_fixture: fixtureId, p_expected_revision: expectedRevision, p_sets: sets,
  }, signal);
  await verifyActor(client, actorId, signal);
  if (error?.code === '40001') throw new ClubScoreSubmissionConflict();
  if (error) throw new Error('The score could not be submitted. Reload the fixture to check its latest status.');
  const saved = receipt(data, fixtureId);
  if (saved.status !== 'pending' || saved.revision !== expectedRevision + 1 || JSON.stringify(saved.sets) !== JSON.stringify(sets)) {
    throw new Error('Reload the fixture to check whether the score was submitted.');
  }
  return saved;
}

export async function readClubScoreConfirmations(client: ScoreClient, eventId: string, actorId: string, signal?: AbortSignal): Promise<ClubScoreConfirmations | null> {
  if (!eventKey(eventId)) throw new Error('Open a Club League event to check its reported scores.');
  await verifyActor(client, actorId, signal);
  const { data, error } = await rpc(client, 'get_my_native_club_score_confirmations', { p_event: eventId }, signal);
  await verifyActor(client, actorId, signal);
  if (missingEndpoint(error?.code)) return null;
  if (error) throw new Error('Scores from opponents could not be loaded.');
  if (!object(data) || data.eventId !== eventId || !Array.isArray(data.submissions)
    || (data.round === null ? data.submissions.length > 0 : !positiveRevision(data.round))) {
    throw new Error('The scores from opponents could not be verified.');
  }
  const submissions = data.submissions.map(scoreProposal);
  if (new Set(submissions.map(proposal => proposal.id)).size !== submissions.length) {
    throw new Error('A reported score was returned twice.');
  }
  return { eventId, round: typeof data.round === 'number' ? data.round : null, submissions };
}

export async function confirmClubScoreSubmission(client: ScoreClient, eventId: string, actorId: string, round: number,
  proposal: ClubScoreProposal, signal?: AbortSignal): Promise<ClubScoreConfirmationReceipt> {
  if (!eventKey(eventId) || !positiveRevision(round)) throw new Error('Open the current Club League round to confirm this score.');
  const report = scoreProposal(proposal);
  await verifyActor(client, actorId, signal);
  const { data, error } = await rpc(client, 'confirm_my_native_club_score_submission', {
    p_event: eventId, p_fixture: report.fixtureId, p_submission: report.id, p_expected_revision: report.revision,
  }, signal);
  await verifyActor(client, actorId, signal);
  if (error?.code === '40001') throw new ClubScoreSubmissionConflict();
  if (error) throw new Error('The score could not be confirmed. Reload the fixture to check its latest status.');
  if (!object(data) || data.eventId !== eventId || data.round !== round || !positiveRevision(data.seasonRevision)) {
    throw new Error('Reload the fixture to check whether the score was confirmed.');
  }
  const confirmed = receipt(data.submission, report.fixtureId);
  if (confirmed.id !== report.id || confirmed.status !== 'approved' || confirmed.revision !== report.revision + 1
    || JSON.stringify(confirmed.sets) !== JSON.stringify(report.sets)) {
    throw new Error('Reload the fixture to check whether the score was confirmed.');
  }
  return { eventId, round, seasonRevision: data.seasonRevision, submission: { ...confirmed, status: 'approved' } };
}

export function isConfirmedClubScorePublished(season: NativeClubLeagueSeason | null, confirmation: ClubScoreConfirmationReceipt) {
  if (!season || season.eventId !== confirmation.eventId || season.revision < confirmation.seasonRevision) return false;
  const round = season.rounds.find(item => item.number === confirmation.round);
  const match = round?.pools.flatMap(pool => pool.fixtures).find(fixture => fixture.id === confirmation.submission.fixtureId);
  const official = match?.sets?.map(set => [set.home, set.away]);
  return match?.status === 'played' && Boolean(getTeamLeagueGameResult(official))
    && (season.revision > confirmation.seasonRevision || JSON.stringify(official) === JSON.stringify(confirmation.submission.sets));
}
