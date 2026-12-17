import { useTableSort } from './useTableSort.jsx';
import OrganiserReviewBanner from '../../components/admin/OrganiserReviewBanner.jsx';
import { pendingHostEvents } from '../../utils/organiserApproval.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import PendingTabCount from './PendingTabCount.jsx';
import { Building2, ChartColumn, MapPin, Table2, UserRoundCheck, Users, ArrowRight, CalendarDays, CheckCircle2, ChevronRight, CreditCard, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';
import { setupGaps } from './calendarData.js';
import { directoryLicense } from './playersData.js';
import { readDashboardNetwork, readDashboardPlayerTrend, readDashboardRegistrations, selectDashboardEvents, summariseDashboardRegistrations } from './operationsDashboard.js';

const dates = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' });
const months = new Intl.DateTimeFormat('en-ZA', { month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg' });
const shortMonths = new Intl.DateTimeFormat('en-ZA', { month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' });
const monthNames = new Intl.DateTimeFormat('en-ZA', { month: 'short', timeZone: 'Africa/Johannesburg' });
const numbers = new Intl.NumberFormat('en-ZA');
const count = value => value == null ? '—' : numbers.format(value);
const date = value => value && Number.isFinite(Date.parse(value)) ? dates.format(new Date(value)) : 'Date unavailable';
const navItems = [['calendar', 'Calendar'], ['players', 'Players'], ['blog', 'Blog'], ['settings', 'Settings']];
const directoryItems = [
    ['players', 'Players', <Users size={18} />],
    ['clubs', 'Clubs', <MapPin size={18} />],
    ['organisations', 'Organisations', <Building2 size={18} />],
    ['coaches', 'Coach applications', <UserRoundCheck size={18} />],
];

function useDashboardRead(load) {
    const [attempt, retry] = useState(0);
    const [reply, setReply] = useState(null);
    const current = reply?.load === load && reply?.attempt === attempt ? reply : null;
    useEffect(() => {
        if (!load) return;
        const controller = new AbortController();
        load(controller.signal).then(value => {
            if (!controller.signal.aborted) setReply({ load, attempt, value });
        }).catch(() => {
            if (!controller.signal.aborted) setReply({ load, attempt, failed: true });
        });
        return () => controller.abort();
    }, [load, attempt]);
    return { value: current?.value, failed: current?.failed, loading: Boolean(load && !current), retry: () => retry(previous => previous + 1) };
}

function DashboardError({ children, retry }) {
    return <div className="ap-empty" role="alert"><p>{children}</p><button type="button" className="ap-secondary" onClick={retry}>Try again</button></div>;
}

function DashboardMetric({ title, value, detail, risk }) {
    return <div className={risk ? 'is-risk' : undefined}><span>{title}</span><strong>{count(value)}</strong><small>{detail}</small></div>;
}

function AttentionRow({ item, go }) {
    const Icon = item.kind === 'payment' ? CreditCard : item.kind === 'registration' ? FileText : CalendarDays;
    return <button type="button" className="ap-attention-row" onClick={() => go(item.target, { event: item.event, registration: item.registration })}>
        <span className={'ap-row-icon is-' + item.tone}><Icon size={18} aria-hidden="true" /></span>
        <span className="ap-row-primary"><b>{item.title}</b><small>{item.detail}</small></span>
        <span className="ap-row-event">{item.event.event_name}</span>
        <time className="ap-row-age" dateTime={item.createdAt || undefined}>{date(item.createdAt)}</time>
        <span className={'ap-status ap-status--' + item.tone}>{item.priority}</span><ChevronRight size={17} aria-hidden="true" />
    </button>;
}

function PlayerTrend({ client, userId, scopeId, revision }) {
    const trendTable = useTableSort([
      ['Month', 'date'], ['Total players', 'total'],
    ]);
    const [table, setTable] = useState(false);
    const load = useCallback(signal => readDashboardPlayerTrend(client, userId, scopeId, signal), [client, userId, scopeId, revision]);
    const { value, failed, retry } = useDashboardRead(load);
    const ready = value?.length === 7 && value.every(month => Number.isSafeInteger(month.total) && month.total >= 0);
    const highest = ready ? Math.max(1, ...value.map(month => month.total)) : 1;
    const change = ready ? value.at(-1).total - value.at(-2).total : 0;
    const monthLabel = (month, format = months) => format.format(new Date(month.date + 'T12:00:00Z'));
    return <section className="ap-dashboard-trend" aria-labelledby="dashboard-trend-title">
        <header>
            <h3 id="dashboard-trend-title">Player registrations</h3>
            {ready && <div className="ap-trend-views" role="group" aria-label="Registration history view">
                <button type="button" aria-label="Chart" title="Chart" aria-pressed={!table} onClick={() => setTable(false)}><ChartColumn size={16} /></button>
                <button type="button" aria-label="Table" title="Table" aria-pressed={table} onClick={() => setTable(true)}><Table2 size={16} /></button>
            </div>}
        </header>
        {failed || (value && !ready) ? <DashboardError retry={retry}>Player registration history could not load.</DashboardError>
            : !ready ? <p className="ap-dashboard-message" role="status">Loading player registration history…</p>
            : <>
                <div className="ap-trend-caption">
                    <span>Total players · {monthLabel(value[0], shortMonths)} – {monthLabel(value.at(-1), shortMonths)}</span>
                    <strong data-negative={change < 0}>{change > 0 ? '+' : ''}{count(change)} this month</strong>
                </div>
                {table ? <table><thead><tr>{trendTable.headers}</tr></thead>
                    <tbody>{trendTable.order(value).map(month => <tr key={month.date}>
                        <th scope="row">{monthLabel(month)}</th>
                        <td>{count(month.total)}</td>
                    </tr>)}</tbody></table>
                : <ol className="ap-trend-bars" aria-label="Registered players over seven months">
                    {value.map(month => <li key={month.date} aria-label={monthLabel(month) + ', ' + count(month.total) + ' players'}>
                        <div style={{ height: (month.total / highest * 100) + '%' }}><b>{count(month.total)}</b></div>
                        <time dateTime={month.date.slice(0, 7)}>{monthLabel(month, monthNames)}</time>
                    </li>)}
                </ol>}
            </>}
    </section>;
}

function DashboardNetwork({ client, userId, scopeId, revision, go, reviewCounts }) {
    const load = useCallback(signal => readDashboardNetwork(client, userId, scopeId, signal), [client, userId, scopeId, revision]);
    const { value, failed, retry } = useDashboardRead(load);
    return <section aria-labelledby="dashboard-network-title" className="ap-section ap-dashboard-network">
        <div className="ap-section-heading"><h2 id="dashboard-network-title">4M network</h2></div>
        {failed ? <DashboardError retry={retry}>Network totals could not load.</DashboardError>
            : !value ? <p className="ap-dashboard-message" role="status">Loading network totals…</p>
                : <>
                    <div className="ap-dashboard-directory">{directoryItems.map(([page, title, icon]) =>
                        <button type="button" key={page} data-page={page} onClick={() => go(page)}>
                            <span className="ap-network-icon" aria-hidden="true">{icon}</span>
                            <span>{title}</span>
                            <PendingTabCount count={reviewCounts?.[page]} />
                            <ArrowRight size={16} aria-hidden="true" />
                            <strong>{count(value[page])}</strong>
                            {page === 'organisations' && <small>{count(value.approvedOrganisations)} approved</small>}
                            {page === 'coaches' && <small>{count(value.approvedCoaches)} approved</small>}
                        </button>)}
                    </div>
                    <div className="ap-dashboard-network-detail">
                        <section aria-labelledby="dashboard-recent-title">
                            <header><h3 id="dashboard-recent-title">Recently registered players</h3>
                                <button className="ap-text-button" type="button" onClick={() => go('players')}>View all <ArrowRight size={14} aria-hidden="true" /></button>
                            </header>
                            {value.recentPlayers.length ? <ul>{value.recentPlayers.map(player => {
                                const licence = directoryLicense(player);
                                const name = player.name?.trim() || 'Unnamed player';
                                return <li key={player.id}>
                                    <Link to={'/admin/players?view=directory&player=' + encodeURIComponent(player.id)}>
                                        <span aria-hidden="true">{name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()}</span>
                                        <b>{name}</b>
                                    </Link>
                                    <span className={'ap-status ap-status--' + licence.tone}>{licence.label}</span>
                                    <time dateTime={player.created_at}>{date(player.created_at)}</time>
                                </li>;
                            })}</ul> : <p>There are no recent player registrations.</p>}
                        </section>
                        <PlayerTrend client={client} userId={userId} scopeId={scopeId} revision={revision} />
                    </div>
                </>}
    </section>;
}

const byId = events => new Map(events.map(event => [String(event.id), event]));

export default function OperationsDashboard({ client, data, userName, scope, hostIds = [], canReadEvents, canOpen, go, userId, platform, revision, fixture, reviewCounts }) {
    const calendar = useMemo(() => selectDashboardEvents(data.events), [data.events]);
    const draft = calendar.drafts[0];
    const readRegistrations = useCallback(signal => fixture ? Promise.resolve(summariseDashboardRegistrations(
        data.registrations.filter(row => calendar.current.some(event => String(event.id) === String(row.event_id)))))
        : readDashboardRegistrations(client, calendar.current, signal), [client, calendar.current, data.registrations, fixture]);
    const activity = useDashboardRead(canReadEvents && !data.loading && !data.error ? readRegistrations : null);
    const summary = activity.value;
    const events = byId(calendar.current);
    const issues = (summary?.issues || []).flatMap(({ kind, row }) => {
        const event = events.get(String(row.event_id));
        if (!event) return [];
        const payment = kind === 'payment';
        return [{ id: row.id, kind, event, registration: row, createdAt: row.created_at,
            title: payment ? 'Review payment issue' : 'Review registration',
            detail: [row.full_name || 'Unnamed player', row.division].filter(Boolean).join(' · '),
            target: canOpen('registrations') ? (payment ? 'payment' : 'registrations') : 'event', tone: payment ? 'danger' : 'warning', priority: payment ? 'High' : 'Medium' }];
    });
    if (draft) issues.push({ id: 'draft-' + draft.id, kind: 'draft', event: draft, createdAt: draft.created_at, title: 'Review unpublished event',
        detail: setupGaps(draft).slice(0, 2).join(' · ') || 'Ready for a publishing review', target: 'event', tone: 'warning', priority: 'Medium' });

    return <>
        <header className="ap-page-heading">
            <div><p className="ap-eyebrow">Operations</p><h1>Welcome, {userName}</h1>{canReadEvents && <p className="ap-lede">Upcoming events and registration issues in {scope.label}.</p>}</div>
            {canReadEvents && <div className="ap-heading-actions"><button className="ap-secondary" type="button" onClick={() => go('events')}>
                <CalendarDays size={17} aria-hidden="true" /> Event Manager
            </button></div>}
        </header>
        {canReadEvents && !platform && !data.loading && !data.error && <OrganiserReviewBanner
            events={pendingHostEvents(data.events, scope.id === 'all' ? hostIds : scope.recordId)} />}
        {navItems.some(([target]) => canOpen(target)) && <nav aria-label="Dashboard shortcuts" className="ap-dashboard-shortcuts">
            {navItems.filter(([target]) => canOpen(target)).map(([target, text]) => <button type="button" className="ap-secondary" key={target} onClick={() => go(target)}>{text}<PendingTabCount count={reviewCounts?.[target]} /></button>)}
        </nav>}
        {canReadEvents && (data.error ? <section className="ap-section"><DashboardError retry={data.reload}>Dashboard events could not load.</DashboardError></section>
            : data.loading ? <section className="ap-section"><p className="ap-dashboard-message" role="status">Loading upcoming events…</p></section>
            : <>
                <section className="ap-metric-rail" aria-label="Operations summary">
                    <DashboardMetric title="Upcoming events" value={calendar.upcoming.length}
                        detail={count(calendar.upcoming.filter(event => event.featured_event === true).length) + ' featured'} />
                    <DashboardMetric title="Registrations" value={summary?.total} detail="For current events" />
                    <DashboardMetric title="Paid entries" value={summary?.paid} detail="Recorded as paid" />
                    <DashboardMetric title="Payment issues" value={summary?.failed} detail="For current events" risk={summary?.failed > 0} />
                </section>
                <div className="ap-home-grid">
                    <section className="ap-section ap-attention" aria-labelledby="dashboard-attention-title">
                        <div className="ap-section-heading"><h2 id="dashboard-attention-title">Needs attention</h2></div>
                        {activity.failed && <DashboardError retry={activity.retry}>Registration totals and issues could not load.</DashboardError>}
                        {activity.loading && <p className="ap-dashboard-message" role="status">Checking registrations for current events…</p>}
                        {issues.length > 0 && <div className="ap-dashboard-issues">
                            {issues.map(item => <AttentionRow key={item.id} item={item} go={go} />)}
                        </div>}
                        {summary && issues.length === 0 && <div className="ap-empty"><CheckCircle2 size={24} aria-hidden="true" /><p>No issues found in current events.</p></div>}
                        {canOpen('registrations') && summary && (summary.failed > 2 || summary.pending > 2) && <div className="ap-dashboard-message">
                            <button className="ap-text-button" type="button" onClick={() => go('registrations')}>View registrations <ArrowRight size={15} aria-hidden="true" /></button>
                        </div>}
                    </section>
                    <section className="ap-section ap-today" aria-labelledby="dashboard-events-title">
                        <div className="ap-section-heading"><h2 id="dashboard-events-title">Upcoming events</h2>
                            <button className="ap-text-button" type="button" onClick={() => go(canOpen('calendar') ? 'calendar' : 'events')}>View all <ArrowRight size={15} aria-hidden="true" /></button>
                        </div>
                        {calendar.upcoming.length ? <ol>{calendar.upcoming.slice(0, 5).map(event =>
                            <li key={event.id}><time dateTime={event.start_date}>{date(event.start_date)}</time>
                                <button type="button" onClick={() => go('event', { event })}><b>{event.event_name || 'Untitled event'}</b><small>{event.venue || event.city || 'Venue to confirm'}</small></button>
                            </li>)}</ol> : <p className="ap-dashboard-message">There are no upcoming events in this workspace.</p>}
                    </section>
                </div>
            </>)}
        {platform && <DashboardNetwork reviewCounts={reviewCounts} client={client} userId={userId} scopeId={scope.id} revision={revision} go={go} />}
    </>;
}
