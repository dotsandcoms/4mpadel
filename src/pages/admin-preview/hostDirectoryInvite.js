import { hostWithdrawalDivision } from './hostEntryPayments.js';
import { isTournamentEntryOpen } from './hostTournamentEntries.js';
import { isAvailableSolo } from '../../utils/pairEventEntries.js';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const numericId = value => /^[1-9]\d{0,18}$/.test(String(value ?? ''));
const token = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hasText = value => typeof value === 'string' && Boolean(value.trim());
const deliveryStates = new Set(['sent', 'pending', 'simulated', 'needs_review']);

export function hostDirectoryInviteDivision(event, registration, registrations, divisions, draws) {
  if (!isAvailableSolo(registration, registrations, divisions)) return null;
  const division = hostWithdrawalDivision(event, [registration], divisions, draws);
  return isTournamentEntryOpen(division, event?.registration_closes_at) ? division : null;
}

export class HostDirectoryInviteUnconfirmed extends Error {
  constructor() {
    super('4M could not confirm whether the partner entry was saved.');
  }
}

function scopedArgs({ event, scopeId, session, registration }) {
  if (!numericId(event?.id) || !uuid(event.organisation_id) || scopeId !== 'org:' + event.organisation_id
    || !session?.user?.id || (registration && (!uuid(registration.id) || String(registration.event_id) !== String(event.id)))) {
    throw new Error('Open the entry in the hosting organisation workspace.');
  }
  return { p_event: String(event.id), p_organisation: event.organisation_id,
    ...(registration && { p_registration: registration.id }) };
}

function checkCurrent({ signal, isCurrent }) {
  if (signal?.aborted || isCurrent?.() === false) throw new Error('The workspace changed. Reopen the partner invitation.');
}

async function verifyActor(context) {
  checkCurrent(context);
  const { data, error } = await context.client.auth.getUser();
  checkCurrent(context);
  if (error || data?.user?.id !== context.session.user.id) throw new Error('The signed-in account changed. Reopen the partner invitation.');
}

async function request(context, name, args) {
  const rpc = context.client.rpc(name, args);
  return await (context.signal && rpc.abortSignal ? rpc.abortSignal(context.signal) : rpc);
}

function checkedInvite(data, scope, selectedRegistration, confirmed) {
  if (!data || data.eventId !== scope.p_event || data.organisationId !== scope.p_organisation
    || !uuid(data.registrationId) || !numericId(data.playerId) || !uuid(data.divisionId)
    || !hasText(data.playerName) || !hasText(data.invitedPlayerName) || !hasText(data.division)
    || !Number.isSafeInteger(data.amountCents) || data.amountCents < 0 || !token(data.reviewToken)
    || (confirmed ? data.invited !== true || !uuid(data.invitedRegistrationId) || data.invitedRegistrationId === data.registrationId
      : data.invited != null || data.invitedRegistrationId != null)
    || !(data.registrationId === selectedRegistration || confirmed && data.invitedRegistrationId === selectedRegistration)) {
    throw new Error('4M returned an invitation for a different entry. Refresh the event before trying again.');
  }
  const { eventId, organisationId, registrationId, playerId, playerName, invitedPlayerName, divisionId, division, amountCents, reviewToken } = data;
  return { eventId, organisationId, registrationId, playerId: String(playerId), playerName, invitedPlayerName, divisionId, division,
    amountCents, reviewToken, ...(confirmed && { invited: true, invitedRegistrationId: data.invitedRegistrationId }) };
}

export async function searchHostDirectoryInvitePlayers(context, query) {
  const q = query.trim();
  if (q.length < 2 || q.length > 120) return [];
  const args = scopedArgs(context);
  await verifyActor(context);
  const { data, error } = await request(context, 'search_host_directory_invite_players', { ...args, p_search: q });
  checkCurrent(context);
  if (error) throw new Error(error.message || 'The player directory is unavailable. Try again.');
  return (Array.isArray(data) ? data : []).filter(row => numericId(row?.id) && hasText(row.name)).slice(0, 12)
    .map(row => ({ id: String(row.id), name: row.name, displayDetail: hasText(row.displayDetail) ? row.displayDetail : '' }));
}

export async function readHostDirectoryInvite(context) {
  const args = scopedArgs(context);
  await verifyActor(context);
  const { data, error } = await request(context, 'read_host_directory_invite_for_entry', args);
  checkCurrent(context);
  if (error) throw new Error(error.message || 'The saved invitation is unavailable.');
  return data == null ? null : checkedInvite(data, args, args.p_registration, true);
}

export async function saveHostDirectoryInvite(context, review) {
  const args = { ...scopedArgs(context), p_player: String(context.profile?.id ?? '') };
  if (!numericId(args.p_player) || !uuid(context.division?.id)) throw new Error('Select a player and a saved division.');
  await verifyActor(context);
  if (review) {
    args.p_review_token = checkedInvite(review, args, args.p_registration, false).reviewToken;
    context.onAttempt?.();
  }
  let response;
  try {
    response = await request(context, review ? 'confirm_host_directory_invite' : 'review_host_directory_invite', args);
  } catch (error) {
    checkCurrent(context);
    throw review ? new HostDirectoryInviteUnconfirmed() : error;
  }
  checkCurrent(context);
  const { data, error, status } = response;
  if (error) {
    if (review && (!error.code || error.code === '55P03' || error.code.startsWith('08') || status === 0 || status >= 500)) throw new HostDirectoryInviteUnconfirmed();
    throw new Error(error.message || 'The partner invitation could not be verified.');
  }
  try {
    const receipt = checkedInvite(data, args, args.p_registration, Boolean(review));
    if (receipt.playerId !== args.p_player || receipt.divisionId !== context.division.id) throw new Error('The player or division changed. Review the invitation again.');
    if (review) {
      const reviewFields = Object.keys(review);
      if (reviewFields.some(key => receipt[key] !== review[key])) throw new HostDirectoryInviteUnconfirmed();
    }
    return receipt;
  } catch (error) {
    throw review ? new HostDirectoryInviteUnconfirmed() : error;
  }
}

export async function hostDirectoryInviteDelivery(context, receipt, send) {
  const args = scopedArgs(context);
  const { reviewToken } = checkedInvite(receipt, args, receipt.registrationId, true);
  await verifyActor(context);
  const { client, signal } = context;
  const { data, error } = await (send ? client.functions.invoke('send-email', {
    body: { action: 'host_directory_partner_invite', eventId: args.p_event, organisationId: args.p_organisation, reviewToken }, signal,
  }) : request(context, 'read_host_directory_invite_status', { ...args, p_review_token: reviewToken }));
  checkCurrent(context);
  if (error || data?.eventId !== args.p_event || data.organisationId !== args.p_organisation
    || data.reviewToken !== reviewToken || !deliveryStates.has(data.state)) {
    throw new Error('Email status is unavailable. The partner entry has been saved.');
  }
  return data.state;
}
