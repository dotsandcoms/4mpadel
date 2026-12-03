import { clubCalendarCtaLabel, clubCalendarStatusLabel } from '../../mobile/src/lib/calendar-participation.ts';

export const scheduleParticipationLabel = event => (
    [clubCalendarStatusLabel(event.participationClubStatus), event.participationTeamName].filter(Boolean).join(' · ')
);

/** Mirror EventDetails / FeaturedSections: outstanding fee → Pay Now; otherwise Manage Entry.
 *  Curated schedule-only events the user hasn't registered for get a Register CTA
 *  (same as FeaturedSections) — it just opens the event page to start registration. */
export const resolveScheduleEntryCta = (event) => {
    if (!event?.db_id && !event?.slug && event?.providerUrl) return { label: 'View event', action: 'view' };
    if (event?.participationClubStatus && !event.hasOutstandingPayment) return {
        label: clubCalendarCtaLabel(event.participationClubStatus),
        action: event.participationClubStatus === 'rostered' ? 'club-fixtures' : 'league-signup',
    };
    if (event?.hasCalendarRegistration !== true) {
        if (event?.participationStatus === 'pending') return { label: 'Check team request', action: 'league-signup' };
        if (event?.participationKind === 'league') return { label: 'View team', action: 'league-team' };
        if (event?.participationKind === 'tournament') return { label: 'View event', action: 'view' };
    }
    if (event?.fromSchedule && !event?.isRegistered) return { label: 'Register', action: 'register' };
    const hasFee = Number(event?.entry_fee) > 0
        || (event?.category_fees && Object.keys(event.category_fees).length > 0);
    const paymentsAllowed = event?.allow_payments === true;
    if (event?.isPaid === true && event?.hasOutstandingPayment && hasFee && paymentsAllowed) {
        return { label: 'Pay balance', action: 'manage' };
    }
    const needsPay = event?.isPaid !== true && hasFee && paymentsAllowed;
    if (needsPay) return { label: 'Pay Now', action: 'pay' };
    return { label: 'Manage Entry', action: 'manage' };
};

/** Same hand-off as Featured Events → EventDetails (state.eventCta). */
export const navigateToEntryCta = (navigate, event, cta) => {
    const path = event.slug || event.db_id
        ? `/calendar/${event.slug || event.db_id}`
        : null;
    if (!path) return;
    const action = cta?.action;
    if (action === 'club-fixtures') {
        navigate(`${path}?tab=fixtures`);
        return;
    }
    if (action === 'league-signup' || action === 'league-team') {
        navigate(`${path}${action === 'league-signup' ? '?section=signup' : '?tab=teams'}`);
        return;
    }
    if (action === 'pay' || action === 'manage') {
        navigate(path, { state: { eventCta: action } });
        return;
    }
    navigate(path);
};
