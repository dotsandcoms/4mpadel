export const isRankingDrawFormat = format => ['knockout', 'group_knockout', 'group_only'].includes(format);
export const canReviewNativeRanking = draw => draw?.draw_kind === 'main' && draw.status === 'completed' && isRankingDrawFormat(draw.format);

const reviewToken = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hasText = value => typeof value === 'string' && Boolean(value.trim());
const nullableText = value => value === null || hasText(value);
const playerId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && (value.length < 19 || value <= '9223372036854775807');
const isPoints = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isBand = band => Number.isInteger(band?.low) && Number.isInteger(band.high) && band.low >= 1 && band.high >= band.low;

const awardScope = (event, draw) => ({ p_event: String(event.id), p_division: String(draw.division_id), p_draw: String(draw.id) });
const matchesScope = (data, scope) => data?.version === 1 && data.eventId === scope.p_event
  && data.divisionId === scope.p_division && data.drawId === scope.p_draw;

function matchesRule(rule) {
  return hasText(rule?.round_code) && hasText(rule.round_label) && isPoints(rule.points);
}

function matchesPlacement(row) {
  return hasText(row?.entry_id) && row.entry?.id === row.entry_id && hasText(row.entry.team_name)
    && hasText(row.placement) && nullableText(row.roundCode) && (row.selectedRoundCode === '' || hasText(row.selectedRoundCode))
    && (row.placementBand === undefined || isBand(row.placementBand)) && (row.note === undefined || nullableText(row.note))
    && typeof row.requiresManualPlacement === 'boolean' && Array.isArray(row.players) && row.players.length > 0
    && row.players.every(player => player && (player.id === null || playerId(player.id)) && hasText(player.name))
    && (row.pointsRule === null || (matchesRule(row.pointsRule) && row.pointsRule.round_code === row.selectedRoundCode))
    && Array.isArray(row.overrideRules) && row.overrideRules.every(matchesRule);
}

const matchesRecorded = row => hasText(row?.id) && playerId(row.playerId) && hasText(row.name)
  && Number.isFinite(row.points) && nullableText(row.placement) && nullableText(row.rule) && nullableText(row.roundCode);

function verifiedReview(data, scope, overrides) {
  if (!matchesScope(data, scope) || !['ready', 'blocked', 'recorded'].includes(data.state) || !nullableText(data.issue)
      || !Array.isArray(data.rows) || !data.rows.every(matchesPlacement) || !Array.isArray(data.existing) || !data.existing.every(matchesRecorded)) {
    throw new Error('Could not verify the ranking review returned by 4M.');
  }
  if (data.state !== 'ready') {
    if (data.reviewToken !== null || data.expiresAt !== null) throw new Error('Could not verify the ranking review returned by 4M.');
    return data;
  }
  const entries = new Set();
  const awarded = new Set(data.existing.map(row => row.playerId));
  const players = new Set();
  const valid = data.rows.length > 0 && data.rows.every(row => {
    if (entries.has(row.entry_id) || !row.pointsRule) return false;
    entries.add(row.entry_id);
    if (row.requiresManualPlacement && (overrides[row.entry_id] !== row.selectedRoundCode
        || !row.overrideRules.some(rule => rule.round_code === row.selectedRoundCode && rule.points === row.pointsRule.points))) return false;
    return row.players.every(player => {
      if (!player.id || awarded.has(player.id) || players.has(player.id)) return false;
      players.add(player.id);
      return true;
    });
  });
  if (!valid || data.issue !== null || !Object.keys(overrides).every(entry => entries.has(entry))
      || !reviewToken.test(data.reviewToken) || !isTime(data.expiresAt)) throw new Error('Could not verify the ranking review returned by 4M.');
  return data;
}

export function reviewedAwardDetails(rows) {
  return rows.flatMap(row => row.players.map(player => ({
    playerId: player.id, name: player.name, placement: row.placement, points: row.pointsRule.points,
    rule: row.pointsRule.round_label, roundCode: row.selectedRoundCode,
  })));
}

export function groupUnselectedAwardRules(rows, choices) {
  const groups = new Map();
  for (const row of rows) {
    if (choices[row.entry_id] || row.overrideRules.length !== 1 || !isBand(row.placementBand)) continue;
    const { low, high } = row.placementBand;
    const [rule] = row.overrideRules;
    const key = JSON.stringify([low, high, rule.round_code, rule.round_label, rule.points]);
    const group = groups.get(key) ?? { key, low, high, rule, entries: [] };
    group.entries.push(row.entry_id);
    groups.set(key, group);
  }
  return [...groups.values()].filter(group => group.entries.length > 1);
}

async function rankingRequest({ client, expectedUserId, isCurrent, signal }, method, args) {
  if (!isCurrent()) throw new Error('The ranking workspace changed. Reopen this action.');
  const request = client.rpc(method, args);
  const { data, error } = await (signal && typeof request.abortSignal === 'function' ? request.abortSignal(signal) : request);
  const auth = await client.auth.getUser();
  if (!isCurrent() || auth.error || auth.data?.user?.id !== expectedUserId) throw new Error('The signed-in account or ranking workspace changed. Reopen this action.');
  if (error && ['PGRST202', '42883'].includes(error.code)) throw new Error('Server ranking review is unavailable on this connection.');
  if (error) throw error;
  return data;
}

export async function reviewServerNativeAwards({ event, draw, overrides = {}, skipUnlinked = false, ...access }) {
  const scope = awardScope(event, draw);
  const data = await rankingRequest(access, 'review_admin_native_ranking_awards', {
    ...scope, p_overrides: overrides, ...(skipUnlinked ? { p_skip_unlinked: true } : {}),
  });
  const review = verifiedReview(data, scope, overrides);
  if (skipUnlinked && review.state === 'ready' && (!Array.isArray(review.skippedProfiles)
      || !review.skippedProfiles.every(slot => hasText(slot?.entryId) && [1, 2].includes(slot.slot) && hasText(slot.name)))) {
    throw new Error('Could not verify which unlinked players will be skipped.');
  }
  return review;
}

export async function confirmServerNativeAwards({ event, draw, operation, onAttempt, ...access }) {
  const scope = awardScope(event, draw);
  if (!matchesScope(operation.proposal, scope) || !reviewToken.test(operation.proposal?.reviewToken) || operation.proposal.state !== 'ready'
      || !access.isCurrent()) throw new Error('The ranking review no longer matches this draw.');
  onAttempt();
  const receipt = await rankingRequest(access, 'confirm_admin_native_ranking_awards', { ...scope, p_review_token: operation.proposal.reviewToken });
  const expected = new Map(reviewedAwardDetails(operation.proposal.rows).map(row => [row.playerId, row]));
  if (!matchesScope(receipt, scope) || receipt.reviewToken !== operation.proposal.reviewToken || !isTime(receipt.confirmedAt)
      || receipt.awardCount !== expected.size || !Array.isArray(receipt.awards) || receipt.awards.length !== expected.size) {
    throw new Error('4M could not verify the recorded award receipt.');
  }
  const ledger = new Set();
  const recorded = receipt.awards.map(row => {
    const match = expected.get(row?.playerId);
    if (!match || !hasText(row.id) || ledger.has(row.id) || match.points !== row.points || match.roundCode !== row.roundCode) {
      throw new Error('4M could not verify every recorded award.');
    }
    expected.delete(row.playerId);
    ledger.add(row.id);
    return { ...match, id: row.id };
  });
  return { type: 'rank', ...receipt, awards: recorded };
}
