import { verifyCalendarPlatformActor } from './calendarRecordActions.js';

const states = ['native', 'archived', 'rankedin', 'setup', 'excluded'];
const eventTypes = ['tournament', 'team_league', 'club_league', 'quick_event'];
const evidenceFields = ['draw', 'schedule', 'roster', 'results', 'points'];
const evidenceStates = ['published', 'archived', 'provider', 'pending', 'not_applicable'];
const evidenceGapFilters = ['any', ...evidenceFields];
const archiveStates = ['idle', 'queued', 'running', 'retry', 'needs_review', 'complete'];
const queueReceipts = ['queued', 'already_queued', 'running'];
export const eventArchiveBatchLimit = 25;

export class EventMigrationReviewUnavailable extends Error {
    constructor() {
        super('This connection does not have the migration review yet.');
        this.name = 'EventMigrationReviewUnavailable';
    }
}

function isExactId(value) {
    return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
        && (value.length < 19 || value <= '9223372036854775807');
}

function isCount(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

function isDay(value) {
    if (value === null) return true;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
    const timestamp = Date.parse(value + 'T00:00:00Z');
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function isTimestamp(value) {
    return typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}

function missingFunction(error) {
    return error?.code === 'PGRST202' || error?.code === '42883';
}

function decodeEvent(row) {
    if (!row || !isExactId(row.eventId) || typeof row.eventName !== 'string' || !row.eventName.trim()
        || !isDay(row.startDate) || !isDay(row.endDate)
        || (row.providerId !== null && !isExactId(row.providerId)) || !eventTypes.includes(row.eventType)
        || !states.includes(row.state) || !archiveStates.includes(row.archiveStatus)
        || (row.archiveUpdatedAt !== null && !isTimestamp(row.archiveUpdatedAt))
        || typeof row.linkConflict !== 'boolean' || typeof row.queueEligible !== 'boolean'
        || (row.awardIdentityRefresh !== undefined && typeof row.awardIdentityRefresh !== 'boolean')
        || (row.awardIdentityRefresh && (row.state !== 'archived' || row.eventType !== 'tournament'
            || !row.providerId || row.linkConflict || row.evidence?.points !== 'archived'))
        || (row.queueEligible && (!row.providerId || row.linkConflict || row.state === 'excluded'))
        || !evidenceFields.every(key => evidenceStates.includes(row.evidence?.[key]))) {
        throw new Error('The server returned an invalid event migration review.');
    }
    const { eventId, eventName, startDate, endDate, providerId, eventType, state, archiveStatus,
        archiveUpdatedAt, linkConflict, queueEligible, awardIdentityRefresh } = row;
    return { eventId, eventName, startDate, endDate, providerId, eventType, state, archiveStatus,
        archiveUpdatedAt, linkConflict, queueEligible,
        ...(awardIdentityRefresh === undefined ? {} : { awardIdentityRefresh }),
        evidence: Object.fromEntries(evidenceFields.map(key => [key, row.evidence[key]])) };
}

export function eventMigrationEvidenceGaps(event) {
    if (event.state === 'excluded') return [];
    return evidenceFields.filter(field => ['provider', 'pending'].includes(event.evidence[field]));
}

export async function loadEventMigrationReview({ client, search = '', filter = 'all', evidence = 'all', limit = 25, offset = 0, signal }) {
    if (typeof search !== 'string' || [...search.trim()].length > 160
        || (filter !== 'all' && !states.includes(filter)) || (evidence !== 'all' && !evidenceGapFilters.includes(evidence))
        || !isCount(limit) || limit < 1 || limit > 100
        || !isCount(offset) || offset > 2147483647) throw new Error('Choose a valid migration search and page.');
    signal?.throwIfAborted();
    const request = client.rpc('get_admin_event_migration_review', {
        p_search: search.trim(), p_filter: filter, p_limit: limit, p_offset: offset,
        ...(evidence !== 'all' && { p_evidence: evidence }),
    });
    const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
    signal?.throwIfAborted();
    if (missingFunction(error)) {
        if (evidence !== 'all') throw new Error('Evidence filtering is unavailable on this connection. Choose All evidence to continue.');
        throw new EventMigrationReviewUnavailable();
    }
    if (error?.code === '42501') throw new Error('You no longer have access to the migration review.');
    if (error) throw new Error('Could not load the event migration review.');
    if (!data || !isCount(data.total) || data.offset !== offset || data.limit !== limit
        || !states.every(key => isCount(data.counts?.[key]))
        || !Array.isArray(data.events) || data.events.length !== Math.max(0, Math.min(limit, data.total - offset))) {
        throw new Error('The server returned an incomplete event migration review.');
    }
    const counts = Object.fromEntries(states.map(key => [key, data.counts[key]]));
    const sourceTotal = filter === 'all' ? Object.values(counts).reduce((sum, count) => sum + count, 0) : counts[filter];
    const { evidenceGaps } = data;
    if (evidenceGaps !== undefined && (!evidenceGapFilters.every(field => isCount(evidenceGaps?.[field]))
        || evidenceGaps.any > sourceTotal || evidenceFields.some(field => evidenceGaps[field] > evidenceGaps.any)
        || evidenceFields.reduce((sum, field) => sum + evidenceGaps[field], 0) < evidenceGaps.any)) {
        throw new Error('The server returned inconsistent evidence totals.');
    }
    const expectedTotal = evidence === 'all' ? sourceTotal : evidenceGaps?.[evidence];
    const events = data.events.map(decodeEvent);
    if (expectedTotal !== data.total || new Set(events.map(row => row.eventId)).size !== events.length
        || (filter !== 'all' && events.some(row => row.state !== filter))
        || (evidence !== 'all' && events.some(row => {
            const gaps = eventMigrationEvidenceGaps(row);
            return evidence === 'any' ? !gaps.length : !gaps.includes(evidence);
        }))) {
        throw new Error('The server returned an inconsistent event migration review.');
    }
    return { total: data.total, offset, limit, counts, events,
        ...(evidenceGaps && { evidenceGaps: Object.fromEntries(evidenceGapFilters.map(field => [field, evidenceGaps[field]])) }) };
}

function canQueueArchive(event) {
    return event?.queueEligible && !event.linkConflict && isExactId(event.eventId) && isExactId(event.providerId)
        && ['tournament', 'team_league', 'club_league'].includes(event.eventType);
}

export async function requestReviewedEventArchive({ client, event, expectedUserId, scopeId, isCurrent }) {
    if (!canQueueArchive(event)) {
        throw new Error('Reopen the migration review and choose an eligible event.');
    }
    await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
    const identifiers = { p_event: event.eventId, p_expected_provider_id: event.providerId };
    let { data, error } = await client.rpc('request_admin_event_archive', { ...identifiers, p_expected_event_type: event.eventType });
    const legacy = missingFunction(error) && event.eventType !== 'club_league';
    if (legacy) {
        await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
        ({ data, error } = await client.rpc('request_admin_event_archive', identifiers));
    }
    if (missingFunction(error)) throw new EventMigrationReviewUnavailable();
    if (error?.code === '40001') throw new Error('The event or its archive changed. Refresh the review before trying again.');
    if (error?.code === '42501') throw new Error('You no longer have access to queue this archive.');
    if (error) throw new Error('Could not confirm the archive request. Refresh its status before trying again.');
    if (data?.eventId !== event.eventId || data.providerId !== event.providerId || (!legacy && data.eventType !== event.eventType)
        || !queueReceipts.includes(data.status) || !isTimestamp(data.requestedAt)) {
        throw new Error('The server did not confirm this exact archive request. Refresh its status.');
    }
    return { eventId: data.eventId, providerId: data.providerId, status: data.status, requestedAt: data.requestedAt };
}

export async function requestReviewedEventArchives({ client, events, expectedUserId, scopeId, isCurrent }) {
    if (!Array.isArray(events) || events.length < 1 || events.length > eventArchiveBatchLimit || !events.every(canQueueArchive)
        || new Set(events.map(event => event.eventId)).size !== events.length) {
        throw new Error('Review the current selection and choose eligible events.');
    }
    const targets = events.map(({ eventId, providerId, eventType }) => ({ eventId, providerId, eventType }));
    await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
    const { data, error } = await client.rpc('request_admin_event_archives', { p_events: targets });
    if (!isCurrent()) throw new Error('The workspace changed. Refresh the migration review.');
    if (missingFunction(error)) throw new Error('Batch archive requests are unavailable on this connection. You can review individual events.');
    if (error?.code === '42501') throw new Error('You no longer have access to queue these archives.');
    if (error) throw new Error('Could not confirm the batch request. Refresh archive status before trying again.');
    if (!Array.isArray(data?.receipts) || data.receipts.length !== targets.length || !data.receipts.every((receipt, index) => {
        const expected = targets[index];
        return receipt?.eventId === expected.eventId && receipt.providerId === expected.providerId && receipt.eventType === expected.eventType
            && (receipt.status === 'changed' ? receipt.requestedAt === null
                : queueReceipts.includes(receipt.status) && isTimestamp(receipt.requestedAt));
    })) throw new Error('The server did not confirm the exact batch. Refresh archive status before trying again.');

    return data.receipts.map(({ eventId, status }) => ({ eventId, status }));
}
