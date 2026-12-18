import { RulesQueue } from './SapaLifecycle.jsx';
import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import OrganiserReviewBanner from '../../components/admin/OrganiserReviewBanner.jsx';
import { pendingHostEvents } from '../../utils/organiserApproval.js';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, Plus } from 'lucide-react';
import { dateLabel } from './playersData.js';
import { publicEventUrl } from './calendarData.js';
import RecordLoading from './RecordLoading.jsx';
import OrganisationHostEventEditor from './OrganisationHostEventEditor.jsx';
import OrganisationSanctionRevocationDialog from './OrganisationSanctionRevocationDialog.jsx';
import WeeklyEventDraftsDialog from './WeeklyEventDraftsDialog.jsx';
import { loadOrganisationHosts } from './organisationHostEvents.js';

function publicStatus(event) {
  if (event.event_status === 'cancelled') return event.cancellation_refund_status === 'complete' ? 'Archive' : 'Cancelled';
  if (event.sapa_rules_status === 'pending') return event.is_visible ? 'Visible · Awaiting organiser acceptance' : 'Awaiting organiser acceptance';
  if (event.sapa_rules_status === 'declined') return 'Organiser declined';
  if (event.sanction_status === 'pending') return event.sapa_review_key ? 'Under review by SAPA' : 'Under review by 4M';
  if (event.sanction_status === 'rejected' && event.rejection_notes?.startsWith('Changes requested:')) return 'Changes requested';
  if (event.sanction_status === 'rejected') return event.sapa_review_key ? 'Declined by SAPA' : 'Declined by 4M';
  if (event.sanction_status === 'draft') return 'Draft';
  return event.is_visible === false || event.sanction_status !== 'approved' ? 'Hidden' : 'Visible';
}

const sanctionStatus = event => {
  if (!event.sanction_requested) return 'Not requested';
  const status = event.federation_sanction_status;
  return { approved: 'Federation approved', rejected: 'Federation declined', pending: 'Federation review pending' }[status] || 'Sanction requested';
};

export default function OrganisationHostEventsWorkspace({
  client, session, scopeId, organisation, onBack, Editor = OrganisationHostEventEditor,
}) {
  const table = useTableSort([
    ['Event', 'event_name'], ['Date and venue', row => [Date.parse(row.start_date), row.venue]],
    ['Public status', publicStatus], ['Federation', sanctionStatus], ['Actions'],
  ]);
  const [records, setRecords] = useState(null);
  const [error, setError] = useState('');
  const [editor, setEditor] = useState(null);
  const [revision, setRevision] = useState(0);
  const actorId = session?.user?.id, organisationId = organisation.id;
  useEffect(() => {
    const controller = new AbortController();
    setRecords(null);
    setError('');
    loadOrganisationHosts({ client, organisationId, scopeId, actorId, signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setRecords(result); })
      .catch(problem => { if (!controller.signal.aborted) setError(problem.message || 'Host events could not be loaded.'); });
    return () => controller.abort();
  }, [client, organisationId, scopeId, actorId, revision]);

  const close = result => {
    setEditor(null);
    if (result?.refresh) setRevision(value => value + 1);
  };

  return <div className="of-workspace">
    <header className="ap-page-heading"><div><p className="ap-kicker">Organisations</p>
      <h1>{organisation.name} host events</h1><p>Create and manage events hosted by this organisation.</p></div>
      <div className="ap-heading-actions">
        <button className="ap-secondary" type="button" onClick={onBack}><ChevronLeft size={16}/> Organisations</button>
        {records && <><button className="ap-secondary" type="button" onClick={() => setEditor({ draftList: true })}>Weekly drafts</button>
          <button className="ap-secondary" type="button" onClick={() => setEditor({ quick: true })}>Quick event</button>
          <button className="ap-secondary" type="button" onClick={() => setEditor({ initialTeamLeague: true })}>Create league</button>
          <button className="ap-primary" type="button" onClick={() => setEditor({ quick: false })}><Plus size={16}/> Create event</button></>}
      </div>
    </header>
    {error && <p role="alert" className="of-notice">{error}</p>}
    {!records && !error && <RecordLoading label="Loading the organisation’s events…"/>}
    {records && scopeId === 'org:' + organisationId && <RulesQueue events={records.events} hostId={organisationId} client={client} session={session} refresh={() => setRevision(n => n + 1)} />}
    {records && <OrganiserReviewBanner events={pendingHostEvents(records.events, organisationId)} />}
    {records && <section className="ap-section of-table"><RecordTable sort={table}>{table.order(records.events).map(event => {
        const editable = event.is_manual && event.event_status !== 'cancelled';
        const league = editable && event.is_league === true && !event.is_weekly && !event.is_quick_event;
        const approved = event.sanction_status === 'approved';
        const url = (approved || (event.is_visible && event.sapa_rules_status === 'pending')) && publicEventUrl(event);
        const declined = event.sanction_status === 'rejected' || (event.sanction_requested && event.federation_sanction_status === 'rejected');
        const feedback = declined && event.rejection_notes?.trim();
        return <tr key={event.id}>
          <td><strong>{event.event_name}</strong><small>{event.is_league ? 'League' : event.is_quick_event ? 'Quick event' : event.is_weekly ? 'Weekly series' : 'Event'}</small></td>
          <td>{dateLabel(event.start_date)}<small>{event.venue || 'Venue not recorded'}</small></td>
          <td>{event.sanction_status === 'pending' && event.event_status !== 'cancelled' ? <strong>{publicStatus(event)}</strong> : publicStatus(event)}
            {feedback && <p className="of-rejection-feedback"><strong>Rejection feedback</strong><br />{feedback}</p>}</td>
          <td>{sanctionStatus(event)}</td>
          <td><div className="of-decision-actions">
            {editable && <button className="ap-secondary" type="button" onClick={() => setEditor({ event })}>
              {event.is_weekly && event.series_id ? 'Edit weekly series' : event.is_quick_event ? 'Edit quick event' : 'Edit event'}
            </button>}
            {league && approved ? <Link className="ap-secondary" to={`/admin/event?event=${event.id}&tab=league`}>Manage league</Link>
              : event.sanction_status === 'approved' && <Link className="ap-secondary" to={`/admin/event?event=${event.id}`}>Manage event</Link>}
            {event.sanction_status === 'approved' && records.platform === true && scopeId === 'all' &&
              <button className="ap-secondary" type="button" onClick={() => setEditor({ sanction: event })}>Revoke sanction</button>}
            {url && <a className="ap-secondary" href={url} target="_blank" rel="noreferrer">Public event</a>}
          </div></td>
        </tr>;
      })}</RecordTable>{!records.events.length && <p className="of-notice">This organisation has no events.</p>}</section>}
    {editor?.sanction ? <OrganisationSanctionRevocationDialog client={client} session={session} scopeId={scopeId}
      organisationId={organisationId} event={editor.sanction} onClose={close}/>
      : editor?.draftList ? <WeeklyEventDraftsDialog key={`${actorId}:${scopeId}:${organisationId}`} client={client} host={organisationId}
      onOpen={weeklyDraft => setEditor({ weeklyDraft })} onClose={close}/>
      : editor && <Editor client={client} session={session} scopeId={scopeId} organisationId={organisationId} {...editor} onClose={close}/>}
  </div>;
}
