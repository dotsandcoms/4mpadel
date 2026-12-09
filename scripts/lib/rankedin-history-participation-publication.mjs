import { randomUUID } from 'node:crypto';
import { label, numericId, playerId, record, SourceIssue, TIME_PAGE } from './rankedin-history-source.mjs';

const kinds = new Map([[2, 'clubleague'], [3, 'teamleague'], [4, 'tournament']]);
const maxEvents = 10000;

function exactId(value) {
    if (typeof value !== 'string' && !Number.isSafeInteger(value)) return undefined;
    const id = numericId(value);
    return id && id.length <= 19 && BigInt(id) <= 9223372036854775807n ? id : undefined;
}

function calendarDate(value) {
    const day = /^(\d{4}-\d{2}-\d{2})(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,7})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/.exec(label(value) ?? '')?.[1];
    if (!day || day.slice(0, 4) <= '0001') return undefined;
    const date = new Date(day + 'T00:00:00Z');
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day ? day : undefined;
}

function publishedEvent(row) {
    const providerId = exactId(row?.eventId ?? row?.Id ?? row?.id);
    const kind = kinds.get(row?.Type ?? row?.type);
    const name = label(row?.Name ?? row?.eventName ?? row?.name);
    const startDate = calendarDate(row?.StartDate ?? row?.startDate);
    const sourceEnd = row?.EndDate ?? row?.endDate;
    const endDate = sourceEnd == null ? null : calendarDate(sourceEnd);
    const state = row?.State ?? row?.state;
    if (!providerId || !kind || !name || name.length > 250 || /^(?:event\s*name|name)$/i.test(name)
        || !startDate || endDate === undefined || (endDate && endDate < startDate)
        || (state != null && (!Number.isSafeInteger(state) || state < 0 || state > 2147483647))
        || row.IsPrivate === true || row.IsHidden === true || row.IsVisible === false
        || row.IsPublished === false || row.IsPlaceholder === true) return undefined;

    const rawLink = row.Link ?? row.eventUrl ?? row.link;
    const link = label(rawLink);
    if (rawLink != null && typeof rawLink !== 'string') return undefined;
    let poolId;
    if (link) {
        const route = /^(?:https:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?(tournament|teamleague|clubleague)\/([1-9]\d*)(?=[/?#]|$)/i.exec(link);
        if (!route || route[1].toLowerCase() !== kind || route[2] !== providerId) return undefined;
        const pools = [...new URL(link, 'https://www.rankedin.com').searchParams]
            .filter(([key]) => key.toLowerCase() === 'pool');
        poolId = exactId(pools[0]?.[1]);
        if (pools.length > 1 || (pools.length && !poolId)) return undefined;
    }
    return { providerId, kind, name, startDate, endDate, ...(poolId && { poolId }), ...(state != null && { state }) };
}

function collect(task, response, items, providerId, internalId) {
    const skip = task.cursor?.skip ?? 0;
    const saved = skip === 0 ? { total: null, events: [] } : task.cursor?.publication;
    if (!Number.isSafeInteger(skip) || skip < 0 || !Array.isArray(saved?.events) || saved.events.length !== skip
        || (skip !== 0 && (saved.providerId !== providerId || saved.internalId !== internalId))) {
        return { issue: 'player_participation_cursor_incomplete' };
    }
    const total = response.TotalCount ?? response.totalCount;
    const hasMore = response.HasMore ?? response.hasMore;
    const end = skip + items.length;
    if (total == null) return { issue: 'player_participation_total_missing' };
    if (!Number.isSafeInteger(total) || total < end || total > maxEvents || items.length > TIME_PAGE.take
        || (saved.total !== null && total !== saved.total)
        || (response.TotalCount != null && response.totalCount != null && response.TotalCount !== response.totalCount)
        || (response.HasMore != null && response.hasMore != null && response.HasMore !== response.hasMore)
        || (hasMore != null && hasMore !== (end < total))) {
        return { issue: 'player_participation_total_inconsistent' };
    }

    const events = [...saved.events, ...items.map(publishedEvent)];
    if (events.some(event => !event)) return { issue: 'player_participation_rows_unverified' };
    if (new Set(events.map(event => `${event.kind}:${event.providerId}`)).size !== events.length) {
        return { issue: 'player_participation_duplicate_event' };
    }
    return { publication: { providerId, internalId, total, events } };
}

export async function addPlayerParticipationPublication(task, source, response, items, result) {
    if (task.cursor?.issue || result.issue) return result;
    const providerId = playerId(task.args.player_id);
    const internalId = exactId(task.args.internal_id);
    const identityIssue = 'player_participation_identity_unverified';
    if (!providerId || !internalId) return { ...result, issue: identityIssue };

    const { publication, issue } = collect(task, response, items, providerId, internalId);
    if (issue) return { ...result, issue };
    if (result.state === 'page') return { ...result, cursor: { ...result.cursor, publication } };
    if (result.state !== 'done') return result;
    if (publication.events.length !== publication.total) return { ...result, issue: 'player_participation_total_inconsistent' };

    let profile;
    try {
        profile = await source.get('player/playerprofileinfoasync', { rankedinId: providerId, language: 'en' });
    } catch (error) {
        if (!(error instanceof SourceIssue) || !error.permanent) throw error;
        return { ...result, issue: 'player_participation_profile_unavailable' };
    }
    const bodyId = profile?.Id;
    const headerId = profile?.Header?.PlayerId;
    if (playerId(profile?.Header?.RankedinId) !== providerId || (profile?.IsFake != null && profile.IsFake !== false)
        || exactId(bodyId ?? headerId) !== internalId || (headerId != null && exactId(headerId) !== internalId)) {
        return { ...result, issue: identityIssue };
    }

    const key = `published-player-participation:${providerId}:${internalId}`;
    const edition = record('player', key, { publication: {
        version: 1, snapshotId: randomUUID(), coverage: 'complete-provider-feed', capturedAt: new Date().toISOString(), ...publication,
    } });
    return { ...result, records: [...result.records, edition] };
}
