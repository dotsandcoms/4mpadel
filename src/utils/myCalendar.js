import { readArchivedPlayerHistory, readArchivedPlayerTournamentResults } from '../../mobile/src/lib/player-match-archive.ts';
import { readArchivedPlayerParticipation } from '../../mobile/src/lib/player-participation-archive.ts';
import { playerCompletedMatchRow, readPlayerCompletedMatches } from '../../mobile/src/lib/player-completed-matches.ts';
import { mergePlayerUpcomingFixtures, readPlayerUpcomingFixtures } from '../../mobile/src/lib/player-upcoming-fixtures.ts';
import { resolveScheduleEntryCta } from './eventCta.js';

const pageSize = 500;
const suppressedStatuses = new Set(['draft', 'pending', 'private', 'withdrawn', 'cancelled', 'canceled']);
const emailAddress = value => String(value ?? '').trim().toLowerCase();

export function exactCalendarId(value) {
    if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value))) return null;
    const id = String(value);
    return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807') ? id : null;
}

// PostgREST accepts * as a LIKE wildcard. An account email must stay literal.
const accountPattern = email => email.replace(/[\\%_*]/g, '\\$&');

const sameAccount = (session, viewer) => session?.user?.id === viewer.id
    && emailAddress(session.user.email) === viewer.email;

function withSignal(request, signal) {
    return signal && request.abortSignal ? request.abortSignal(signal) : request;
}

async function readOwnedRows(query, signal) {
    const rows = [];
    for (let start = 0; !signal?.aborted; start += pageSize) {
        const { data, error } = await withSignal(query().order('id').range(start, start + pageSize - 1), signal);
        if (error) throw error;
        if (!Array.isArray(data)) throw new Error('Invalid 4M calendar response.');
        rows.push(...data);
        if (data.length < pageSize) return rows;
    }
    return [];
}

async function readProfile(client, email, signal) {
    const { data, error } = await withSignal(client.from('players')
        .select('player_id_text:id::text,email,rankedin_id')
        .ilike('email', accountPattern(email)).maybeSingle(), signal);
    return !error && emailAddress(data?.email) === email ? data : null;
}

function publicCalendarEvent(event) {
    return event.is_visible !== false && event.cancelled_at == null
        && (event.registration_access ?? 'public') === 'public'
        && (event.sanction_status ?? 'approved') === 'approved'
        && !suppressedStatuses.has(String(event.event_status ?? '').trim().toLowerCase());
}

