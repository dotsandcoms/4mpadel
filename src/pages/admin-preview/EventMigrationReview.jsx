import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronDown, ExternalLink, RefreshCw, Search } from 'lucide-react';
import { Dialog } from './PlayersWorkspace';
import RecordLoading from './RecordLoading.jsx';
import ArchivedTimetableDialog from './ArchivedTimetableDialog.jsx';
import { canReviewArchivedTimetable } from './archivedTimetable.js';
import { EventMigrationReviewUnavailable, eventArchiveBatchLimit, eventMigrationEvidenceGaps, loadEventMigrationReview,
  requestReviewedEventArchive, requestReviewedEventArchives } from './eventMigrationReview.js';
import './EventMigrationReview.css';

const sourceStates = {
  native: { label: 'Native 4M', tone: 'positive', detail: 'This event runs on 4M. The evidence below shows what is published.' },
  archived: { label: '4M archive', tone: 'positive', detail: '4M serves this event’s archived records.' },
  rankedin: { label: 'RankedIn', tone: 'warning', detail: 'Some required evidence still depends on RankedIn.' },
  setup: { label: 'In setup', tone: 'info', detail: 'The required 4M evidence is still pending.' },
  excluded: { label: 'Out of scope', tone: 'neutral', detail: 'This event is outside the current migration coverage.' },
};
const archiveStates = {
  idle: ['No capture queued', 'neutral'],
  queued: ['Capture queued', 'info'],
  running: ['Capture running', 'info'],
  retry: ['Capture needs a retry', 'warning'],
  needs_review: ['Archive needs review', 'warning'],
  complete: ['Capture complete', 'positive'],
};
const evidenceLabels = { draw: 'Draw', schedule: 'Schedule', roster: 'Roster', results: 'Results', points: 'Points' };
const evidenceFilters = { any: 'Any gap', draw: 'Draw gaps', schedule: 'Schedule gaps', roster: 'Roster gaps', results: 'Result gaps', points: 'Points gaps' };
const evidenceStates = {
  published: ['Published on 4M', 'positive'], archived: ['In 4M archive', 'positive'],
  provider: ['On RankedIn', 'warning'], pending: ['Pending evidence', 'info'], not_applicable: ['Not applicable', 'neutral'],
};
const clubArchiveEvidenceLabels = {
  'schedule:not_applicable': 'No published dates', 'schedule:pending': 'Some dates unavailable',
  'results:pending': 'No released scores', 'points:not_applicable': 'No linked ranking',
  'points:pending': 'Awards need verification',
};
const eventTypes = { tournament: 'Tournament', team_league: 'Team league', club_league: 'Club league', quick_event: 'Quick event' };
const dateFormat = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'Africa/Johannesburg' });
const timestampFormat = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const numberFormat = new Intl.NumberFormat('en-ZA');
const pageSize = eventArchiveBatchLimit;
const archiveReceiptLabels = {
  queued: ['Archive queued', 'positive'], already_queued: ['Archive already queued', 'info'],
  running: ['Archive capture already running', 'info'], changed: ['Source changed · review again', 'warning'],
};

function Status({ tone, children }) {
  return <span className={`ap-status ap-status--${tone}`}>{children}</span>;
}

