import { isFictionalRehearsalEventId } from './adminRehearsalTarget.js';

export const organiserReviewIdentity = Object.freeze({
    kind: 'organiser-review', eventId: '900120911', slug: 'free-rehearsal-organiser-review-2026-12-11',
    day: '2026-12-09', title: 'Fictional Organiser Review Open', venue: 'Fictional Review Courts',
});

const identityFields = [
    'id', 'slug', 'event_name', 'venue', 'start_date', 'end_date', 'sapa_status',
    'is_manual', 'is_visible', 'event_status', 'cancelled_at',
];

const paidRehearsalFields = [
    ...identityFields, 'registration_access',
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

export function publicRehearsalPaths({ slug }) {
    return ['/native-draws/' + slug, '/calendar/' + slug];
}

export function publicRehearsalEventFields(fixture) {
    return fixture.kind === 'organiser-review' ? [...identityFields, 'rankedin_id', 'rankedin_url'].join(',') : paidRehearsalFields;
}

export function isExactPublicRehearsalEvent(event, fixture) {
    const organiser = fixture.kind === 'organiser-review';
    const identity = organiser ? organiserReviewIdentity : fixture;
    const matchesIdentity = event && String(event.id) === identity.eventId && event.slug === identity.slug
        && event.event_name === identity.title && event.venue === identity.venue
        && event.start_date === identity.day && event.end_date === identity.day && event.sapa_status === 'Gold'
        && event.is_manual === true && event.is_visible === true
        && ['active', 'finished', 'completed'].includes(event.event_status) && event.cancelled_at === null
        && event.rankedin_id === null && event.rankedin_url === null;
    if (!matchesIdentity) return false;
    if (organiser) return true;

    const deadline = Date.parse(event.registration_closes_at);
    return event.allow_payments === true
        && event.is_league === false && event.is_weekly === false && event.is_quick_event === false && event.series_id === null
        && event.sanction_status === 'approved' && event.registration_access === 'public'
        && Number.isFinite(deadline) && deadline <= Date.now() && event.allow_payments_after_close === false
        && event.payment_method === 'platform' && event.paystack_subaccount_checkout === false && event.weekly_payment_policy === 'pay_now';
}
