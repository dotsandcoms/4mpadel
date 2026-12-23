import { RulesQueue } from './SapaLifecycle.jsx';
import { useAdminMobile } from './useAdminMobile.js';
import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import OrganiserReviewBanner from '../../components/admin/OrganiserReviewBanner.jsx';
import { pendingHostEvents } from '../../utils/organiserApproval.js';
import PendingTabCount from './PendingTabCount.jsx';
import SearchableDropdown from "../../components/SearchableDropdown";
import RecordLoading from './RecordLoading.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, CalendarDays, ChevronLeft, ChevronRight, Download, ExternalLink, LockKeyhole, Plus, RefreshCw, Search } from 'lucide-react';
import { supabase } from '../../supabaseClient';
import DOMPurify from 'dompurify';
import { AnimatedCount, Dialog, Facts } from './PlayersWorkspace';
import { dateLabel, moneyLabel, textValue } from './playersData';
import { dayKey, eventPhase, filterCalendar, hostAgreementOrganisations, loadCalendar, loadCalendarDivisions, localToday, monthDays, occursOn, publicEventUrl, readHostAgreementOrganisation, setupGaps, tierTone } from './calendarData';
import './CalendarWorkspace.css';
import AdvancedEventDetailsDialog from './AdvancedEventDetailsDialog';
import CreateEventDialog from './CreateEventDialog';
import OrganisationHostEventEditor from './OrganisationHostEventEditor.jsx';
import WeeklyEventDraftsDialog from './WeeklyEventDraftsDialog.jsx';
import CreateQuickEventDialog from './CreateQuickEventDialog';
import QuickEventDetailsDialog from './QuickEventDetailsDialog';
import CalendarDuplicateDialog from './CalendarDuplicateDialog.jsx';
import CalendarWeeklySeriesDialog from './CalendarWeeklySeriesDialog.jsx';
import { canReviewCalendarWeeklySeries } from './calendarWeeklySeriesActions.js';
import { isLinkedWeeklyEvent } from '../../utils/calendarWeeklySeries.js';
import { canDuplicateCalendarEvent } from './calendarDuplicate.js';
import CalendarRecordAction from './CalendarRecordAction';
import CalendarRankedinBulkDialog from './CalendarRankedinBulkDialog';
import { calendarRankedinId, canShowCalendarEvent } from './calendarRecordActions.js';
import CalendarEventApprovals from './CalendarEventApprovals.jsx';
import { calendarApprovalPath } from './calendarApprovalNavigation.js';
import { sapaHostAgreementPath } from './sapaHostAgreementNavigation.js';
import { calendarCreationHost, calendarEditMode } from './calendarEditing';
import { canOpenPreviewEventRecord } from './access.js';
import CalendarImportedDetailsDialog from './CalendarImportedDetailsDialog.jsx';
import EventMigrationReview from './EventMigrationReview.jsx';
import PlayerHistoryReview from './PlayerHistoryReview.jsx';
import CalendarCompetitionHandover, { CalendarCompetitionHistory } from './CalendarCompetitionHandover.jsx';
import CalendarRankedinDivisionSetup from './CalendarRankedinDivisionSetup.jsx';
import { canReviewCompetitionHandover, hasTournamentHandoverSource } from './calendarCompetitionHandover.js';
import RosterReconciliationDialog from './RosterReconciliationDialog.jsx';
import { canReviewRankedinRoster } from './calendarRosterReconciliation.js';

const Tag = ({ tone = 'neutral', children }) => <span className={`ap-status ap-status--${tone}`}>{children}</span>;
const phaseTone = phase => ({ Upcoming: 'positive', 'In progress': 'info', Cancelled: 'danger', Unscheduled: 'warning' }[phase] || 'neutral');
const flags = [['is_visible', 'Website visible'], ['featured_event', 'Homepage featured'], ['is_spotlight', 'Spotlight'], ['is_sapa_pro_tour', 'SAPA Pro Tour'], ['featured_live', 'Featured live'], ['featured_result', 'Featured result'], ['show_in_recent_results', 'Recent results'], ['is_league', 'League'], ['finance_managed', 'Finance managed'], ['allow_payments', 'Payments enabled']];
const rankedinBulkActions = ['import-rankedin', 'refresh-past-rankedin'];
const setupFields = ['event_name', 'slug', 'start_date', 'end_date', 'start_time', 'end_time', 'city', 'venue', 'address', 'organiser_name', 'organiser_email', 'organiser_phone', 'organiser_website', 'sapa_status', 'entry_fee', 'early_bird_fee', 'early_bird_ends_at', 'registration_opens_at', 'registration_closes_at', 'rankedin_id', 'rankedin_url'];
const label = field => field === 'is_sapa_pro_tour' ? 'SAPA Pro Tour' : field.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
const timestamp = value => value ? new Date(value).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg' }) : 'Not recorded';

function EventImage({ event, large = false }) {
  const [failed, setFailed] = useState(false);
  const src = event.custom_image_url || event.image_url || event._organisation?.logo_url;
  return <span className={`cw-image ${large ? 'cw-image--large' : ''}`}>{src && !failed ? <img src={src} width={large ? 160 : 42} height={large ? 100 : 42} alt="" loading="lazy" onError={() => setFailed(true)} /> : <CalendarDays size={large ? 34 : 19} aria-hidden="true" />}</span>;
}

