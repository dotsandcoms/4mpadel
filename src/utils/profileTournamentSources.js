import { rankedinTournamentReference } from '../../mobile/src/lib/tournament-handovers.ts';
import { readArchivedPlayerParticipation } from '../../mobile/src/lib/player-participation-archive.ts';

function calendarId(value) {
    if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
    return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
        && (value.length < 19 || value <= '9223372036854775807') ? value : null;
}

export function profileEventDestination(event, allowLegacy) {
    if (event?.slug || calendarId(event?.db_id)) {
        return { path: '/calendar/' + encodeURIComponent(event.slug || event.db_id), external: false };
    }
    if (allowLegacy && !event?.archiveKind) {
        const provider = rankedinTournamentReference(event?.providerTournamentId || event?.id, null, true);
        if (provider) return { path: 'https://www.rankedin.com/en/tournament/' + provider, external: true };
    }
    return null;
}

function calendarProviderTournamentId(event) {
    if (event.is_league || event.is_quick_event) return null;
    return rankedinTournamentReference(event.rankedin_id, event.rankedin_url, true);
}

export async function showPlayerTournaments({ signal, read4M, readSaved, readLegacy, build, show }) {
    const saved = readSaved ? Promise.resolve().then(readSaved).catch(() => []) : [];
    const legacy = readLegacy ? Promise.resolve().then(readLegacy).catch(() => []) : [];
    const current = await read4M();
    if (signal.aborted) return;
    const direct = await build(current, [], signal, []);
    if (signal.aborted) return;
    show(direct);

    const archived = await saved;
    if (signal.aborted) return;
    if (Array.isArray(archived) && archived.length) {
        const withArchive = await build(current, [], signal, archived);
        if (signal.aborted) return;
        show(withArchive);
    }

    const history = await legacy;
    if (signal.aborted || !Array.isArray(history) || history.length === 0) return;
    const combined = await build(current, history, signal, Array.isArray(archived) ? archived : []);
    if (!signal.aborted) show(combined);
}

const savedCalendarFields = 'id,event_id_text:id::text,slug,event_name,rankedin_id,rankedin_url,is_league,is_quick_event,'
    + 'is_manual,registration_access,is_visible,sanction_status,event_status,cancelled_at,sapa_status,start_date,end_date';

function canOpenSavedCalendarEvent(row) {
    return row.is_visible !== false && row.cancelled_at == null
        && (row.registration_access ?? 'public') === 'public'
        && (row.sanction_status ?? 'approved') === 'approved'
        && !['draft', 'pending', 'private', 'cancelled', 'canceled', 'withdrawn'].includes(String(row.event_status ?? '').trim().toLowerCase());
}

export async function readProfileSavedParticipation(client, player, signal) {
    const archive = await readArchivedPlayerParticipation(client, player.player_id_text ?? player.id, player.rankedin_id, signal);
    if (!archive?.events.length || signal.aborted) return [];

    const ids = [...new Set(archive.events.flatMap(event => event.calendarId ?? []))];
    const published = new Map();
    for (let index = 0; index < ids.length && !signal.aborted; index += 100) {
        const batch = ids.slice(index, index + 100);
        const { data, error } = await client.from('calendar').select(savedCalendarFields).in('id', batch).abortSignal(signal);
        if (error) continue;
        for (const row of data ?? []) {
            const id = calendarId(row.event_id_text ?? row.id);
            if (id && batch.includes(id) && canOpenSavedCalendarEvent(row)) published.set(id, row);
        }
    }

    return signal.aborted ? [] : archive.events.map(event => {
        const calendar = published.get(event.calendarId);
        return {
            ...calendar,
            id: 'archived_' + event.kind + '_' + event.providerId,
            ...(calendar && { db_id: Number.isSafeInteger(calendar.id) ? calendar.id : event.calendarId }),
            providerTournamentId: event.kind === 'tournament' ? event.providerId : null,
            archiveKind: event.kind,
            name: calendar?.event_name || event.name,
            start_date: calendar?.start_date || event.startDate,
            end_date: calendar?.end_date || event.endDate || event.startDate,
            state: 4,
        };
    });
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

export async function buildProfileTournaments(client, player, { localRegs, scheduleRows, participants }, legacy, signal, archived = []) {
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

    const exactOwnedIds = new Set([...owned.keys()].map(calendarId).filter(Boolean));
    const ownedProviderIds = new Set([...owned.values()].map(calendarProviderTournamentId).filter(Boolean));
    const saved = archived.filter(event => {
        const id = calendarId(event.db_id);
        if (exactOwnedIds.has(id) || ownedProviderIds.has(event.providerTournamentId)) return false;
        if (id) exactOwnedIds.add(id);
        return true;
    });
    const savedProviderIds = new Set(saved.flatMap(event => event.providerTournamentId ?? []));
    const prior = new Map(legacy.filter(event => !ownedProviderIds.has(event.providerTournamentId)
        && !savedProviderIds.has(event.providerTournamentId))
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

    const rows = [...owned.values(), ...saved, ...prior.values()];
    const unregisteredEvents = rows.filter(row => !row.archiveKind).map(row => row.db_id)
        .filter(id => id && !registeredIds.has(id));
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
        if (event.state === 4 || (end < startOfToday && event.state !== 2)) past.push(event);
        else if (end >= startOfToday && event.state !== 2) upcoming.push(event);
    }

    upcoming.sort((left, right) => new Date(left.start_date) - new Date(right.start_date));
    past.sort((left, right) => new Date(right.start_date) - new Date(left.start_date));
    return { upcoming, past };
}
