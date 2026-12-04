import { extractRankedinId, readRankedinCompetitionHandover } from './rankedinLink.js';
import { readArchivedRankedinPublication } from './rankedinEventPublication.js';
import { KIT_KAT_LEAGUE_ID, isKitKatSourceLink, kitKatCompetitionPath, readKitKatCalendarSeason } from './kitKatLeagueData.js';
import { clubLeagueCalendarScope, isRankedinClubLeague, readPublicClubLeagueRound } from '../../mobile/src/lib/club-league-publication.ts';

const published = ['published', 'in_progress', 'completed'];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const isNumericReference = reference => /^\d+$/.test(reference);
const positiveId = /^[1-9]\d{0,18}$/;
const calendarId = value => typeof value === 'string' && positiveId.test(value)
    && (value.length < 19 || value <= '9223372036854775807');
const calendarFields = '*,event_id_text:id::text';
const kitKatProviderId = String(KIT_KAT_LEAGUE_ID);
const kitKatLegacyLinks = ['tournament', 'teamleague'].flatMap(kind => ['', '/%', '?%', '#%']
    .map(suffix => `rankedin_url.ilike.%/${kind}/${kitKatProviderId}${suffix}`)).join(',');

function isImportedKitKatLink(event) {
    return event?.is_manual !== true && isKitKatSourceLink(event?.rankedin_url);
}

export function withExactCalendarId(row) {
    if (!row) return null;
    const { event_id_text: exactId, ...event } = row;
    return calendarId(exactId) && !Number.isSafeInteger(event.id) ? { ...event, id: exactId } : event;
}

function isPublicDrawEvent(event) {
    const status = String(event?.event_status ?? '').toLowerCase();
    return event && event.is_visible !== false && event.cancelled_at == null
        && !['draft', 'pending', 'private', 'withdrawn', 'cancelled', 'canceled'].includes(status)
        && (!event.registration_access || event.registration_access === 'public')
        && (!event.sanction_status || event.sanction_status === 'approved');
}

export async function loadPublicNativeDrawStatus(client, event) {
    if (!event?.is_manual) return null;
    const { data, error } = await client.from('draws').select('status').eq('event_id', event.id).in('status', published);
    if (error) throw error;
    if (!data?.length) return null;
    return { hasResults: data.some(draw => draw.status === 'completed') };
}

export function publicNativeDrawPath(event) {
    const slug = event.slug;
    const reference = slug && !isNumericReference(slug) && !uuid.test(slug) ? slug : event.id;
    return `/native-draws/${encodeURIComponent(reference)}`;
}

export async function loadFeaturedEventDrawLink(client, event, getTournamentClasses) {
    if (!isPublicDrawEvent(event)) return null;

    if (isRankedinClubLeague(event)) {
        const scope = clubLeagueCalendarScope(event);
        const round = scope ? await readPublicClubLeagueRound(client, scope) : null;
        return round ? { label: 'Results', href: `/calendar/${encodeURIComponent(event.slug || event.id)}?tab=results` } : null;
    }

    const native = await loadPublicNativeDrawStatus(client, event);
    if (native) {
        const tab = native.hasResults ? 'results' : 'draws';
        return { label: native.hasResults ? 'Results' : 'Draws', href: `${publicNativeDrawPath(event)}?tab=${tab}` };
    }

    if (isImportedKitKatLink(event)) {
        const season = await readKitKatCalendarSeason(client, event);
        return season ? { label: 'Standings', href: kitKatCompetitionPath('results') } : null;
    }

    const rankedinId = extractRankedinId(event.rankedin_id) || extractRankedinId(event.eventId) || extractRankedinId(event.rankedin_url);
    if (!rankedinId) return null;
    const reference = encodeURIComponent(event.slug && !isNumericReference(event.slug) ? event.slug : rankedinId);
    const archive = await readArchivedRankedinPublication(client, event, rankedinId, 'summary');
    if (archive) {
        return { label: archive.payload.hasResults ? 'Results' : 'Draws', href: `/${archive.payload.hasResults ? 'results' : 'draws'}/${reference}` };
    }
    const classes = await getTournamentClasses(rankedinId);
    const publishedClasses = Array.isArray(classes) ? classes.filter(division => division?.IsPublished === true) : [];
    const hasResults = publishedClasses.some(division => division.HasResults === true);
    const hasDraw = publishedClasses.some(division => Array.isArray(division.TournamentDraws) && division.TournamentDraws.length > 0);
    if (!hasResults && !hasDraw) return null;
    return { label: hasResults ? 'Results' : 'Draws', href: `/${hasResults ? 'results' : 'draws'}/${reference}` };
}

