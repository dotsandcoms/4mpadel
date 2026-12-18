import { useEventColumns } from './useEventColumns.jsx';
import { eventTier } from './eventManagerData.js';
import { TierFilter } from './EventTableControls.jsx';
import { SAPA_STATUSES } from '../../components/admin/eventSapaTier.js';
import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import SearchableDropdown from "../../components/SearchableDropdown";
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, ChevronRight, Search, Layers, Radio, CircleCheck, CircleHelp, Check, RefreshCw, MinusCircle } from 'lucide-react';
import { AnimatedCount } from './PlayersWorkspace';
import { dateLabel } from './playersData';
import { tierTone } from './calendarData';
import { activeEventEntries, compareEventDates, eventManagerListed } from './eventManagerData';
import './EventManagerDashboard.css';
import { supabase } from '../../supabaseClient';
import { loadFinanceOverviewSummaries } from './eventListFinanceData.js';
import { registrationCloseState } from '../../utils/eventRegistrationClose';
import { loadManagedEventCompletions, managedEventStage } from './eventManagementCompletion.js';
import { bulkImportedRosterEvents } from './importedParticipantBulkSync.js';
import ImportedParticipantBulkSyncDialog from './ImportedParticipantBulkSyncDialog.jsx';
import CalendarRecordAction from './CalendarRecordAction.jsx';
import { readRecent, remember, rememberEventSummary } from './eventManagerCache.js';

import EventFinancialView from './EventFinancialView.jsx';
import EventSettlementAction, { EventStage } from './EventSettlementAction.jsx';
import { eventStages, financialRow, loadSettlementStates } from './settlementReview.js';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';

const OPEN_EVENTS = 'Open events';
const OPEN_STAGE_ORDER = { Live: 0, Upcoming: 1, Complete: 2, 'Check dates': 3, Cancelled: 4 };

function matchesPhase(event, phase) {
  return phase === OPEN_EVENTS ? event.managerStage !== 'Archive' && !event.management_completed_at : event.managerStage === phase;
}

function compareOpenEvents(left, right) {
  const stageOrder = OPEN_STAGE_ORDER[left.managerStage] - OPEN_STAGE_ORDER[right.managerStage];
  return stageOrder || (left.managerStage === 'Complete'
    ? compareEventDates(right, left) : compareEventDates(left, right));
}

