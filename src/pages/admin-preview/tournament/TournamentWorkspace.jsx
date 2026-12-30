import RecordTable from '../RecordTable.jsx';
import { useTableSort } from '../useTableSort.jsx';
import { EventTabCount } from '../EventInbox.jsx';
import SearchableDropdown from '../../../components/SearchableDropdown';
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CalendarDays, MapPin, RefreshCw, Trophy, Check, Circle, ChevronRight } from 'lucide-react';
import { createTournamentClient, tournamentSessionId } from './rpcClient';
import { createImpersonatedEventClient } from './impersonatedEventClient.js';
import { activeDivisions, canReviewTournamentFinish, defaultSettings, PUBLISHED, tournamentWorkflow } from './utils/tournament/workflow';
import { visibleWorkspaces, defaultWorkspace, CAPABILITIES, ROLE_PRESETS, tournamentDivisionForLink } from './utils/tournament/permissions';
import { addEventPlayDay, buildEventPlayDays } from './utils/nativeDrawScheduler';
import { tournamentDivisionColors as divisionColorMap } from './utils/tournament/colors';
import Preparation from './Preparation';
import Schedule from './Schedule';
import Results from './Results';
import { matchDaySteps } from './matchDay.js';
import TournamentScoringStaff from './TournamentScoringStaff.jsx';
import TournamentRankingQueue from './TournamentRankingQueue.jsx';
import TournamentRankingSetup from './TournamentRankingSetup.jsx';
import { canScoreNativeDraw } from '../nativeDrawOperations.js';
import { isRankingDrawFormat } from '../nativeDrawRanking.js';
import { managedEventAllocationDate } from '../../../utils/eventManagementCompletion.js';
import './TournamentWorkspace.css';

const PHASES = ['Setup', 'Prepare', 'Schedule', 'Live', 'Results', 'Complete'];
const rankedEventTiers = new Set(['bronze', 'silver', 'gold', 'super gold', 'major']);
const allocationDateFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
});
let contextGeneration = 0;
const missingClient = { list: async () => { throw new Error('Tournament connection is unavailable.'); }, load: async () => { throw new Error('Tournament connection is unavailable.'); } };

function isTournamentList(events) {
    return Array.isArray(events) && events.every(event => event && /^\d+$/.test(String(event.id))
        && Number.isSafeInteger(Number(event.id)) && Number(event.id) > 0
        && typeof event.event_name === 'string' && [event.start_date, event.venue].every(value => value == null || typeof value === 'string')
        && Array.isArray(event.capabilities) && event.capabilities.every(capability => typeof capability === 'string'))
        && new Set(events.map(event => Number(event.id))).size === events.length;
}

