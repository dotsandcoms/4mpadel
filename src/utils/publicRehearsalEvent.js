import { isFictionalRehearsalEventId } from './adminRehearsalTarget.js';

export const publicRehearsalEventFields = [
    'id', 'slug', 'event_name', 'venue', 'start_date', 'end_date', 'sapa_status',
    'is_manual', 'is_visible', 'event_status', 'cancelled_at', 'registration_access',
    'registration_closes_at', 'sanction_status', 'allow_payments', 'allow_payments_after_close',
    'payment_method', 'weekly_payment_policy', 'rankedin_id', 'rankedin_url', 'is_league',
    'is_weekly', 'is_quick_event', 'series_id', 'paystack_subaccount_checkout',
].join(',');

export function paidRehearsalIdentity(run, day, eventId) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(run ?? '') || run.length > 24
        || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? '') || !isFictionalRehearsalEventId(eventId)) return null;
    const date = new Date(day + 'T00:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 2026 || date.getUTCFullYear() > 2200
        || date.toISOString().slice(0, 10) !== day) return null;
    return {
        eventId, slug: 'paid-rehearsal-' + run + '-' + day, day,
        title: 'Fictional paid tournament rehearsal', venue: 'Fictional paid rehearsal courts',
    };
}

export function paidRehearsalPaths({ slug }) {
    return ['/native-draws/' + slug, '/calendar/' + slug];
}

export function isExactPublicRehearsalEvent(event, fixture) {
    const deadline = Date.parse(event?.registration_closes_at);
    return event && String(event.id) === fixture.eventId && event.slug === fixture.slug
        && event.event_name === fixture.title && event.venue === fixture.venue
        && event.start_date === fixture.day && event.end_date === fixture.day && event.sapa_status === 'Gold'
        && event.is_manual === true && event.is_visible === true && event.allow_payments === true
        && event.is_league === false && event.is_weekly === false && event.is_quick_event === false && event.series_id === null
        && ['active', 'finished', 'completed'].includes(event.event_status) && event.cancelled_at === null
        && event.sanction_status === 'approved' && event.registration_access === 'public'
        && Number.isFinite(deadline) && deadline <= Date.now() && event.allow_payments_after_close === false
        && event.payment_method === 'platform' && event.paystack_subaccount_checkout === false && event.weekly_payment_policy === 'pay_now'
        && event.rankedin_id === null && event.rankedin_url === null;
}
