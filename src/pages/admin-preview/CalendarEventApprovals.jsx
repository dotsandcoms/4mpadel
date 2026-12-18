import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, RefreshCw } from 'lucide-react';
import EntityDecisionPanel from './EntityDecisionPanel.jsx';
import RecordLoading from './RecordLoading.jsx';
import { calendarApprovalPageSize, loadCalendarEventApprovals } from './calendarEventApprovals.js';
import { dateLabel, moneyLabel } from './playersData.js';
import './OrganisationFederationWorkspace.css';

const federationLabels = {
  approved: 'Federation approved',
  pending: 'Federation review pending',
  rejected: 'Federation declined',
  not_requested: 'Federation approval not requested',
};

function eventDate(row) {
  if (row.event_dates) return row.event_dates;
  if (!row.start_date) return 'Date not recorded';
  return row.end_date && row.end_date !== row.start_date
    ? dateLabel(row.start_date) + ' – ' + dateLabel(row.end_date)
    : dateLabel(row.start_date);
}

function ApprovalDetails({ row }) {
  return <dl className="ap-details-list">
    <div><dt>Host</dt><dd>{row.organisations?.name || 'Organisation name unavailable'}</dd></div>
    <div><dt>Dates</dt><dd>{eventDate(row)}</dd></div>
    <div><dt>Venue</dt><dd>{[row.venue, row.city].filter(Boolean).join(' · ') || 'Venue not recorded'}</dd></div>
    <div><dt>SAPA tier</dt><dd>{row.sapa_status || 'No tier selected'}</dd></div>
    <div><dt>Entry fee</dt><dd>{moneyLabel(row.entry_fee)}</dd></div>
    <div><dt>Federation</dt><dd>{federationLabels[row.federation_sanction_status] || 'Federation approval not recorded'}</dd></div>
  </dl>;
}

export default function CalendarEventApprovals({ client, session, scopeId, reviewEventId, onChooseEvent, onBack, onDecision }) {
  const table = useTableSort([
    ['Event', 'event_name'], ['Host', row => row.organisations?.name, { pageOnly: true }],
    ['SAPA tier', 'sapa_status'], ['Federation', 'federation_sanction_status'], ['Action'],
  ], { server: true, onChange: local => { if (!local) setPage(1); } });
  const { order, serverOrder } = table;
  const userId = session?.user?.id;
  const queueHeading = useRef(null);
  const reviewHeading = useRef(null);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [saving, setSaving] = useState(false);
  const requestKey = JSON.stringify([userId, scopeId, reviewEventId, page, revision, serverOrder]);
  const current = snapshot?.requestKey === requestKey && snapshot.client === client ? snapshot : null;
  const data = current?.data;
  const selected = data?.selected;
  const selectedId = selected?.id;
  const selectedOrganisation = useMemo(() => selected
    ? { ...selected.organisations, id: selected.organisation_id }
    : null, [selected]);
  const feedbackText = feedback?.userId === userId && feedback?.scopeId === scopeId ? feedback.message : '';

  useEffect(() => {
    const controller = new AbortController();
    loadCalendarEventApprovals({ client, userId, scopeId, requestedEventId: reviewEventId, page, sort: serverOrder, signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        const lastPage = Math.max(1, Math.ceil(result.count / calendarApprovalPageSize));
        if (page > lastPage) setPage(lastPage);
        else setSnapshot({ requestKey, client, data: result });
      }).catch(error => {
        if (!controller.signal.aborted) setSnapshot({ requestKey, client, error: error.message });
      });
    return () => controller.abort();
  }, [client, requestKey, page, reviewEventId, scopeId, userId, serverOrder]);

  useEffect(() => {
    if (selectedId) reviewHeading.current?.focus();
    else if (!reviewEventId) queueHeading.current?.focus();
  }, [reviewEventId, selectedId]);

  const refresh = () => setRevision(value => value + 1);
  const closeReview = () => {
    refresh();
    onChooseEvent(null);
  };
  const decided = receipt => {
    if (receipt.action !== 'sanction' || String(receipt.targetId) !== selectedId
        || !['approved', 'rejected'].includes(receipt.status)) return;
    setFeedback({ userId, scopeId, message: receipt.message });
    setPage(1);
    closeReview();
    onDecision?.(receipt);
  };
  const lastPage = Math.max(1, Math.ceil((data?.count ?? 0) / calendarApprovalPageSize));

  return <div className="cw-workspace">
    <header className="pp-heading">
      <h1 tabIndex={-1} ref={queueHeading}>Event approvals</h1>
      <div className="cw-actions">
        <button type="button" className="ap-secondary" data-tour="calendar-back" onClick={onBack} disabled={saving}><ChevronLeft size={16} aria-hidden="true" /> Back to Calendar</button>
        {!reviewEventId && <button type="button" className="ap-secondary" disabled={!current} onClick={refresh}><RefreshCw size={16} aria-hidden="true" /> Refresh approvals</button>}
      </div>
    </header>
    <div role="status">{feedbackText}</div>
    {!current && <RecordLoading label="Loading event approvals…" />}
    {current?.error && <section className="ap-section cw-panel">
      <p role="alert">{current.error}</p>
      <button type="button" className="ap-secondary" onClick={refresh}>Retry approvals</button>
    </section>}
    {selected && <section className="ap-section cw-panel" aria-label="Event approval review">
      <h2 tabIndex={-1} ref={reviewHeading}>{selected.event_name}</h2>
      <ApprovalDetails row={selected} />
      <a className="ap-text-button" target="_blank" rel="noopener noreferrer"
        href={'/admin/calendar?calendarEvent=' + encodeURIComponent(selected.id)}>Open event details and divisions</a>
      <EntityDecisionPanel key={requestKey} kind="organisations" client={client} session={session} scopeId={scopeId}
        entity={selectedOrganisation} sanctionTarget={selected} onCloseReview={closeReview} onSaved={decided} onBusyChange={setSaving} />
    </section>}
    {data && !selected && <>
      {reviewEventId && <p className="cw-error" role="alert">This event is no longer waiting for approval or is unavailable.</p>}
      <section className="ap-section cw-panel" aria-label="Events waiting for approval">
        <h2>{data.count} {data.count === 1 ? 'event' : 'events'} waiting for approval</h2>
        {data.rows.length > 0 ? <div className="pp-table-wrap"><RecordTable sort={table} className="pp-table cw-table">{order(data.rows).map(row => <tr key={row.id}>
            <th scope="row"><strong>{row.event_name}</strong><small>{eventDate(row)}</small></th>
            <td>{row.organisations?.name || 'Organisation name unavailable'}</td>
            <td>{row.sapa_status || 'None'}</td>
            <td>{federationLabels[row.federation_sanction_status] || 'Not recorded'}</td>
            <td><button type="button" className="ap-secondary" aria-label={`Review approval for ${row.event_name}`}
              onClick={() => onChooseEvent(row.id)}>Review approval</button></td>
          </tr>)}</RecordTable></div> : <p>No events are waiting for platform approval.</p>}
        {lastPage > 1 && <div className="cw-pagination">
          <span>Page {page} of {lastPage}</span>
          <div className="cw-actions">
            <button type="button" className="ap-secondary" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous</button>
            <button type="button" className="ap-secondary" disabled={page === lastPage} onClick={() => setPage(value => value + 1)}>Next</button>
          </div>
        </div>}
      </section>
    </>}
  </div>;
}
