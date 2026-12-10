import { verifyCalendarPlatformActor } from './calendarRecordActions.js';

export const playerHistoryStatuses = {
  verified: { summary: 'verified', label: 'Verified', tone: 'positive' },
  unavailable: { summary: 'unavailable', label: 'Needs evidence', tone: 'warning' },
  shared_link: { summary: 'sharedLink', label: 'Shared link', tone: 'warning' },
  invalid_link: { summary: 'invalidLink', label: 'Invalid link', tone: 'warning' },
  missing_link: { summary: 'missingLink', label: 'No RankedIn link', tone: 'neutral' },
};
const captureStatuses = ['idle', 'queued', 'running', 'retry', 'gap', 'complete', 'blocked'];
const unavailableReasons = ['profile_unverified', 'archive_missing', 'archive_unverified'];
const captureStages = ['profile', 'matches'];
const participationStages = ['profile', 'participation'];
const availableParticipationStatuses = ['idle', 'queued', 'gap', 'complete'];
const receipts = ['queued', 'running', 'already_queued'];
export const playerHistoryPageSize = 25;

const count = value => Number.isSafeInteger(value) && value >= 0;
const timestamp = value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const exactId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const providerId = value => typeof value === 'string' && /^R\d{9}$/.test(value);
const validToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nullable = (value, validate) => value === null || validate(value);
const missing = error => ['PGRST202', '42883'].includes(error?.code);

function invalidReview() {
  return new Error('The server returned an invalid player history review.');
}

function decodePlayer(row) {
  const legacyMatches = row?.legacyMatches ?? null;
  const legacyPastUpdatedAt = row?.legacyPastUpdatedAt ?? null;
  if (!row || !exactId(row.playerId) || typeof row.displayName !== 'string' || !row.displayName.trim()
    || !Object.hasOwn(playerHistoryStatuses, row.status)
    || !nullable(row.rankedinId, providerId)
    || !nullable(row.verifiedMatches, count) || !nullable(row.verifiedAt, timestamp)
    || (row.status === 'verified' ? row.verifiedMatches === null || row.verifiedAt === null
      : row.verifiedMatches !== null || row.verifiedAt !== null)
    || !nullable(row.captureStatus, value => captureStatuses.includes(value))
    || !nullable(row.captureStage, value => captureStages.includes(value))
    || !nullable(row.unavailableReason, value => unavailableReasons.includes(value))
    || !nullable(row.captureAt, timestamp)
    || !nullable(legacyMatches, value => count(value) && value > 0)
    || !nullable(legacyPastUpdatedAt, timestamp)
    || (legacyMatches === null ? legacyPastUpdatedAt !== null : !['verified', 'unavailable'].includes(row.status))
    || !nullable(row.reviewToken, validToken)
    || (row.reviewToken !== null && (!['verified', 'unavailable'].includes(row.status) || !row.rankedinId || !row.captureStage))) {
    throw invalidReview();
  }
  const { playerId, displayName, rankedinId, status, verifiedMatches, verifiedAt, captureStatus, captureStage,
    captureIssue, captureAt, unavailableReason, reviewToken } = row;
  return { playerId, displayName, rankedinId, status, verifiedMatches, verifiedAt, captureStatus, captureStage,
    captureIssue: typeof captureIssue === 'string' && /^[a-z0-9_]{1,100}$/.test(captureIssue) ? captureIssue : null,
    captureAt, unavailableReason, reviewToken, legacyMatches, legacyPastUpdatedAt };
}

function decodeEvidence(evidence, summary) {
  if (evidence === undefined) return null;
  const { verifiedWithMatches, verifiedZero, legacyOnly, legacyFreshWithin7Days, lastLegacyPastRefresh } = evidence || {};
  if (![verifiedWithMatches, verifiedZero, legacyOnly, legacyFreshWithin7Days].every(count)
    || verifiedWithMatches + verifiedZero !== summary.verified || legacyOnly > summary.unavailable
    || legacyFreshWithin7Days > legacyOnly || !nullable(lastLegacyPastRefresh, timestamp)
    || (legacyOnly === 0 && lastLegacyPastRefresh !== null)
    || (legacyFreshWithin7Days > 0 && lastLegacyPastRefresh === null)) throw invalidReview();
  return { verifiedWithMatches, verifiedZero, legacyOnly, legacyFreshWithin7Days, lastLegacyPastRefresh };
}

