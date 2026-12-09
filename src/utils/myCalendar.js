import { readArchivedPlayerTournamentResults } from '../../mobile/src/lib/player-match-archive.ts';
import { readArchivedPlayerParticipation } from '../../mobile/src/lib/player-participation-archive.ts';
import { readPlayerCompletedMatches } from '../../mobile/src/lib/player-completed-matches.ts';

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

async function readUpcomingEventIds(client, playerId, signal) {
    const { data, error } = await withSignal(client.rpc('get_public_player_upcoming_fixtures', { p_player_id: playerId }), signal);
    if (error || data?.playerId !== playerId || !Array.isArray(data.fixtures)) return [];
    return data.fixtures.filter(fixture => ['tournament', 'league'].includes(fixture?.kind)
        && ['scheduled', 'live'].includes(fixture?.status)).map(fixture => fixture.eventId);
}

function publicCalendarEvent(event) {
    return event.is_visible !== false && event.cancelled_at == null
        && (event.registration_access ?? 'public') === 'public'
        && (event.sanction_status ?? 'approved') === 'approved'
        && !suppressedStatuses.has(String(event.event_status ?? '').trim().toLowerCase());
}

export async function loadMyCalendar(client, viewer, signal) {
    const empty = { events: [] };
    if (!viewer?.id || !viewer.email || signal?.aborted) return empty;
    const actor = { id: viewer.id, email: emailAddress(viewer.email) };
    const { data: session, error } = await client.auth.getSession();
    if (signal?.aborted || error || !sameAccount(session?.session, actor)) return empty;
    const pattern = accountPattern(actor.email);
    const registrations = field => readOwnedRows(() => client.from('event_registrations')
        .select('event_id_text:event_id::text,email,partner_email,status,is_test').ilike(field, pattern), signal);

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
    const [upcoming, completed, archive, archivedMatches] = playerId ? await Promise.all([
        readUpcomingEventIds(client, playerId, signal).catch(() => []),
        readPlayerCompletedMatches(client, playerId, signal).catch(() => null),
        readArchivedPlayerParticipation(client, playerId, rankedinId, signal),
        readArchivedPlayerTournamentResults(client, playerId, rankedinId, signal),
    ]) : [[], null, null, []];
    if (signal?.aborted) return empty;

    const ids = new Set();
    const addEvent = value => {
        const id = exactCalendarId(value);
        if (id) ids.add(id);
    };
    for (const row of scheduled) {
        if (emailAddress(row.user_email) === actor.email) addEvent(row.event_id_text);
    }
    for (const row of [...ownEntries, ...partnerEntries]) {
        if (row.status === 'registered' && row.is_test !== true
            && [row.email, row.partner_email].some(email => emailAddress(email) === actor.email)) {
            addEvent(row.event_id_text);
        }
    }
    upcoming.forEach(addEvent);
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
            events.push({ ...event, id });
        }
    }

    if (signal?.aborted) return empty;
    const current = await client.auth.getSession();
    return !signal?.aborted && !current.error && sameAccount(current.data?.session, actor) ? { events } : empty;
}
