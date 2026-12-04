import { calendarParticipationId, readMyCalendarParticipation } from '../../mobile/src/lib/calendar-participation.ts';
import { readArchivedPlayerParticipation } from '../../mobile/src/lib/player-participation-archive.ts';
import { excludeProviderTournaments, providerParticipationTournamentId, readTournamentHandovers } from '../../mobile/src/lib/tournament-handovers.ts';
import { archivedParticipationEvents } from './playerParticipationArchive.js';
import { fetchScheduledEventsWithCalendar } from './playerSchedule';

const calendarFields = 'id, event_id_text:id::text, slug, event_name, start_date, end_date, rankedin_id, rankedin_url, city, venue, registered_players, organiser_name, sapa_status, image_url, entry_fee, category_fees, is_manual, is_league, is_visible, event_status, registration_access, sanction_status, allow_payments';
const providerKinds = { 2: 'clubleague', 3: 'teamleague', 4: 'tournament' };
const address = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const joinedCalendar = row => Array.isArray(row.calendar) ? row.calendar[0] : row.calendar;
const calendarRowId = row => calendarParticipationId(row?.event_id_text ?? row?.id);

function providerReference(idValue, urlValue, expectedKind) {
    const id = calendarParticipationId(idValue);
    const url = typeof urlValue === 'string' ? urlValue.trim() : '';
    const link = url.match(/^(?:https:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?(tournament|teamleague|clubleague)\/([1-9]\d*)(?=[/?#]|$)/i);
    if (link) {
        const kind = link[1].toLowerCase();
        if ((id && id !== link[2]) || (expectedKind && expectedKind !== kind) || !calendarParticipationId(link[2])) return null;
        return { id: link[2], kind, url: url.startsWith('/') ? `https://www.rankedin.com${url}` : url };
    }
    if (url || !id || !expectedKind) return null;
    return { id, kind: expectedKind, url: `https://www.rankedin.com/en/${expectedKind}/${id}` };
}

function calendarReference(event) {
    const onlyKnownKind = !event.rankedin_url && event.is_league !== true ? 'tournament' : null;
    const reference = providerReference(event.rankedin_id, event.rankedin_url, onlyKnownKind);
    if (!reference || (reference.kind === 'tournament' && event.is_league === true)
        || (reference.kind !== 'tournament' && event.is_league === false)) return null;
    return reference;
}

const providerKey = reference => `${reference.kind}:${reference.id}`;

export function playerEventProviderLink(event) {
    const reference = providerReference(event?.id, event?.providerUrl, providerKinds[event?.providerType]);
    return reference?.url || null;
}

const publicForParticipation = (event, includeCancelled = false) => event.is_visible !== false && (!event.sanction_status || event.sanction_status === 'approved')
    && (!event.registration_access || event.registration_access === 'public') && (includeCancelled || event.event_status !== 'cancelled');

export function mergePlayerCalendar({ email, provider = [], calendars = [], scheduled = [], registrations = [], participation = [], legacyPaidIds = [], includeCancelledLinks = false }) {
    const accountEmail = address(email);
    const byId = new Map();
    for (const calendar of [...scheduled.map(joinedCalendar), ...registrations.map(joinedCalendar), ...calendars]) {
        const id = calendarRowId(calendar);
        if (id) byId.set(id, calendar);
    }
    const byProvider = new Map();
    for (const [id, calendar] of byId) {
        const reference = calendarReference(calendar);
        if (!reference || !publicForParticipation(calendar, includeCancelledLinks)) continue;
        const key = providerKey(reference);
        byProvider.set(key, byProvider.has(key) ? null : id);
    }
    const rows = new Map();
    const anyRegistrations = new Set();
    const savedEntry = id => {
        const event = byId.get(id);
        if (!rows.has(id) && event) rows.set(id, { ...event, id: `local_${id}`, db_id: Number.isSafeInteger(event.id) ? event.id : id, name: event.event_name, state: 1 });
        return rows.get(id);
    };
    for (const row of scheduled) {
        const event = savedEntry(calendarRowId(joinedCalendar(row)));
        if (event) event.fromSchedule = true;
    }
    for (const row of registrations) {
        const id = calendarRowId(joinedCalendar(row));
        const isRegistrant = accountEmail && address(row.email) === accountEmail;
        const isPartner = accountEmail && address(row.partner_email) === accountEmail;
        if (!id || (!isRegistrant && !isPartner)) continue;
        anyRegistrations.add(id);
        if (String(row.status || '').toLowerCase() === 'withdrawn') continue;
        const event = savedEntry(id);
        const statuses = [isRegistrant && row.payment_status, isPartner && row.partner_payment_status].filter(Boolean).map(status => String(status).toLowerCase());
        event.isRegistered = true;
        event.hasCalendarRegistration = true;
        event.isPaid = event.isPaid === true || statuses.includes('paid');
        event.hasOutstandingPayment = event.hasOutstandingPayment === true
            || statuses.some(status => ['pending', 'failed', 'unpaid'].includes(status));
    }
    for (const item of participation) {
        const calendar = byId.get(item.eventId);
        if (!calendar || !publicForParticipation(calendar) || (item.kind === 'league') !== (calendar.is_league === true)) continue;
        if (item.clubStatus && (calendar.is_manual !== true || calendar.rankedin_id || calendar.rankedin_url)) continue;
        const event = savedEntry(item.eventId);
        event.participationKind = item.kind;
        event.participationStatus = item.status;
        if (item.clubStatus) event.participationClubStatus = item.clubStatus;
        if (item.teamName) event.participationTeamName = item.teamName;
        if (!anyRegistrations.has(item.eventId)) {
            if (item.status === 'registered') event.isRegistered = true;
            if (item.paid === true) event.isPaid = true;
        }
    }
    const external = new Map();
    for (const item of provider) {
        const reference = providerReference(item.id, item.providerUrl, providerKinds[item.providerType]);
        if (!reference) continue;
        const key = providerKey(reference);
        const id = byProvider.get(key);
        if (id) {
            const event = savedEntry(id);
            if (!event.hasCalendarRegistration && !event.participationStatus && !event.fromSchedule && !event.is_manual) event.state = item.state;
        } else if (!external.has(key)) {
            const { slug: _slug, ...fields } = item;
            external.set(key, { ...fields, eventKey: key, providerUrl: reference.url, providerType: reference.kind === 'teamleague' ? 3 : reference.kind === 'clubleague' ? 2 : 4 });
        }
    }
    for (const id of legacyPaidIds.map(calendarParticipationId)) {
        const event = rows.get(id);
        if (event && !anyRegistrations.has(id) && event.participationKind !== 'league') {
            event.isPaid = true;
            event.isRegistered = true;
        }
    }
    return [...rows.values(), ...external.values()];
}

function chunks(items, size = 15) {
    return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

export function splitPlayerCalendar(events, now = new Date()) {
    const today = new Date(now).setHours(0, 0, 0, 0);
    const upcoming = [];
    const past = [];
    for (const event of events) {
        if (!event.start_date || event.state === 2) continue;
        const end = new Date(event.end_date || event.start_date).setHours(23, 59, 59, 999);
        if (!Number.isFinite(end)) continue;
        if (event.state === 4 || ['completed', 'finished'].includes(event.event_status) || end < today) past.push(event);
        else upcoming.push(event);
    }
    const compare = (a, b) => new Date(a.start_date) - new Date(b.start_date);
    return { upcoming: upcoming.sort(compare), past: past.sort((a, b) => compare(b, a)) };
}

async function queryRows(request, signal) {
    try {
        const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
        return !error && Array.isArray(data) ? data : [];
    } catch {
        return [];
    }
}

async function linkedProviderCalendars(calendar, events, signal) {
    const refs = new Map();
    for (const item of events) {
        const reference = providerReference(item.id, item.providerUrl, providerKinds[item.providerType]);
        if (reference) refs.set(providerKey(reference), reference);
    }
    return (await Promise.all(chunks([...refs.values()]).map(batch => queryRows(calendar().or([
        `rankedin_id.in.(${[...new Set(batch.map(reference => reference.id))].join(',')})`,
        ...batch.map(reference => `rankedin_url.ilike.*/${reference.kind}/${reference.id}*`),
    ].join(',')), signal)))).flat();
}

async function readAccountParticipation(client, email, signal) {
    const before = await client.auth.getSession();
    const actor = before.data?.session?.user;
    if (signal?.aborted || before.error || !actor?.id || address(actor.email) !== email) return null;
    const participation = await readMyCalendarParticipation(client, signal);
    if (!participation || signal?.aborted) return null;
    const after = await client.auth.getSession();
    const current = after.data?.session?.user;
    return !after.error && current?.id === actor.id && address(current.email) === email ? participation : null;
}

export async function loadPlayerCalendar({ client, player, getPlayerEvents, signal, onFirstParty, includeParticipation = true, includeScheduled = true, includeCancelledLinks = false }) {
    const email = address(player?.email);
    if (!email || signal?.aborted) return [];
    const providerRequest = player.rankedin_id ? getPlayerEvents(player.rankedin_id, signal).catch(() => []) : [];
    const archivedRequest = readArchivedPlayerParticipation(client, player.player_id_text ?? player.id, player.rankedin_id, signal);
    const [scheduled, registrations, participation] = await Promise.all([
        includeScheduled ? fetchScheduledEventsWithCalendar(email, client, signal).catch(() => []) : [],
        queryRows(client.from('event_registrations')
            .select(`event_id,email,partner_email,payment_status,partner_payment_status,status,calendar(${calendarFields})`)
            .or(`email.ilike.${email},partner_email.ilike.${email}`), signal),
        includeParticipation ? readAccountParticipation(client, email, signal).catch(() => null) : null,
    ]);
    if (signal?.aborted) return [];
    const knownIds = new Set([...scheduled, ...registrations].map(row => calendarRowId(joinedCalendar(row))));
    const ids = (participation || []).map(item => item.eventId).filter(id => !knownIds.has(id));
    const calendar = () => client.from('calendar').select(calendarFields);
    const calendars = (await Promise.all(chunks(ids).map(batch => queryRows(calendar().in('id', batch), signal)))).flat();
    if (signal?.aborted) return [];
    const sources = { email, scheduled, registrations, participation: participation || [] };
    onFirstParty?.(mergePlayerCalendar({ ...sources, calendars }));

    const archive = await archivedRequest;
    if (signal?.aborted) return [];
    const archived = archive ? archivedParticipationEvents(archive) : [];
    const archivedCalendars = await linkedProviderCalendars(calendar, archived, signal);
    if (signal?.aborted) return [];
    if (archived.length) onFirstParty?.(mergePlayerCalendar({ ...sources, calendars: [...calendars, ...archivedCalendars],
        provider: archived, includeCancelledLinks }));

    const events = await providerRequest;
    const live = Array.isArray(events) ? events : [];
    const candidates = archive ? splitPlayerCalendar(live).upcoming : live;
    if (signal?.aborted) return [];
    const handovers = await readTournamentHandovers(client, candidates.flatMap(item => providerParticipationTournamentId(item) ?? []), signal);
    if (signal?.aborted) return [];
    const provider = excludeProviderTournaments(candidates, handovers, providerParticipationTournamentId);
    const linkedCalendars = await linkedProviderCalendars(calendar, provider, signal);
    if (signal?.aborted) return [];
    const allCalendars = [...calendars, ...archivedCalendars, ...linkedCalendars];
    const eventIds = [...new Set([...knownIds, ...allCalendars.map(calendarRowId)].filter(Boolean))];
    const currentIds = new Set((participation || []).map(item => item.eventId));
    const registrationIds = new Set(registrations.map(row => calendarRowId(joinedCalendar(row))));
    const legacyIds = eventIds.filter(id => !currentIds.has(id) && !registrationIds.has(id));
    const paidRows = await Promise.all(chunks(legacyIds, 50).map(async batch => {
        const paidParticipants = client.from('tournament_participants').select('event_id,email,profile_id')
            .in('event_id', batch).eq('is_paid', true);
        const profileId = calendarParticipationId(player.player_id_text ?? player.id);
        const [participants, payments] = await Promise.all([
            queryRows(profileId ? paidParticipants.or(`email.ilike.${email},profile_id.eq.${profileId}`) : paidParticipants.ilike('email', email), signal),
            profileId ? queryRows(client.from('payments').select('event_id')
                .in('event_id', batch).eq('player_id', profileId).eq('status', 'success').eq('payment_type', 'event_entry_fee'), signal) : [],
        ]);
        return [...participants.filter(row => profileId && calendarParticipationId(row.profile_id) === profileId
            || !row.profile_id && address(row.email) === email), ...payments];
    }));
    if (signal?.aborted) return [];
    return mergePlayerCalendar({ ...sources, provider: [...archived, ...provider], calendars: allCalendars, includeCancelledLinks,
        legacyPaidIds: paidRows.flat().map(row => row.event_id) });
}
