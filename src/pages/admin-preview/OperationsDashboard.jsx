import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, CalendarDays, CheckCircle2, ChevronRight, CreditCard, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';
import { setupGaps } from './calendarData.js';
import { directoryLicense } from './playersData.js';
import { readDashboardNetwork, readDashboardPlayerTrend, readDashboardRegistrations, selectDashboardEvents, summariseDashboardRegistrations } from './operationsDashboard.js';

const dates = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' });
const months = new Intl.DateTimeFormat('en-ZA', { month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg' });
const numbers = new Intl.NumberFormat('en-ZA');
const count = value => value == null ? '—' : numbers.format(value);
const date = value => value && Number.isFinite(Date.parse(value)) ? dates.format(new Date(value)) : 'Date unavailable';
const navItems = [['calendar', 'Calendar'], ['players', 'Players'], ['blog', 'Blog'], ['settings', 'Settings']];
const directoryItems = [['players', 'Players'], ['clubs', 'Clubs'], ['organisations', 'Organisations'], ['coaches', 'Coach applications']];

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
    const [open, setOpen] = useState(false);
    const load = useCallback(signal => readDashboardPlayerTrend(client, userId, scopeId, signal), [client, userId, scopeId, revision]);
    const { value, failed, retry } = useDashboardRead(open ? load : null);
    return <details className="ap-dashboard-trend" onToggle={event => setOpen(event.currentTarget.open)}>
        <summary>Player registrations over seven months</summary>
        {open && (failed ? <DashboardError retry={retry}>Player registration history could not load.</DashboardError>
            : !value ? <p className="ap-dashboard-message" role="status">Loading player registration history…</p>
                : <table><thead><tr><th scope="col">Month</th><th scope="col">Registered players</th></tr></thead>
                    <tbody>{value.map(month => <tr key={month.date}>
                        <th scope="row">{months.format(new Date(month.date + 'T12:00:00Z'))}</th>
                        <td>{count(month.total)}</td>
                    </tr>)}</tbody></table>)}
    </details>;
}

function DashboardNetwork({ client, userId, scopeId, revision, go }) {
    const load = useCallback(signal => readDashboardNetwork(client, userId, scopeId, signal), [client, userId, scopeId, revision]);
    const { value, failed, retry } = useDashboardRead(load);
    return <section aria-labelledby="dashboard-network-title" className="ap-section ap-dashboard-network">
        <div className="ap-section-heading"><h2 id="dashboard-network-title">4M network</h2></div>
        {failed ? <DashboardError retry={retry}>Network totals could not load.</DashboardError>
            : !value ? <p className="ap-dashboard-message" role="status">Loading network totals…</p>
                : <>
                    <div className="ap-dashboard-directory">{directoryItems.map(([page, title]) =>
                        <button className="ap-secondary" type="button" key={page} onClick={() => go(page)}>
                            <span>{title}<strong>{count(value[page])}</strong>
                                {page === 'organisations' && <small>{count(value.approvedOrganisations)} approved</small>}
                                {page === 'coaches' && <small>{count(value.approvedCoaches)} approved</small>}
                            </span><ArrowRight size={16} aria-hidden="true" />
                        </button>)}
                    </div>
                    <div className="ap-dashboard-network-detail">
                        <section aria-labelledby="dashboard-recent-title">
                            <h3 id="dashboard-recent-title">Recently registered players</h3>
                            {value.recentPlayers.length ? <ul>{value.recentPlayers.map(player => {
                                const licence = directoryLicense(player);
                                return <li key={player.id}>
                                    <Link to={'/admin-preview/players?view=directory&player=' + encodeURIComponent(player.id)} className="ap-text-button">
                                        {player.name || 'Unnamed player'}
                                    </Link><span className="ap-dashboard-player-meta">
                                        <span className={'ap-status ap-status--' + licence.tone}>{licence.label}</span>
                                        <time dateTime={player.created_at}>{date(player.created_at)}</time>
                                    </span>
                                </li>;
                            })}</ul> : <p>There are no recent player registrations.</p>}
                        </section>
                        <PlayerTrend client={client} userId={userId} scopeId={scopeId} revision={revision} />
                    </div>
                </>}
    </section>;
}

const byId = events => new Map(events.map(event => [String(event.id), event]));

export default function OperationsDashboard({ client, data, userName, scope, canReadEvents, canOpen, go, userId, platform, revision, fixture }) {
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
            target: payment ? 'payment' : 'registrations', tone: payment ? 'danger' : 'warning', priority: payment ? 'High' : 'Medium' }];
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
        {navItems.some(([target]) => canOpen(target)) && <nav aria-label="Dashboard shortcuts" className="ap-dashboard-shortcuts">
            {navItems.filter(([target]) => canOpen(target)).map(([target, text]) => <button type="button" className="ap-secondary" key={target} onClick={() => go(target)}>{text}</button>)}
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
                        {summary && (summary.failed > 2 || summary.pending > 2) && <div className="ap-dashboard-message">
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
        {platform && <DashboardNetwork client={client} userId={userId} scopeId={scope.id} revision={revision} go={go} />}
    </>;
}