export async function loadPlayerHistoryReview({ client, search, status, page, signal }) {
  if (typeof search !== 'string' || [...search].length > 160 || (status && !Object.hasOwn(playerHistoryStatuses, status))
    || !Number.isInteger(page) || page < 1 || page > 2147483647) throw new Error('Choose a valid player history search and page.');
  signal?.throwIfAborted();
  const request = client.rpc('admin_preview_rankedin_player_history', {
    p_search: search || null, p_status: status || null, p_page: page, p_page_size: playerHistoryPageSize,
  });
  const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  if (missing(error)) throw new Error('Player history review is unavailable on this connection.');
  if (error?.code === '42501') throw new Error('Your account no longer has access to player history review.');
  if (error) throw new Error('Could not load player history. Refresh to try again.');

  if (data?.page !== page || data.pageSize !== playerHistoryPageSize || !count(data.total)
    || !count(data.summary?.total) || !Array.isArray(data.rows)) throw invalidReview();
  const summary = { total: data.summary.total };
  let counted = 0;
  for (const { summary: key } of Object.values(playerHistoryStatuses)) {
    if (!count(data.summary[key])) throw invalidReview();
    summary[key] = data.summary[key];
    counted += summary[key];
  }
  const expectedTotal = status ? summary[playerHistoryStatuses[status].summary] : summary.total;
  const expectedRows = Math.max(0, Math.min(playerHistoryPageSize, expectedTotal - (page - 1) * playerHistoryPageSize));
  if (summary.total !== counted || data.total !== expectedTotal || data.rows.length !== expectedRows) throw invalidReview();
  const rows = data.rows.map(decodePlayer);
  if (new Set(rows.map(row => row.playerId)).size !== rows.length || (status && rows.some(row => row.status !== status))) throw invalidReview();
  return { total: expectedTotal, summary, evidence: decodeEvidence(data.evidence, summary), rows };
}

export async function loadPlayerTournamentCoverage({ client, playerId, rankedinId, signal }) {
  if (!exactId(playerId) || !providerId(rankedinId)) return null;
  signal?.throwIfAborted();
  const request = client.rpc('get_public_player_archived_tournament_results', {
    p_player_id: playerId, p_rankedin_id: rankedinId, p_offset: 0, p_limit: 1,
  });
  const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  if (missing(error) || (!error && data === null)) return null;
  if (error || data?.source !== 'archive' || data.coverage !== 'published-tournament-results'
    || data.playerId !== playerId || data.rankedinId !== rankedinId || !/^[a-f0-9]{32}$/.test(data.revision ?? '')
    || !count(data.total) || data.total > 10000 || !Array.isArray(data.matches)
    || data.matches.length !== Math.min(1, data.total)) {
    throw new Error('The saved tournament results could not be verified.');
  }
  if (!data.total) return { total: 0, latestEvent: null };
  const [sample] = data.matches;
  const title = sample?.Info?.EventName;
  const latestEvent = typeof title === 'string' ? title.trim() : '';
  if (!exactId(sample?.MatchId) || !exactId(sample?.Info?.ArchivedCalendarEventId)
    || !latestEvent || latestEvent === 'EventName'
    || typeof sample?.Score?.IsSummary !== 'boolean' || !Array.isArray(sample.Score.Score) || !sample.Score.Score.length
    || !sample.Score.Score.every(set => count(set?.Score1) && count(set?.Score2))) {
    throw new Error('The saved tournament results could not be verified.');
  }
  return { total: data.total, latestEvent };
}

async function loadPlayerParticipationEvidence({ client, playerId, rankedinId, signal }) {
  if (!exactId(playerId) || !providerId(rankedinId) || signal?.aborted) return null;
  try {
    const request = client.rpc('get_public_player_rankedin_participation', {
      p_player_id: playerId, p_rankedin_id: rankedinId, p_offset: 0, p_limit: 1,
    });
    const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
    if (signal?.aborted || error || data?.source !== 'archive' || data.coverage !== 'complete-provider-feed'
      || data.playerId !== playerId || data.rankedinId !== rankedinId || !exactId(data.providerPlayerId)
      || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.snapshotId ?? '')
      || !/^[0-9a-f]{32}$/.test(data.projectionId ?? '') || !timestamp(data.updatedAt)
      || !count(data.total) || data.total > 10000 || !Array.isArray(data.events) || data.events.length !== Math.min(1, data.total)) return null;
    return { total: data.total, updatedAt: data.updatedAt };
  } catch {
    return null;
  }
}

export const canQueuePlayerParticipation = capture => Boolean(capture?.reviewToken
  && availableParticipationStatuses.includes(capture.captureStatus));