function EventReviewRow({ event, evidenceFilter, reviewing, confirming, busy, onReview, onConfirm, onCancel, onQueue, onTimetable, links, selectArchive, selected }) {
  const detailId = useId();
  const queueButton = useRef(null);
  const cancelButton = useRef(null);
  const source = sourceStates[event.state];
  const clubArchive = event.eventType === 'club_league' && event.state === 'archived';
  const incompleteSchedule = event.eventType === 'tournament' && event.archiveUpdatedAt && event.evidence.schedule === 'pending';
  const [archiveLabel, archiveTone] = archiveStates[event.archiveStatus];
  const gaps = evidenceFilter === 'any' ? eventMigrationEvidenceGaps(event) : [];
  const range = event.startDate && [event.startDate, event.endDate !== event.startDate && event.endDate]
    .filter(Boolean).map(date => dateFormat.format(new Date(date))).join(' – ');

  useEffect(() => { if (confirming) cancelButton.current?.focus(); }, [confirming]);

  return <li className="emr-row">
    <div className={`emr-row-heading${selectArchive ? ' emr-row-heading--select' : ''}`}>
      {selectArchive && (event.queueEligible
        ? <label className="emr-select-archive"><input type="checkbox" aria-label={`Select archive for ${event.eventName}`}
          checked={selected} disabled={busy} onChange={change => selectArchive(event, change.target.checked)} /></label>
        : <span aria-hidden="true" />)}
      <button type="button" className="emr-row-toggle" aria-expanded={reviewing} aria-controls={detailId} onClick={onReview} disabled={busy}>
        <span className="emr-event-name"><strong>{event.eventName}</strong><small>{[eventTypes[event.eventType], range, `4M #${event.eventId}`].filter(Boolean).join(' · ')}</small></span>
        <span className="emr-row-status">
          <Status tone={source.tone}>{source.label}</Status>
          {evidenceLabels[evidenceFilter] && <Status tone={evidenceStates[event.evidence[evidenceFilter]][1]}>
            {evidenceLabels[evidenceFilter]} · {evidenceStates[event.evidence[evidenceFilter]][0]}
          </Status>}
          {gaps.length > 0 && <Status tone="warning">{gaps.length} evidence {gaps.length === 1 ? 'gap' : 'gaps'}</Status>}
          <Status tone={archiveTone}>{archiveLabel}</Status>
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
    </div>
    <div id={detailId} className="emr-detail" hidden={!reviewing}>
      {reviewing && <>
        <div className="emr-detail-context"><p>{clubArchive ? 'The published Club League round is captured in the 4M archive.' : source.detail}</p><div>
          {event.providerId && <span>RankedIn #{event.providerId}</span>}
          {event.archiveUpdatedAt && <span>Archive updated <time dateTime={event.archiveUpdatedAt}>{timestampFormat.format(new Date(event.archiveUpdatedAt))} SAST</time></span>}
        </div></div>
        {event.linkConflict && <p className="emr-warning">The RankedIn link conflicts with this event. Check the Calendar source before queuing an archive.</p>}
        {event.awardIdentityRefresh && <p>The archive shows public points. Refresh the player identities to use verified awards in SAPA rankings.</p>}
        {incompleteSchedule && <p className="emr-warning">The archive is missing court or start-time details for played matches.
          {event.queueEligible && ' Review the archive request to check the source again.'}</p>}
        <dl className="emr-evidence" aria-label="Migration evidence">{Object.entries(evidenceLabels).map(([key, label]) => {
          const [display, tone] = evidenceStates[event.evidence[key]];
          const detail = clubArchive && clubArchiveEvidenceLabels[`${key}:${event.evidence[key]}`];
          return <div key={key}><dt>{label}</dt><dd><Status tone={tone}>{detail || display}</Status></dd></div>;
        })}</dl>
        {!incompleteSchedule && event.archiveStatus === 'complete' && event.state === 'rankedin' && (
          <p className="emr-warning">The capture finished. The missing evidence above still needs review before relying on the 4M archive.</p>
        )}
        <div className="emr-row-actions">
          {links.archiveHref && !busy && <a className="ap-secondary" href={links.archiveHref} target="_blank" rel="noreferrer">Open 4M archive <ExternalLink size={15} aria-hidden="true" /></a>}
          {links.managerHref && !busy && <Link className="ap-secondary" to={links.managerHref}>{links.managerLabel} <ArrowRight size={15} aria-hidden="true" /></Link>}
          {links.onEdit && <button type="button" className="ap-secondary" onClick={links.onEdit} disabled={busy}>Edit event details</button>}
          {canReviewArchivedTimetable(event) && <button type="button" className="ap-secondary" onClick={onTimetable} disabled={busy}>
            Private timetable
          </button>}
          {event.queueEligible && !confirming && <button type="button" ref={queueButton} className="ap-primary emr-queue" onClick={onConfirm} disabled={busy}>
            {event.awardIdentityRefresh ? 'Review award identity refresh' : 'Review archive request'}
          </button>}
        </div>
        {confirming && <section className="emr-confirm" aria-label={event.awardIdentityRefresh ? 'Confirm award identity refresh' : 'Confirm event archive'}>
          {event.awardIdentityRefresh ? <>
            <h3>Refresh award identities for {event.eventName}?</h3>
            <p>4M will check published awards for exact player identities. This archive stays available while the refresh runs.</p>
          </> : <>
            <h3>Queue archive for {event.eventName}?</h3>
            <p>4M will capture the published RankedIn data in the background. Refresh this review later to see the archive status and which evidence was captured.</p>
          </>}
          <div className="emr-row-actions">
            <button type="button" ref={cancelButton} className="ap-secondary" disabled={busy} onClick={() => {
              onCancel();
              requestAnimationFrame(() => queueButton.current?.focus());
            }}>Cancel</button>
            <button type="button" className="ap-primary" disabled={busy} onClick={onQueue}>
              {busy ? 'Queuing…' : event.awardIdentityRefresh ? 'Refresh award identities' : 'Queue archive'}
            </button>
          </div>
        </section>}
      </>}
    </div>
  </li>;
}

function ArchiveBatchReview({ events, busy, onCancel, onQueue }) {
  const heading = useRef(null);
  const headingId = useId();
  useEffect(() => { heading.current?.focus(); }, []);

  return <section className="emr-confirm emr-batch-review" aria-labelledby={headingId}>
    <h3 id={headingId} ref={heading} tabIndex={-1}>Review {events.length} archive {events.length === 1 ? 'request' : 'requests'}</h3>
    <p>4M will check each source again, then queue eligible events for background capture.</p>
    <ul className="emr-batch-records">{events.map(event => <li key={event.eventId}>
      <strong>{event.eventName}</strong>
      <small>{eventTypes[event.eventType]} · 4M #{event.eventId} · RankedIn #{event.providerId}</small>
    </li>)}</ul>
    <div className="emr-row-actions">
      <button type="button" className="ap-secondary" disabled={busy} onClick={onCancel}>Back to events</button>
      <button type="button" className="ap-primary" disabled={busy} onClick={onQueue}>{busy ? 'Queuing…' : 'Queue selected archives'}</button>
    </div>
  </section>;
}

function ArchiveBatchResult({ records }) {
  const changed = records.filter(record => record.status === 'changed').length;
  const summary = useRef(null);
  useEffect(() => { summary.current?.focus(); }, []);
  return <section className="emr-batch-result" aria-label="Archive request results">
    <p role="status" ref={summary} tabIndex={-1} className={changed === records.length ? 'emr-warning' : 'emr-notice'}>{records.length - changed} {records.length - changed === 1 ? 'archive request confirmed' : 'archive requests confirmed'}{changed > 0 && ` · ${changed} ${changed === 1 ? 'event needs' : 'events need'} another review`}.</p>
    <ul className="emr-batch-records">{records.map(({ eventId, eventName, status }) => <li key={eventId}>
      <strong>{eventName}</strong><Status tone={archiveReceiptLabels[status][1]}>{archiveReceiptLabels[status][0]}</Status>
    </li>)}</ul>
  </section>;
}

export default function EventMigrationReview({ client, expectedUserId, scopeId, onClose, getLinks }) {
  const [draftSearch, setDraftSearch] = useState('');
  const [{ search, filter, evidence, offset }, setQuery] = useState({ search: '', filter: 'all', evidence: 'all', offset: 0 });
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState(null);
  const [reviewingId, setReviewingId] = useState(null);
  const [confirmingId, setConfirmingId] = useState(null);
  const [notice, setNotice] = useState('');
  const [archiveError, setArchiveError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [batchReview, setBatchReview] = useState(null);
  const [batchResult, setBatchResult] = useState(null);
  const [timetableTarget, setTimetableTarget] = useState(null);
  const batchButton = useRef(null);
  const activeRequest = useRef(null);
  const scopeKey = JSON.stringify([expectedUserId, scopeId]);
  const requestKey = JSON.stringify([scopeKey, search, filter, evidence, offset, revision]);
  const current = response?.key === requestKey ? response : null;
  const page = current?.error ? null : current?.data;
  const pageHasEligible = page?.events.some(event => event.queueEligible);
  const selectedEvents = page?.events.filter(event => event.queueEligible && selectedIds.includes(event.eventId)) || [];
  const controlsLocked = busy || Boolean(batchReview);
  const sameScopeResponse = response?.scopeKey === scopeKey ? response : null;
  const counts = !current?.error && sameScopeResponse?.search === search ? sameScopeResponse.data?.counts : null;
  const evidenceGaps = counts && sameScopeResponse.filter === filter ? sameScopeResponse.data?.evidenceGaps : null;
  const showEvidenceFilter = evidence !== 'all' || Boolean(sameScopeResponse?.data?.evidenceGaps);

  useEffect(() => {
    const controller = new AbortController();
    loadEventMigrationReview({ client, search, filter, evidence, offset, limit: pageSize, signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      if (offset > 0 && offset >= data.total) {
        const lastOffset = Math.max(0, Math.ceil(data.total / pageSize) - 1) * pageSize;
        setQuery({ search, filter, evidence, offset: lastOffset });
        return;
      }
      setResponse({ key: requestKey, scopeKey, search, filter, data });
    }).catch(error => {
      if (!controller.signal.aborted) setResponse(old => ({ ...(old?.scopeKey === scopeKey && old), key: requestKey, error }));
    });
    return () => controller.abort();
  }, [client, requestKey, scopeKey, search, filter, evidence, offset]);

  useEffect(() => () => { activeRequest.current = null; }, [client, expectedUserId, scopeId]);

  function changeQuery(values) {
    setReviewingId(null);
    setConfirmingId(null);
    setArchiveError('');
    setSelectedIds([]);
    setBatchResult(null);
    setQuery({ search, filter, evidence, offset: 0, ...values });
  }

  function reload() {
    setConfirmingId(null);
    setSelectedIds([]);
    setBatchReview(null);
    setRevision(value => value + 1);
  }

  function selectArchive(event, checked) {
    if (controlsLocked || !page?.events.includes(event) || !event.queueEligible) return;
    setConfirmingId(null);
    setSelectedIds(previous => checked ? [...new Set([...previous, event.eventId])] : previous.filter(id => id !== event.eventId));
  }

  function cancelBatch() {
    if (activeRequest.current) return;
    setBatchReview(null);
    requestAnimationFrame(() => batchButton.current?.focus());
  }

  async function runArchive(operation, onReceipt, failure) {
    if (activeRequest.current) return;
    const request = {};
    activeRequest.current = request;
    const isCurrent = () => activeRequest.current === request;
    setBusy(true);
    setNotice('');
    setArchiveError('');
    setBatchResult(null);
    try {
      const receipt = await operation({ client, expectedUserId, scopeId, isCurrent });
      if (isCurrent()) onReceipt(receipt);
    } catch (error) {
      if (isCurrent()) setArchiveError(error instanceof Error ? error.message : failure);
    } finally {
      if (isCurrent()) {
        activeRequest.current = null;
        setBusy(false);
        reload();
      }
    }
  }

  function queue(event) {
    if (batchReview || confirmingId !== event.eventId || !event.queueEligible || !page?.events.includes(event)) return;
    return runArchive(access => requestReviewedEventArchive({ ...access, event }), receipt => {
      setNotice(`${archiveReceiptLabels[receipt.status][0]} for ${event.eventName}.`);
    }, 'The archive request could not be confirmed.');
  }

  function queueBatch() {
    if (!batchReview?.length || !batchReview.every(event => event.queueEligible && page?.events.includes(event))) return;
    return runArchive(access => requestReviewedEventArchives({ ...access, events: batchReview }), receipts => {
      setBatchResult(receipts.map((receipt, index) => ({ ...receipt, eventName: batchReview[index].eventName })));
    }, 'The batch request could not be confirmed. Refresh archive status before trying again.');
  }

  return <><Dialog title="Migration review" kicker="4M Padel · Calendar" className="emr-dialog" busy={busy}
    onClose={() => { if (!activeRequest.current) { if (batchReview) cancelBatch(); else onClose(); } }}>
    <div className="emr-body">
      {!batchReview && <>
      <div className="emr-intro">
        <p>See which events can run on 4M, which histories are captured in 4M, and where staff still need RankedIn.</p>
        <button type="button" className="ap-secondary" disabled={busy || !current} onClick={reload}><RefreshCw size={16} aria-hidden="true" /> Refresh status</button>
      </div>
      {counts && <dl className="emr-sources" aria-label="Events by source status">
        {Object.entries(sourceStates).map(([state, source]) => <div key={state}><dt>{source.label}</dt><dd>{numberFormat.format(counts[state])}</dd></div>)}
      </dl>}
      <form className={showEvidenceFilter ? 'emr-filters emr-filters--evidence' : 'emr-filters'}
        onSubmit={event => { event.preventDefault(); changeQuery({ search: draftSearch.trim() }); }}>
        <label className="emr-search">Search events<input type="search" value={draftSearch} maxLength={160} placeholder="Event name or ID…" disabled={busy}
          onChange={event => setDraftSearch(event.target.value)} /></label>
        <label>Source status<select value={filter} disabled={busy} onChange={event => changeQuery({ filter: event.target.value })}>
          <option value="all">All sources</option>
          {Object.entries(sourceStates).map(([value, state]) => <option key={value} value={value}>{state.label}</option>)}
        </select></label>
        {showEvidenceFilter && <label>Evidence<select value={evidence} disabled={busy} onChange={event => changeQuery({ evidence: event.target.value })}>
          <option value="all">All evidence</option>
          {Object.entries(evidenceFilters).map(([value, label]) => <option key={value} value={value}>
            {label}{evidenceGaps && ` (${numberFormat.format(evidenceGaps[value])})`}
          </option>)}
        </select></label>}
        <button type="submit" className="ap-secondary" disabled={busy}><Search size={16} aria-hidden="true" /> Search</button>
      </form>
      </>}
      {notice && <p role="status" className="emr-notice">{notice}</p>}
      {archiveError && <p role="alert" className="emr-warning">{archiveError}</p>}
      {batchResult && <ArchiveBatchResult records={batchResult} />}
      {batchReview ? <ArchiveBatchReview events={batchReview} busy={busy} onCancel={cancelBatch} onQueue={queueBatch} />
        : !current ? <RecordLoading label="Loading migration review…" detail="Checking published event evidence and archive status." />
        : current.error ? <div role="alert" className="emr-message">
          <strong>{current.error instanceof EventMigrationReviewUnavailable ? 'Migration review is unavailable in this environment.' : current.error.message || 'Migration review could not be loaded.'}</strong>
          <button type="button" className="ap-secondary" onClick={reload}>Try again</button>
        </div> : page.events.length ? <>
          {pageHasEligible && <div className="emr-batch-toolbar">
            <p aria-live="polite">{selectedEvents.length
              ? `${selectedEvents.length} ${selectedEvents.length === 1 ? 'event' : 'events'} selected`
              : 'Select eligible events on this page to review together.'}</p>
            <div className="emr-row-actions">
              {selectedEvents.length > 0 && <button type="button" className="ap-secondary" disabled={busy} onClick={() => setSelectedIds([])}>Clear selection</button>}
              <button type="button" className="ap-primary" ref={batchButton} disabled={busy || !selectedEvents.length}
                onClick={() => { setConfirmingId(null); setArchiveError(''); setNotice(''); setBatchResult(null); setBatchReview(selectedEvents); }}>
                Review selected archives
              </button>
            </div>
          </div>}
          <ul className="emr-events" aria-label="Event migration status">{page.events.map(event => <EventReviewRow key={event.eventId}
          event={event} evidenceFilter={evidence} reviewing={reviewingId === event.eventId} confirming={confirmingId === event.eventId} busy={busy}
          selectArchive={pageHasEligible ? selectArchive : null} selected={selectedIds.includes(event.eventId)}
          onReview={() => { setReviewingId(reviewingId === event.eventId ? null : event.eventId); setConfirmingId(null); }}
          onTimetable={() => setTimetableTarget({ scopeKey, event })}
          onConfirm={() => { setArchiveError(''); setConfirmingId(event.eventId); }} onCancel={() => setConfirmingId(null)}
          onQueue={() => queue(event)} links={getLinks(event)} />)}</ul></>
          : <p role="status" className="emr-message">{evidence !== 'all' ? 'No events match this evidence filter.'
            : search || filter !== 'all' ? 'No events match this search and source status.' : 'No events are available for migration review.'}</p>}
    </div>
    <footer className="emr-footer">
      {!batchReview && page?.total > 0 && <nav className="emr-pagination" aria-label="Migration review pages">
        <span role="status">{numberFormat.format(offset + 1)}–{numberFormat.format(offset + page.events.length)} of {numberFormat.format(page.total)} events</span>
        <div className="cw-actions">
          <button type="button" className="ap-secondary" disabled={busy || offset === 0} onClick={() => changeQuery({ offset: Math.max(0, offset - pageSize) })}>Previous</button>
          <button type="button" className="ap-secondary" disabled={busy || offset + pageSize >= page.total} onClick={() => changeQuery({ offset: offset + pageSize })}>Next</button>
        </div>
      </nav>}
      {!batchReview && <button type="button" className="ap-secondary emr-done" disabled={controlsLocked} onClick={onClose}>Done</button>}
    </footer>
  </Dialog>{timetableTarget?.scopeKey === scopeKey && <ArchivedTimetableDialog
    client={client} expectedUserId={expectedUserId} scopeId={scopeId} event={timetableTarget.event}
    onClose={() => setTimetableTarget(null)} />}</>;
}