const Badge = ({ tone = 'neutral', children }) => <span className={`ap-status ap-status--${tone}`}>{children}</span>;
export default function EventManagerDashboard({ events, registrations, go, canOpenCalendar = false, canReadSnapshots = false, client = supabase,
  session, scopeId = 'all', canBulkSyncRankedin = false, canRemoveEvents = false, showBronzeEvents, onShowBronzeEvents, onRefresh,
  cache, canOpenPlayers = false, canOpenLicences = false, refreshingEvents = false, canViewFinance = false, financialView = false }) {
  const platform = canViewFinance && scopeId === 'all' && canReadSnapshots && Boolean(session?.user?.id);
  const financial = platform && financialView;
  const financeEvents = useMemo(() => financial ? events.filter(event => event.finance_managed === true)
    .sort((a, b) => compareEventDates(b, a)) : [], [financial, events]);
  const [query, setQuery] = useState('');
  const [tiers, setTiers] = useState([]);
  const [phase, setPhase] = useState(OPEN_EVENTS);
  const [localBronze, setLocalBronze] = useState(false);
  const showBronze = showBronzeEvents ?? localBronze;
  const [page, setPage] = useState(1);
  const list = useRef(null);
  const [snapshotState, setSnapshotState] = useState(null);
  const [summaryRetry, setSummaryRetry] = useState(0);
  const [statusRetry, setStatusRetry] = useState(0);
  const [bulk, setBulk] = useState(null);
  const [removal, setRemoval] = useState(null);
  const [completionState, setCompletionState] = useState(null);
  const listedEvents = useMemo(() => canReadSnapshots ? events.filter(event => eventManagerListed(event, showBronze)) : events, [canReadSnapshots, events, showBronze]);
  const userId = session?.user?.id;
  const accessToken = session?.access_token;
  const listedEventIds = JSON.stringify(listedEvents.map(event => Number(event.id)));
  const completionKey = JSON.stringify([userId, scopeId, statusRetry, listedEventIds]);
  const currentCompletion = canReadSnapshots && completionState?.key === completionKey
    && completionState.client === client && completionState.events === listedEvents && completionState.cache === cache ? completionState : null;
  const cachedCompletion = canReadSnapshots && readRecent(cache?.completions);
  const completionMap = currentCompletion
    ? currentCompletion.map : cachedCompletion?.ids === listedEventIds ? cachedCompletion.map : null;
  const completionKnown = !canReadSnapshots || Boolean(completionMap);
  const checkingCompletion = canReadSnapshots && !currentCompletion && !completionMap;
  useEffect(() => {
    if (financial || !canReadSnapshots || !listedEvents.length || refreshingEvents) return;
    let active = true;
    const publish = (map, error) => {
      if (!active) return;
      if (cache) cache.completions = map ? remember({ ids: listedEventIds, map }) : null;
      setCompletionState({ key: completionKey, client, events: listedEvents, cache, map, error });
    };
    (async () => {
      const { data, error } = await client.auth.getUser(accessToken);
      if (!active) return;
      if (error || !userId || data?.user?.id !== userId) throw new Error('Sign in again to load completion status.');
      const map = await loadManagedEventCompletions(client, JSON.parse(listedEventIds));
      publish(map, null);
    })().catch(error => publish(null, error.message));
    return () => { active = false; };
  }, [financial, client, userId, completionKey, canReadSnapshots, listedEvents, listedEventIds, accessToken, cache, refreshingEvents]);
  const now = new Date();
  const managedEvents = listedEvents.map(event => {
    const record = { ...event, management_completed_at: completionMap?.get(Number(event.id)) || null };
    return { ...record, managerStage: managedEventStage(record, now) };
  });
  const entries = useMemo(() => {
    const result = new Map();
    activeEventEntries(registrations).forEach(row => result.set(String(row.event_id), (result.get(String(row.event_id)) || 0) + 1));
    return result;
  }, [registrations]);
  const definitions = [
    ['Event / organiser', row => [row.event_name, row.organisations?.name || row.organiser_name]],
    ['Dates / host club', row => Date.parse(row.start_date)], ['Event tier', row => row.sapa_status || 'Untiered'],
    ['Registration closes in', row => Date.parse(row.registration_closes_at), { shortLabel: 'Reg closes in', className: 'em-deadline-heading' }],
    ['Entries', row => canReadSnapshots ? snapshotFor(Number(row.id))?.entries : entries.get(String(row.id)) || 0, { pageOnly: canReadSnapshots }],
    ['Collected / billed', row => {
      const stats = canReadSnapshots ? snapshotFor(Number(row.id)) : null;
      return stats && [stats.collected, stats.billed];
    }, { pageOnly: true }],
    ['Licence status', row => {
      const counts = canReadSnapshots ? snapshotFor(Number(row.id))?.licenses : null;
      return counts && [counts.full, counts.temp, counts.none];
    }, { pageOnly: true }],
    ['Event status', 'managerStage'],
    ...(platform ? [['Next action', event => rowFor(event).action.label, { pageOnly: true }]] : []),
  ];
  const columns = useEventColumns(definitions.map(([title]) => title));
  const table = useTableSort([...columns.arrange(definitions), ['']], { onChange: local => { if (!local) setPage(1); if (list.current) list.current.scrollTop = 0; } });
  const search = query.toLowerCase();
  const matching = managedEvents.filter(event => (!tiers.length || tiers.includes(eventTier(event)))
    && [event.event_name, event.venue, event.city, event.organisations?.name, event.organiser_name]
    .some(value => String(value || '').toLowerCase().includes(search)));
  const phaseMatches = phase ? matching.filter(event => matchesPhase(event, phase)) : matching;
  // The date filter can surface useful candidates while explicit completion is unknown.
  // Leave their status neutral and keep rows openable even if no date falls in the phase.
  const useProvisionalRows = !completionKnown && (phase === 'Complete' || !phaseMatches.length);
  const filtered = [...(useProvisionalRows ? matching : phaseMatches)].sort(phase === OPEN_EVENTS ? compareOpenEvents : compareEventDates);
  const canSyncRosters = !financial && canBulkSyncRankedin && scopeId === 'all' && Boolean(userId);
  const canRemove = canRemoveEvents && canReadSnapshots && scopeId === 'all' && Boolean(session?.user?.id);
  // Keep upcoming events as the default selection for the reviewed provider import.
  const bulkEvents = canSyncRosters && completionKnown ? bulkImportedRosterEvents(
    phase === OPEN_EVENTS ? filtered.filter(event => event.managerStage === 'Upcoming') : filtered
  ) : [];
  const bulkOpen = canSyncRosters && bulk && bulk.client === client && bulk.userId === session?.user?.id;
  const removalOpen = canRemove && removal && removal.client === client && removal.userId === session.user.id;
  const pages = Math.max(1, Math.ceil(filtered.length / 50));
  const current = Math.min(page, pages);
  // Finance and licence summaries are loaded for these IDs only. Sorting those
  // columns must not change the set of IDs or restart the summary request.
  const pageEvents = table.orderBeforePaging(filtered).slice((current - 1) * 50, current * 50);
  // The financial tab totals, filters and sorts the entire ledger, including
  // Bronze and untiered managed events, independently of the dashboard page.
  const summaryEvents = financial ? financeEvents : pageEvents;
  const pageKey = JSON.stringify(summaryEvents.map(event => Number(event.id)));
  const snapshotKey = JSON.stringify([userId, scopeId, platform, financial, pageKey, summaryRetry]);
  const currentSnapshot = canReadSnapshots && snapshotState?.key === snapshotKey && snapshotState.client === client
    && snapshotState.events === listedEvents && snapshotState.cache === cache ? snapshotState : null;
  const snapshotFor = id => currentSnapshot?.data.get(id)?.stats
    || (!financial && !currentSnapshot?.error && readRecent(cache?.summaries.get(id)));
  const rowFor = event => financialRow(event, currentSnapshot?.data.get(Number(event.id)), currentSnapshot?.checks?.get(Number(event.id)));
  const loadedSummaries = canReadSnapshots ? summaryEvents.filter(event => snapshotFor(Number(event.id))).length : 0;
  const loadingSummaries = canReadSnapshots && loadedSummaries < summaryEvents.length && !currentSnapshot?.error;
  useEffect(() => {
    const eventIds = JSON.parse(pageKey);
    if (!canReadSnapshots || !eventIds.length || refreshingEvents) return;
    const controller = new AbortController();
    const summaries = new Map();
    let checks, checkError;
    const publish = error => {
      if (!controller.signal.aborted) setSnapshotState({ key: snapshotKey, client, events: listedEvents, cache, data: new Map(summaries), checks, checkError, error });
    };
    (async () => {
      if (platform) {
        await verifyCalendarPlatformActor({ client, expectedUserId: userId, scopeId, isCurrent: () => !controller.signal.aborted });
      } else {
        const { data, error } = await client.auth.getUser(accessToken);
        if (error || !userId || data?.user?.id !== userId) throw new Error('Sign in again to load event summaries.');
      }
      await Promise.all([
        (platform || scopeId.startsWith('org:')) && loadSettlementStates(client, eventIds, controller.signal)
          .then(result => { checks = result; })
          .catch(error => { checkError = error.message; }),
        loadFinanceOverviewSummaries(client, eventIds, rows => {
          rows.forEach(row => {
            const id = Number(row.id);
            summaries.set(id, row);
            rememberEventSummary(cache, id, row.stats);
          });
          publish(null);
        }, { signal: controller.signal, accessToken }),
      ]);
      publish(null);
    })().catch(error => {
      if (!controller.signal.aborted) {
        eventIds.filter(id => !summaries.has(id)).forEach(id => cache?.summaries.delete(id));
        publish(error.message);
      }
    });
    return () => controller.abort();
  }, [platform, scopeId, snapshotKey, pageKey, client, listedEvents, canReadSnapshots, userId, accessToken, cache, refreshingEvents]);
  const filter = value => { setPhase(value); setPage(1); if (list.current) list.current.scrollTop = 0; };
  const stats = [OPEN_EVENTS, 'Live', 'Upcoming', 'Complete'].map(label => [label,
    completionKnown ? managedEvents.filter(event => matchesPhase(event, label)).length : null]);
  const refresh = () => setSummaryRetry(value => value + 1);
  const progress = <>
    {loadingSummaries && <div className="em-totals-progress" role="status"><strong>Loading event totals…</strong>
      <progress aria-label="Event totals loading" value={loadedSummaries} max={summaryEvents.length} />
      <span>{loadedSummaries} of {summaryEvents.length} events updated</span></div>}
    {currentSnapshot?.error && <p role="alert">{loadedSummaries ? 'Remaining event totals unavailable.' : 'Event totals unavailable.'} {currentSnapshot.error} <button className="ap-text-button" onClick={() => setSummaryRetry(value => value + 1)}>Retry totals</button></p>}
    {platform && currentSnapshot?.checkError && <p role="alert">{currentSnapshot.checkError} <button className="ap-text-button" onClick={refresh}>Retry checks</button></p>}
    {platform && !loadingSummaries && summaryEvents.length > 0 && !currentSnapshot?.checks && !currentSnapshot?.error && !currentSnapshot?.checkError &&
      <p role="status">Checking settlement eligibility…</p>}
  </>;
  return <div className="em-workspace">
    <header className="ap-page-heading"><div><p className="ap-kicker">Operate /</p><h1>Event Manager</h1><p>{financial ? 'Entry fees, tournament reviews and organiser payments' : 'Registrations, playing days and match operations'}</p></div><div className="ap-heading-actions">
      {financial && <button className="ap-secondary" disabled={loadingSummaries || refreshingEvents} onClick={onRefresh || refresh}><RefreshCw size={16} /> Refresh finances</button>}
      {canSyncRosters && <button type="button" data-tour="bulk-sync" className="ap-secondary" disabled={!bulkEvents.length} onClick={() => setBulk({ events: bulkEvents, client, userId: session.user.id })}><RefreshCw size={16} /> Bulk sync RankedIn rosters</button>}
      {canOpenCalendar && <button className="ap-primary" onClick={() => go('calendar')}><CalendarDays size={16} /> Calendar & setup <ArrowRight size={16} /></button>}
    </div></header>
    {(platform || canOpenPlayers || canOpenLicences) && <div className="ap-record-tabs" role="group" aria-label="Event Manager views">
      <button type="button" aria-pressed={!financial} data-tour-tab="Dashboard" onClick={() => go('events')}>Dashboard</button>
      {canOpenPlayers && <button type="button" data-tour="players" onClick={() => go('players', { view: 'directory' })}>Player directory</button>}
      {canOpenLicences && <button type="button" data-tour="licences" onClick={() => go('licenses')}>Licences &amp; membership</button>}
      {platform && <button type="button" aria-pressed={financial} data-tour-tab="Financial view" onClick={() => go('events', { view: 'financial' })}>Financial view</button>}
    </div>}
    {financial ? <EventFinancialView events={financeEvents} snapshots={currentSnapshot?.data} checks={currentSnapshot?.checks}
      failed={Boolean(currentSnapshot?.error || currentSnapshot?.checkError)}
      {...{ client, session, go, refresh, progress }} /> : <>
    <div className="em-stats">{stats.map(([value, count]) => <button key={value} className="ap-section" data-state={value} aria-pressed={phase === value} onClick={() => filter(value)}><span className="em-stat-label">{value}<span className="em-stat-icon" aria-hidden="true">{value === 'Live' ? <Radio size={20} /> : value === 'Upcoming' ? <CalendarDays size={20} /> : value === 'Complete' ? <CircleCheck size={20} /> : <Layers size={20} />}</span></span><strong>{count == null ? '—' : <AnimatedCount value={count} />}</strong><small>{phase === value ? <>Showing events <Check size={14} /></> : <>View events <ArrowRight size={14} /></>}</small></button>)}</div>
    <section className="ap-section em-directory" aria-label="Event list">
    <div className="ap-filter-bar">
      <label className="ap-filter-search"><Search size={17} /><span className="ap-visually-hidden">Search events</span><input value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} placeholder="Search event, organiser, venue or city" /></label>
      {canReadSnapshots && <label className="em-bronze-filter"><input type="checkbox" role="switch" checked={showBronze} onChange={event => { const enabled = event.target.checked;
        (onShowBronzeEvents || setLocalBronze)(enabled);
        setTiers(values => enabled && values.length ? [...new Set([...values, 'Bronze'])] : values.filter(t => t !== 'Bronze'));
        setPage(1); }} /> Show Bronze events</label>}
      <label className="em-status-filter">Event status <SearchableDropdown value={phase} onChange={e => filter(e.target.value)}><option>{OPEN_EVENTS}</option><option value="">All statuses</option>{eventStages.map(value => <option key={value}>{value}</option>)}</SearchableDropdown></label>
      <TierFilter selected={tiers} options={SAPA_STATUSES.slice(1).reverse().concat('None')} update={values => {
        setTiers(values);
        if (values.includes('Bronze') || tiers.includes('Bronze')) (onShowBronzeEvents || setLocalBronze)(values.includes('Bronze'));
        setPage(1);
      }} />
      {columns.menu(table.reset)}
    </div>
    {refreshingEvents && <p role="status" className="em-note">Refreshing event records…</p>}
    {checkingCompletion && listedEvents.length > 0 && <p role="status" className="em-note">Checking event status…{phase && (useProvisionalRows || phase === OPEN_EVENTS
      ? ' Showing all matching events until completion is verified.' : ' Showing date matches until completion is verified.')}</p>}
    {currentCompletion?.error && <p role="alert">Completion status unavailable. {currentCompletion.error} <button className="ap-text-button" onClick={() => setStatusRetry(value => value + 1)}>Retry status</button></p>}

    {progress}
    <div ref={list} className="pp-table-wrap" tabIndex={0} role="region" aria-label="Event totals"><RecordTable sort={table} className="pp-table em-table">{table.orderPage(pageEvents).map(event => {
      const status = completionKnown ? event.managerStage : checkingCompletion ? 'Checking status…' : 'Status unavailable';
      const row = rowFor(event);
      const deadline = registrationCloseState(event.registration_closes_at);
      const snapshot = canReadSnapshots ? snapshotFor(Number(event.id)) : null;
      const pending = !canReadSnapshots ? 'Sign in to view' : currentSnapshot?.error ? 'Unavailable' : 'Loading…';
      const money = amount => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 }).format(amount);
      return <tr key={event.id} className="pp-player-row" onClick={e => { if (!e.target.closest('button,a,dialog') && !globalThis.getSelection()?.toString()) go('event', { event }); }}>
        {columns.arrange([
          <td key="event" data-field="event"><button className="ap-text-button" onClick={() => go('event', { event })}>{event.event_name || 'Unnamed event'}</button><small>{event.organisations?.name || event.organiser_name || 'Organiser not recorded'}</small></td>,
          <td key="date" data-field="date"><span>{dateLabel(event.start_date)}</span><small>{event.clubs?.short_name || event.clubs?.name || event.venue || event.city || 'Venue not recorded'}</small></td>,
          <td key="tier" data-field="tier"><Badge tone={tierTone(event.sapa_status)}>{event.sapa_status || 'Untiered'}</Badge></td>,
          <td key="close" data-field="close">{deadline.tone === 'positive' ? <><strong className="em-deadline-days">{deadline.value}</strong><small>{deadline.label}</small></>
          : <Badge tone={deadline.tone}>{deadline.value}{deadline.label && ` ${deadline.label}`}</Badge>}</td>,
          <td key="entries" data-field="entries">{snapshot ? <><strong className="em-entries-total">{snapshot.entries}</strong><small className="em-paid">{snapshot.paidCount} paid</small>
          {snapshot.compedCount > 0 && <small className="em-comped">{snapshot.compedCount} comped</small>}</>
          : canReadSnapshots ? <small>{pending}</small> : <strong className="em-entries-total">{entries.get(String(event.id)) || 0}</strong>}</td>,
          <td key="money" data-field="money">{snapshot ? <>
            <b className="em-money"><span>{money(snapshot.collected)}</span> / <span>{money(snapshot.billed)}</span></b>
            <small className={snapshot.outstanding > 0 ? 'em-outstanding' : ''}>
              {money(snapshot.outstanding)} <span title="Outstanding" aria-hidden="true">o/s</span><span className="ap-visually-hidden">outstanding</span>
            </small>
          </> : <small>{pending}</small>}</td>,
          <td key="licence" data-field="licence">{snapshot ? snapshot.uniquePlayersCount ? <div className="em-licences"><span className="em-full"><b>{snapshot.licenses.full}</b><small>Full</small></span><span className="em-temp"><b>{snapshot.licenses.temp}</b><small>Temp</small></span><span className="em-none"><b>{snapshot.licenses.none}</b><small>None</small></span></div> : <small>No players</small> : <small>{pending}</small>}</td>,
          <td key="stage" data-field="stage"><EventStage stage={row.stage || status} days={row.state?.days} />
            {row.stage === 'Cancelled' && <small>{event.cancellation_refund_status === 'needs_attention' ? 'Refunds need attention' : 'Check refund progress'}</small>}</td>,
          <td key="action" data-field="action">{platform && currentSnapshot?.checks && currentSnapshot.data.has(Number(event.id))
          ? <EventSettlementAction row={row} {...{ client, session, go, refresh }} />
          : <small>{currentSnapshot?.checkError || currentSnapshot?.error ? 'Unavailable' : 'Checking…'}</small>}</td>,
        ])}
        <td><div className="em-row-actions">
          <button type="button" className="ap-icon-button" aria-label={`Open ${event.event_name || 'event'}`} onClick={() => go('event', { event })}><ChevronRight size={16} aria-hidden="true" /></button>
          {canRemove && event.finance_managed === true && <button type="button" className="ap-icon-button" title="Remove from Event Manager"
            aria-label={`Remove ${event.event_name || 'event'} from Event Manager`} onClick={() => setRemoval({ event, client, userId: session.user.id })}>
            <MinusCircle size={16} aria-hidden="true" />
          </button>}
        </div></td>
      </tr>;
    })}</RecordTable>{!filtered.length && <div className="em-guide"><h2>No matching events</h2><button className="ap-secondary" onClick={() => { setQuery(''); setTiers([]); filter(''); }}>Clear filters</button></div>}</div>
    <nav className="ap-pagination" aria-label="Event pages"><span>{filtered.length ? (current - 1) * 50 + 1 : 0}–{Math.min(current * 50, filtered.length)} of {filtered.length} {filtered.length === 1 ? 'event' : 'events'}</span><div><button className="ap-secondary" disabled={current === 1} onClick={() => { setPage(current - 1); list.current.scrollTop = 0; }}>Previous</button><span>Page {current} of {pages}</span><button className="ap-secondary" disabled={current === pages} onClick={() => { setPage(current + 1); list.current.scrollTop = 0; }}>Next</button></div></nav>
    </section>
    <details className="em-guide em-help">
      <summary><CircleHelp size={16} aria-hidden="true" />Inside each event</summary>
      <p>Open an event to review its overview, players and teams, registrations, draws, income statement and activity log.</p>
      <p>Open events stay on the dashboard until marked complete. The event status follows the playing dates. Payment has separate checks.</p>
      <p>Totals use the same calculation as the live Admin. Licence status counts unique players.</p>
    </details>
    {bulkOpen && <ImportedParticipantBulkSyncDialog client={client} session={session} scopeId={scopeId} events={bulk.events}
      onClose={outcome => { setBulk(null); if (outcome?.refresh) { setSummaryRetry(value => value + 1); onRefresh?.(); } }} />}
    {removalOpen && <CalendarRecordAction client={client} session={session} scopeId={scopeId} event={removal.event} action="finance"
      onClose={outcome => { setRemoval(null); if (outcome?.refresh) onRefresh?.(); }} />}
    </>}
  </div>;
}
