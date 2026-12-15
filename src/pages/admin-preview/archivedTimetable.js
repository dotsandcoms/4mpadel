import Papa from 'papaparse';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';

const fields = ['classId', 'matchId', 'startSast', 'court'];
const id = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);
const key = row => `${row.classId}:${row.matchId}`;
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const startTime = /^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/;
const nonempty = value => typeof value === 'string' && !!value.trim();
const revision = value => Number.isSafeInteger(value) && value >= 0;
const exact = (data, event) => data?.eventId === event.eventId && data.providerId === event.providerId;

export const canReviewArchivedTimetable = event => event?.eventType === 'tournament' && event.evidence?.results === 'archived'
    && Boolean(event.archiveUpdatedAt) && !event.linkConflict && id(event.eventId) && id(event.providerId);

function validBookings(bookings) {
    return Array.isArray(bookings) && bookings.length >= 1 && bookings.length <= 2000 && bookings.every(row =>
        id(row?.classId) && id(row.matchId) && typeof row.startSast === 'string' && startTime.test(row.startSast)
        && nonempty(row.court) && [...row.court].length <= 120 && !Array.from(row.court).some(char => char < ' ' || char === '\x7f'))
        && new Set(bookings.map(key)).size === bookings.length;
}

export function parseArchivedTimetableCsv(csv) {
    if (typeof csv !== 'string' || csv.length > 512_000) throw new Error('Choose a CSV up to 512 KB.');
    const { data, errors, meta } = Papa.parse(csv, { header: true, delimiter: ',', skipEmptyLines: 'greedy', transform: value => value.trim() });
    if (errors.length || meta.fields?.length !== fields.length || !fields.every(field => meta.fields.includes(field))) {
        throw new Error(`Use the CSV header ${fields.join(',')}.`);
    }
    if (!validBookings(data)) throw new Error('Use each class and match once, with a court and a SAST start in YYYY-MM-DD HH:mm format.');
    return data;
}

export function makeArchivedTimetableCsv(matches, bookings = []) {
    const saved = new Map(bookings.map(row => [key(row), row]));
    return Papa.unparse({ fields, data: matches.map(row => [row.classId, row.matchId,
        saved.get(key(row))?.startSast || '', saved.get(key(row))?.court || '']) }, { escapeFormulae: true });
}

function expectCurrent(timetable, matches) {
    const ids = new Set(timetable.matches.map(key));
    return validBookings(matches) && matches.length === ids.size && matches.every(row => ids.has(key(row))
        && row.startSast.slice(0, 10) >= timetable.startDate && row.startSast.slice(0, 10) <= timetable.endDate);
}

function sameBookings(received, expected) {
    if (!validBookings(received) || received.length !== expected.length) return false;
    const rows = new Map(expected.map(row => [key(row), row]));
    return received.every(row => fields.every(field => row[field] === rows.get(key(row))?.[field]));
}

function decodeTimetable(data, event) {
    if (!exact(data, event) || !hash(data.evidenceKey) || !revision(data.revision)
        || !day(data.startDate) || !day(data.endDate) || data.endDate < data.startDate
        || !Array.isArray(data.matches) || data.matches.length < 1 || data.matches.length > 2000
        || !data.matches.every(row => id(row?.classId) && id(row.matchId) && nonempty(row.division))
        || new Set(data.matches.map(key)).size !== data.matches.length
        || (data.saved !== null && (!data.saved || !nonempty(data.saved.reference) || !Number.isFinite(Date.parse(data.saved.recordedAt))
            || typeof data.saved.stale !== 'boolean' || !validBookings(data.saved.bookings)
            || (!data.saved.stale && !expectCurrent(data, data.saved.bookings))))) {
        throw new Error('The server returned a timetable for a different or incomplete archive.');
    }
    return data;
}

function handleError(error) {
    if (!error) return;
    if (error.code === 'PGRST202' || error.code === '42883') throw new Error('Private timetable review is unavailable on this connection.');
    if (error.code === '42501') throw new Error('Current platform super-admin access is required.');
    if (error.code === '40001' || error.code === '22023') throw new Error(error.message || 'Reload the archive and review the current timetable.');
    throw new Error('The timetable could not be confirmed. Refresh the saved evidence before retrying.');
}

const target = event => ({ p_event: event.eventId, p_provider: event.providerId });

export async function loadArchivedTimetable(client, event, signal) {
    if (!canReviewArchivedTimetable(event)) throw new Error('Choose a tournament with archived results.');
    const request = client.rpc('get_admin_archived_timetable', target(event));
    const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
    signal?.throwIfAborted();
    handleError(error);
    return decodeTimetable(data, event);
}

function parameters(event, timetable, reference, bookings) {
    return { ...target(event), p_evidence_key: timetable.evidenceKey, p_expected_revision: timetable.revision,
        p_reference: reference, p_bookings: bookings };
}

export async function reviewArchivedTimetable(client, event, timetable, reference, bookings) {
    if (!expectCurrent(timetable, bookings)) throw new Error('Fill every played match in the downloaded template. Use the event’s actual playing dates.');
    const { data, error } = await client.rpc('review_admin_archived_timetable', parameters(event, timetable, reference, bookings));
    handleError(error);
    if (!exact(data, event) || data.revision !== timetable.revision || data.evidenceKey !== timetable.evidenceKey
        || !hash(data.reviewKey) || data.reference !== reference || !sameBookings(data.bookings, bookings)) {
        throw new Error('The server could not verify this exact timetable review.');
    }
    return data;
}

export async function saveArchivedTimetable({ client, event, reviewed, expectedUserId, scopeId, isCurrent }) {
    await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
    const { data, error } = await client.rpc('save_admin_archived_timetable', {
        ...parameters(event, reviewed, reviewed.reference, reviewed.bookings), p_review_key: reviewed.reviewKey,
    });
    handleError(error);
    const saved = decodeTimetable(data, event);
    if (saved.revision !== reviewed.revision + 1 || saved.evidenceKey !== reviewed.evidenceKey || saved.saved?.stale !== false
        || saved.saved.reference !== reviewed.reference || !sameBookings(saved.saved.bookings, reviewed.bookings)) {
        throw new Error('The server did not confirm this exact save. Refresh to check the saved timetable.');
    }
    return saved;
}
