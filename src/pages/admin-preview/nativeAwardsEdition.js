import { isRankingEntityId, verifyRankingPublicationScope } from './sapaMainPublication.js';

export const SAPA_COUNTED_LIMIT = 8;
export const awardDivisionPageSize = 25;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const token = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hasText = value => typeof value === 'string' && Boolean(value.trim());
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const count = value => Number.isSafeInteger(value) && value >= 0;
export const isSapaMainCategory = category => category === 'men' || category === 'women';
export const isEditionDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && validTime(value) && new Date(value).toISOString().slice(0, 10) === value;

const methods = {
  list: 'list_admin_native_sapa_award_divisions',
  review: 'review_admin_native_sapa_ranking_edition',
  confirm: 'confirm_admin_native_sapa_ranking_edition',
};

const isAwardDivision = row => isRankingEntityId(row?.eventId) && typeof row.divisionId === 'string' && uuid.test(row.divisionId)
  && isEditionDay(row.eventDate) && hasText(row.eventName) && hasText(row.divisionName)
  && count(row.awardCount) && row.awardCount > 0 && count(row.nonpublicAwardCount);
const matchesScope = (data, payload) => data?.category === payload.p_category && data.edition === payload.p_edition;
const validPage = (data, payload) => matchesScope(data, payload) && data.from === payload.p_from && data.through === payload.p_through
  && data.query === payload.p_query && data.policy === 'sapa_main_best_8_rolling_12_months'
  && Array.isArray(data.divisions) && data.divisions.length <= payload.p_limit
  && data.divisions.every(row => isAwardDivision(row) && row.eventDate >= data.from && row.eventDate <= data.through)
  && new Set(data.divisions.map(row => row.divisionId)).size === data.divisions.length && typeof data.hasMore === 'boolean'
  && (data.hasMore ? data.divisions.length === payload.p_limit && data.nextOffset === payload.p_offset + payload.p_limit : data.nextOffset === null);

function verifiedStandings(rows, standingCount) {
  if (!Array.isArray(rows) || rows.length !== standingCount) return false;
  const seen = new Set();
  let previous = null;
  return rows.every((row, index) => {
    if (!row || !isRankingEntityId(row.playerId) || seen.has(row.playerId) || !hasText(row.name)
        || !Number.isFinite(row.points) || row.points < 0 || !(row.change === null || Number.isSafeInteger(row.change))
        || previous && row.points > previous.points || row.rank !== (previous?.points === row.points ? previous.rank : index + 1)) return false;
    seen.add(row.playerId);
    previous = row;
    return true;
  });
}

function verifiedBaseline(data, current) {
  const { baseline, addedPlayerCount, removedPlayerCount } = data;
  if (current) {
    return baseline?.source === 'fourm' && baseline.edition === current.edition && baseline.playerCount === current.sourceCount
      && (baseline.unmappedPlayerCount === 0 || baseline.unmappedPlayerCount === null)
      && count(addedPlayerCount) && addedPlayerCount <= data.standingCount
      && count(removedPlayerCount) && removedPlayerCount <= baseline.playerCount;
  }
  if (baseline?.source === 'unavailable') return baseline.edition === null && baseline.playerCount === null
    && baseline.unmappedPlayerCount === null && addedPlayerCount === null && removedPlayerCount === null;
  return baseline?.source === 'archive' && (baseline.edition === null || isEditionDay(baseline.edition))
    && count(baseline.playerCount) && count(baseline.unmappedPlayerCount) && baseline.unmappedPlayerCount <= baseline.playerCount
    && count(removedPlayerCount) && removedPlayerCount <= baseline.playerCount - baseline.unmappedPlayerCount
    && (baseline.unmappedPlayerCount > 0 ? addedPlayerCount === null : count(addedPlayerCount) && addedPlayerCount <= data.standingCount);
}