export async function resolvePublicDrawRoute(client, reference, nativeRoute, preview = false) {
    const numeric = isNumericReference(reference);
    const providerReference = numeric && !nativeRoute;
    const column = providerReference ? 'rankedin_id' : nativeRoute && (numeric || uuid.test(reference)) ? 'id' : 'slug';
    const lookup = await client.from('calendar').select(calendarFields).eq(column, reference).maybeSingle();
    if (lookup.error && !(providerReference && lookup.error.code === 'PGRST116')) throw lookup.error;

    let event = withExactCalendarId(lookup.data);
    if (providerReference && reference === kitKatProviderId && (!event || isImportedKitKatLink(event))) {
        if (lookup.error) return null;
        const { data: linked, error } = await client.from('calendar').select(calendarFields).or(kitKatLegacyLinks).maybeSingle();
        if (error && error.code !== 'PGRST116') throw error;
        const linkedEvent = withExactCalendarId(linked);
        // These old numeric bookmarks carry no competition type. Conflicting links cannot choose a league.
        if (error || (event && linkedEvent && String(event.id) !== String(linkedEvent.id))) return null;
        if (!event && (isImportedKitKatLink(linkedEvent)
            || (extractRankedinId(linkedEvent?.rankedin_id) || extractRankedinId(linkedEvent?.rankedin_url)) === reference)) {
            event = linkedEvent;
        }
    } else if (!event && providerReference && !lookup.error) {
        const { data: linked, error } = await client.from('calendar').select(calendarFields)
            .ilike('rankedin_url', `%tournament/${reference}%`).maybeSingle();
        if (error && error.code !== 'PGRST116') throw error;
        if ((extractRankedinId(linked?.rankedin_id) || extractRankedinId(linked?.rankedin_url)) === reference) event = withExactCalendarId(linked);
    }

    if (nativeRoute) {
        if (!event || (numeric && String(event.id) !== reference)) return null;
        if (!preview && !isPublicDrawEvent(event)) return null;
        return { source: 'native', event };
    }
    if (isRankedinClubLeague(event)) return { source: 'clubleague', event };
    if (isImportedKitKatLink(event)) {
        return await readKitKatCalendarSeason(client, event) ? { source: 'kitkat', event } : null;
    }

    if (providerReference && !event && calendarId(reference) && typeof client.rpc === 'function') {
        const handover = await readRankedinCompetitionHandover(client, reference);
        if (handover) {
            if (handover?.status === 'unavailable') return null;
            if (!calendarId(handover.eventId)
                || (handover.slug !== null && (typeof handover.slug !== 'string' || !handover.slug.trim()))) {
                throw new Error('Could not verify the moved tournament.');
            }
            const { data, error: movedError } = await client.from('calendar').select(calendarFields).eq('id', handover.eventId).maybeSingle();
            if (movedError) throw movedError;
            const moved = withExactCalendarId(data);
            if (!moved || String(moved.id) !== handover.eventId || moved.is_manual !== true || moved.is_visible === false
                || ['cancelled', 'canceled', 'archived'].includes(String(moved.event_status ?? '').toLowerCase())
                || moved.cancelled_at != null || moved.rankedin_id || moved.rankedin_url
                || (moved.registration_access && moved.registration_access !== 'public')
                || (moved.sanction_status && moved.sanction_status !== 'approved')) return null;
            return { source: 'native', event: moved };
        }
    }
    const rankedinId = providerReference ? reference : extractRankedinId(event?.rankedin_id) || extractRankedinId(event?.rankedin_url);
    if (event?.is_manual && (!rankedinId || await loadPublicNativeDrawStatus(client, event))) return { source: 'native', event };
    return rankedinId ? { source: 'rankedin', event, rankedinId } : null;
}
