import { rankedinTournamentReference } from '../../mobile/src/lib/tournament-handovers.ts';

function calendarProviderTournamentId(event) {
    if (event.is_league || event.is_quick_event) return null;
    return rankedinTournamentReference(event.rankedin_id, event.rankedin_url, true);
}

export async function showPlayerTournaments({ signal, read4M, readLegacy, build, show }) {
    const legacy = readLegacy ? Promise.resolve().then(readLegacy).catch(() => []) : [];
    const current = await read4M();
    if (signal.aborted) return;
    const direct = await build(current, [], signal);
    if (signal.aborted) return;
    show(direct);

    const history = await legacy;
    if (signal.aborted || !Array.isArray(history) || history.length === 0) return;
    const combined = await build(current, history, signal);
    if (!signal.aborted) show(combined);
}

function rowForCalendar(event, participation) {
    return {
        ...event,
        id: (participation.isRegistered ? 'local_' : 'schedule_') + event.id,
        db_id: event.id,
        name: event.event_name,
        state: 1,
        ...participation,
    };
}

function actorPaid(row, email) {
    return (row.email?.toLowerCase() === email && row.payment_status === 'paid')
        || (row.partner_email?.toLowerCase() === email && row.partner_payment_status === 'paid');
}

function paidEntryMatchesPlayer(payment, player) {
    if (player.id && payment.player_id === player.id) return true;
    const email = player.email?.toLowerCase().trim();
    const profileName = player.name?.toLowerCase().trim();
    const metadata = payment.metadata || {};
    return Boolean((email && metadata.email?.toLowerCase().trim() === email)
        || (profileName && Array.isArray(metadata.line_items) && metadata.line_items.some(item =>
            ['entry_fee', 'entry'].includes(item.type) && item.player?.toLowerCase().trim() === profileName)));
}

async function readPaidEntries(client, player, eventIds, signal) {
    if (eventIds.length === 0) return [];
    let query = client.from('payments').select('event_id, metadata, player_id')
        .eq('status', 'success').eq('payment_type', 'event_entry_fee').in('event_id', eventIds);
    if (player.id) {
        query = query.or(`player_id.eq.${player.id},metadata->>email.ilike.${player.email}`);
    } else {
        query = query.filter('metadata->>email', 'ilike', player.email);
    }
    const { data } = await query.abortSignal(signal);
    return (data || []).filter(row => paidEntryMatchesPlayer(row, player)).map(row => row.event_id);
}

export async function buildProfileTournaments(client, player, { localRegs, scheduleRows, participants }, legacy, signal) {
    const owned = new Map();
    const email = player.email.toLowerCase();
    const registeredIds = new Set(localRegs.map(row => row.event_id));
    const paidIds = new Set(localRegs.filter(row => actorPaid(row, email)).map(row => row.event_id));
    for (const registration of localRegs) {
        const event = registration.calendar;
        if (!event || owned.has(event.id)) continue;
        const paymentStatus = registration.email?.toLowerCase() === email
            ? registration.payment_status : registration.partner_payment_status;
        owned.set(event.id, rowForCalendar(event, { isRegistered: true, payment_status: paymentStatus }));
    }
    for (const { calendar: event } of scheduleRows) {
        if (!event) continue;
        const existing = owned.get(event.id);
        if (existing) existing.fromSchedule = true;
        else owned.set(event.id, rowForCalendar(event, { fromSchedule: true, isRegistered: false }));
    }

    const ownedProviderIds = new Set([...owned.values()].map(calendarProviderTournamentId).filter(Boolean));
    const prior = new Map(legacy.filter(event => !ownedProviderIds.has(event.providerTournamentId))
        .map(event => [event.providerTournamentId ? 'tournament:' + event.providerTournamentId : 'other:' + event.id, { ...event }]));
    if ([...prior.values()].some(event => event.providerTournamentId)) {
        const { data } = await client.from('calendar')
            .select('id, slug, rankedin_id, rankedin_url, is_league, is_quick_event, city, venue, registered_players, organiser_name, sapa_status, image_url, entry_fee, category_fees, event_name, is_manual, allow_payments')
            .abortSignal(signal);
        const byProviderId = new Map((data || []).map(event => [calendarProviderTournamentId(event), event]));
        for (const event of prior.values()) {
            if (!event.providerTournamentId) continue;
            const match = byProviderId.get(event.providerTournamentId);
            if (match) Object.assign(event, { ...match, id: event.id, db_id: match.id, name: match.event_name || event.name });
        }
    }

    const rows = [...owned.values(), ...prior.values()];
    const unregisteredEvents = rows.map(row => row.db_id).filter(id => id && !registeredIds.has(id));
    const paidEntries = await readPaidEntries(client, player, [...new Set(unregisteredEvents)], signal);
    for (const id of paidEntries) paidIds.add(id);
    for (const participant of participants) {
        if (participant.is_paid === true && !registeredIds.has(participant.event_id)) paidIds.add(participant.event_id);
    }

    const upcoming = [], past = [];
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    for (const event of rows) {
        if (event.db_id) {
            event.isPaid = paidIds.has(event.db_id);
            if (event.isPaid && event.payment_status === 'pending') event.payment_status = 'paid';
            if (event.isPaid || registeredIds.has(event.db_id)) event.isRegistered = true;
        }
        const end = new Date(event.end_date || event.start_date);
        end.setHours(23, 59, 59, 999);
        if (end >= startOfToday && event.state !== 2) upcoming.push(event);
        if (event.state === 4 || (end < startOfToday && event.state !== 2)) past.push(event);
    }

    upcoming.sort((left, right) => new Date(left.start_date) - new Date(right.start_date));
    past.sort((left, right) => new Date(right.start_date) - new Date(left.start_date));
    return { upcoming, past };
}
