import { isEditionDay, isSapaMainCategory } from './nativeAwardsEdition.js';
import { verifyRankingPublicationScope } from './sapaMainPublication.js';

const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isRevision = value => isCount(value) && value > 0;
const reviewKey = /^[0-9a-f]{64}$/;

function hasCoverage(coverage, publicRevision) {
  if (publicRevision !== null) return coverage?.status === 'verified' && coverage.source === '4m';
  if (coverage?.status === 'missing') return true;
  if (coverage?.status === 'unverified' && coverage.edition === undefined) return true;
  return ['verified', 'unverified'].includes(coverage?.status) && isEditionDay(coverage.edition)
    && [coverage.playerCount, coverage.hiddenCount, coverage.unmatchedCount, coverage.changedCount].every(isCount)
    && coverage.playerCount > 0 && coverage.hiddenCount + coverage.unmatchedCount + coverage.changedCount <= coverage.playerCount
    && (coverage.status === 'unverified' || coverage.unmatchedCount === 0 && coverage.changedCount === 0);
}

function matchesReview(data, edition) {
  const changes = data?.changes;
  return data?.category === edition.category && data.edition === edition.edition && data.revision === edition.revision
    && isRevision(data.breakdownRevision) && (data.publicRevision === null || isRevision(data.publicRevision) && data.publicRevision <= data.revision)
    && hasCoverage(data.coverage, data.publicRevision) && changes?.publicCount > 0
    && [changes.publicCount, changes.added, changes.removed, changes.pointsChanged].every(isCount)
    && changes.added + changes.pointsChanged <= changes.publicCount
    && typeof data.reviewKey === 'string' && reviewKey.test(data.reviewKey);
}

export async function requestPublicSapaStandings(client, context, edition, reviewed = null) {
  if (!isSapaMainCategory(edition.category) || !isEditionDay(edition.edition) || !isRevision(edition.revision)) {
    throw new Error('Choose a current SAPA Main edition.');
  }
  if (reviewed && (!matchesReview(reviewed, edition) || reviewed.coverage.status !== 'verified')) {
    throw new Error('Review verified historical coverage before publishing public standings.');
  }
  await verifyRankingPublicationScope(client, context);
  const request = reviewed
    ? client.rpc('activate_native_sapa_public_edition', {
      p_category: edition.category, p_revision: edition.revision, p_review_key: reviewed.reviewKey, p_confirm_coverage: true,
    })
    : client.rpc('review_native_sapa_public_edition', { p_category: edition.category, p_revision: edition.revision });
  const { data, error } = await (typeof request.abortSignal === 'function' ? request.abortSignal(context.signal) : request);
  const active = await client.auth.getUser();
  if (!context.isCurrent()) throw new Error('The workspace changed. Reopen Ranking editions.');
  if (active.error || active.data?.user?.id !== context.userId) throw new Error('Your signed-in account changed. Reopen Ranking editions.');
  if (['42883', 'PGRST202'].includes(error?.code)) {
    throw Object.assign(new Error('Public standings review is unavailable on this connection.'), { code: 'unsupported' });
  }
  if (error) throw error;
  if (!reviewed && matchesReview(data, edition)) return data;
  if (reviewed && data?.category === edition.category && data.revision === edition.revision
    && data.breakdownRevision === reviewed.breakdownRevision) return data;
  throw new Error('Could not verify the public standings returned by 4M.');
}
