import { isPublicDrawEvent, loadPublishedNativeDraws } from '../../mobile/src/lib/event-draws.ts';
import { mayReadHistoricalEventArchive, rankedinEventReference, readRankedinEventArchive } from '../../mobile/src/lib/rankedin-event-archive.ts';
import { isPublicMovedTournament, rankedinTournamentReference } from '../../mobile/src/lib/tournament-handovers.ts';
import { readRankedinCompetitionHandover } from './rankedinLink.js';
import { KIT_KAT_LEAGUE_ID, isKitKatCalendarEvent, readKitKatCalendarSeason } from './kitKatLeagueData.js';
import { getDefaultEventBackground, getEventImage } from './imageUtils.js';

export const rankedInPublicEventsEnabled = import.meta.env?.VITE_PUBLIC_RANKEDIN_EVENTS !== 'false';
export const unarchivedEventMessage = 'This event has no verified competition archive in 4M.';

const calendarIdentity = '*,event_id_text:id::text';
const exactLegacyTournament = event => event && !event.is_league
    ? rankedinTournamentReference(event.rankedin_id, event.rankedin_url, true) : null;

export function withExactEventId(event) {
    if (!event) return null;
    return event.event_id_text && !Number.isSafeInteger(event.id) ? { ...event, id: event.event_id_text } : event;
}

async function findCalendarEvent(client, routeId, native) {
    if (!/^\d+$/.test(routeId)) {
        const { data } = await client.from('calendar').select(calendarIdentity).eq('slug', routeId).maybeSingle();
        if (data || rankedInPublicEventsEnabled) return withExactEventId(data);
        const alias = await client.rpc('resolve_calendar_slug_alias', { p_slug: routeId });
        const id = alias.error ? null : rankedinTournamentReference(alias.data, null, true);
        return id ? findCalendarEvent(client, id, true) : null;
    }
    if (native) {
        const { data } = await client.from('calendar').select(calendarIdentity).eq('id', routeId).maybeSingle();
        return withExactEventId(data);
    }

    const identity = rankedInPublicEventsEnabled ? '*' : calendarIdentity;
    const reference = rankedInPublicEventsEnabled ? rankedinEventReference : exactLegacyTournament;
    const kitKatBookmark = routeId === String(KIT_KAT_LEAGUE_ID);
    const matchesReference = event => reference(event) === routeId || (kitKatBookmark && isKitKatCalendarEvent(event));
    const { data: exact } = await client.from('calendar').select(identity).eq('rankedin_id', routeId).limit(2);
    if (exact?.length) return exact.length === 1 && matchesReference(exact[0]) ? withExactEventId(exact[0]) : null;
    const { data: linked } = await client.from('calendar').select(identity).ilike('rankedin_url', `%/tournament/${routeId}%`);
    const matches = (linked ?? []).filter(matchesReference);
    if (matches.length || !kitKatBookmark) return matches.length === 1 ? withExactEventId(matches[0]) : null;
    const { data: leagueLinks } = await client.from('calendar').select(identity).ilike('rankedin_url', `%/teamleague/${routeId}%`);
    const leagueMatches = (leagueLinks ?? []).filter(isKitKatCalendarEvent);
    return leagueMatches.length === 1 ? withExactEventId(leagueMatches[0]) : null;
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
    if (!rankedInPublicEventsEnabled && (!event || !isPublicDrawEvent(event))) return { source: 'unavailable' };
    if (await readKitKatCalendarSeason(client, event)) return { source: 'kitkat' };
    if (!rankedInPublicEventsEnabled && isKitKatCalendarEvent(event)) return { source: 'unarchived' };
    const source = await loadPublicCompetitionSource(client, event, legacyProviderId);
    if (source.source !== 'rankedin') return source;
    const noArchive = rankedInPublicEventsEnabled ? source : { source: 'unarchived' };
    const providerId = String(source.providerId);
    const exactProviderId = rankedInPublicEventsEnabled ? rankedinEventReference(event) : exactLegacyTournament(event);
    if (exactProviderId !== providerId) return noArchive;

    const record = withExactEventId(event);
    const summary = await readRankedinEventArchive(client, record, providerId, 'summary');
    if (!summary) return noArchive;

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
    return !rankedInPublicEventsEnabled || ['archive', 'kitkat'].includes(competition?.source)
        || (!competition && !!event && mayReadHistoricalEventArchive(withExactEventId(event), rankedinEventReference(event)));
}