function verifiedSources(data, selected) {
  if (!Array.isArray(data.divisionIds) || !Array.isArray(data.divisions) || data.divisionIds.length !== selected.size || data.divisions.length !== selected.size
      || new Set(data.divisionIds).size !== selected.size || !data.divisionIds.every(id => selected.has(id))) return false;
  const pending = new Map(selected);
  return data.divisions.every(row => {
    if (!isAwardDivision(row)) return false;
    const original = pending.get(row.divisionId);
    if (!original || row.eventId !== original.eventId || row.eventDate !== original.eventDate || row.eventName !== original.eventName
        || row.divisionName !== original.divisionName || row.awardCount !== original.awardCount || row.nonpublicAwardCount !== original.nonpublicAwardCount) return false;
    pending.delete(row.divisionId);
    return true;
  });
}

function verifiedCutoffs(data, selected) {
  if (!Array.isArray(data.tieBreaks)) return false;
  const players = new Set(data.standings.map(row => row.playerId));
  const matchesSource = value => {
    const source = selected.get(value?.divisionId);
    return source && source.eventId === value.eventId && source.eventDate === value.eventDate;
  };
  return data.tieBreaks.every(row => row && players.delete(row.playerId) && Number.isFinite(row.points) && row.points >= 0
    && matchesSource(row.counted) && matchesSource(row.additional) && row.counted.eventId !== row.additional.eventId);
}

export async function requestNativeAwardsEdition(client, context, action, payload, snapshot = {}) {
  await verifyRankingPublicationScope(client, context);
  if (!isSapaMainCategory(payload.p_category) || !isEditionDay(payload.p_edition)) throw new Error('Choose a SAPA Main category and edition date.');
  const request = client.rpc(methods[action], payload);
  const { data, error } = await (typeof request.abortSignal === 'function' ? request.abortSignal(context.signal) : request);
  const auth = await client.auth.getUser();
  if (!context.isCurrent()) throw new Error('The workspace changed. Reopen Ranking editions.');
  if (auth.error || auth.data?.user?.id !== context.userId) throw new Error('The signed-in account changed. Reopen Ranking editions.');
  if (error && ['42883', 'PGRST202'].includes(error.code)) {
    throw Object.assign(new Error('Building from 4M awards is unavailable on this connection.'), { code: 'unsupported' });
  }
  if (error) throw error;
  if (action === 'list' && validPage(data, payload)) return data;
  if (action === 'review' && matchesScope(data, payload) && data.version === 1) {
    const previousRevision = snapshot.current?.revision ?? 0;
    if (data.baseRevision !== previousRevision || !verifiedSources(data, snapshot.selected)) {
      throw Object.assign(new Error('The current edition or selected award divisions changed. Reload current editions and recheck your sources.'), { code: '40001' });
    }
    if (data.nextRevision === previousRevision + 1 && data.reference === payload.p_reference && data.countedLimit === SAPA_COUNTED_LIMIT
        && count(data.standingCount) && data.standingCount > 0 && count(data.resultCount) && data.resultCount >= data.standingCount
        && data.resultCount === data.divisions.reduce((total, row) => total + row.awardCount, 0)
        && typeof data.reviewToken === 'string' && token.test(data.reviewToken) && validTime(data.expiresAt)
        && verifiedStandings(data.standings, data.standingCount) && verifiedBaseline(data, snapshot.current)
        && verifiedCutoffs(data, snapshot.selected)) return data;
  }
  if (action === 'confirm' && matchesScope(data, payload) && data.version === 1) {
    const review = snapshot.proposal;
    if (data.reviewToken === payload.p_review_token && data.editionRevision === review.nextRevision && data.breakdownRevision === 1
        && data.reference === review.reference && data.divisionCount === review.divisionIds.length
        && data.standingCount === review.standingCount && data.resultCount === review.resultCount && validTime(data.publishedAt)) return data;
  }
  throw new Error('Could not verify the award edition returned by 4M.');
}