function EventPoster({ src }) {
  const [failed, setFailed] = useState(false);
  const safe = typeof src === 'string' && (/^https?:\/\//i.test(src) || /^\/(?!\/)/.test(src));
  return <section className="cw-poster"><h3>Event poster</h3>{safe ? <a href={src} target="_blank" rel="noreferrer" aria-label="Open event poster full size">{failed ? <span>Poster preview unavailable. Open original image.</span> : <img src={src} alt="Event poster" loading="lazy" onError={() => setFailed(true)} />}<small>Open full-size poster <ExternalLink size={13} aria-hidden="true" /></small></a> : <p>{src ? 'Poster image unavailable.' : 'No event poster recorded.'}</p>}</section>;
}

function SponsorLogos({ logos }) {
  const [failed, setFailed] = useState({});
  const items = Array.isArray(logos) ? logos : [];
  return <section className="cw-sponsors"><h3>Sponsor logos</h3>{items.length ? <div className="cw-logo-grid">{items.map((src, index) => {
    const safe = typeof src === 'string' && (/^https?:\/\//i.test(src) || /^\/(?!\/)/.test(src));
    const name = index === 0 ? 'Main sponsor' : `Sponsor ${index + 1}`;
    return <div key={`${index}-${src}`} className="cw-logo-item">{safe ? <a href={src} target="_blank" rel="noreferrer" aria-label={`Open ${name.toLowerCase()} logo`}>{failed[src] ? <span>Image unavailable</span> : <img src={src} alt={`${name} logo`} width={140} height={88} loading="lazy" onError={() => setFailed(previous => ({ ...previous, [src]: true }))} />}</a> : <span className="cw-logo-unavailable">Image unavailable</span>}<small>{name}</small></div>;
  })}</div> : <p>No sponsor logos recorded.</p>}</section>;
}

function EventDrawer({ event, client, session, scopeId, onClose, onAction, canManageEvents, canManageRecords, canReviewHostAgreement, hostAgreementHref, eventManagerHref, hostTournamentHref, refreshing, onHandoverRefresh }) {
  const editMode = calendarEditMode(event, canManageEvents);
  const weekly = isLinkedWeeklyEvent(event);
  const canReviewWeekly = canReviewCalendarWeeklySeries(event, canManageRecords);
  const editLabel = editMode?.startsWith('live') ? 'Edit event details' : 'Preview edit';
  const [tab, setTab] = useState('Overview');
  const [divisions, setDivisions] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [notice, setNotice] = useState('');
  const [actionsOpen, setActionsOpen] = useState(false);
  const [sourceReview, setSourceReview] = useState(null);
  const actionsRef = useRef(null);
  useEffect(() => {
    if (!actionsOpen) return;
    const outside = e => { if (!actionsRef.current?.contains(e.target)) setActionsOpen(false); };
    const escape = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setActionsOpen(false); actionsRef.current?.querySelector('button')?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape, true); };
  }, [actionsOpen]);
  useEffect(() => {
    const controller = new AbortController();
    loadCalendarDivisions(client, event.id, controller.signal).then(setDivisions).catch(() => { if (!controller.signal.aborted) setError('Divisions could not be loaded.'); });
    return () => controller.abort();
  }, [client, event.id, retry]);
  const url = publicEventUrl(event);
  const phase = eventPhase(event);
  const pendingApproval = event.sanction_status === 'pending' && event.event_status !== 'cancelled' && !event.cancelled_at;
  const canReviewApproval = canManageRecords && pendingApproval && Boolean(event.organisation_id);
  const canShowEvent = canShowCalendarEvent(event);
  const websiteVisible = canShowEvent && event.is_visible !== false;
  const websiteStatus = event.sapa_rules_status === 'pending' ? (websiteVisible ? 'Visible · Awaiting organiser acceptance' : 'Hidden · Awaiting organiser acceptance')
    : event.sapa_rules_status === 'declined' ? 'Organiser declined' : pendingApproval ? (event.sapa_review_key ? 'Under review by SAPA' : 'Under review by 4M') : event.sanction_status === 'draft' ? 'Draft'
    : event.sanction_status === 'rejected' ? 'Declined' : websiteVisible ? 'Visible' : 'Hidden';
  const activeRankedinId = calendarRankedinId(event);
  const canReviewHandover = canManageRecords && canReviewCompetitionHandover(event);
  const canCompareRoster = canManageRecords && canReviewRankedinRoster(event);
  const canReadHandoverHistory = canManageRecords && !activeRankedinId && hasTournamentHandoverSource(event);
  function leaveDivisionSetup({ refresh, next = null }) {
    setSourceReview(next);
    if (refresh) {
      setError('');
      setRetry(value => value + 1);
      if (!next) onHandoverRefresh();
    }
  }
  const copy = async () => { try { await navigator.clipboard.writeText(url); setNotice('Public event link copied.'); } catch { setNotice('Clipboard unavailable. Use the Public event link below.'); } };
  return <><Dialog tour="Calendar event" title="Calendar event" onClose={onClose} drawer>
    <div className="cw-record-heading"><EventImage event={event} large /><div><h3>{event.event_name || 'Unnamed event'}</h3><p>{dateLabel(event.start_date)}{event.end_date && event.end_date !== event.start_date ? ` – ${dateLabel(event.end_date)}` : ''}</p><dl className="cw-record-statuses">
      <div><dt>Event tier</dt><dd>{event.is_sapa_pro_tour && <Tag tone="spt">SPT</Tag>} <Tag tone={tierTone(event.sapa_status)}>{event.sapa_status || 'Untiered'}</Tag></dd></div>
      <div><dt>Event status</dt><dd><Tag tone={phaseTone(phase)}>{phase}</Tag></dd></div>
      <div><dt>Website visibility</dt><dd><Tag tone={pendingApproval ? 'warning' : websiteVisible ? 'positive' : 'neutral'}>{websiteStatus}</Tag></dd></div>
    </dl></div></div>
    {event.sanction_status === 'rejected' && event.rejection_notes && <p className="pp-notice">{event.rejection_notes}</p>}
    {!canManageRecords && pendingApproval && <OrganiserReviewBanner events={[event]} />}
    <nav className="pp-tabs cw-record-tabs" aria-label="Calendar event sections">{['Overview', 'Registration', 'Divisions', 'Publishing', 'Source'].map(t => <button data-tour-tab={t} key={t} aria-current={t === tab ? 'page' : undefined} onClick={() => setTab(t)}>{t}</button>)}</nav>
    <div className="cw-record-body">
      {tab === 'Overview' && !event.cancelled_at && phase !== 'Cancelled' && <>
        {event.sapa_rules_status === 'pending' && (canReviewHostAgreement && event.sapa_review_key
          ? <RulesQueue expanded events={[event]} hostId={event.organisation_id}
            client={client} session={session} refresh={onHandoverRefresh} />
          : <p className="pp-notice">Host agreement awaiting acceptance.{' '}
            {!event.sapa_review_key && 'The agreement is unavailable for this event.'}
            {event.sapa_review_key && (hostAgreementHref
              ? <Link to={hostAgreementHref}>Review host agreement</Link>
              : 'Sign in as an owner or admin of the host organisation to respond.')}</p>)}
        {event.sapa_rules_status === 'accepted' && <p className="pp-notice">Host agreement accepted.</p>}
        {event.sapa_rules_status === 'declined' && <p className="pp-notice">Host agreement declined.</p>}
      </>}
      {tab === 'Overview' && <><Facts entries={['city', 'venue', 'address', 'start_time', 'end_time', 'event_dates', 'organiser_name', 'organiser_email', 'organiser_phone', 'organiser_website'].map(k => [label(k), event[k]])} /><h3>Event description</h3><div className="cw-description" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(textValue(event.description), { ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'ul', 'ol', 'li', 'h3', 'h4'], ALLOWED_ATTR: [] }) }} /><h3>Setup checks</h3><p>Checks highlight missing fields, not a guarantee of readiness.</p>{setupGaps(event).length ? <ul>{setupGaps(event).map(g => <li key={g}>{g}</li>)}</ul> : <p>No missing fields found in these checks.</p>}</>}
      {tab === 'Registration' && <><p>Times shown in South African time. A missing setting is not assumed to mean registrations are open.</p><Facts entries={['registration_opens_at', 'registration_closes_at', 'early_bird_ends_at'].map(k => [label(k), timestamp(event[k])])} /><Facts entries={['entry_fee', 'early_bird_fee'].map(k => [label(k), moneyLabel(event[k])])} /><Facts entries={['category_fees', 'entry_fee_notes', 'allow_payments', 'finance_managed', 'payment_method', 'allow_temporary_license', 'license_required_default', 'partner_requirement', 'max_teams_capacity', 'registered_players'].map(k => [label(k), event[k]])} /><p>Registered players is the calendar’s stored value, not a reconciled Event Manager entry count.</p></>}
      {tab === 'Divisions' && <>{error ? <p role="alert">{error} <button className="ap-text-button" onClick={() => { setError(''); setRetry(v => v + 1); }}>Retry</button></p> : divisions === null ? <p role="status">Loading divisions…</p> : divisions.length ? divisions.map(d => <details className="cw-division cw-division--priced" key={d.id}><summary><strong>{d.name || d.division_name || d.category || 'Division'}</strong><span className="cw-division-fee"><small>Entry fee</small><b>{moneyLabel(d.entry_fee)}</b></span><ChevronRight size={16} aria-hidden="true" /></summary><Facts entries={Object.entries(d).filter(([k]) => !['id', 'event_id'].includes(k)).map(([k, v]) => [label(k), v])} /></details>) : <p>No division records returned. Legacy category fees may still be recorded under Registration.</p>}</>}
      {tab === 'Publishing' && <><Facts entries={flags.map(([k, name]) => [k === 'is_visible' ? 'Website status' : name, k === 'is_visible' ? websiteStatus : event[k]])} /><Facts entries={['slug', 'tournament_tag', 'points', 'federation_id', 'federation_sanction_status', 'live_youtube_url', 'youtube_playlist_url', 'live_players', 'next_match', 'poster_document_url', 'organiser_kit_url', 'media_gallery_urls'].map(k => [label(k), event[k]])} /><EventPoster key={event.poster_image_url || 'no-poster'} src={event.poster_image_url} /><SponsorLogos logos={event.sponsor_logos} />{canReviewWeekly ? <button className="ap-secondary" onClick={() => onAction('weekly-series', event)}>Review weekly series</button> : editMode && <button className="ap-secondary" onClick={() => onAction('edit', event, 'Publishing')}>{editMode?.startsWith('live') ? 'Edit publishing settings' : 'Preview publishing changes'}</button>}</>}
      {tab === 'Source' && <>
        <Facts entries={[["Source", activeRankedinId ? 'RankedIn linked' : event.is_manual ? '4M' : 'Manual'], ['Calendar ID', event.id], ['RankedIn ID', event.rankedin_id], ['RankedIn URL', event.rankedin_url], ['Organisation', event._organisation?.name || event.organisation_id], ['Created by', event._audit?.creator_name || event._audit?.creator_email], ['Created at', event._audit?.created_at], ['Quick event', event.is_quick_event], ['Weekly series', event.series_id]]} />
        {canReadHandoverHistory && <CalendarCompetitionHistory client={client} event={event} session={session} scopeId={scopeId}
          eventManagerHref={eventManagerHref} />}
        {hostTournamentHref && <section className="cw-division" aria-label="Tournament operations">
          <h3>Run this tournament in 4M</h3>
          <p>Prepare draws, schedule courts and record scores.</p>
          <Link className="ap-primary" to={hostTournamentHref}>Open Tournament Manager</Link>
        </section>}
        {canReviewHandover && editMode === 'live-imported' && !event.organisation_id
          && <p>If an organisation will run this tournament, link it under <strong>More actions → Edit event details</strong> before the move.</p>}
        <div className="cw-actions">
          {canReviewHandover && <button type="button" className="ap-primary" disabled={refreshing} onClick={() => setSourceReview('handover')}>Review move to 4M</button>}
          {canReviewHandover && <button type="button" className="ap-secondary" disabled={refreshing} onClick={() => setSourceReview('divisions')}>Prepare 4M divisions</button>}
          {canCompareRoster && <button type="button" className="ap-secondary" disabled={refreshing} onClick={() => setSourceReview('roster')}>Compare RankedIn roster</button>}
          {canManageRecords && activeRankedinId && <button type="button" className="ap-secondary" disabled={refreshing} onClick={() => onAction('sync-source', event)}>Refresh RankedIn cache</button>}
        </div>
        <details className="cw-division"><summary>All recorded calendar fields <ChevronRight size={16} /></summary><Facts entries={Object.entries(event).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [label(k), v])} /></details>
      </>}
      {notice && <p role="status" className="pp-notice">{notice}</p>}
    </div>
    <footer className="cw-record-footer"><div className="cw-record-action-row">{eventManagerHref && <Link className="ap-primary" to={eventManagerHref}>Event Manager <ArrowRight size={15} /></Link>}{url && <a href={url} className="ap-secondary" target="_blank" rel="noreferrer">Public event <ExternalLink size={15} /></a>}<div className="cw-more-actions" ref={actionsRef}><button className="ap-secondary" aria-expanded={actionsOpen} aria-controls="cw-event-actions" onClick={() => setActionsOpen(v => !v)}>More actions <ChevronRight size={15} style={{ transform: actionsOpen ? 'rotate(-90deg)' : 'rotate(90deg)' }} /></button>{actionsOpen && <div className="cw-action-menu" id="cw-event-actions">{url && <button onClick={() => { setActionsOpen(false); copy(); }}>Copy public link</button>}{canReviewWeekly ? <button onClick={() => onAction('weekly-series', event)}>Review weekly series</button> : editMode && <button onClick={() => onAction('edit', event)}>{editLabel}</button>}{canDuplicateCalendarEvent(event, canManageRecords) && <button onClick={() => onAction('duplicate', event)}>Duplicate event</button>}{canManageRecords && <>
    {canReviewApproval && <Link className="ap-secondary" to={calendarApprovalPath(event.id)}>Review event approval</Link>}
    {!weekly && (event.is_visible !== false || canShowEvent) &&
      <button onClick={() => onAction('visibility', event)}>{event.is_visible === false ? 'Show on website' : 'Hide from website'}</button>}
    {typeof event.is_sapa_pro_tour === 'boolean' && <button onClick={() => onAction('sapa-pro-tour', event)}>{event.is_sapa_pro_tour ? 'Remove from SAPA Pro Tour' : 'Add to SAPA Pro Tour'}</button>}
    <button onClick={() => onAction('finance', event)}>{event.finance_managed ? 'Remove from Event Manager' : 'Add to Event Manager'}</button>
    <button className="cw-action-delete" onClick={() => onAction('delete', event)}>Delete event</button>
  </>}</div>}</div></div></footer>
  </Dialog>
  {sourceReview === 'handover' && canReviewHandover && <CalendarCompetitionHandover client={client} event={event} session={session} scopeId={scopeId}
    eventManagerHref={eventManagerHref}
    onCompareRoster={canCompareRoster ? () => setSourceReview('roster') : undefined}
    onClose={({ refresh }) => {
      setSourceReview(null);
      if (refresh) onHandoverRefresh();
    }} />}
  {sourceReview === 'divisions' && canReviewHandover && <CalendarRankedinDivisionSetup client={client} event={event} session={session} scopeId={scopeId}
    onCompareRoster={canCompareRoster ? () => leaveDivisionSetup({ refresh: true, next: 'roster' }) : undefined}
    onClose={leaveDivisionSetup} />}
  {sourceReview === 'roster' && canCompareRoster && <RosterReconciliationDialog key={`${event.id}:${activeRankedinId}:${session?.user?.id}:${scopeId}`}
    client={client} event={event} session={session} scopeId={scopeId} eventManagerHref={eventManagerHref}
    onPrepareDivisions={canReviewHandover ? () => setSourceReview('divisions') : undefined}
    onReviewHandover={canReviewHandover ? () => setSourceReview('handover') : undefined}
    onClose={() => setSourceReview(null)} />}
  </>;
}