export default function TournamentWorkspace(props) {
    const [params] = useSearchParams();
    const raw = props.client || missingClient;
    const userId = props.session?.user?.id;
    const sessionId = tournamentSessionId(props.session);
    const scopeId = props.scopeId || 'all';
    const { id: impersonatedId, organisationId: impersonatedOrganisationId, checkAccess } = props.impersonatedEvent || {};
    const eventId = impersonatedId || params.get('event');
    const hostEventId = props.hostEvent?.id;
    const hostOrganisationId = props.hostEvent?.organisationId;
    const verified = props.verifiedEventList;
    const initialEvents = !eventId && !props.hostEvent && userId && scopeId === 'all' && verified?.userId === userId
        && verified.scopeId === scopeId && isTournamentList(verified.events) ? verified.events : null;
    const context = useMemo(() => ({ active: true, generation: ++contextGeneration }), [raw, userId, sessionId, scopeId, eventId, hostEventId, hostOrganisationId, impersonatedId, impersonatedOrganisationId, checkAccess, props.refreshRevision, initialEvents]);
    useLayoutEffect(() => { context.active = true; return () => { context.active = false; }; }, [context]);
    const operationClient = useMemo(() => impersonatedId ? createImpersonatedEventClient(raw, {
        id: impersonatedId, organisationId: impersonatedOrganisationId, checkAccess,
    }, scopeId, () => context.active) : raw, [raw, impersonatedId, impersonatedOrganisationId, checkAccess, scopeId, context]);
    const operationScope = impersonatedId ? 'all' : scopeId;
    const client = useMemo(() => {
        if (operationClient.rpc) return createTournamentClient(operationClient, {
            userId, sessionId, scopeId: operationScope, isCurrent: () => context.active,
            hostEvent: hostEventId ? { id: hostEventId, organisationId: hostOrganisationId } : undefined,
        });
        return Object.fromEntries(Object.entries(raw).map(([name, operation]) => [name, (...args) => {
            if (!['list', 'load'].includes(name) && !context.active) throw new Error('Tournament context changed. No further changes were sent.');
            return operation(...args);
        }]));
    }, [raw, operationClient, userId, sessionId, operationScope, hostEventId, hostOrganisationId, context]);
    const rankingAccess = props.canAwardRankingPoints && userId && operationScope === 'all' && !hostEventId && operationClient.from
        ? { client: operationClient, session: props.session, scopeId: operationScope } : undefined;
    const reviewAccess = !impersonatedId && (rankingAccess || (hostEventId && userId && raw.rpc && scopeId === 'org:' + hostOrganisationId
        ? { client: raw, session: props.session, scopeId } : undefined));
    return <TournamentController reviewAccess={reviewAccess} key={context.generation} {...props} client={client} rankingAccess={rankingAccess} initialEvents={initialEvents} />;
}
function TournamentController({ client, reviewAccess, onPlayer, demo = false, canBuildEvents = false, onCreateEvent, onEditEvent, renderEventMessages, renderEventHelp, hostEvent, impersonatedEvent, returnHref, rankingAccess, initialEvents }) {
    const [params, setParams] = useSearchParams();
    const eventId = impersonatedEvent?.id || hostEvent?.id || params.get('event');
    const canOpenRankingQueue = !impersonatedEvent && Boolean(rankingAccess) && typeof client.listRankingHandoffs === 'function';
    const canOpenRankingSetup = canOpenRankingQueue && typeof onEditEvent === 'function';
    const rankingQueueOpen = !eventId && canOpenRankingQueue && params.get('workspace') === 'ranking-points';
    const rankingSetupOpen = !eventId && canOpenRankingSetup && params.get('workspace') === 'ranking-setup';
    const rankingWorkspaceOpen = rankingQueueOpen || rankingSetupOpen;
    const rankingQueueLink = useRef(null);
    const wasInRankingQueue = useRef(false);
    useLayoutEffect(() => {
        if (!rankingWorkspaceOpen && wasInRankingQueue.current) rankingQueueLink.current?.focus();
        wasInRankingQueue.current = rankingWorkspaceOpen;
    }, [rankingWorkspaceOpen]);
    const alive = useRef(true);
    const pending = useRef(false);
    const uncertain = useRef(false);
    const request = useRef(0);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    const [events, setEvents] = useState(initialEvents);
    const [data, setData] = useState(null);
    const [discoveredFinish, setDiscoveredFinish] = useState(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [needsRefresh, setNeedsRefresh] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [search, setSearch] = useState('');
    const load = useCallback(async () => {
        const sequence = ++request.current;
        if (eventId) {
            const result = await client.load(eventId);
            if (!alive.current || sequence !== request.current) return;
            if (!result?.event || String(result.event.id) !== String(eventId)) throw new Error('The requested tournament snapshot was not returned.');
            setData({ ...result, settings: { ...defaultSettings(result.divisions), ...result.settings } });
            uncertain.current = false;
            setNeedsRefresh(false);
        } else {
            try {
                const result = await client.list();
                if (!alive.current || sequence !== request.current) return;
                if (!isTournamentList(result)) throw new Error('The tournament list returned an unexpected response.');
                setEvents(result);
                setData(null);
            } catch (error) {
                if (alive.current && sequence === request.current) setEvents(null);
                throw error;
            }
        }
    }, [client, eventId]);
    useEffect(() => {
        let current = true;
        setLoading(true); setError(''); setMessage('');
        if (!rankingWorkspaceOpen) {
            load().catch(e => { if (current) setError(e.message); }).finally(() => { if (current) setLoading(false); });
        }
        return () => { current = false; };
    }, [load, rankingWorkspaceOpen]);
    const act = async (operation, success = 'Saved') => {
        if (pending.current || uncertain.current || !alive.current) return false;
        pending.current = true;
        uncertain.current = true;
        ++request.current;
        setBusy(true); setError(''); setMessage('');
        try {
            await operation();
            if (!alive.current) return true;
            try { await load(); } catch (e) { setNeedsRefresh(true); setError('The action completed, but refreshing failed. Refresh before making another change. ' + e.message); }
            if (alive.current) setMessage(success);
            return true;
        }
        catch (e) { if (alive.current) { uncertain.current = true; setNeedsRefresh(true); setError(e.message + ' Refresh the tournament before making another change. Some steps may already have been saved.'); } return false; }
        finally { pending.current = false; if (alive.current) setBusy(false); }
    };
    const refresh = async () => {
        if (pending.current || !alive.current) return;
        pending.current = true; setBusy(true); setError(''); setMessage('');
        try { await load(); if (alive.current) setMessage('Tournament refreshed'); }
        catch (e) { if (alive.current) { uncertain.current = true; setNeedsRefresh(true); setError(eventId
            ? 'Refresh failed. Changes remain locked until a fresh snapshot is loaded. ' + e.message : e.message); } }
        finally { pending.current = false; if (alive.current) setBusy(false); }
    };
    const href = (workspace, division, target = eventId) => {
        const next = new URLSearchParams(params);
        if (target) next.set('event', target); else next.delete('event');
        if (workspace) next.set('workspace', workspace); else next.delete('workspace');
        if (workspace !== 'help' || target !== eventId) next.delete('ticket');
        if (division) next.set('division', division); else next.delete('division');
        return '?' + next.toString();
    };
    const caps = data?.capabilities || [];
    const hostResults = Boolean(hostEvent && data?.hostDrawPreparation === true && data.draws.some(draw =>
        activeDivisions(data.divisions).some(division => division.id === draw.division_id)
        && (canScoreNativeDraw(draw) || (draw.format === 'americano' && draw.draw_kind === 'main'
            && String(draw.event_id) === String(data.event.id) && PUBLISHED.includes(draw.status)
            && draw.scoring_rules?.americano?.fixtures?.length > 0))));
    const hostScoring = Boolean(hostEvent && data?.hostDrawPreparation === true && client.scoringStaff
        && !data.event.is_quick_event && !data.event.is_weekly && !data.event.is_league);
    const hostTabs = ['overview', 'players', 'divisions', 'draws', 'messaging', 'help', ...(data?.hostSchedule ? ['schedule', 'details'] : []),
        ...(hostResults ? ['results'] : []), ...(hostScoring ? ['access'] : [])];
    const canMessage = !demo && typeof renderEventMessages === 'function';
    const eventHelp = !demo && data?.event && renderEventHelp?.(data.event);
    const availableTabs = visibleWorkspaces([...caps, ...(hostResults ? ['results'] : []), ...(hostScoring ? ['access'] : [])], canMessage, Boolean(eventHelp));
    const tabs = hostEvent ? availableTabs.filter(([id]) => hostTabs.includes(id))
        : impersonatedEvent ? availableTabs.filter(([id]) => !['access', 'finances'].includes(id)) : availableTabs;
    const fallback = hostEvent ? 'overview' : defaultWorkspace(caps);
    const requested = params.get('workspace') || fallback;
    const workspace = tabs.some(([id]) => id === requested) ? requested : fallback;
    const workspaceNav = useRef(null);
    useLayoutEffect(() => {
        const nav = workspaceNav.current;
        const active = nav?.querySelector('[aria-current="page"]');
        if (!active) return;
        // A deep link or a shortcut can select a tab beyond the visible row.
        const observer = new ResizeObserver(() => {
            const row = nav.getBoundingClientRect();
            const tab = active.getBoundingClientRect();
            if (tab.left < row.left || tab.right > row.right) {
                nav.scrollLeft += tab.left - row.left - (row.width - tab.width) / 2;
            }
        });
        observer.observe(nav);
        observer.observe(active);
        return () => observer.disconnect();
    }, [workspace, loading]);
    const selectedDivision = data ? tournamentDivisionForLink(data.divisions, params.get('division')) : undefined;
    const go = (workspace, division = selectedDivision) => setParams(href(workspace, division).slice(1));
    const checkFinish = ['overview', 'schedule', 'results'].includes(workspace) && canReviewTournamentFinish(data, client, hostResults);
    useEffect(() => {
        if (!checkFinish || Object.hasOwn(data, 'tournamentFinish') || typeof client.discoverTournamentFinish !== 'function') return;
        let current = true;
        client.discoverTournamentFinish(data).then(status => {
            if (current && status) setDiscoveredFinish({ snapshot: data, client, status });
        }).catch(() => {});
        return () => { current = false; };
    }, [client, data, checkFinish]);
    const finishStatus = discoveredFinish?.snapshot === data && discoveredFinish.client === client ? discoveredFinish.status : null;
    const resultData = useMemo(() => finishStatus ? { ...data, tournamentFinish: finishStatus } : data, [data, finishStatus]);
    const workflow = resultData ? tournamentWorkflow(resultData) : null;
    const scoresComplete = workflow?.rows.length > 0
        && workflow.rows.every(row => row.published && (row.complete || row.finalised));
    const daySteps = matchDaySteps(resultData, workflow, hostResults);
    const visibleSteps = daySteps.filter(step => selectedDivision == null || String(selectedDivision) === String(step.division.id));
    const hostNext = hostEvent && resultData ? organiserNextAction(resultData, workflow, new Set(tabs.map(([id]) => id)), returnHref, daySteps) : null;
    const phaseStep = hostNext?.phase
        || (['Finalise divisions', 'Review finish'].includes(workflow?.phase) ? 'Results' : workflow?.phase);
    const tournamentPhase = hostNext?.phase || workflow?.phase;
    const hostResultsView = hostResults && ['Finalise divisions', 'Review finish', 'Results', 'Complete'].includes(workflow?.phase)
        ? 'host-final-results' : 'live-results';
    useEffect(() => {
        if (workspace !== 'results' || busy || needsRefresh || !eventId) return;
        const timer = setInterval(() => { if (document.visibilityState === 'visible' && !document.querySelector('dialog[open]:not(.tm-control-screen)')) load().catch(e => setError(e.message)); }, 15000);
        return () => clearInterval(timer);
    }, [workspace, busy, needsRefresh, eventId, load]);
    if (rankingWorkspaceOpen) {
        const closeRankings = () => setParams(href(null, null, null).slice(1));
        return <div className="ap-tournament tm">
            <header className="tm-header"><h1>Ranking points review</h1></header>
            {canOpenRankingSetup && <nav className="tm-tabs" aria-label="Ranking points workspaces">
                <Link aria-current={rankingQueueOpen ? 'page' : undefined} data-tour-tab="Finished tournaments" to={href('ranking-points', null, null)}>Finished tournaments</Link>
                <Link aria-current={rankingSetupOpen ? 'page' : undefined} data-tour-tab="Upcoming setup" to={href('ranking-setup', null, null)}>Upcoming setup</Link>
            </nav>}
            <main className="tm-body tm-stack">
                {rankingSetupOpen
                    ? <TournamentRankingSetup rankingAccess={rankingAccess} onBack={closeRankings} onEditEvent={onEditEvent} />
                    : <TournamentRankingQueue rankingAccess={rankingAccess} loadPage={client.listRankingHandoffs} onBack={closeRankings} />}
            </main>
        </div>;
    }

    return <>
    {workspace === 'results' && data && eventId && <EventAllocationBanner key={eventId} event={data.event}
        visible={!needsRefresh && (scoresComplete || workflow.phase === 'Complete')} />}
    <div className="ap-tournament tm">
        {demo && <div className="tm-demo">Local demo · synthetic tournament data · changes stay in this browser</div>}
        {!demo && import.meta.env.DEV && <div className="tm-demo">Local app · connected to your shared tournament records · saved changes affect the existing system</div>}
        {!data || !eventId ? <>
            <header className="tm-header"><div className="tm-between"><div><p className="eyebrow">4M Padel / Operations</p><h1>{hostEvent ? 'Draw preparation' : 'Tournament Manager'}</h1>{!hostEvent && <p className="muted" style={{ margin: '10px 0 24px' }}>Prepare the field. Plan the courts. Run the tournament.</p>}</div><Trophy size={32} color="var(--tm-accent)" /></div></header>
            <main className="tm-body tm-stack">
                {returnHref && <Link className="tm-back" to={returnHref}>Back to event draws</Link>}
                {error && <div role="alert" className="tm-notice">{error}</div>}
                {eventId ? (loading && <p role="status">Loading this tournament…</p>) : <>
                {(canOpenRankingQueue || (canBuildEvents && onCreateEvent)) && <div className="tm-actions">
                    {canBuildEvents && onCreateEvent && <button className="tm-button primary" onClick={onCreateEvent}>Create tournament</button>}
                    {canOpenRankingQueue && <Link ref={rankingQueueLink} className="tm-button" to={href('ranking-points', null, null)}>
                        Ranking points review
                    </Link>}
                </div>}
                <input aria-label="Search tournaments" className="tm-input tm-search" placeholder="Search tournament or venue…" value={search} onChange={e => setSearch(e.target.value)} />
                {(loading || busy) && <p role="status">{events ? 'Refreshing tournaments…' : 'Loading tournaments…'}</p>}
                {events && <div className="tm-grid">{events.filter(e => (e.event_name + ' ' + e.venue).toLowerCase().includes(search.toLowerCase())).map(event =>
                    <Link key={event.id} className="tm-event-card" to={href(defaultWorkspace(event.capabilities || []), null, event.id)}>
                        <span className="tm-event-icon"><Trophy size={24} /></span><div style={{ flex: 1 }}><h2>{event.event_name}</h2><p className="muted">{event.start_date} · {event.venue || 'Venue to be confirmed'}</p></div><ArrowRight size={19} />
                    </Link>)}</div>}
                {events?.length === 0 && !error && <div className="tm-empty"><h2>No tournaments assigned</h2><p>A tournament administrator can give you access to an existing native event.</p></div>}
                </>}
                {error && <button className="tm-button" onClick={refresh} disabled={busy}>Try again</button>}
            </main>
        </> : <>
            <header className="tm-header">
                <div className="tm-header-top"><Link className="tm-back" to={returnHref || href(null, null, null)}><ArrowLeft size={13} style={{ display: 'inline', marginRight: 5 }} />{returnHref ? 'Back to event draws' : 'All tournaments'}</Link><span className={'tm-status ' + (workflow.canPlanSchedule ? 'done' : '')}>{tournamentPhase}</span></div>
                <div className="tm-between tm-event-heading">
                    <div className="tm-event-identity">
                        <span className="tm-event-art">{data.event.custom_image_url ? <img src={data.event.custom_image_url} alt="" /> : <Trophy size={24} />}</span>
                        <div>
                            <h1>{data.event.event_name}</h1>
                            <div className="tm-meta">
                                <span><CalendarDays size={13} style={{ display: 'inline' }} /> {data.event.start_date}
                                    {data.event.end_date && data.event.end_date !== data.event.start_date && ' — ' + data.event.end_date}</span>
                                <span><MapPin size={13} style={{ display: 'inline' }} /> {data.event.venue || 'Venue to be confirmed'}</span>
                            </div>
                        </div>
                    </div>
                    <button className="tm-button quiet" aria-label="Refresh" disabled={busy} onClick={refresh}>
                        <RefreshCw size={16} /><span>Refresh</span>
                    </button>
                </div>
                <ol className="tm-phases" role="list" aria-label="Tournament phase">{PHASES.map((phase, i) => <li key={phase}
                    className={'tm-phase ' + (phaseStep === phase ? 'current' : '')}
                    aria-current={phaseStep === phase ? 'step' : undefined}><span aria-hidden="true">{i + 1}</span>{phase}</li>)}</ol>
            </header>
            <nav ref={workspaceNav} className="tm-tabs" aria-label="Tournament workspaces">{tabs.map(([id, label]) => (
                <Link key={id} to={href(id, selectedDivision)} data-tour-tab={id} aria-current={workspace === id ? 'page' : undefined}>
                    {hostEvent ? ({ details: 'Playing days & courts', access: 'Scoring staff' }[id] || label) : label}
                    {['messaging', 'help'].includes(id) && <EventTabCount kind={id} />}
                </Link>
            ))}</nav>
            <main className="tm-body tm-stack">
                {error && <div role="alert" className="tm-notice">{error}</div>}
                {message && <div role="status" className="tm-notice info">{message}</div>}
                {hostEvent && !data.hostSchedule && ['schedule', 'details'].includes(requested) && <p className="tm-notice" role="status">Court scheduling for this organisation requires the tournament scheduling update.</p>}
                {hostEvent && requested === 'results' && !hostResults && <p className="tm-notice" role="status">Publish a draw before entering results.</p>}
                {loading ? <p role="status">Loading tournament…</p> : <>
                    {hostNext && !['messaging', 'help'].includes(workspace) && !needsRefresh
                        && !(workspace === 'schedule' && hostNext.workspace === 'schedule')
                        && !(workspace === 'results' && visibleSteps.length && hostNext.workspace === 'results')
                        && !(hostNext.phase === 'Complete' && ['schedule', 'results'].includes(workspace)) && <OrganiserNextAction next={hostNext} href={href} workspace={workspace} selectedDivision={selectedDivision} />}
                    {['overview', 'details', 'divisions', 'draws'].includes(workspace) && (caps.includes('seeds') || caps.includes('draws') || caps.includes('settings'))
                        && <RankingSetupNotice event={data.event} rows={workflow.rows} disabled={busy || needsRefresh}
                            onEdit={canBuildEvents && onEditEvent ? divisionId => onEditEvent(data.event, { section: 'Divisions', divisionId }) : undefined} />}
                    {workspace === 'overview' && <Overview data={resultData} workflow={workflow} go={go}
                        canAwardPoints={Boolean(rankingAccess)} host={Boolean(hostEvent)} tabs={tabs} />}
                    {workspace === 'details' && canBuildEvents && onEditEvent && <button className="tm-button" disabled={busy || needsRefresh} onClick={() => onEditEvent(data.event)}>Edit event, entry fees & ranking settings</button>}
                    {workspace === 'details' && (hostEvent
                        ? <CourtAvailability key={`${data.settingsRevision}:${data.sourceFingerprint}`} data={data} client={client} act={act} busy={busy || needsRefresh} go={go} />
                        : <Details key={data.settingsRevision} go={go} data={data} client={client} act={act} busy={busy || needsRefresh} />)}
                    {['players', 'divisions', 'draws'].includes(workspace) && <Preparation key={`${workspace}:${selectedDivision || ''}`} workspace={workspace} selectedDivision={selectedDivision} data={data} client={client} act={act} busy={busy || needsRefresh} saving={busy} error={error} go={go} hostEvent={hostEvent} />}
                    {workspace === 'schedule' && <Schedule key={data.event.id + ":" + (data.schedule?.revision || 0)} data={resultData} client={client} act={act} busy={busy || needsRefresh} go={go} href={href} error={error} selectedDivision={selectedDivision} hostResults={hostResults} onOpenEventMessages={canMessage ? () => go('messaging') : undefined} />}
                    {workspace === 'messaging' && renderEventMessages(data.event)}
                    {workspace === 'help' && eventHelp}
                    {workspace === 'results' && <Results reviewAccess={reviewAccess} key={hostResultsView} onPlayer={onPlayer} daySteps={visibleSteps} needsRefresh={needsRefresh}
                        onSchedule={tabs.some(([id]) => id === 'schedule') ? () => go('schedule') : undefined} host={hostResults} rankingAccess={rankingAccess} selectedDivision={selectedDivision} go={go} data={resultData} client={client} act={act} busy={busy || needsRefresh} saving={busy} error={error} />}
                    {workspace === 'access' && (hostEvent
                        ? <TournamentScoringStaff eventName={data.event.event_name} client={client.scoringStaff} disabled={busy || needsRefresh} />
                        : <Access data={data} client={client} act={act} busy={busy || needsRefresh} />)}
                    {workspace === 'activity' && <Activity data={data} />}
                    {workspace === 'finances' && <Finances data={data} />}
                </>}
            </main>
        </>}
    </div></>;
}

function EventAllocationBanner({ event, visible }) {
    const [dismissed, setDismissed] = useState(false);
    const banner = useRef(null);
    const shown = visible && !dismissed;

    useLayoutEffect(() => {
        const node = banner.current;
        const topbar = node?.closest('.ap-app')?.querySelector('.ap-topbar');
        if (!topbar) return;

        const alignBelowTopbar = () => {
            const stickyHeight = getComputedStyle(topbar).position === 'sticky' ? topbar.offsetHeight : 0;
            node.style.setProperty('--tm-banner-offset', `${stickyHeight + 8}px`);
        };
        alignBelowTopbar();
        const observer = new ResizeObserver(alignBelowTopbar);
        observer.observe(topbar);
        return () => observer.disconnect();
    }, [shown]);

    if (!shown) return null;

    const date = managedEventAllocationDate(event);
    return <div className="tm-allocation-banner" ref={banner}>
        <CalendarDays size={20} aria-hidden="true" />
        <p role="status">
            Payouts and ranking points will be allocated on{' '}
            {date ? <time dateTime={date.toISOString().slice(0, 10)}><strong>{allocationDateFormat.format(date)}</strong></time>
                : <strong>the Wednesday following the event</strong>}.
        </p>
        <button type="button" onClick={() => setDismissed(true)}>Dismiss</button>
    </div>;
}

function organiserNextAction(data, workflow, available, returnHref, daySteps) {
    const results = available.has('results');
    const schedule = available.has('schedule');
    const divisionAction = (row, workspace, title, action, message) => ({
        phase: 'Prepare', workspace, title, action, message, divisionId: row.division.id, divisionName: row.division.name,
    });
    if (workflow.phase === 'Complete') return {
        phase: 'Complete', workspace: results ? 'results' : undefined, action: 'Review results',
        title: 'Tournament finished', message: results ? 'Review final standings and the ranking points status in Results.'
            : 'Final results are available to the tournament administrator.',
    };
    if (results && workflow.phase === 'Review finish') return {
        phase: 'Results', workspace: 'results', action: 'Open results', title: 'Finish the tournament',
        message: 'Review the finalised divisions and confirm the tournament finish.',
    };
    if (results && workflow.phase === 'Finalise divisions') return {
        phase: 'Results', workspace: 'results', action: 'Open results', title: 'Finalise the divisions',
        message: 'Review the scores and final placements for each division.',
    };
    if (!workflow.rows.length) return {
        phase: 'Setup', to: returnHref, action: 'Open Event Manager', title: 'Add a division',
        message: 'Set up the first division in Event Manager before preparing the draw.',
    };
    if (available.has('details') && !data.playDays?.some(day => day.is_active && !day.is_removed && Number(day.courts_count) > 0)) return {
        phase: 'Setup', workspace: 'details', action: 'Set court availability', title: 'Set playing days and courts',
        message: data.playDays?.length
            ? 'Your hours are saved. Select “Use this day” for a playing date and save availability.'
            : 'Save the dates, hours and courts available for the tournament.',
    };
    if (schedule && workflow.canPlanSchedule && !data.schedule) return {
        phase: 'Schedule', workspace: 'schedule', action: 'Open schedule', title: 'Plan the court schedule',
        message: 'Review the automatic schedule and confirm any extra court time before saving the draft.',
    };
    if (schedule && workflow.privatePlanning && workflow.canPlanSchedule && !workflow.ready && data.schedule) return {
        phase: 'Schedule', workspace: 'schedule', action: 'Review schedule', title: 'Review the private schedule',
        message: 'Check court bookings. When ready, publish the draws and choose player alerts from Schedule.',
    };
    for (const row of workflow.rows.filter(row => !row.published)) {
        if (workflow.privatePlanning && !workflow.planningBlockers.some(item => item.divisionId === row.division.id)) continue;
        const rotation = row.main?.format === 'americano' || ['americano', 'team_americano'].includes(row.confirmation?.configuration?.format);
        if (available.has('players') && !row.players) {
            const hasEntries = data.registrations?.some(entry => entry.division_id === row.division.id && entry.status !== 'withdrawn');
            return divisionAction(row, 'players', 'Prepare the player list', 'Open players',
                hasEntries ? 'Review and confirm the player list.' : 'Add entries or wait for players to register, then confirm the player list.');
        }
        if (available.has('divisions') && (!row.format || (!rotation && !row.seeds))) {
            return divisionAction(row, 'divisions', rotation ? 'Review the format' : 'Review format and seeding', 'Open divisions',
                rotation ? 'Confirm the tournament format.' : 'Confirm the tournament format and seeds.');
        }
        if (available.has('draws')) {
            return divisionAction(row, 'draws', row.main ? 'Review the draw' : 'Create the draw', 'Open draws',
                row.main && workflow.privatePlanning ? 'Regenerate the preview and save the updated draw.'
                    : row.main ? 'Review and publish the saved draw.' : 'Generate, review and save a draft draw.');
        }
    }
    if (schedule && workflow.ready && data.schedule?.status !== 'published' && data.event.is_visible !== true) return {
        phase: 'Schedule', to: returnHref, action: 'Open Event Manager', title: 'Make the event public',
        message: 'The event must be public before players can see its timetable.',
    };
    if (schedule && workflow.ready && data.schedule?.status !== 'published') return {
        phase: 'Schedule', workspace: 'schedule', action: 'Open schedule', title: 'Publish the court schedule',
        message: 'Review court bookings and publish the timetable for players.',
    };
    const urgent = daySteps.find(step => ['ties', 'review', 'blocked'].includes(step.kind));
    if (schedule && urgent?.target === 'schedule') return {
        phase: 'Live', workspace: 'schedule', title: urgent.title, message: urgent.message, action: 'Review schedule',
    };
    if (results && urgent) return {
        phase: 'Live', workspace: 'results', divisionId: urgent.division.id, divisionName: urgent.division.name,
        title: urgent.title, message: urgent.message, action: 'Open results',
    };
    if (results && daySteps.length === workflow.rows.length && daySteps.every(step => step.kind === 'done')) return {
        phase: 'Complete', workspace: 'results', title: 'Draws complete', message: 'All match results are saved.', action: 'Review results',
    };
    if (results) return {
        phase: workflow.phase === 'Results' ? 'Results' : 'Live', workspace: 'results', action: 'Open results',
        title: workflow.phase === 'Results' ? 'Review tournament results' : 'Run matches and enter scores',
        message: workflow.phase === 'Results' ? 'Review the saved results and division standings.' : 'Start matches, record scores and review standings in Results.',
    };
    if (schedule && data.schedule?.status === 'published') return {
        phase: 'Schedule', workspace: 'schedule', action: 'Open schedule', title: 'Schedule published',
        message: 'Review the published court bookings.',
    };
    return null;
}

function OrganiserNextAction({ next, href, workspace, selectedDivision }) {
    const target = next.to || (next.workspace && href(next.workspace, next.divisionId));
    const alreadyOpen = workspace === next.workspace && String(selectedDivision ?? '') === String(next.divisionId ?? '');
    return <section className="tm-panel tm-next tm-host-next tm-between" aria-label="Tournament next step">
        <div>
            <h2>{next.title}</h2>
            <p className="muted">{next.divisionName && <strong>{next.divisionName} · </strong>}{next.message}</p>
        </div>
        {target && !alreadyOpen && <Link className="tm-button primary" to={target}>
            {next.action}<ArrowRight size={15} aria-hidden="true" />
        </Link>}
    </section>;
}

function RankingSetupNotice({ event, rows, onEdit, disabled }) {
    const heading = useId();
    const tier = String(event.sapa_status ?? '').trim().toLowerCase().replace(/[_-]/g, ' ');
    if (event.is_manual !== true || event.is_league || event.is_weekly || event.is_quick_event || event.cancelled_at
        || ['cancelled', 'canceled', 'withdrawn', 'archived'].includes(String(event.event_status).trim().toLowerCase())
        || (event.registration_access && event.registration_access !== 'public') || !rankedEventTiers.has(tier)) return null;

    const incomplete = rows.flatMap(({ division, main, confirmation, format }) => {
        const drawFormat = main?.format ?? (format ? confirmation?.configuration?.format : undefined);
        if (division.cancelled_at || (drawFormat && !isRankingDrawFormat(drawFormat))
            || !Object.hasOwn(division, 'ranking_tier_id') || !Object.hasOwn(division, 'ranking_category')) return [];

        const missing = [
            !division.ranking_tier_id && 'ranking tier',
            division.ranking_category == null && 'ranking category',
        ].filter(Boolean);
        return missing.length ? [{ division, missing }] : [];
    });
    if (!incomplete.length) return null;

    return <section className="tm-panel tm-stack tm-ranking-setup" aria-labelledby={heading}>
        <div className="tm-between">
            <h2 id={heading}>Review ranking points setup</h2>
            {onEdit && <button type="button" className="tm-button" disabled={disabled} onClick={() => onEdit(incomplete[0].division.id)}>Set division ranking points</button>}
        </div>
        <p className="tm-notice">
            {onEdit ? 'Set the tier and category before play for each division that awards 4M points.'
                : 'Ask a platform admin to review these divisions before play if they award 4M points.'}
        </p>
        <ul className="tm-stack">
            {incomplete.map(({ division, missing }) => <li className="tm-list-item" key={division.id}>
                <strong>{division.name}</strong><span>Missing {missing.join(' and ')}</span>
            </li>)}
        </ul>
    </section>;
}

function Overview({ data, workflow, go, canAwardPoints, host, tabs }) {
    const progress = ['Players', 'Format', 'Seeds', 'Draw saved', 'Published', 'Results'];
    const table = useTableSort([
      ['Division', row => row.division.name], ['Entries', row => canPrepare ? entryCount(row) : null],
      ...progress.map((label, index) => [label, ['players', 'format', 'seeds', 'main', 'published', 'finalised'][index]]), ['Open division'],
    ]);
    const colours = divisionColorMap(data.divisions, data.settings.divisionColors);
    const published = workflow.rows.filter(r => r.published).length;
    const available = new Set(tabs.map(([id]) => id));
    const registrationRows = data.registrations || [];
    const entryCount = row => registrationRows.filter(r => r.division_id === row.division.id && r.status !== 'withdrawn').length;
    const divisionWorkspace = ['players', 'divisions', 'draws'].find(id => available.has(id));
    const canPrepare = Boolean(divisionWorkspace);
    const nextForDivision = row => {
        const divisionId = row.division.id;
        const rotation = row.main?.format === 'americano' || ['americano', 'team_americano'].includes(row.confirmation?.configuration?.format);
        const steps = [
            { workspace: 'players', action: 'Review players', done: row.players || row.published },
            { workspace: 'divisions', action: rotation ? 'Review format' : 'Review format and seeds', done: (row.format && (rotation || row.seeds)) || row.published },
            { workspace: 'draws', action: row.main ? 'Review saved draw' : 'Create draw', done: row.published },
        ];
        const step = steps.find(({ workspace, done }) => available.has(workspace) && !done);
        return step && { ...step, divisionId, message: `${step.action} · ${row.division.name}` };
    };
    const resultsStep = { workspace: 'results', action: 'Open results', message: 'Enter scores and review standings' };
    let next = workflow.rows.filter(row => !row.published && (!workflow.privatePlanning ||
        workflow.planningBlockers.some(item => item.divisionId === row.division.id))).map(nextForDivision).find(Boolean);
    if (workflow.phase === 'Finalise divisions' && data.capabilities.includes('corrections')) {
        next = { ...resultsStep, action: 'Finalise divisions', message: 'Review and finalise the saved division results' };
    } else if (workflow.phase === 'Review finish') {
        next = { ...resultsStep, action: 'Review tournament finish', message: 'Review the finalised divisions and finish the tournament' };
    } else if (['Complete', 'Results'].includes(workflow.phase)) {
        next = { ...resultsStep, message: canAwardPoints ? 'Review final results and ranking points' : 'Review final results' };
    } else if (!workflow.rows.length && available.has('details')) {
        next = { workspace: 'details', message: 'Add the first division', action: 'Set up event' };
    } else if (!data.playDays?.some(day => day.is_active) && available.has('details')) {
        next = { workspace: 'details', message: 'Select playing dates and confirm opening hours and courts', action: 'Set court availability' };
    } else if (workflow.canPlanSchedule && !data.schedule && available.has('schedule')) {
        next = { workspace: 'schedule', action: 'Plan courts', message: 'Generate a private tournament schedule' };
    } else if (workflow.canPlanSchedule && !workflow.ready && available.has('schedule')) {
        next = { workspace: 'schedule', action: 'Review schedule', message: 'Check the private timetable and review the draws before publishing' };
    } else if (workflow.ready && data.schedule?.status !== 'published' && available.has('schedule')) {
        next = { workspace: 'schedule', action: 'Open schedule', message: 'Review and publish the tournament schedule' };
    } else if (!next && available.has('results')) {
        next = resultsStep;
    }
    return <div className="tm-stack">
        {!host && next && available.has(next.workspace) && <section className="tm-panel tm-next tm-between">
            <div><p className="eyebrow">Next action</p><h3>{next.message}</h3></div>
            <button className="tm-button primary" onClick={() => go(next.workspace, next.divisionId ?? null)}>{next.action} <ArrowRight size={15} /></button>
        </section>}
        <div className="tm-stats">{[['Divisions', workflow.rows.length], ['Registered entries', canPrepare || data.capabilities.includes('finance') ? registrationRows.length : '—'], ['Draws published', published + ' / ' + workflow.rows.length], ['Matches resolved', workflow.rows.reduce((n, r) => n + r.resolved, 0)]].map(([label, value]) => <div key={label} className="tm-stat"><span>{label}</span><strong>{value}</strong></div>)}</div>
        <section className="tm-panel"><div className="tm-panel-head"><h2>Division progress</h2><small>All divisions · one shared schedule</small></div><div className="tm-table-wrap"><RecordTable sort={table} className="tm-progress-table">{table.order(workflow.rows).map(row => <tr key={row.division.id}><td><span className="tm-dot" style={{ background: colours.get(row.division.id)?.color }} />{row.division.name}</td><td>{canPrepare ? entryCount(row) : '—'}</td>{[row.players, row.format, row.seeds, row.main && !row.staleDraft, row.published, row.finalised].map((done, i) => <td key={i}><span className={'tm-progress-mark ' + (done ? 'done' : '')} title={progress[i] + ': ' + (done ? 'Complete' : 'Not complete')} aria-label={progress[i] + ': ' + (done ? 'Complete' : 'Not complete')}>{done ? <Check size={12} strokeWidth={3} /> : <Circle size={15} />}</span></td>)}<td>{canPrepare && <button className="tm-button tm-icon-button quiet" aria-label={'Open ' + row.division.name} onClick={() => go(divisionWorkspace, row.division.id)}><ChevronRight size={16} /></button>}</td></tr>)}</RecordTable></div></section>

        {!host && <Activity data={data} compact />}
    </div>;
}
function Details({ data, client, act, busy, go }) {
    const [divisionName, setDivisionName] = useState('');
    return <div className="tm-stack">
        <section className="tm-panel tm-stack"><h2>Divisions</h2>{data.divisions.map(d => <div className="tm-list-item" key={d.id}><strong>{d.name}</strong><span className="tm-status">{d.is_active === false ? 'Inactive' : 'Active'}</span></div>)}<form className="tm-field-row" onSubmit={async e => { e.preventDefault(); if (await act(() => client.saveDivision(data, null, divisionName, true), 'Division added')) setDivisionName(''); }}><label className="tm-field">New division<input className="tm-input" required value={divisionName} onChange={e => setDivisionName(e.target.value)} placeholder="e.g. Mixed Open" /></label><button className="tm-button" type="submit" disabled={busy}>Add division</button></form></section>
        <CourtAvailability data={data} client={client} act={act} busy={busy} go={go} />
    </div>;
}

function CourtAvailability({ data, client, act, busy, go }) {
    const dateErrorId = useId();
    const startingDays = data.playDays.length ? data.playDays : buildEventPlayDays(data.event);
    const [settings, setSettings] = useState(data.settings);
    const [days, setDays] = useState(startingDays);
    const [additionalDate, setAdditionalDate] = useState('');
    const [dateError, setDateError] = useState('');
    const active = days.filter(day => day.is_active);
    const existingDates = new Set(startingDays.map(day => day.play_date));
    const savedByDate = new Map(data.playDays.map(day => [day.play_date, day]));
    const changedDays = days.filter(day => {
        const original = savedByDate.get(day.play_date);
        return !original || original.start_time?.slice(0, 5) !== day.start_time?.slice(0, 5)
            || original.end_time?.slice(0, 5) !== day.end_time?.slice(0, 5)
            || original.courts_count !== day.courts_count || original.is_active !== day.is_active;
    });
    const changed = changedDays.length > 0 || settings.centreCourt !== data.settings.centreCourt;
    const maxCourts = Math.max(1, ...active.map(d => Number.isInteger(d.courts_count) && d.courts_count <= 9999 ? d.courts_count : 0));
    const problems = [];
    if (!active.length) problems.push(days.length
        ? 'Select “Use this day” for at least one date. Hours on inactive days are excluded from the schedule.'
        : 'Add a playing date to make courts available.');
    for (const day of days) {
        if (!day.is_active && !changedDays.includes(day)) continue;
        if (!day.start_time || !day.end_time) problems.push(day.play_date + ' needs opening and closing times.');
        else if (day.start_time.slice(0, 5) >= day.end_time.slice(0, 5)) problems.push(day.play_date + ' must close after it opens.');
        if (!Number.isInteger(day.courts_count) || day.courts_count < 1 || day.courts_count > 9999) {
            problems.push(day.play_date + ' needs a whole number of courts between 1 and 9,999.');
        }
    }
    if (active.length && Number(settings.centreCourt?.split(' ')[1]) > maxCourts) problems.push('Choose a centre court available on a playing day.');
    const workflow = tournamentWorkflow(data);
    const blocker = workflow.planningBlockers[0];
    const save = () => {
        if (!changed || problems.length) return;
        // Only changed organiser dates adopt the workspace's default duration and rest.
        return act(() => client.saveSettings(data, settings, data.hostSchedule ? changedDays : days), 'Playing days and court availability saved');
    };
    const addDay = submitEvent => {
        submitEvent.preventDefault();
        try {
            setDays(addEventPlayDay(days, additionalDate, data.event));
            setAdditionalDate('');
            setDateError('');
        } catch (issue) {
            setDateError(issue.message);
        }
    };
    return <section className="tm-panel tm-stack"><div><h2>Playing days & courts</h2><p className="muted">Select the dates to include. All divisions share these courts and times in SAST.</p></div>
        {data.hostSchedule && <form onSubmit={addDay} className="tm-field-row">
            <label className="tm-field">Additional play date<input className="tm-input" type="date" required value={additionalDate}
                aria-invalid={Boolean(dateError)} aria-describedby={dateError ? dateErrorId : undefined}
                disabled={busy} onChange={event => { setAdditionalDate(event.target.value); setDateError(''); }} /></label>
            <button type="submit" className="tm-button" disabled={busy || !additionalDate}>Add play day</button>
            {dateError && <p className="tm-notice" role="alert" id={dateErrorId}>{dateError}</p>}
        </form>}
        {days.map((day, index) => <div className="tm-court-day" key={day.play_date}>
            <label className="tm-check">
                <input type="checkbox" checked={day.is_active} disabled={busy} onChange={e => setDays(old => old.map((d, i) => i === index ? { ...d, is_active: e.target.checked } : d))} />
                <span><strong>{new Date(day.play_date + 'T12:00:00').toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</strong>
                    <small>Use this day · {day.is_active ? 'Included' : 'Excluded'}</small></span>
            </label>
            {['start_time', 'end_time', 'courts_count'].map(key => <label className="tm-field" key={key}>
                {({ start_time: 'Opens', end_time: 'Closes', courts_count: 'Courts' })[key]}
                <input className="tm-input" disabled={busy} type={key === 'courts_count' ? 'number' : 'time'}
                    min={key === 'courts_count' ? 1 : undefined} max={key === 'courts_count' ? 9999 : undefined}
                    value={key === 'courts_count' ? day[key] : day[key]?.slice(0, 5) ?? ''}
                    onChange={e => setDays(old => old.map((d, i) => i === index ? { ...d,
                        [key]: key === 'courts_count' && e.target.value ? Number(e.target.value) : e.target.value } : d))} />
            </label>)}
            {data.hostSchedule && !existingDates.has(day.play_date) && <button type="button" className="tm-button quiet" disabled={busy}
                aria-label={`Discard ${day.play_date} from draft`} onClick={() => {
                    setDays(current => current.filter(row => row.play_date !== day.play_date));
                    setDateError('');
                }}>Discard date</button>}
        </div>)}
        <div className="tm-field-row"><label className="tm-field">Centre court
            <SearchableDropdown className="tm-input" value={settings.centreCourt} onChange={e => setSettings(s => ({ ...s, centreCourt: e.target.value }))}>
                {Array.from({ length: maxCourts }, (_, i) => <option key={i}>Court {i + 1}</option>)}
            </SearchableDropdown>
        </label></div>
        {problems.length ? <div className="tm-notice" role="alert">{problems.map(problem => <p key={problem}>{problem}</p>)}</div>
            : changed ? <p className="tm-notice info" role="status">Save availability to use these hours in Schedule.</p>
            : <div className="tm-notice info" role="status"><strong>Availability saved</strong>
                {active.map(day => <p key={day.play_date}>{day.play_date} · {day.start_time.slice(0, 5)}–{day.end_time.slice(0, 5)} SAST · {day.courts_count} {day.courts_count === 1 ? 'court' : 'courts'}</p>)}
            </div>}
        {!problems.length && !changed && !workflow.canPlanSchedule &&
            <p className="tm-notice" role="alert">{blocker?.message || 'Add a division before planning the schedule.'}</p>}
        <div className="tm-actions">
            <button className={changed ? 'tm-button primary' : 'tm-button'} disabled={busy || !changed || problems.length > 0} onClick={save}>Save availability</button>
            {!changed && !problems.length && (workflow.canPlanSchedule && data.capabilities.includes('schedule')
                ? <button className="tm-button primary" disabled={busy} onClick={() => go('schedule')}>Open court schedule</button>
                : blocker && data.capabilities.includes('draws') && <button className="tm-button primary" disabled={busy} onClick={() => go('draws', blocker.divisionId)}>Open draw</button>)}
        </div>
    </section>;
}
function Activity({ data, compact = false }) {
    return <section className="tm-panel"><div className="tm-panel-head"><h2>{compact ? 'Recent activity' : 'Activity log'}</h2><small>Recorded automatically</small></div><div className="tm-list">{data.audit.slice(0, compact ? 5 : 100).map(item => <div className="tm-list-item" key={item.id}><div>{item.action.replaceAll('.', ' · ').replaceAll('_', ' ')}<p className="tm-activity-actor">By {item.actor_name || (item.actor ? 'Unknown account' : 'System')}</p>{(item.details?.reason || item.details?.email) && <small>{item.details?.reason || item.details?.email}</small>}</div><small>{new Date(item.created_at).toLocaleString('en-ZA')}</small></div>)}{!data.audit.length && <p className="muted">Workflow decisions will appear here as the tournament progresses.</p>}</div></section>;
}
function Access({ data, client, act, busy }) {
    const [email, setEmail] = useState('');
    const [caps, setCaps] = useState(ROLE_PRESETS.results.capabilities);
    const [preset, setPreset] = useState('results');
    return <div className="tm-stack"><section className="tm-panel tm-stack"><h2>Tournament access</h2><p className="muted">Assign access to an existing account for this tournament. Global administrator permissions still apply.</p>
        <div className="tm-field-row"><label className="tm-field">Account email<input className="tm-input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" /></label><label className="tm-field">Role preset<SearchableDropdown className="tm-input" value={preset} onChange={e => { setPreset(e.target.value); setCaps(ROLE_PRESETS[e.target.value].capabilities); }}>{Object.entries(ROLE_PRESETS).map(([id, role]) => <option key={id} value={id}>{role.label}</option>)}</SearchableDropdown></label></div>
        <div className="tm-grid">{Object.entries(CAPABILITIES).map(([cap, label]) => <label key={cap} className="tm-check"><input type="checkbox" checked={caps.includes(cap)} onChange={e => setCaps(current => e.target.checked ? [...current, cap] : current.filter(c => c !== cap))} />{label}</label>)}</div>
        <button className="tm-button primary" disabled={busy || !email.trim()} onClick={() => act(() => client.access(data, email, caps), 'Tournament access updated')}>Save access</button>
    </section><section className="tm-panel"><h2>Assigned staff</h2>{data.access.map(person => <div key={person.user_id} className="tm-list-item"><div><strong>{person.email}</strong><p className="muted">{person.capabilities.map(c => CAPABILITIES[c]).join(', ') || 'No tournament access'}</p>{person.inheritedAccess && <p className="tm-notice">This account also has broader inherited access.</p>}</div><button className="tm-button quiet" onClick={() => { setEmail(person.email); setCaps(person.capabilities); }}>Edit</button></div>)}{!data.access.length && <p className="muted" style={{ marginTop: 12 }}>No additional staff assigned. Super admins retain access.</p>}</section></div>;
}
function Finances({ data }) {
    const table = useTableSort([
      ['Registration', 'full_name'], ['Division', row => data.divisions.find(division => division.id === row.division_id)?.name],
      ['Status', 'payment_status'],
    ]);
    return <section className="tm-panel tm-stack"><h2>Entry payments</h2><p className="muted">Registration payment status is shared with Event Manager. Settlement and refund processing continue through the existing finance workflow.</p><div className="tm-table-wrap"><RecordTable sort={table}>{table.order(data.registrations).map(r => <tr key={r.id}><td>{r.full_name}</td><td>{data.divisions.find(d => d.id === r.division_id)?.name}</td><td><span className={'tm-status ' + (r.payment_status === 'paid' ? 'done' : 'warn')}>{r.payment_status || 'Unknown'}</span></td></tr>)}</RecordTable></div></section>;
}
