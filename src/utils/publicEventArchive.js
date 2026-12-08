import { loadPublishedNativeDraws } from '../../mobile/src/lib/event-draws.ts';
import { rankedinEventReference, readRankedinEventArchive } from '../../mobile/src/lib/rankedin-event-archive.ts';

async function findCalendarEvent(client, routeId, native) {
    if (!/^\d+$/.test(routeId)) {
        const { data } = await client.from('calendar').select('*').eq('slug', routeId).maybeSingle();
        return data ?? null;
    }
    if (native) {
        const { data } = await client.from('calendar').select('*').eq('id', routeId).maybeSingle();
        return data ?? null;
    }

    const { data: exact } = await client.from('calendar').select('*').eq('rankedin_id', routeId).limit(2);
    if (exact?.length) return exact.length === 1 ? exact[0] : null;
    const { data: linked } = await client.from('calendar').select('*').ilike('rankedin_url', `%/tournament/${routeId}%`);
    const matches = (linked ?? []).filter(event => rankedinEventReference(event) === routeId);
    return matches.length === 1 ? matches[0] : null;
}

const closedCalendarStatuses = new Set(['draft', 'pending', 'private', 'withdrawn', 'cancelled', 'canceled']);

export async function loadPublicCompetitionSource(client, event, providerId = event && rankedinEventReference(event)) {
    if (event?.is_manual) {
        if (event.is_visible === false || event.cancelled_at != null
            || closedCalendarStatuses.has(String(event.event_status ?? '').trim().toLowerCase())
            || (event.registration_access ?? 'public') !== 'public'
            || (event.sanction_status ?? 'approved') !== 'approved') {
            return { source: 'unavailable' };
        }
        const draws = await loadPublishedNativeDraws(client, event.id);
        if (draws.length || !providerId) {
            return {
                source: 'native',
                hasDraw: draws.length > 0,
                hasResults: draws.some(draw => draw.status === 'completed'),
            };
        }
    }
    return providerId ? { source: 'rankedin', providerId } : { source: 'unavailable' };
}

export function nativeCompetitionPath(event, tab = 'draws') {
    return `/native-draws/${encodeURIComponent(event.slug || event.id)}?tab=${tab}`;
}

export async function loadPublicDrawSource(client, routeId, native = false) {
    if (typeof routeId !== 'string' || !routeId) return { event: null, providerId: null, archive: null };
    let event;
    try {
        event = await findCalendarEvent(client, routeId, native);
    } catch {
        event = null;
    }
    if (native) return { event, providerId: null, archive: null };
    if (event?.is_manual) {
        const { source } = await loadPublicCompetitionSource(client, event).catch(() => ({ source: 'unavailable' }));
        if (source === 'native') return { event, providerId: null, archive: null };
        if (source === 'unavailable') return { event: null, providerId: null, archive: null };
    }

    const providerId = /^\d+$/.test(routeId) ? routeId : event && rankedinEventReference(event);
    const archive = providerId ? await readRankedinEventArchive(client, event, providerId, 'classes') : null;
    return { event, providerId, archive };
}

export async function loadPublicDrawSection(client, event, providerId, archive, section, fallback, selection) {
    if (!archive) return fallback();
    const saved = await readRankedinEventArchive(client, event, providerId, section, selection);
    return saved?.payload ?? null;
}