function notifyApprovalDecision() {
  window.dispatchEvent(new Event('organisation-event-reviewed'));
}

function CalendarTools({ title, children, collapse = true }) {
  const mobile = useAdminMobile();
  return mobile && collapse ? <details className="cw-mobile-tools">
    <summary>{title}</summary>
    {children}
  </details> : children;
}

export default function CalendarWorkspace(props) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { session, permissions, scopeId = 'all', client = supabase, canManageEvents } = props;
  if (params.get('calView') !== 'approvals' && !params.has('reviewEvent')) {
    return <CalendarRecordsWorkspace {...props} />;
  }
  if (!session?.user?.id || !canManageEvents || scopeId !== 'all' || permissions?.role !== 'super_admin') {
    return <section className="ap-section">
      <h2>Event approvals</h2>
      <p>Switch to All 4M Padel with a platform admin account to review events.</p>
      <Link className="ap-secondary" to="/admin/calendar">Back to calendar</Link>
    </section>;
  }
  return <CalendarEventApprovals
    key={session.user.id}
    client={client}
    session={session}
    scopeId={scopeId}
    reviewEventId={params.get('reviewEvent')}
    onChooseEvent={eventId => navigate(calendarApprovalPath(eventId))}
    onBack={() => navigate('/admin/calendar')}
    onDecision={notifyApprovalDecision}
  />;
}

