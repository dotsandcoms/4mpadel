import { isPublicDrawEvent, loadPublishedNativeDraws } from '../../mobile/src/lib/event-draws.ts';
import { mayReadHistoricalEventArchive, rankedinEventReference, readRankedinEventArchive } from '../../mobile/src/lib/rankedin-event-archive.ts';
import { isPublicMovedTournament, rankedinTournamentReference } from '../../mobile/src/lib/tournament-handovers.ts';
import { readRankedinCompetitionHandover } from './rankedinLink.js';
import { getDefaultEventBackground, getEventImage } from './imageUtils.js';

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

function landingRoster(divisions) {
    return (divisions ?? []).flatMap(division => {
        if (typeof division?.classId !== 'string' || typeof division.name !== 'string' || !Array.isArray(division.teams)) return [];
        const teams = division.teams.flatMap(team => {
            if (typeof team?.entryId !== 'string' || !Array.isArray(team.players)
                || !team.players.length || team.players.some(player => typeof player?.name !== 'string')) return [];
            const players = team.players.map(player => ({
                Name: player.name, RankedinId: player.rankedinId, CountryShort: player.country,
            }));
            return [{ Participant: { Id: team.entryId, Name: players.map(player => player.Name).join(' / '), Players: players } }];
        });
        return [{ Id: division.classId, Name: division.name, teams }];
    });
}

export async function loadPublicEventLandingSource(client, event, legacyProviderId) {
    const source = await loadPublicCompetitionSource(client, event, legacyProviderId);
    if (source.source !== 'rankedin' || rankedinEventReference(event) !== String(source.providerId)) return source;

    const record = withExactEventId(event);
    const providerId = String(source.providerId);
    const summary = await readRankedinEventArchive(client, record, providerId, 'summary');
    if (!summary) return source;

    const [roster, points] = await Promise.all([
        readRankedinEventArchive(client, record, providerId, 'roster'),
        readRankedinEventArchive(client, record, providerId, 'points'),
    ]);
    const { classes, winners, hasResults } = summary.payload;
    const hasDraw = classes.some(division => division?.IsPublished === true
        && Array.isArray(division.TournamentDraws) && division.TournamentDraws.length > 0);
    return { source: 'archive', providerId, classes, winners, hasResults, hasDraw,
        roster: landingRoster(roster?.payload), points: points?.payload?.divisions ?? [] };
}

export function hidesRankedinEventImages(event, competition) {
    return competition?.source === 'archive'
        || (!competition && !!event && mayReadHistoricalEventArchive(withExactEventId(event), rankedinEventReference(event)));
}

export function isRankedinHostedImage(image) {
    try {
        const host = new URL(image, 'https://4mpadel.co.za').hostname;
        return /(?:^|\.)rankedin\.com$|^rankedin[^.]*\..+\.azurefd\.net$/i.test(host);
    } catch {
        return false;
    }
}

export function publicEventLandingImage(event, hideRankedinImages) {
    const image = getEventImage(event);
    if (!hideRankedinImages || !isRankedinHostedImage(image)) return image;
    return [event.custom_image_url, event.poster_image_url, event.image_url]
        .find(candidate => candidate && !isRankedinHostedImage(candidate)) ?? getDefaultEventBackground(event);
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