export async function loadMyCalendar(client, viewer, signal, { includeMatchDetails = false } = {}) {
    const empty = includeMatchDetails ? { events: [], upcomingMatches: [], pastMatches: [] } : { events: [] };
    if (!viewer?.id || !viewer.email || signal?.aborted) return empty;
    const actor = { id: viewer.id, email: emailAddress(viewer.email) };
    const { data: session, error } = await client.auth.getSession();
    if (signal?.aborted || error || !sameAccount(session?.session, actor)) return empty;
    const pattern = accountPattern(actor.email);
    const registrations = field => readOwnedRows(() => client.from('event_registrations')
        .select(includeMatchDetails
            ? 'event_id_text:event_id::text,email,partner_email,status,is_test,payment_status,partner_payment_status'
            : 'event_id_text:event_id::text,email,partner_email,status,is_test').ilike(field, pattern), signal);

    const [scheduled, ownEntries, partnerEntries, profile] = await Promise.all([
        readOwnedRows(() => client.from('player_schedule_events').select('event_id_text:event_id::text,user_email')
            .ilike('user_email', pattern), signal),
        registrations('email'),
        registrations('partner_email'),
        readProfile(client, actor.email, signal).catch(() => null),
    ]);
    if (signal?.aborted) return empty;

    const playerId = exactCalendarId(profile?.player_id_text);
    const rankedinId = typeof profile?.rankedin_id === 'string' ? profile.rankedin_id : null;
    const [upcoming, completed, archive, archivedMatches, fullMatchArchive] = playerId ? await Promise.all([
        readPlayerUpcomingFixtures(client, playerId, signal).catch(() => null),
        readPlayerCompletedMatches(client, playerId, signal).catch(() => null),
        readArchivedPlayerParticipation(client, playerId, rankedinId, signal),
        readArchivedPlayerTournamentResults(client, playerId, rankedinId, signal),
        includeMatchDetails && rankedinId ? readArchivedPlayerHistory(client, playerId, rankedinId, signal, 15) : null,
    ]) : [null, null, null, [], null];
    if (signal?.aborted) return empty;

    const ids = new Set();
    const scheduledIds = new Set();
    const entryPayments = new Map();
    const addEvent = value => {
        const id = exactCalendarId(value);
        if (id) ids.add(id);
    };
    for (const row of scheduled) {
        if (emailAddress(row.user_email) !== actor.email) continue;
        addEvent(row.event_id_text);
        if (includeMatchDetails) scheduledIds.add(row.event_id_text);
    }
    for (const row of [...ownEntries, ...partnerEntries]) {
        const own = emailAddress(row.email) === actor.email;
        if ((!own && emailAddress(row.partner_email) !== actor.email) || row.is_test === true) continue;
        if (row.status !== 'registered' && (!includeMatchDetails || row.status !== 'pending')) continue;
        addEvent(row.event_id_text);
        if (includeMatchDetails) {
            const paid = ['paid', 'comped'].includes(own ? row.payment_status : row.partner_payment_status);
            entryPayments.set(row.event_id_text, (entryPayments.get(row.event_id_text) ?? true) && paid);
        }
    }
    upcoming?.fixtures.forEach(fixture => addEvent(fixture.eventId));
    completed?.matches.forEach(row => addEvent(row.eventId));
    archive?.events.forEach(row => addEvent(row.calendarId));
    for (const match of archivedMatches) {
        const eventId = match.Info?.ArchivedCalendarEventId;
        if (typeof eventId === 'string') addEvent(eventId);
    }

    const requested = [...ids];
    const events = [];
    for (let offset = 0; offset < requested.length && !signal?.aborted; offset += 100) {
        const batch = requested.slice(offset, offset + 100);
        const { data, error: lookupError } = await withSignal(client.from('calendar')
            .select('*,calendar_id_text:id::text').in('id', batch), signal);
        if (lookupError) throw lookupError;
        for (const event of data ?? []) {
            const id = exactCalendarId(event.calendar_id_text);
            if (!ids.has(id) || !publicCalendarEvent(event)) continue;
            ids.delete(id);
            const saved = { ...event, id };
            if (includeMatchDetails) {
                saved.fromSchedule = scheduledIds.has(id);
                saved.isRegistered = entryPayments.has(id);
                saved.isPaid = entryPayments.get(id) === true;
            }
            events.push(saved);
        }
    }

    if (signal?.aborted) return empty;
    const current = await client.auth.getSession();
    if (signal?.aborted || current.error || !sameAccount(current.data?.session, actor)) return empty;
    if (!includeMatchDetails) return { events };
    return {
        events,
        upcomingMatches: mergePlayerUpcomingFixtures(upcoming, []),
        pastMatches: [...(completed?.matches.map(playerCompletedMatchRow) ?? []), ...(fullMatchArchive?.matches ?? archivedMatches)],
    };
}


const southAfricanDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' });

export async function loadSavedHomeSchedule(client, viewer, signal, now = new Date()) {
    const { events, upcomingMatches, pastMatches } = await loadMyCalendar(client, viewer, signal, { includeMatchDetails: true });
    const today = southAfricanDay.format(now);
    const upcomingEvents = [], pastEvents = [];
    for (const event of events) {
        if (!event.start_date) continue;
        const isUpcoming = (event.end_date || event.start_date) >= today;
        const normalized = {
            ...event, db_id: event.id,
            entryCta: isUpcoming && (event.isRegistered || event.fromSchedule) ? resolveScheduleEntryCta(event) : null,
        };
        (isUpcoming ? upcomingEvents : pastEvents).push(normalized);
    }
    const byStart = (left, right) => left.start_date.localeCompare(right.start_date);
    const byRecordedTime = (left, right) => {
        const when = match => match.Info?.Date && Date.parse(match.Info.Date) || 0;
        return when(right) - when(left);
    };
    return {
        upcomingEvents: upcomingEvents.sort(byStart).slice(0, 10),
        pastEvents: pastEvents.sort((left, right) => byStart(right, left)).slice(0, 15),
        upcomingMatches,
        pastMatches: pastMatches.filter(match => match.Info?.EventName).sort(byRecordedTime).slice(0, 15),
    };
}
