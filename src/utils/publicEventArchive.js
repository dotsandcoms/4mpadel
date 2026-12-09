import { isPublicDrawEvent, loadPublishedNativeDraws } from '../../mobile/src/lib/event-draws.ts';
import { rankedinEventReference, readRankedinEventArchive } from '../../mobile/src/lib/rankedin-event-archive.ts';
import { isPublicMovedTournament, rankedinTournamentReference } from '../../mobile/src/lib/tournament-handovers.ts';
import { readRankedinCompetitionHandover } from './rankedinLink.js';

const calendarIdentity = '*,event_id_text:id::text';

function withExactEventId(event) {
    if (!event) return null;
    return event.event_id_text && !Number.isSafeInteger(event.id) ? { ...event, id: event.event_id_text } : event;
}

async function findCalendarEvent(client, routeId, native) {
    if (!/^\d+$/.test(routeId)) {
        const { data } = await client.from('calendar').select(calendarIdentity).eq('slug', routeId).maybeSingle();
        return withExactEventId(data);
    }
    if (native) {
        const { data } = await client.from('calendar').select(calendarIdentity).eq('id', routeId).maybeSingle();
        return withExactEventId(data);
    }

    const { data: exact } = await client.from('calendar').select('*').eq('rankedin_id', routeId).limit(2);
    if (exact?.length) return exact.length === 1 ? exact[0] : null;
    const { data: linked } = await client.from('calendar').select('*').ilike('rankedin_url', `%/tournament/${routeId}%`);
    const matches = (linked ?? []).filter(event => rankedinEventReference(event) === routeId);
    return matches.length === 1 ? matches[0] : null;
}

export async function loadPublicCompetitionSource(client, event, providerId = event && rankedinEventReference(event)) {
    if (event?.is_manual) {
        if (!isPublicDrawEvent(event)) return { source: 'unavailable' };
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
    return `/native-draws/${encodeURIComponent(event.slug && !/^\d+$/.test(event.slug) ? event.slug : event.event_id_text || event.id)}?tab=${tab}`;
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
    // The numeric Draws and Results routes identify provider tournaments. League slugs keep their own Calendar identity.
    if (/^\d+$/.test(routeId)) {
        try {
            const handover = await readRankedinCompetitionHandover(client, routeId);
            if (handover) {
                const eventId = handover.eventId;
                if (handover.status === 'moved' && typeof eventId === 'string' && rankedinTournamentReference(eventId, null, true)) {
                    const { data, error } = await client.from('calendar').select(calendarIdentity).eq('id', eventId).maybeSingle();
                    if (!error && isPublicMovedTournament(data, eventId)) {
                        return { event: withExactEventId(data), providerId: null, archive: null };
                    }
                }
                return { event: null, providerId: null, archive: null };
            }
        } catch {
            // A stale or unreadable handover must not reopen the retired provider page.
            return { event: null, providerId: null, archive: null };
        }
    }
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
