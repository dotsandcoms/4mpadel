import { extractRankedinId } from './rankedinLink.js';

const published = ['published', 'in_progress', 'completed'];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function loadPublicNativeDrawStatus(client, event) {
    if (!event?.is_manual) return null;
    const { data, error } = await client.from('draws').select('status').eq('event_id', event.id).in('status', published);
    if (error) throw error;
    if (!data?.length) return null;
    return { hasResults: data.some(draw => draw.status === 'completed') };
}

export function publicNativeDrawPath(event) {
    return `/native-draws/${encodeURIComponent(event.slug || event.id)}`;
}

export async function resolvePublicDrawRoute(client, reference, nativeRoute) {
    const numeric = /^\d+$/.test(reference);
    const providerReference = numeric && !nativeRoute;
    const column = providerReference ? 'rankedin_id' : nativeRoute && (numeric || uuid.test(reference)) ? 'id' : 'slug';
    const lookup = await client.from('calendar').select('*').eq(column, reference).maybeSingle();
    if (lookup.error && !(providerReference && lookup.error.code === 'PGRST116')) throw lookup.error;

    let event = lookup.data || null;
    if (!event && providerReference && !lookup.error) {
        const { data: linked, error } = await client.from('calendar').select('*')
            .ilike('rankedin_url', `%tournament/${reference}%`).maybeSingle();
        if (error && error.code !== 'PGRST116') throw error;
        if ((extractRankedinId(linked?.rankedin_id) || extractRankedinId(linked?.rankedin_url)) === reference) event = linked;
    }

    if (nativeRoute) return event ? { source: 'native', event } : null;

    const rankedinId = providerReference ? reference : extractRankedinId(event?.rankedin_id) || extractRankedinId(event?.rankedin_url);
    if (event?.is_manual && (!rankedinId || await loadPublicNativeDrawStatus(client, event))) return { source: 'native', event };
    return rankedinId ? { source: 'rankedin', event, rankedinId } : null;
}
