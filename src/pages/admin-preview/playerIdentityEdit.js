import { verifyPlayerAccountAccess } from './playerAccountActions.js';

const unavailable = 'ID or passport editing is unavailable on this connection.';
const reviewAgain = 'The ID or passport record changed. Reopen it and review the current entry.';
const notConfirmed = 'The ID or passport change could not be confirmed. Reopen it before trying again.';

function requireSelection(playerId, context) {
  if (!context?.isCurrent?.() || context.scopeId !== 'all' || !/^[1-9]\d*$/.test(String(playerId))
    || String(playerId) !== String(context.playerId)) {
    throw new Error('Reopen the selected player in All 4M Padel.');
  }
}

function identityReceipt(data, playerId) {
  if (data?.playerId !== String(playerId) || typeof data.hasValue !== 'boolean'
    || typeof data.reviewToken !== 'string' || !/^[a-f0-9]{32}$/.test(data.reviewToken)) return null;
  return { playerId: data.playerId, hasValue: data.hasValue, reviewToken: data.reviewToken };
}

export function playerIdentityValueError(value) {
  if (typeof value !== 'string') return 'Enter an ID or passport number.';
  if (/\p{Cc}/u.test(value)) return 'Enter the ID or passport number on one line.';
  if (value && !value.trim()) return 'Enter an ID or passport number.';
  if (Array.from(value).length > 50) return 'Use an ID or passport number of up to 50 characters.';
  return '';
}

async function identityRpc(client, name, args, fallback) {
  let result;
  try { result = await client.rpc(name, args); }
  catch { throw new Error(fallback); }
  if (!result || typeof result !== 'object') throw new Error(fallback);
  if (result.error) {
    if (['PGRST202', '42883'].includes(result.error.code)) throw new Error(unavailable);
    if (result.error.code === '40001') throw new Error(reviewAgain);
    if (result.error.code === '42501') throw new Error('A currently authorised super admin is required.');
    throw new Error(fallback);
  }
  return result.data;
}

export async function loadEditablePlayerIdentity(client, playerId, context, reviewed = null) {
  requireSelection(playerId, context);
  if (reviewed && (!identityReceipt(reviewed, playerId) || !reviewed.hasValue)) throw new Error(reviewAgain);
  await verifyPlayerAccountAccess(client, context);
  requireSelection(playerId, context);
  const reveal = reviewed !== null;
  const data = await identityRpc(client, 'get_admin_player_identity', { p_player_id: playerId, p_reveal: reveal },
    'The ID or passport record could not be opened.');
  requireSelection(playerId, context);
  const receipt = identityReceipt(data, playerId);
  if (!receipt || (!reveal && Object.hasOwn(data, 'idNumber'))) throw new Error('The selected ID or passport record could not be verified.');
  if (!reveal) return receipt;
  if (!receipt.hasValue || receipt.reviewToken !== reviewed.reviewToken || typeof data.idNumber !== 'string' || !data.idNumber) {
    throw new Error(reviewAgain);
  }
  await verifyPlayerAccountAccess(client, context);
  requireSelection(playerId, context);
  return { ...receipt, idNumber: data.idNumber };
}

export async function saveReviewedPlayerIdentity(client, playerId, reviewed, value, context) {
  requireSelection(playerId, context);
  if (!identityReceipt(reviewed, playerId)) throw new Error(reviewAgain);
  const issue = playerIdentityValueError(value);
  if (issue) throw new Error(issue);
  if (!value && !reviewed.hasValue) throw new Error('There is no saved ID or passport number to remove.');
  await verifyPlayerAccountAccess(client, context);
  requireSelection(playerId, context);
  // The opaque evidence and new value travel in the RPC body, never a URL filter.
  const data = await identityRpc(client, 'save_admin_player_identity', {
    p_player_id: playerId, p_expected: reviewed.reviewToken, p_value: value,
  }, notConfirmed);
  requireSelection(playerId, context);
  const receipt = identityReceipt(data, playerId);
  if (!receipt || Object.hasOwn(data, 'idNumber') || receipt.hasValue !== Boolean(value)) throw new Error(notConfirmed);
}
