import { isRankingEntityId, verifyRankingPublicationScope } from './sapaMainPublication.js';

export const archivedIdentityPageSize = 25;
const playerSearchLimit = 20;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const providerId = value => value === null || (typeof value === 'string' && /^R\d{9}$/.test(value));
const hasText = value => typeof value === 'string' && Boolean(value.trim());
const optionalText = value => value === null || hasText(value);
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const revision = value => Number.isSafeInteger(value) && value > 0;

const methods = {
  list: 'list_admin_archived_sapa_award_identity_slots',
  search: 'search_admin_archived_sapa_identity_players',
  review: 'review_admin_archived_sapa_award_identity',
  confirm: 'confirm_admin_archived_sapa_award_identity',
};

const matchesClass = (data, source) => data?.eventId === source.eventId && data.divisionId === source.divisionId;
const matchesSlot = (data, slot) => matchesClass(data, slot) && data.entryId === slot.entryId && data.side === slot.slot;
const isPlayer = player => isRankingEntityId(player?.playerId) && hasText(player.name);
const isAssignment = value => isPlayer(value) && typeof value.decisionId === 'string' && uuid.test(value.decisionId) && revision(value.revision);
const unresolvedReasons = ['missing_provider_id', 'no_match', 'ambiguous_match'];

function matchesSource(row, source) {
  return matchesClass(row, source) && isRankingEntityId(row.entryId) && (row.slot === 1 || row.slot === 2)
    && hasText(row.position) && Number.isFinite(row.points) && row.points >= 0
    && optionalText(row.archivedName) && providerId(row.providerId)
    && (row.providerParticipantId === null || isRankingEntityId(row.providerParticipantId))
    && typeof row.sourceKey === 'string' && hash.test(row.sourceKey)
    && [...unresolvedReasons, 'superseded', 'other_category'].includes(row.reason)
    && Number.isSafeInteger(row.latestRevision) && row.latestRevision >= 0 && typeof row.canRevoke === 'boolean'
    && (!row.canRevoke || row.latestRevision > 0)
    && typeof row.assignmentEffective === 'boolean' && (!row.assignmentEffective || row.assignment !== null)
    && (row.assignment === null || row.canRevoke && isAssignment(row.assignment) && row.assignment.revision === row.latestRevision);
}

function matchesPage(data, { source, category, edition, offset }) {
  return matchesClass(data, source) && data.category === category && data.edition === edition
    && Array.isArray(data.rows) && data.rows.length <= archivedIdentityPageSize && data.rows.every(row => matchesSource(row, source))
    && new Set(data.rows.map(row => JSON.stringify([row.entryId, row.slot]))).size === data.rows.length
    && typeof data.hasMore === 'boolean' && (data.hasMore
      ? data.rows.length === archivedIdentityPageSize && data.nextOffset === offset + archivedIdentityPageSize : data.nextOffset === null);
}

async function rpc(client, context, action, payload) {
  await verifyRankingPublicationScope(client, context);
  const request = client.rpc(methods[action], payload);
  const { data, error } = await (context.signal && typeof request.abortSignal === 'function' ? request.abortSignal(context.signal) : request);
  if (!context.isCurrent()) throw new Error('The workspace changed. Reopen award identities.');
  const auth = await client.auth.getUser();
  if (!context.isCurrent() || auth.error || auth.data?.user?.id !== context.userId) throw new Error('The signed-in account changed. Reopen award identities.');
  if (error && ['42883', 'PGRST202'].includes(error.code)) throw new Error('Archived award identity review is unavailable on this connection.');
  if (error) throw error;
  return data;
}

export async function listArchivedAwardIdentities(client, context, { source, category, edition, offset }) {
  const data = await rpc(client, context, 'list', { p_category: category, p_edition: edition,
    p_event_id: source.eventId, p_division_id: source.divisionId, p_limit: archivedIdentityPageSize, p_offset: offset });
  if (matchesPage(data, { source, category, edition, offset })) return data;
  throw new Error('4M returned award slots for a different archive or page.');
}

export async function searchArchivedAwardPlayers(client, context, query) {
  const data = await rpc(client, context, 'search', { p_query: query, p_limit: playerSearchLimit });
  if (data?.query === query && Array.isArray(data.players) && data.players.length <= playerSearchLimit
      && data.players.every(player => isPlayer(player) && providerId(player.providerId))
      && new Set(data.players.map(player => player.playerId)).size === data.players.length) return data.players;
  throw new Error('4M could not verify the approved public player search.');
}

const slotPayload = (slot, category, edition) => ({ p_category: category, p_edition: edition,
  p_event: slot.eventId, p_class: slot.divisionId.slice(8), p_entry: slot.entryId, p_side: slot.slot });

export async function reviewArchivedIdentity(client, context, { slot, category, edition, action, player, reference }) {
  const assigning = action === 'assign';
  if (!hasText(reference) || (assigning ? slot.canRevoke || !unresolvedReasons.includes(slot.reason) || !isPlayer(player) : action !== 'revoke' || !slot.canRevoke)) {
    throw new Error('Choose an eligible decision and enter its proof reference.');
  }
  const data = await rpc(client, context, 'review', { ...slotPayload(slot, category, edition), p_action: action,
    p_player_id: assigning ? player.playerId : null, p_reference: reference,
    p_expected_source_key: slot.sourceKey, p_expected_revision: slot.latestRevision });
  if (data?.version === 1 && matchesSlot(data, slot) && data.action === action && data.reference === reference
      && data.category === category && data.edition === edition && data.sourceKey === slot.sourceKey
      && data.position === slot.position && data.points === slot.points && data.currentRevision === slot.latestRevision
      && (assigning ? isPlayer(data.player) && data.player.playerId === player.playerId && data.player.name === player.name
        : data.player === null || isPlayer(data.player) && data.player.playerId === slot.assignment?.playerId)
      && typeof data.reviewToken === 'string' && uuid.test(data.reviewToken) && validTime(data.expiresAt)) return data;
  throw Object.assign(new Error('The reviewed award slot or player changed. Reload the archive and review it again.'), { code: '40001' });
}

export async function confirmArchivedIdentity(client, context, { slot, category, edition, review }) {
  const data = await rpc(client, context, 'confirm', { ...slotPayload(slot, category, edition), p_review_token: review.reviewToken });
  if (data?.version === 1 && matchesSlot(data, slot) && data.action === review.action && data.category === category && data.edition === edition
      && data.sourceKey === slot.sourceKey && data.playerId === (review.action === 'assign' ? review.player.playerId : null)
      && data.revision === review.currentRevision + 1 && data.reviewToken === review.reviewToken && validTime(data.decidedAt)) return data;
  throw new Error('4M could not verify this exact award identity decision. Reload the archive before trying again.');
}