export async function loadPlayerParticipationArchive({ client, playerId, rankedinId, signal }) {
  signal.throwIfAborted();
  const request = client.rpc('review_admin_player_participation_capture', {
    p_player: playerId, p_expected_provider_id: rankedinId,
  });
  const { data, error } = await (request.abortSignal ? request.abortSignal(signal) : request);
  signal.throwIfAborted();
  if (!error && data?.playerId === playerId && data.providerId === rankedinId && participationStages.includes(data.stage)
    && captureStatuses.includes(data.captureStatus) && nullable(data.captureAt, timestamp)
    && nullable(data.captureIssue, value => typeof value === 'string' && /^[a-z0-9_]{1,100}$/.test(value))
    && nullable(data.reviewToken, validToken)
    && (data.verifiedEvents === null ? data.verifiedAt === null
      : count(data.verifiedEvents) && data.verifiedEvents <= 10000 && timestamp(data.verifiedAt))) {
    const coverage = data.verifiedEvents === null ? null : { total: data.verifiedEvents, updatedAt: data.verifiedAt };
    return { capture: data, coverage };
  }
  const coverage = await loadPlayerParticipationEvidence({ client, playerId, rankedinId, signal });
  if (missing(error)) return { coverage, error: 'Past-event capture is unavailable on this connection.' };
  if (error?.code === '42501') return { coverage, error: 'Your account no longer has access to review past-event capture.' };
  if (['40001', '22023'].includes(error?.code)) return { coverage, error: 'The player’s RankedIn link changed. Refresh history status to review the updated record.' };
  return { coverage, error: 'Could not confirm past-event capture status. Refresh history status to try again.' };
}

export async function queueReviewedPlayerHistory({ client, row, expectedUserId, scopeId, isCurrent }) {
  if (!row || !exactId(row.playerId) || !providerId(row.rankedinId) || !validToken(row.reviewToken)
    || !captureStages.includes(row.captureStage) || !['verified', 'unavailable'].includes(row.status)) {
    throw new Error('Review a player with an exact RankedIn link before queuing a capture.');
  }
  const { playerId, rankedinId, reviewToken, captureStage } = row;
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  const { data, error } = await client.rpc('request_admin_player_history_capture', {
    p_player: playerId, p_expected_provider_id: rankedinId, p_review_token: reviewToken,
  });
  if (!isCurrent()) throw new Error('The workspace changed. Reopen player history review.');
  if (missing(error)) throw new Error('Player history capture is unavailable on this connection.');
  if (error?.code === '42501') throw new Error('Your account no longer has access to queue this capture.');
  if (['40001', '22023'].includes(error?.code)) throw new Error('The player or capture status changed. Review the updated record.');
  if (error) throw new Error('Could not confirm the capture request. Check the refreshed status before trying again.');
  if (data?.playerId !== playerId || data.providerId !== rankedinId || data.stage !== captureStage
    || !receipts.includes(data.status) || !timestamp(data.requestedAt)) {
    throw new Error('The server did not confirm this exact capture. Check the refreshed status.');
  }
  return data.status;
}

export async function queueReviewedPlayerParticipation({ client, row, capture, expectedUserId, scopeId, isCurrent }) {
  if (!exactId(row.playerId) || !providerId(row.rankedinId) || capture?.playerId !== row.playerId
    || capture.providerId !== row.rankedinId || !validToken(capture.reviewToken)
    || !participationStages.includes(capture.stage) || !canQueuePlayerParticipation(capture)) {
    throw new Error('Review the player’s past-event capture before queuing it.');
  }
  const { playerId, providerId: rankedinId, stage, reviewToken } = capture;
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  const { data, error } = await client.rpc('request_admin_player_participation_capture', {
    p_player: playerId, p_expected_provider_id: rankedinId, p_review_token: reviewToken,
  });
  if (!isCurrent()) throw new Error('The workspace changed. Reopen player history review.');
  if (missing(error)) throw new Error('Past-event capture is unavailable on this connection.');
  if (error?.code === '42501') throw new Error('Your account no longer has access to queue past-event capture.');
  if (['40001', '22023'].includes(error?.code)) throw new Error('The player or past-event capture status changed. Review the updated record.');
  if (error) throw new Error('Could not confirm the past-event capture request. Check the refreshed status before trying again.');
  if (data?.playerId !== playerId || data.providerId !== rankedinId || data.stage !== stage
    || !receipts.includes(data.status) || !timestamp(data.requestedAt)) {
    throw new Error('The server did not confirm this exact past-event capture. Check the refreshed status.');
  }
  return data.status;
}