function CalendarRecordsWorkspace({ pendingApprovals, session, permissions, checkPlayerAccess, scope, scopeId = 'all', client = supabase, canManageEvents = false, DetailsDialog = AdvancedEventDetailsDialog, CreationDialog = CreateEventDialog, QuickCreationDialog = CreateQuickEventDialog, QuickDetailsDialog = QuickEventDetailsDialog }) {
  const table = useTableSort([
    ['Event', 'event_name'], ['Dates / timing', row => Date.parse(row.start_date)],
    ['Location', row => [row.city, row.venue]], ['Tier / source', row => [row.sapa_status || 'Untiered', row.rankedin_id ? 'RankedIn' : 'Manual']],
    ['Publishing', row => row.is_visible === false ? 'Hidden' : 'Visible'],
    ['Created by', row => row._audit?.creator_name || row._audit?.creator_email], [''],
  ], { onChange: () => update({ calPage: '' }) });
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const [storedData, setData] = useState(null), [error, setError] = useState(''), [refresh, setRefresh] = useState(0), [loading, setLoading] = useState(true);
  const [action, setAction] = useState(null), [notice, setNotice] = useState(''), [exporting, setExporting] = useState(false);
  const listRef = useRef(null);
  const today = localToday();
  const view = ['dashboard', 'month', 'list'].includes(params.get('calView')) ? params.get('calView') : 'dashboard';
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.get('month') || '') ? params.get('month') : today.slice(0, 7);
  const selectedDay = dayKey(params.get('day'));
  const update = (values, options) => setParams(previous => { const next = new URLSearchParams(previous); Object.entries(values).forEach(([k, v]) => v ? next.set(k, v) : next.delete(k)); return next; }, options);
  const sessionId = session?.user?.id;
  const canManageRecords = canManageEvents && scopeId === 'all' && permissions?.role === 'super_admin';
  const host = calendarCreationHost(permissions, scopeId);
  const canCreate = Boolean(canManageRecords || host);
  const scopeRevision = JSON.stringify({ permissions, scope, scopeId });
  const readAccess = permissions !== undefined || client === supabase;
  const data = storedData?.key === `${sessionId}:${scopeRevision}` ? storedData.result : null;
  useEffect(() => {
    if (!sessionId) { setLoading(false); return; }
    const controller = new AbortController(); setLoading(true); setError('');
    loadCalendar(client, controller.signal, readAccess ? JSON.parse(scopeRevision) : undefined).then(result => { if (!controller.signal.aborted) setData({ key: `${sessionId}:${scopeRevision}`, result }); }).catch(error => {
      if (!controller.signal.aborted) { setData(null); setError(error.message || 'The calendar could not be loaded. Check your access and try again.'); }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [sessionId, client, refresh, scopeRevision, readAccess]);
  // Fall back to the unfiltered calendar when the live inbox is unavailable.
  const approvalCount = canManageRecords && (pendingApprovals ?? data?.events.filter(event =>
    event.sanction_status === 'pending' && event.organisation_id != null &&
    event.event_status !== 'cancelled' && event.cancelled_at == null).length);
  const create = params.get('create');
  useEffect(() => {
    if (create !== 'full' && create !== 'quick') return;
    if (sessionId && canCreate) setAction({ mode: create === 'quick' ? 'create-quick' : 'create', initialDate: selectedDay });
    else setNotice('Event creation is unavailable in this workspace.');
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete('create');
      next.delete('calendarEvent');
      return next;
    }, { replace: true });
  }, [canCreate, create, selectedDay, sessionId, setParams]);
  const events = useMemo(() => data?.events || [], [data]);
  const filters = Object.fromEntries(['q', 'phase', 'tier', 'visibility', 'source', 'flag', 'sort'].map(k => [k, params.get(`cal_${k}`) || '']));
  const filtered = filterCalendar(events, filters, today);
  const activeFilters = Object.keys(filters).filter(key => key !== 'sort' && filters[key]).length;
  const pickFilter = values => update({ ...Object.fromEntries(Object.keys(filters).map(k => [`cal_${k}`, ''])), ...Object.fromEntries(Object.entries(values).map(([k,v]) => [`cal_${k}`, v])), calView: 'list', calPage: '' });
  const pages = Math.max(1, Math.ceil(filtered.length / 50));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(params.get('calPage'))) || 1));
  const filterKey = JSON.stringify(filters);
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = 0; }, [page, filterKey]);
  const eventId = params.get('calendarEvent');
  const selected = events.find(e => String(e.id) === eventId);
  const hostOrganisations = checkPlayerAccess ? [] : hostAgreementOrganisations(permissions, eventId);
  const selectedHost = selected && hostOrganisations.includes(selected.organisation_id) ? selected.organisation_id : null;
  const canReviewHostAgreement = Boolean(selectedHost && scopeId === `org:${selectedHost}`);
  const hostAgreementHref = selectedHost ? sapaHostAgreementPath(eventId, selectedHost) : null;
  // Existing invitations specify an event but no workspace. Resolve only that
  // agreement, using the current account's approved host memberships.
  const directLink = !params.has('org') && !create && state?.calendarRecord !== eventId;
  const resolveInvitation = directLink && !loading && data && !selected;
  const invitationHosts = resolveInvitation ? JSON.stringify(hostOrganisations) : '[]';
  const invitationKey = JSON.stringify([sessionId, scopeId, eventId, invitationHosts, refresh]);
  const [invitation, setInvitation] = useState(null);
  useEffect(() => {
    if (!sessionId || invitationHosts === '[]') return;
    const controller = new AbortController();
    readHostAgreementOrganisation(client, eventId, JSON.parse(invitationHosts), controller.signal)
      .then(organisationId => {
        if (!controller.signal.aborted) setInvitation({ key: invitationKey, organisationId });
      }).catch(() => {
        if (!controller.signal.aborted) setInvitation({ key: invitationKey, error: true });
      });
    return () => controller.abort();
  }, [client, eventId, invitationHosts, invitationKey, sessionId]);
  const resolvedInvitation = invitation?.key === invitationKey ? invitation : null;
  const redirectHost = directLink && (resolvedInvitation?.organisationId
    || (selectedHost && !canReviewHostAgreement
      && ['pending', 'accepted', 'declined'].includes(selected.sapa_rules_status) && selectedHost));
  const selectedLeague = selected?.is_manual && selected.is_league && !selected.is_weekly && !selected.is_quick_event
    && selected.event_status !== 'cancelled';
  const eventManagerHref = canOpenPreviewEventRecord(permissions, scope || { id: scopeId }, selected)
    ? `/admin/event?event=${encodeURIComponent(selected.id)}${selectedLeague ? '&tab=league' : ''}` : null;
  const canOpenHostTournament = eventManagerHref && sessionId && selected.is_manual === true
    && hasTournamentHandoverSource(selected) && !selected.rankedin_id && !selected.rankedin_url && !selected.cancelled_at
    && !['cancelled', 'canceled', 'withdrawn', 'archived'].includes(String(selected.event_status || '').toLowerCase())
    && (scope?.id || scopeId) === `org:${selected.organisation_id}`
    && permissions?.orgs?.some(org => String(org.id) === String(selected.organisation_id)
      && org.status === 'approved' && ['owner', 'admin'].includes(org.member_role));
  const hostTournamentHref = canOpenHostTournament ? `${eventManagerHref}&action=host-draw&tab=draws&workspace=draws` : null;
  const upcoming = events.filter(e => ['Upcoming', 'In progress'].includes(eventPhase(e, today))).sort((a,b) => String(a.start_date).localeCompare(String(b.start_date)));
  const selectEvent = (eventId, values = {}) => {
    const id = String(eventId);
    update({ ...values, calendarEvent: id }, { state: { calendarRecord: id } });
  };
  const open = event => selectEvent(event.id);
  const chooseAction = (mode, event, section) => {
    if (mode === 'edit' && !calendarEditMode(event, canManageEvents)) return;
    if (mode === 'duplicate' && !canDuplicateCalendarEvent(event, canManageRecords)) return;
    if (mode === 'weekly-series' && !canReviewCalendarWeeklySeries(event, canManageRecords)) return;
    if (mode === 'visibility' && isLinkedWeeklyEvent(event)) return;
    if (['delete', 'visibility', 'finance', 'sapa-pro-tour', 'sync-source', 'migration-review', 'player-history-review', ...rankedinBulkActions].includes(mode) && !canManageRecords) return;
    if (mode !== 'edit') update({ calendarEvent: '' });
    setAction({ mode, event, section, initialDate: selectedDay });
  };
  const migrationCalendarEvents = useMemo(() => new Map((data?.events || []).map(event => [String(event.id), event])), [data]);
  const migrationLinks = review => {
    const event = migrationCalendarEvents.get(review.eventId);
    const canOpenManager = canOpenPreviewEventRecord(permissions, scope || { id: scopeId }, event || { id: review.eventId });
    const hasPublicArchive = (review.state === 'archived' && ['tournament', 'club_league'].includes(review.eventType))
      || (review.eventType === 'tournament' && review.archiveUpdatedAt && !review.linkConflict && review.evidence.results === 'archived');
    const archiveUrl = event && hasPublicArchive ? publicEventUrl(event) : null;
    let tab = '';
    let managerLabel = 'Open Event Manager';
    if (event?.is_manual && !event.is_weekly && !event.is_quick_event && event.event_status !== 'cancelled') {
      if (review.eventType === 'team_league' && event.is_league) {
        tab = '&tab=team-league';
        managerLabel = 'Open team league';
      } else if (review.eventType === 'tournament' && !event.is_league) {
        tab = '&tab=draws';
        managerLabel = 'Open draws in Event Manager';
      }
    }
    return {
      managerHref: canOpenManager ? `/admin/event?event=${encodeURIComponent(review.eventId)}${tab}` : null,
      managerLabel,
      archiveHref: archiveUrl && `${archiveUrl}?tab=results`,
      onEdit: calendarEditMode(event, canManageRecords) ? () => { open(event); chooseAction('edit', event); } : null,
    };
  };
  const closeEditor = result => {
    setAction(null);
    if (result?.eventId) selectEvent(result.eventId, { day: '' });
    if (result?.refresh) {
      setNotice('Reloading event records after an attempted change. Review the refreshed details.');
      setRefresh(value => value + 1);
    }
  };
  const newEvent = (quick, league = false) => {
    if (canCreate) chooseAction(quick ? 'create-quick' : 'create', null, league ? 'league' : undefined);
  };
  const shiftMonth = delta => { const date = new Date(`${month}-01T12:00:00Z`); date.setUTCMonth(date.getUTCMonth() + delta); update({ month: date.toISOString().slice(0,7), day: '' }); };
  const exportCalendar = async () => {
    setExporting(true);
    try {
      const { default: ExcelJS } = await import('exceljs'); const book = new ExcelJS.Workbook(); const sheet = book.addWorksheet('Calendar');
      const fields = ['id', ...setupFields, ...flags.map(([k]) => k), 'event_status'];
      sheet.addRow(fields.map(label));
      filtered.forEach(e => sheet.addRow(fields.map(k => textValue(e[k], ''))));
      sheet.getRow(1).font = { bold: true }; sheet.views = [{ state: 'frozen', ySplit: 1 }]; sheet.columns.forEach(c => { c.width = 24; });
      const url = URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const a = document.createElement('a'); a.href = url; a.download = `4M-calendar-${today}.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); setNotice(`Exported ${filtered.length} matching events.`);
    } catch { setNotice('Export failed. Please try again.'); } finally { setExporting(false); }
  };
  if (!sessionId) return <section className="pp-gate"><LockKeyhole size={28} /><h1>Calendar</h1><p>Sign in to read the calendar using your existing admin permissions.</p><a className="ap-primary" href="/admin">Sign in</a></section>;
  if (redirectHost) return <Navigate replace to={sapaHostAgreementPath(eventId, redirectHost)} />;
  const findingInvitation = invitationHosts !== '[]' && !resolvedInvitation;
  return <div className="cw-workspace"><header className="pp-heading"><div><p className="ap-eyebrow">Operate / Calendar</p><h1>Calendar</h1><p>Plan dates. Check setup. Control what players see.</p></div><div className="cw-actions"><button className="ap-secondary" disabled={!data || exporting} onClick={exportCalendar}><Download size={16} />{exporting ? 'Exporting…' : 'Export Excel'}</button>{canManageRecords && <button className="ap-secondary" onClick={() => setAction({ mode: 'weekly-drafts' })}>Weekly drafts</button>}
      {canCreate && <>
        <button className="ap-secondary" data-tour="league" onClick={() => newEvent(false, true)}>Create league</button>
        <button className="ap-secondary" data-tour="quick" onClick={() => newEvent(true)}>Create quick event</button>
        <button className="ap-primary" data-tour="full" onClick={() => newEvent(false)}><Plus size={16} />Create event</button>
      </>}
    </div></header>
    <div className="pp-notice"><LockKeyhole size={16} />{canManageRecords
      ? 'Create events and edit existing manual events with the live event editor. Saving, publishing and uploads affect live records.'
      : host ? 'New events will be hosted by ' + host.name + ' and follow the usual approval process.'
      : 'You can view this calendar. Creating events requires access to an approved host organisation.'}</div>
    {host && !host.legacy_owner && !selected && !checkPlayerAccess && <RulesQueue events={events} hostId={host.id} client={client} session={session} refresh={() => setRefresh(n => n + 1)} />}
    {host && !selected && <OrganiserReviewBanner events={pendingHostEvents(events, host.id)} />}
    <nav className="pp-tabs" aria-label="Calendar views">{[['dashboard','Dashboard'], ['month','Month view'], ['list','All events']].map(([id,name]) => <button data-tour-tab={name} key={id} aria-current={view === id ? 'page' : undefined} onClick={() => update({ calView: id, calPage: '' })}>{name}</button>)}
      {canManageRecords && <button type="button" data-tour-tab="Event approvals" onClick={() => update({ calView: 'approvals', calendarEvent: '', create: '' })}>
        Event approvals<PendingTabCount count={approvalCount} />
      </button>}
    </nav>
    <div className="pp-load-status"><span role="status">{loading ? 'Reading calendar records…' : `${events.length.toLocaleString()} accessible events`}</span><button className="ap-text-button" disabled={loading} onClick={() => setRefresh(n => n + 1)}><RefreshCw size={14} />Refresh calendar</button></div>
    {canManageRecords && <CalendarTools title="RankedIn imports and reviews">
      <div className="cw-actions cw-rankedin-actions">
        <button className="ap-secondary" onClick={() => chooseAction('migration-review')}>Migration review</button>
        <button className="ap-secondary" onClick={() => chooseAction('player-history-review')}>Player history review</button>
        <button className="ap-secondary" disabled={loading || !data} onClick={() => chooseAction('import-rankedin')}>Import RankedIn events</button>
        <button className="ap-secondary" disabled={loading || !data} onClick={() => chooseAction('refresh-past-rankedin')}>Refresh past RankedIn draws and results</button>
      </div>
    </CalendarTools>}
    {loading && <RecordLoading label="Loading calendar records…" detail="Reading accessible events and linked setup records. Existing results remain visible while refreshing."/>}
    {error && <p role="alert" className="cw-error">{error}</p>}{data?.warnings.map(w => <p className="pp-notice" key={w}>{w}</p>)}{notice && <p role="status" className="pp-notice">{notice}</p>}
    {findingInvitation && <p role="status" className="pp-notice">Finding the host agreement…</p>}
    {!loading && !error && eventId && !selected && !findingInvitation && <p role="alert" className="pp-notice">{resolvedInvitation?.error
      ? 'The host agreement could not be checked. Refresh Calendar to try again.'
      : 'This event is unavailable in your workspace. If you followed a host agreement link, sign in as an owner or admin of the host organisation.'}</p>}
    {data && <>{view === 'dashboard' ? <><div className="pp-stat-grid">{[['All events',events.length,{},'neutral'], ['Upcoming',events.filter(e=>eventPhase(e,today)==='Upcoming').length,{phase:'Upcoming'},'payment'], ['Homepage featured',events.filter(e=>e.featured_event).length,{flag:'featured_event'},'warning'], ['Featured live',events.filter(e=>e.featured_live).length,{flag:'featured_live'},'info']].map(([name,count,filter,tone]) => <button key={name} className={`pp-stat pp-stat--${tone}`} onClick={() => { update({cal_phase:'',cal_flag:'',cal_q:'',cal_tier:'',cal_source:'',cal_visibility:'',calView:'list',calPage:'',...Object.fromEntries(Object.entries(filter).map(([k,v])=>[`cal_${k}`,v]))}); }}><span>{name}<ArrowRight size={16} /></span><strong><AnimatedCount value={count} /></strong><small>{name==='Upcoming' ? 'Open upcoming events' : 'View matching events'}</small></button>)}</div>
    <div className="cw-dashboard"><section className="ap-section cw-panel"><div className="pp-section-title"><h2>Next on the calendar</h2><button className="ap-text-button" onClick={()=>update({calView:'month'})}>Month view <ArrowRight size={15}/></button></div>{upcoming.slice(0,8).map(e=><button className="cw-agenda-row" key={e.id} onClick={()=>open(e)}><span className="cw-date">{dateLabel(e.start_date)}</span><span><strong>{e.event_name}</strong><small>{e.venue || 'Venue not recorded'} · {e.city || 'City not recorded'}</small></span><Tag tone={tierTone(e.sapa_status)}>{e.sapa_status || 'Untiered'}</Tag><ChevronRight size={16}/></button>)}{!upcoming.length && <p>No upcoming dated events returned.</p>}</section><section className="ap-section cw-panel"><h2>Publishing & setup</h2><p>Calendar flags are separate from registration and payment status.</p>{[['Hidden events',events.filter(e=>e.is_visible===false).length,{visibility:'hidden'}],['Setup gaps',events.filter(e=>setupGaps(e).length).length,{flag:'gaps'}],['Past events',events.filter(e=>eventPhase(e,today)==='Past').length,{phase:'Past'}],['Unscheduled',events.filter(e=>eventPhase(e,today)==='Unscheduled').length,{phase:'Unscheduled'}],['Leagues',events.filter(e=>e.is_league).length,{flag:'is_league'}]].map(([name,count,f])=><button key={name} className="pp-summary-link" onClick={()=>pickFilter(f)}><span>{name}</span><strong>{count}</strong><ChevronRight size={15}/></button>)}</section></div></> : <>
    <CalendarTools collapse={view === 'month'} title={activeFilters ? `Search and filters (${activeFilters} active)` : 'Search and filters'}>
      <div className="cw-filters"><label className="cw-search"><Search size={16}/><input aria-label="Search calendar" placeholder="Search event, venue, organiser…" value={filters.q} onChange={e=>update({cal_q:e.target.value,calPage:''})}/></label>{[['phase','Event timing',['Upcoming','In progress','Past','Unscheduled','Cancelled']],['tier','SAPA tier',[...new Set(events.map(e=>e.sapa_status||'None'))].sort()],['visibility','Visibility',['visible','hidden']],['source','Source',['rankedin','manual']],['flag','Event flags',['featured_event','featured_live','is_spotlight','is_sapa_pro_tour','is_league','finance_managed','allow_payments','gaps']]].map(([key,name,options])=><label key={key}>{name}<SearchableDropdown value={filters[key]} onChange={e=>update({[`cal_${key}`]:e.target.value,calPage:''})}><option value="">All</option>{options.map(o=><option key={o} value={o}>{label(o)}</option>)}</SearchableDropdown></label>)}<button className="ap-text-button" onClick={() => { table.reset(); update(Object.fromEntries(Object.keys(filters).map(k=>[`cal_${k}`,'']))); }}>Clear filters</button></div>
    </CalendarTools>
    {view === 'month' ? <><div className="cw-month-heading"><div className="cw-actions"><button className="ap-secondary" aria-label="Previous month" onClick={()=>shiftMonth(-1)}><ChevronLeft size={16}/></button><h2>{new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-ZA',{month:'long',year:'numeric',timeZone:'UTC'})}</h2><button className="ap-secondary" aria-label="Next month" onClick={()=>shiftMonth(1)}><ChevronRight size={16}/></button></div><div className="cw-actions"><label>Jump to month <input aria-label="Jump to month" type="month" value={month} onChange={e=>update({month:e.target.value,day:''})}/></label><button className="ap-secondary" onClick={()=>update({month:today.slice(0,7),day:today})}>Today</button></div></div><div className="cw-month-scroll"><div className="cw-month-grid">{['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=><div className="cw-weekday" key={d}>{d}</div>)}{monthDays(month).map(day=>{const matches=filtered.filter(e=>occursOn(e,day));return <div key={day} className={`cw-day ${day.slice(0,7)!==month?'cw-day--outside':''} ${day===today?'cw-day--today':''}`}><button className="cw-day-number" aria-label={`Show events on ${dateLabel(day)}, ${matches.length} ${matches.length === 1 ? 'event' : 'events'}`} onClick={()=>update({day})}>{Number(day.slice(8))}
      {matches.length > 0 && <span className="cw-day-count" aria-hidden="true">{matches.length}</span>}
    </button>{matches.slice(0,3).map(e=><button className={`cw-month-event cw-tier-${tierTone(e.sapa_status)}`} title={e.event_name} key={e.id} onClick={()=>open(e)}>{e.event_name}</button>)}{matches.length>3&&<button className="ap-text-button" onClick={()=>update({day})}>+{matches.length-3} more</button>}</div>;})}</div></div>{selectedDay&&!selected&&!action&&<Dialog kicker="4M Padel · Calendar" title={dateLabel(selectedDay)} onClose={()=>update({day:''})}><div className="cw-panel cw-day-list">{filtered.filter(e=>occursOn(e,selectedDay)).map(e=><button className="cw-agenda-row" key={e.id} onClick={()=>open(e)}><strong>{e.event_name}</strong><span>{e.venue}</span><ChevronRight size={16}/></button>)}{!filtered.some(e=>occursOn(e,selectedDay))&&<p>No matching events on this date.</p>}{canCreate && <button className="ap-secondary" onClick={()=>newEvent(false)}>Create event</button>}</div></Dialog>}<p className="cw-footnote">Multi-day events appear on each scheduled day. Unscheduled events remain in All events.</p></> : <><div className="cw-list-heading"><p>{filtered.length} matching events</p><label>Sort <SearchableDropdown value={table.label ? 'column' : filters.sort} onChange={e => { table.reset(); update({cal_sort:e.target.value,calPage:''}); }}>{table.label && <option value="column" disabled>{table.description}</option>}<option value="">Newest date first</option><option value="oldest">Oldest date first</option><option value="name">Event name</option></SearchableDropdown></label></div><div ref={listRef} className="ap-section pp-table-wrap"><RecordTable sort={table} className="pp-table cw-table">{table.order(filtered).slice((page-1)*50,page*50).map(e=><tr className="pp-player-row" key={e.id} onClick={ev=>{if(!ev.target.closest('button,a')&&!window.getSelection()?.toString())open(e);}}><td><button className="pp-person" onClick={()=>open(e)}><EventImage event={e}/><span><b>{e.event_name||'Unnamed event'}</b><small>{e._organisation?.name||e.organiser_name||'Organiser not recorded'}</small></span></button></td><td>{dateLabel(e.start_date)}{e.end_date&&e.end_date!==e.start_date&&<small>to {dateLabel(e.end_date)}</small>}<Tag tone={phaseTone(eventPhase(e,today))}>{eventPhase(e,today)}</Tag></td><td>{e.city||'Not recorded'}<small>{e.venue||'Venue not recorded'}</small></td><td><Tag tone={tierTone(e.sapa_status)}>{e.sapa_status||'Untiered'}</Tag><small>{e.rankedin_id?`RankedIn · ${e.rankedin_id}`:'Manual'}</small></td><td><div className="pp-tags">{e.is_sapa_pro_tour&&<Tag tone="spt">SPT</Tag>}<Tag tone={e.is_visible===false?'neutral':'positive'}>{e.is_visible===false?'Hidden':'Visible'}</Tag>{e.featured_event&&<Tag tone="warning">Featured</Tag>}{e.featured_live&&<Tag tone="violet">Live feature</Tag>}{e.is_league&&<Tag tone="info">League</Tag>}{e._demo&&<Tag tone="warning">Demo</Tag>}</div></td><td>{e._audit?.creator_name||e._audit?.creator_email||'Not recorded'}</td><td><button className="ap-icon-button" aria-label={`Open ${e.event_name}`} onClick={()=>open(e)}><ChevronRight size={16}/></button></td></tr>)}</RecordTable>{!filtered.length&&<p className="cw-panel">No matching events. Clear filters to see all accessible records.</p>}</div><div className="cw-pagination"><span>{filtered.length?`${(page-1)*50+1}–${Math.min(page*50,filtered.length)}`:'0'} of {filtered.length}</span><div className="cw-actions"><button className="ap-secondary" disabled={page===1} onClick={()=>update({calPage:String(page-1)})}>Previous</button><span>Page {page} of {pages}</span><button className="ap-secondary" disabled={page===pages} onClick={()=>update({calPage:String(page+1)})}>Next</button></div></div></>}
    </>}</>}
    {selected && !action && <EventDrawer key={`${sessionId}:${scopeId}:${selected.id}`} event={selected} client={client} session={session} scopeId={scopeId}
      canManageEvents={canManageEvents} canManageRecords={canManageRecords} canReviewHostAgreement={canReviewHostAgreement} hostAgreementHref={hostAgreementHref} eventManagerHref={eventManagerHref} hostTournamentHref={hostTournamentHref} refreshing={loading}
      onClose={()=>update({calendarEvent:''})} onAction={chooseAction} onHandoverRefresh={() => setRefresh(value => value + 1)} />}
    {host && (action?.mode === 'create' || action?.mode === 'create-quick') && <OrganisationHostEventEditor
      key={host.id} client={client} session={session} scopeId={scopeId} organisationId={host.id} checkPlayerAccess={checkPlayerAccess}
      initialDate={action.initialDate} initialTeamLeague={action.section === 'league'} quick={action.mode === 'create-quick'} onClose={closeEditor} />}
    {action?.mode === 'create' && canManageRecords && <CreationDialog client={client} session={session} scopeId={scopeId} initialDate={action.initialDate}
      initialTeamLeague={action.section === 'league'} weeklyDraft={action.weeklyDraft} onClose={closeEditor}/>}
    {action?.mode === 'weekly-drafts' && canManageRecords && <WeeklyEventDraftsDialog key={sessionId} client={client}
      onOpen={weeklyDraft => setAction({ mode: 'create', weeklyDraft })} onClose={closeEditor}/>}
    {action?.mode === 'create-quick' && canManageRecords && <QuickCreationDialog client={client} session={session} scopeId={scopeId} initialDate={action.initialDate} onClose={closeEditor}/>}
    {action?.mode === 'edit' && calendarEditMode(action.event, canManageEvents) === 'live-quick' && <QuickDetailsDialog key={action.event.id} event={action.event} client={client} session={session} scopeId={scopeId} onClose={closeEditor}/>}
    {action?.mode === 'edit' && calendarEditMode(action.event, canManageEvents) === 'live' && <DetailsDialog key={action.event.id} event={action.event} client={client} session={session} scopeId={scopeId} onClose={closeEditor}/>}
    {action?.mode === 'edit' && canManageRecords && calendarEditMode(action.event, canManageEvents) === 'live-imported' &&
      <CalendarImportedDetailsDialog key={action.event.id} event={action.event} client={client} session={session} scopeId={scopeId}
        initialSection={action.section} onClose={closeEditor}/>}
    {action?.mode === 'weekly-series' && canReviewCalendarWeeklySeries(action.event, canManageRecords) && <CalendarWeeklySeriesDialog
      key={action.event.id} client={client} event={action.event} session={session} scopeId={scopeId}
      onEdit={calendarEditMode(action.event, canManageEvents) === 'live' ? () => { open(action.event); chooseAction('edit', action.event); } : undefined}
      onClose={result => closeEditor({ ...result, eventId: action.event.id })} />}
    {action?.mode === 'duplicate' && canDuplicateCalendarEvent(action.event, canManageRecords) && <CalendarDuplicateDialog
      client={client} event={action.event} session={session} scopeId={scopeId}
      onClose={result => closeEditor({ ...result, eventId: result?.eventId || action.event.id })} />}
    {action && canManageRecords && rankedinBulkActions.includes(action.mode) && <CalendarRankedinBulkDialog key={action.mode} client={client} session={session} scopeId={scopeId} mode={action.mode} events={data?.events || []} onClose={closeEditor} />}
    {action?.mode === 'migration-review' && canManageRecords && <EventMigrationReview key={`${sessionId}:${scopeId}`} client={client}
      expectedUserId={sessionId} scopeId={scopeId} onClose={closeEditor} getLinks={migrationLinks} />}
    {action?.mode === 'player-history-review' && canManageRecords && <PlayerHistoryReview key={`${sessionId}:${scopeId}`} client={client}
      expectedUserId={sessionId} scopeId={scopeId} onClose={closeEditor} />}
    {action && canManageRecords && ['delete', 'visibility', 'finance', 'sapa-pro-tour', 'sync-source'].includes(action.mode) && <CalendarRecordAction client={client} event={action.event} action={action.mode} session={session} scopeId={scopeId} onClose={closeEditor} />}
  </div>;
}
