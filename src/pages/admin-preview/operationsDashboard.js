import { restrictPreviewEvents } from './access.js';
import { dayKey, eventPhase, localToday } from './calendarData.js';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { readAll } from './playersData.js';

const eventFields = 'id,event_name,venue,city,organisation_id,organiser_name,club_id,start_date,end_date,is_manual,is_visible,featured_event,event_status,cancelled_at,sanction_status,allow_payments,entry_fee,created_at';
const closedEvents = new Set(['cancelled', 'canceled', 'withdrawn', 'archived', 'closed', 'completed', 'finished']);
const inactiveEntries = new Set(['cancelled', 'canceled', 'withdrawn']);
const reviewStatuses = new Set(['needs_review', 'pending', 'incomplete']);
const normal = value => String(value || '').trim().toLowerCase();
const compareById = (a, b) => String(a.id).localeCompare(String(b.id), 'en-ZA', { numeric: true });
const newestFirst = (a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || compareById(b, a);

export function normaliseDashboardPayment(row) {
    const status = normal(row?.payment_status || row?.status);
    if (['paid', 'success', 'successful', 'complete'].includes(status)) return 'paid';
    if (['failed', 'declined', 'abandoned'].includes(status)) return 'failed';
    return 'pending';
}

export function selectDashboardEvents(events, today = localToday()) {
    const active = events.filter(event => !event.cancelled_at && !closedEvents.has(normal(event.event_status)));
    const current = active.filter(event => ['In progress', 'Upcoming'].includes(eventPhase(event, today)))
        .sort((a, b) => dayKey(a.start_date).localeCompare(dayKey(b.start_date)) || compareById(a, b));
    const upcoming = current.filter(event => dayKey(event.start_date) >= today && event.is_visible === true
        && (event.sanction_status == null || event.sanction_status === 'approved'));
    const drafts = active.filter(event => event.is_manual === true && event.is_visible === false
        && event.sanction_status !== 'pending'
        && (!dayKey(event.start_date) || (dayKey(event.end_date) || dayKey(event.start_date)) >= today))
        .sort(newestFirst);
    return { current, upcoming, drafts };
}

export async function readDashboardEvents(client, permissions, scope, signal, today = localToday()) {
    return readAll(() => restrictPreviewEvents(client.from('calendar').select(eventFields), permissions, scope)
        .or(`end_date.gte.${today},and(end_date.is.null,start_date.gte.${today}),and(start_date.is.null,end_date.is.null,is_manual.eq.true,is_visible.eq.false)`)
        .order('id'), signal);
}

export function summariseDashboardRegistrations(registrations) {
    const active = registrations.filter(row => !inactiveEntries.has(normal(row.status))).sort(newestFirst);
    const failed = active.filter(row => normaliseDashboardPayment(row) === 'failed');
    const pending = active.filter(row => normaliseDashboardPayment(row) !== 'failed' && reviewStatuses.has(normal(row.status)));
    return {
        total: active.length,
        paid: active.filter(row => normaliseDashboardPayment(row) === 'paid').length,
        failed: failed.length,
        pending: pending.length,
        issues: [
            ...failed.slice(0, 2).map(row => ({ kind: 'payment', row })),
            ...pending.slice(0, 2).map(row => ({ kind: 'registration', row })),
        ].sort((a, b) => newestFirst(a.row, b.row)),
    };
}

export async function readDashboardRegistrations(client, events, signal) {
    const ids = events.map(event => event.id);
    const rows = [];
    for (let offset = 0; offset < ids.length; offset += 50) {
        const batch = ids.slice(offset, offset + 50);
        rows.push(...await readAll(() => client.from('event_registrations')
            .select('id,event_id,created_at,status,payment_status').in('event_id', batch).order('id'), signal));
    }
    const summary = summariseDashboardRegistrations(rows);
    if (!summary.issues.length) return summary;

    const issueIds = summary.issues.map(issue => issue.row.id);
    const details = await checked(client.from('event_registrations').select('id,event_id,full_name,division')
        .in('id', issueIds).in('event_id', [...new Set(summary.issues.map(issue => issue.row.event_id))]), signal);
    const byId = new Map((details.data || []).map(row => [row.id, row]));
    return { ...summary, issues: summary.issues.flatMap(issue => {
        const details = byId.get(issue.row.id);
        return details?.event_id === issue.row.event_id ? [{ ...issue, row: { ...issue.row, ...details } }] : [];
    }) };
}

async function checked(query, signal) {
    const result = await query.abortSignal(signal);
    signal.throwIfAborted();
    if (result.error) throw result.error;
    return result;
}

const count = (client, table) => client.from(table).select('id', { count: 'exact', head: true });
const verifyDashboardAdmin = (client, userId, scopeId, signal) =>
    verifyCalendarPlatformActor({ client, expectedUserId: userId, scopeId, isCurrent: () => !signal.aborted });

export async function readDashboardNetwork(client, userId, scopeId, signal) {
    await verifyDashboardAdmin(client, userId, scopeId, signal);
    const [players, clubs, organisations, coaches, clubReviews, organisationReviews, coachReviews] = await Promise.all([
        count(client, 'players'), count(client, 'clubs'), count(client, 'organisations'),
        count(client, 'coach_applications').eq('status', 'approved'),
        count(client, 'clubs').in('status', ['pending', 'in_review']),
        count(client, 'organisations').eq('status', 'pending'),
        count(client, 'coach_applications').eq('status', 'pending'),
    ].map(query => checked(query, signal)));
    await verifyDashboardAdmin(client, userId, scopeId, signal);
    return { players: players.count, clubs: clubs.count, organisations: organisations.count, coaches: coaches.count,
        pending: { clubs: clubReviews.count, organisations: organisationReviews.count, coaches: coachReviews.count } };
}

export async function readRecentPlayers(client, userId, scopeId, signal) {
    await verifyDashboardAdmin(client, userId, scopeId, signal);
    const recent = await checked(client.from('players').select('id,name,created_at,license_type,paid_registration')
        .not('created_at', 'is', null).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(5), signal);
    await verifyDashboardAdmin(client, userId, scopeId, signal);
    return recent.data || [];
}

export async function readDashboardPlayerTrend(client, userId, scopeId, signal, today = localToday()) {
    await verifyDashboardAdmin(client, userId, scopeId, signal);
    const [year, month] = today.split('-').map(Number);
    const monthStart = offset => new Date(Date.UTC(year, month - 1 + offset, 1));
    const months = await Promise.all(Array.from({ length: 7 }, async (_, index) => {
        const first = monthStart(index - 6);
        const end = monthStart(index - 5).toISOString().slice(0, 10) + 'T00:00:00+02:00';
        const result = await checked(count(client, 'players').lt('created_at', end), signal);
        return { date: first.toISOString().slice(0, 10), total: result.count };
    }));
    await verifyDashboardAdmin(client, userId, scopeId, signal);
    return months;
}