export function isRankedinHostedImage(image) {
    try {
        const host = new URL(image, 'https://4mpadel.co.za').hostname.replace(/\.+$/, '');
        return /(?:^|\.)rankedin\.com$|^rankedin[^.]*\..+\.azurefd\.net$|^rankedin\.ladesk\.com$/i.test(host);
    } catch {
        return false;
    }
}

export function publicEventAsset(url) {
    return url && (rankedInPublicEventsEnabled || !isRankedinHostedImage(url)) ? url : undefined;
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

export async function resolvePublishedHandover(client, providerId) {
    try {
        const handover = await readRankedinCompetitionHandover(client, providerId);
        if (!handover) return undefined;
        if (handover.status !== 'moved' || typeof handover.eventId !== 'string'
            || !rankedinTournamentReference(handover.eventId, null, true)) return null;
        const { data, error } = await client.from('calendar').select(calendarIdentity).eq('id', handover.eventId).maybeSingle();
        return !error && isPublicMovedTournament(data, handover.eventId) ? withExactEventId(data) : null;
    } catch {
        // A stale or unreadable handover cannot reopen the retired source.
        return null;
    }
}

export async function resolvePublicCalendarBookmark(client, bookmark, current) {
    if (rankedInPublicEventsEnabled || current?.is_manual) return current;
    const oldProviderId = current ? exactLegacyTournament(current) : rankedinTournamentReference(bookmark, null, true);
    if (!oldProviderId || (current && !isPublicDrawEvent(current))) return current;
    const moved = await resolvePublishedHandover(client, oldProviderId);
    if (moved !== undefined) return moved;
    if (current) return current;
    const linked = await findCalendarEvent(client, oldProviderId, false);
    return linked && isPublicDrawEvent(linked) ? linked : null;
}

export async function loadPublicDrawSource(client, routeId, native = false) {
    const unavailable = { event: null, providerId: null, archive: null };
    if (typeof routeId !== 'string' || !routeId) return unavailable;
    let event;
    try {
        event = await findCalendarEvent(client, routeId, native);
    } catch {
        event = null;
    }
    if (native) return { event, providerId: null, archive: null };
    // Numeric Draws/Results bookmarks identify provider tournaments. Matching league slugs keep their own identity.
    const numeric = /^\d+$/.test(routeId);
    const providerId = numeric ? routeId
        : rankedInPublicEventsEnabled ? event && rankedinEventReference(event) : exactLegacyTournament(event);
    if (providerId && (numeric || !rankedInPublicEventsEnabled)) {
        const moved = await resolvePublishedHandover(client, providerId);
        if (moved !== undefined) return { ...unavailable, event: moved };
    }
    if (!rankedInPublicEventsEnabled && event && !isPublicDrawEvent(event)) return unavailable;
    if (await readKitKatCalendarSeason(client, event)) return { ...unavailable, event, kitKat: true };
    if (!rankedInPublicEventsEnabled && isKitKatCalendarEvent(event)) return { ...unavailable, event, unarchived: true };
    if (event?.is_manual) {
        const { source } = await loadPublicCompetitionSource(client, event).catch(() => ({ source: 'unavailable' }));
        if (source === 'native') return { ...unavailable, event };
        if (source === 'unavailable') return unavailable;
    }

    const archiveAllowed = rankedInPublicEventsEnabled || exactLegacyTournament(event) === providerId;
    const archive = providerId && archiveAllowed ? await readRankedinEventArchive(client, event, providerId, 'classes') : null;
    if (archive || rankedInPublicEventsEnabled) return { event, providerId, archive };
    return { ...unavailable, event, unarchived: Boolean(event) };
}

export async function loadPublicDrawSection(client, event, providerId, archive, section, fallback, selection) {
    if (!archive) return rankedInPublicEventsEnabled ? fallback() : null;
    const saved = await readRankedinEventArchive(client, event, providerId, section, selection);
    return saved?.payload ?? null;
}
