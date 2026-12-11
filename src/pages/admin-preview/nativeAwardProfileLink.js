import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { canReviewNativeRanking } from './nativeDrawRanking.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const token = /^[0-9a-f]{64}$/;
const hasText = value => typeof value === 'string' && Boolean(value.trim());
const validId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const isSide = side => side === 1 || side === 2;
const isPlayer = player => validId(player?.id) && hasText(player.name) && hasText(player.displayDetail);
export const nativeAwardProfileReasonLimit = 500;
export const nativeAwardProfileSearchLimit = 254;
const methods = {
  list: 'list_admin_native_award_profile_slots',
  search: 'search_admin_native_award_profile_players',
  review: 'review_admin_native_award_profile_link',
  confirm: 'confirm_admin_native_award_profile_link',
};
const slotKey = (entryId, teamName, playerName) => JSON.stringify([entryId, teamName, playerName.trim()]);

export function missingNativeAwardProfiles(rows = []) {
  return rows.flatMap(row => row.players.filter(player => player.id === null)
    .map(player => slotKey(row.entry_id, row.entry.team_name, player.name)));
}

const slotArgs = slot => ({ p_entry: slot.entryId, p_side: slot.side });
const scopeFor = (event, draw) => ({ p_event: String(event?.id), p_division: draw?.division_id, p_draw: draw?.id });
const matchesScope = (data, scope) => data?.eventId === scope.p_event && data.divisionId === scope.p_division
  && data.drawId === scope.p_draw;
const matchesSlot = (data, slot) => data?.entryId === slot.entryId && data.side === slot.side;
const matchesPlayer = (a, b) => isPlayer(a) && a.id === b.id && a.name === b.name && a.displayDetail === b.displayDetail;
const isSlot = slot => uuid.test(slot?.entryId) && isSide(slot.side) && hasText(slot.playerName) && hasText(slot.teamName);

async function request({ client, event, draw, expectedUserId, scopeId }, action, payload, signal) {
  const scope = scopeFor(event, draw);
  const isCurrent = () => !signal.aborted;
  if (!validId(scope.p_event) || !uuid.test(scope.p_division) || !uuid.test(scope.p_draw)
    || String(draw.event_id) !== scope.p_event || !canReviewNativeRanking(draw)) {
    throw new Error('Open a completed draw before linking a profile.');
  }
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  if (!isCurrent()) throw new DOMException('Cancelled', 'AbortError');
  const response = client.rpc(methods[action], { ...scope, ...payload });
  const { data, error } = await (typeof response.abortSignal === 'function' ? response.abortSignal(signal) : response);
  if (!isCurrent()) throw new DOMException('Cancelled', 'AbortError');
  const auth = await client.auth.getUser();
  if (!isCurrent() || auth.error || auth.data?.user?.id !== expectedUserId) {
    throw new Error('The signed-in account or workspace changed. Reopen ranking points.');
  }
  if (['PGRST202', '42883', '42P01'].includes(error?.code)) throw new Error('Profile linking is unavailable on this connection.');
  if (error?.code === '40001') {
    throw new Error(hasText(error.message) ? error.message : 'The entry or profile changed. Reload the points review.');
  }
  if (error?.code === '42501') throw new Error('Verified platform access is required to link this profile.');
  if (error) throw new Error('4M could not check the profile link. Check your connection and try again.');
  if (!matchesScope(data, scope)) throw new Error('4M returned a response for a different draw. Reload the points review.');
  return data;
}

export async function listNativeAwardProfileSlots(context, missing, signal) {
  const data = await request(context, 'list', {}, signal);
  const eligible = new Map();
  for (const key of missing) eligible.set(key, (eligible.get(key) || 0) + 1);
  const seen = new Set();
  if (!Array.isArray(data.slots) || data.slots.length > missing.length || !data.slots.every(slot => {
    if (!isSlot(slot)) return false;
    const identity = JSON.stringify([slot.entryId, slot.side]);
    const evidence = slotKey(slot.entryId, slot.teamName, slot.playerName);
    const remaining = eligible.get(evidence);
    if (!remaining || seen.has(identity)) return false;
    seen.add(identity);
    eligible.set(evidence, remaining - 1);
    return true;
  })) throw new Error('4M could not verify which players need a profile. Reload the points review.');
  return data.slots;
}

export async function searchNativeAwardProfilePlayers(context, slot, value, signal) {
  const query = value.trim();
  if (!isSlot(slot) || query.length < 2 || query.length > nativeAwardProfileSearchLimit) return [];
  const data = await request(context, 'search', { ...slotArgs(slot), p_query: query }, signal);
  if (!matchesSlot(data, slot) || !Array.isArray(data.players) || data.players.length > 12
    || !data.players.every(isPlayer) || new Set(data.players.map(player => player.id)).size !== data.players.length) {
    throw new Error('4M could not verify the player search for this entry.');
  }
  return data.players.map(({ id, name, displayDetail }) => ({ id, name, displayDetail }));
}

export async function reviewNativeAwardProfileLink(context, slot, player, value, signal) {
  const reason = value.trim();
  if (!isSlot(slot) || !isPlayer(player) || !reason || reason.length > nativeAwardProfileReasonLimit) {
    throw new Error('Choose a 4M profile and enter the reason for the link.');
  }
  const data = await request(context, 'review', { ...slotArgs(slot), p_player: player.id, p_reason: reason }, signal);
  if (!matchesSlot(data, slot) || data.playerName !== slot.playerName || data.teamName !== slot.teamName
    || !matchesPlayer(data.player, player) || data.reason !== reason || typeof data.reviewToken !== 'string'
    || !token.test(data.reviewToken)) throw new Error('The reviewed player or entry changed. Reload the points review.');
  return { ...slot, player, reason, reviewToken: data.reviewToken };
}

export async function confirmNativeAwardProfileLink(context, review, signal) {
  const { player, reason, reviewToken } = review;
  if (!isSlot(review) || !isPlayer(player) || !hasText(reason) || reason.length > nativeAwardProfileReasonLimit || !token.test(reviewToken)) {
    throw new Error('Review this profile link again before confirming.');
  }
  const data = await request(context, 'confirm', {
    ...slotArgs(review), p_player: player.id, p_reason: reason, p_token: reviewToken,
  }, signal);
  if (!matchesSlot(data, review) || data.playerId !== player.id || data.linked !== true) {
    throw new Error('4M could not verify the saved link. Reload the points review to check its status.');
  }
}
