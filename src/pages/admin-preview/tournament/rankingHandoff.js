import { isRankingDrawFormat } from '../nativeDrawRanking.js';

export const rankingHandoffStates = {
    awaiting_review: { label: 'Awaiting ranking review', tone: '' },
    needs_review: { label: 'Needs attention', tone: 'warn' },
    needs_finalisation: { label: 'Needs finalisation', tone: 'warn' },
    recorded: { label: 'Points recorded', tone: 'done' },
};

const pageSize = 20;
const exactEventId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
    && (value.length < 19 || value <= '9223372036854775807');
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)
    && Number.isFinite(Date.parse(value));
const hasName = value => typeof value === 'string' && Boolean(value.trim());
const hasCursor = value => uuid(value?.divisionId) && timestamp(value?.finishedAt);

function verifiedRows(value) {
    if (!Array.isArray(value)) return false;
    const divisionIds = new Set();
    for (const row of value) {
        if (!hasCursor(row) || divisionIds.has(row.divisionId) || !exactEventId(row.eventId) || !uuid(row.drawId)
            || !hasName(row.eventName) || !hasName(row.divisionName)
            || !isRankingDrawFormat(row.format) || !Object.hasOwn(rankingHandoffStates, row.state)) return false;
        divisionIds.add(row.divisionId);
    }
    return true;
}

function matchesCursor(row, cursor) {
    return row?.divisionId === cursor.divisionId && row.finishedAt === cursor.finishedAt;
}

async function read(client, method, args, signal) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const request = client.rpc(method, args);
    const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (error?.code === 'PGRST202' || (error?.code === '42883' && error.message?.includes(method))) return null;
    if (error) throw new Error('Ranking points review could not load.');
    if (!verifiedRows(data?.rows)) throw new Error('The ranking points review response could not be verified.');
    return data;
}

export async function readEventRankingHandoff(client, scope, data, signal) {
    const result = await read(client, 'tm_rankings_handoff_status', scope, signal);
    if (!result) return null;
    const draws = new Map(data.draws.filter(draw => draw.draw_kind === 'main' && draw.status !== 'archived')
        .map(draw => [draw.id, draw]));
    const divisions = new Set(data.divisions.map(division => division.id));
    if (result.eventId !== String(scope.p_event) || result.rows.some(row => {
        const draw = draws.get(row.drawId);
        return row.eventId !== result.eventId || !divisions.has(row.divisionId)
            || draw?.division_id !== row.divisionId || String(draw.event_id) !== row.eventId || draw.format !== row.format
            || Date.parse(row.finishedAt) !== Date.parse(data.tournamentFinish.finishedAt);
    })) throw new Error('This tournament changed. Refresh it to check ranking points.');
    return result.rows;
}

export async function readRankingHandoffPage(client, cursor, signal) {
    if (cursor && !hasCursor(cursor)) throw new Error('The ranking points page could not be verified.');
    const result = await read(client, 'list_admin_rankings_handoffs', {
        p_limit: pageSize,
        p_before_at: cursor?.finishedAt ?? null,
        p_before_division: cursor?.divisionId ?? null,
    }, signal);
    if (!result) throw new Error('The ranking points worklist is unavailable on this connection.');
    if (result.rows.length > pageSize || (cursor && result.rows.some(row => matchesCursor(row, cursor)))
        || (result.nextCursor !== null && (!hasCursor(result.nextCursor)
            || !matchesCursor(result.rows.at(-1), result.nextCursor)))) {
        throw new Error('The ranking points page could not be verified.');
    }
    return result;
}
