import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { helpRequestApi } from './reviewHelpRequests.js';
import { eventHelpApi, readHelpEvents } from './eventHelp.js';
import PendingTabCount from './PendingTabCount.jsx';
import { useLocation, useNavigate } from 'react-router-dom';
import { useHelpUnread } from '../../components/admin/useHelpUnread';
import { useStaffHelpRequests } from '../../components/admin/useStaffHelpRequests';
import SearchableDropdown from '../../components/SearchableDropdown';
import { helpTopicText, helpStatusText } from '../../utils/helpRequests';
import { helpTicketFromSearch } from '../../utils/helpLinks';
import { CommunicationFeedback, CommunicationHeading, CommunicationPages } from './CommunicationControls';
import { communicationDate } from './communicationDate';
import { eventContext } from './communicationEvent.js';
import { useEventInbox } from './eventInbox.js';

const statusTone = { resolved: 'positive', waiting_on_player: 'warning', open: 'info' };
const HelpStatus = ({ value }) => <span className={`ap-status ap-status--${statusTone[value] || 'neutral'}`}>{helpStatusText[value] || '—'}</span>;

function HelpQueue({ controller, embedded }) {
  const table = useTableSort([
    ['Ticket', 'reference'], ['From', row => [row.requester.name || 'Player', row.requester.email]],
    embedded ? ['Topic', row => helpTopicText[row.topic]] : ['Event / topic', row => [row.eventName, helpTopicText[row.topic]]],
    ['Status', 'status'],
    ['Team', 'recipient'], ['Updated', row => Date.parse(row.updatedAt)],
  ], { pageOnly: true });
  const { rows, loading, query, changeQuery, status, changeStatus, team, changeTeam, open, cursors, setCursors, next } = controller;
  const empty = loading ? 'Loading requests…' : query || status || team ? 'No requests match these filters.' : 'No help requests yet.';
  return <>
    <div className="ap-comms-filter">
      <label className="ap-comms-field">
        <span>Search</span><input type="search" value={query} onChange={event => changeQuery(event.target.value)}
          placeholder={embedded ? 'Name, email or ticket' : 'Name, email, event or ticket'} maxLength={80} />
      </label>
      <label className="ap-comms-field">
        <span>Status</span><SearchableDropdown value={status} onChange={event => changeStatus(event.target.value)}>
          <option value="">All statuses</option>
          {Object.entries(helpStatusText).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </SearchableDropdown>
      </label>
      <label className="ap-comms-field">
        <span>Team</span><SearchableDropdown value={team} onChange={event => changeTeam(event.target.value)}>
          <option value="">All teams</option><option value="organiser">Organisers</option><option value="4m">4M support</option>
        </SearchableDropdown>
      </label>
    </div>
    <div className="ap-comms-table-scroll">
      <RecordTable sort={table} className="ap-comms-table" aria-busy={loading} caption={<caption className="ap-visually-hidden">Help requests</caption>}>
          {table.order(rows).map(row => <tr key={row.id} className={row.unread ? 'ap-comms-recent' : undefined}>
            <td>
              <button type="button" className="ap-comms-row-button" onClick={() => void open(row.id)} aria-label={`Open ${row.reference} from ${row.requester.name || row.requester.email || 'player'}`}>{row.reference}{row.unread ? ` (${row.unread})` : ''}</button>
              {row.preview && <small>{row.preview}</small>}
            </td>
            <td><strong>{row.requester.name || 'Player'}</strong><small>{row.requester.email || 'Email unavailable'}</small></td>
            {embedded ? <td>{helpTopicText[row.topic]}</td>
              : <td>{row.eventName || 'No linked event'}<small>{helpTopicText[row.topic]}{row.eventId ? ` · #${row.eventId}` : ''}</small></td>}
            <td><HelpStatus value={row.status} /></td>
            <td>{row.recipient}</td>
            <td><time dateTime={row.updatedAt}>{communicationDate(row.updatedAt)}</time></td>
          </tr>)}
          {!rows.length && <tr><td colSpan={6}>{empty}</td></tr>}
        </RecordTable>
    </div>
    <CommunicationPages label="Help request pages" pageNumber={cursors.length}
      previous={!loading && cursors.length > 1 ? () => setCursors(items => items.slice(0, -1)) : undefined}
      next={!loading && next ? () => setCursors(items => [...items, next]) : undefined}>{rows.length} {rows.length === 1 ? 'request' : 'requests'} shown</CommunicationPages>
  </>;
}

function HelpThread({ controller }) {
  const { thread, earlier, body, setBody, busy, sendReply, act } = controller;
  const { request, messages, nextMessages } = thread;
  const closed = request.status === 'resolved';
  return <div className="ap-comms-grid">
    <section className="ap-section ap-comms-panel" aria-label="Help conversation">
      <div className="ap-comms-inline-row">
        <div className="ap-comms-title"><p className="ap-kicker">{request.reference}</p><h2>{request.eventName || helpTopicText[request.topic]}</h2></div>
        <HelpStatus value={request.status} />
      </div>
      {nextMessages && <div className="ap-comms-actions"><button className="ap-secondary" type="button" disabled={busy} onClick={() => void earlier()}>Earlier messages</button></div>}
      <ol className="ap-comms-thread">
        {messages.map(message => <li key={message.id} className={`ap-comms-message${message.role === 'player' ? '' : ' ap-comms-message--staff'}`}>
          <header><strong>{message.senderName || (message.role === 'player' ? request.requester.name || 'Player' : message.role === '4m' ? '4M support' : 'Event organiser')}{message.mine ? ' · You' : ''}</strong><time dateTime={message.createdAt}>{communicationDate(message.createdAt)}</time></header>
          <p>{message.body}</p>
        </li>)}
      </ol>
      {closed ? <p className="ap-comms-notice">This request is resolved. Reopen it to send another message.</p> : <label className="ap-comms-field">
        <span>Reply to {request.requester.name || 'player'}</span>
        <textarea id="help-reply" value={body} onChange={event => setBody(event.target.value)} rows={4} maxLength={4000} disabled={busy} placeholder="Write your reply…" />
      </label>}
      <div className="ap-comms-actions">
        {!closed && <button type="button" className="ap-primary" disabled={busy || !body.trim()} onClick={sendReply}>{busy ? 'Saving…' : 'Send reply'}</button>}
        <button type="button" className="ap-secondary" disabled={busy} onClick={() => void act('status', { status: closed ? 'open' : 'resolved' })}>{closed ? 'Reopen request' : 'Mark resolved'}</button>
        {!closed && request.team === 'organiser' && <button type="button" className="ap-secondary" disabled={busy} onClick={() => void act('escalate')}>Send to 4M support</button>}
      </div>
    </section>
    <aside className="ap-section ap-comms-panel" aria-label="Request details">
      <h3>Request details</h3>
      <dl className="ap-comms-definition">
        <div><dt>From</dt><dd>{request.requester.name || 'Player'}</dd><dd>{request.requester.email || 'Email unavailable'}</dd></div>
        <div><dt>Topic</dt><dd>{helpTopicText[request.topic]}</dd>{request.eventId && <dd>Event #{request.eventId}</dd>}</div>
        <div><dt>Team</dt><dd>{request.recipient}</dd>{request.supportAlert && <dd>{request.supportAlert === 'sent' ? 'Support email sent' : request.supportAlert === 'needs_review' ? 'Support email needs attention' : 'Support email queued'}</dd>}</div>
        <div><dt>Opened</dt><dd><time dateTime={request.createdAt}>{communicationDate(request.createdAt)}</time></dd></div>
      </dl>
      {request.context && <p className="ap-comms-notice">{request.context}</p>}
    </aside>
  </div>;
}

function HelpWorkspace({ eventId, pendingCount, request, picker, embedded }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { unread, revision, refresh } = useHelpUnread(!request);
  const { refresh: refreshCounts } = useEventInbox();
  const closeTicket = () => {
    const params = new URLSearchParams(location.search);
    if (!params.has('ticket')) return;
    params.delete('ticket');
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true, state: location.state });
  };
  const showAllEvents = () => {
    const params = new URLSearchParams(location.search);
    params.delete('event');
    params.delete('ticket');
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true, state: location.state });
  };
  const controller = useStaffHelpRequests({ request, revision, eventId, initialTicket: helpTicketFromSearch(location.search), onChange: refreshCounts || refresh, onCloseTicket: closeTicket });
  const { signedIn, thread, loading, busy, error, threadError, back } = controller;
  return (
    <section className="ap-communications" aria-label="Help requests">
      <CommunicationHeading embedded={embedded} eyebrow="Operate" title="Help requests" refreshLabel={embedded ? 'Refresh requests' : undefined}
        description={request ? 'Player enquiries for this event.' : `Player enquiries for your events and the 4M team${unread > 0 ? ` · ${unread} unread` : ''}`}
        onRefresh={controller.refresh} refreshing={loading || busy} onBack={thread ? back : undefined} backLabel="All requests" />
      {picker || (!embedded && eventId && <div className="ap-comms-inline-row ap-comms-notice"><span>Event #{eventId}</span><button className="ap-secondary" type="button" onClick={showAllEvents}>All events</button></div>)}
      {signedIn && !eventId && !thread && pendingCount != null && (
        <nav className="ap-review-tabs" aria-label="Help request views">
          <button data-tour-tab="All requests" type="button" aria-pressed={!controller.status} onClick={() => controller.changeStatus('')}>All requests</button>
          <button data-tour-tab="Open requests" type="button" aria-pressed={controller.status === 'open'} onClick={() => {
            controller.changeQuery(''); controller.changeTeam(''); controller.changeStatus('open');
          }}>Open requests<PendingTabCount count={pendingCount} description="open" /></button>
        </nav>
      )}
      <CommunicationFeedback error={threadError || error} />
      {!signedIn ? <p role="status">Checking your sign-in…</p>
        : thread ? <HelpThread controller={controller} /> : <HelpQueue controller={controller} embedded={embedded} />}
    </section>
  );
}

function ScopedHelp({ permissions, scope, checkPlayerAccess, fixedEventId, platformAdmin }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [directory, setDirectory] = useState(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    readHelpEvents(supabase, permissions, scope, signal, { fixedEventId, platformAdmin }).then(events => {
      if (!signal.aborted) setDirectory({ events, signal, permissions, scope });
    }).catch(() => {
      if (!signal.aborted) setDirectory({ error: true, signal, permissions, scope });
    });
    return () => controller.abort();
  }, [permissions, scope, retry, fixedEventId, platformAdmin]);

  const ready = directory && !directory.signal.aborted && directory.permissions === permissions && directory.scope === scope;
  const events = ready ? directory.events || [] : [];
  const params = new URLSearchParams(location.search);
  const requested = params.has('event');
  const selected = requested ? eventContext(location.search) : events.length === 1 ? String(events[0].id) : '';
  const eventId = events.some(event => String(event.id) === selected) ? selected : '';
  const request = useMemo(() => eventId && eventHelpApi({
    client: supabase, permissions, scope, eventId, request: helpRequestApi, checkPlayerAccess, signal: directory.signal,
  }), [eventId, permissions, scope, checkPlayerAccess, directory]);
  const choose = value => {
    params.set('event', value);
    params.delete('ticket');
    navigate({ pathname: location.pathname, search: params.toString() });
  };
  const picker = !fixedEventId && events.length > 0 && <label className="ap-comms-field">
    <span>Event</span>
    <SearchableDropdown value={eventId} onChange={e => choose(e.target.value)}>
      <option value="" disabled>Choose an event</option>
      {events.map(event => <option key={event.id} value={String(event.id)}>
        {event.event_name || 'Event #' + event.id}{event.start_date ? ' · ' + event.start_date : ''}
      </option>)}
    </SearchableDropdown>
  </label>;
  if (eventId) return <HelpWorkspace key={eventId} eventId={eventId} request={request} picker={picker} embedded={Boolean(fixedEventId)} />;
  return <section className="ap-communications" aria-label="Help requests">
    <CommunicationHeading embedded={Boolean(fixedEventId)} eyebrow="Operate" title="Help requests" onRefresh={() => setRetry(n => n + 1)}
      description="Player enquiries for events you manage." />
    {picker}
    <p className="ap-comms-notice" role="status">{!ready ? 'Checking your events…'
      : directory.error ? 'Your events could not be loaded. Refresh to try again.'
      : requested ? 'That event is unavailable in this workspace.'
      : events.length ? 'Choose an event to see its help requests.' : 'No events are available in this workspace.'}</p>
  </section>;
}

export default function HelpRequestsWorkspace({ session, pendingCount, permissions, scope, platformAdmin, checkPlayerAccess, fixedEventId }) {
  const { search } = useLocation();
  const actor = session?.user;
  if (!actor?.id) return null;
  const eventId = eventContext(search);
  const embedded = fixedEventId !== undefined;
  if (embedded && (!eventId || eventId !== String(fixedEventId))) {
    return <p className="ap-comms-error" role="alert">Reopen this event to load its help requests.</p>;
  }
  const platform = platformAdmin && !checkPlayerAccess && permissions?.role === 'super_admin' && scope?.id === 'all';
  if (embedded || !platform) {
    return <ScopedHelp key={embedded ? eventId : 'directory'} permissions={permissions} scope={scope} checkPlayerAccess={checkPlayerAccess}
      fixedEventId={embedded ? eventId : undefined} platformAdmin={platform} />;
  }
  return <HelpWorkspace pendingCount={pendingCount} key={actor.id + ':' + eventId} eventId={eventId} />;
}
