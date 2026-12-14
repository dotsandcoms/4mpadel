import { createClient } from '@supabase/supabase-js';

const { url, key } = __TOURNAMENT_REHEARSAL_CONNECTION__;
const { eventId, slug } = __TOURNAMENT_REHEARSAL__;
const origin = new URL(url).origin;
const detailReads = new Map([
    ['/rest/v1/draw_entries', 'draw_id'],
    ['/rest/v1/draw_groups', 'draw_id'],
    ['/rest/v1/draw_matches', 'draw_id'],
    ['/rest/v1/draw_standings', 'draw_id'],
    ['/rest/v1/draw_match_sets', 'match_id'],
]);
const rowId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function allowedGet(request) {
    const filter = detailReads.get(request.pathname);
    if (filter) {
        const value = request.searchParams.get(filter) || '';
        return value.startsWith('in.(') && value.endsWith(')') && value.slice(4, -1).split(',').every(item => rowId.test(item));
    }
    if (request.pathname === '/rest/v1/calendar') {
        return request.searchParams.get('id') === 'eq.' + eventId && request.searchParams.get('slug') === 'eq.' + slug;
    }
    return ['/rest/v1/draws', '/rest/v1/native_draw_announcements'].includes(request.pathname)
        && request.searchParams.get('event_id') === 'eq.' + eventId;
}

export const supabase = createClient(url, key, {
    accessToken: async () => null,
    global: { fetch: (input, init) => {
        const request = new URL(input instanceof Request ? input.url : input);
        const method = init?.method || (input instanceof Request ? input.method : 'GET');
        const read = (method === 'GET' || method === 'HEAD') && allowedGet(request);
        const points = method === 'POST' && request.pathname === '/rest/v1/rpc/get_event_points_sheet'
            && init?.body === JSON.stringify({ p_event: Number(eventId) });
        if (request.origin !== origin || (!read && !points)) {
            throw new Error('This rehearsal can only read its public tournament data from Staging.');
        }
        return globalThis.fetch(input, { ...init, redirect: 'error' });
    } },
});
