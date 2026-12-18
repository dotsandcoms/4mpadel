import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import SearchableDropdown from '../../components/SearchableDropdown';
import { FOURM_PUBLIC_ORIGIN } from '../../constants/site.js';
import { supabase } from '../../supabaseClient.js';
import { useEventMessaging } from '../../components/admin/useEventMessaging';
import { CommunicationFeedback, CommunicationHeading } from './CommunicationControls';
import { communicationDate } from './communicationDate';
import PlayerMessagesWorkspace from './PlayerMessagesWorkspace';
import CommunicationThread, { ReplyDraft } from './CommunicationThread';
import { eventContext } from './communicationEvent.js';
import EventMessagingAccessPreview from './EventMessagingAccessPreview.jsx';
import { useEventInbox } from './eventInbox.js';

const count = value => Number(value || 0).toLocaleString('en-ZA');
const eventDateFormatter = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'Africa/Johannesburg' });

function eventDateLabel(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? eventDateFormatter.format(date) : '';
}
const pushDeliveryStates = [
  ['pushFailed', 'failed', 'danger'],
  ['pushQueued', 'queued', 'warning'],
  ['pushAccepted', 'accepted by Expo', 'info'],
  ['pushConfirmed', 'provider confirmed', 'positive'],
  ['pushSkipped', 'skipped', 'neutral'],
];

function EventPlayerSearch({ eventId, rpc, player, onSelect }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState(null);
  const term = query.trim();
  useEffect(() => {
    if (player || term.length < 2) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const rows = await rpc('admin_players', { scope: 'event:' + eventId, query: term });
        if (active) setResult({ term, rows });
      } catch (error) {
        if (active) setResult({ term, error: error.message });
      }
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [rpc, eventId, term, player]);
  if (player) return <div className="ap-comms-inline-row ap-comms-review">
    <span><strong>{player.name}</strong><small>{player.home_club || 'Player #' + player.id}</small></span>
    <button type="button" className="ap-secondary" onClick={() => onSelect(null)}>Change player</button>
  </div>;
  return <div className="ap-comms-fields">
    <label className="ap-comms-field"><span>Search registered players</span>
      <input type="search" placeholder="Search by player name" value={query} maxLength={120}
        onChange={event => setQuery(event.target.value)} />
    </label>
    {term.length < 2 ? <p className="ap-comms-subtext">Enter at least two letters to find an eligible player.</p>
      : result?.term !== term ? <p role="status">Searching players…</p>
      : result.error ? <CommunicationFeedback error={result.error} />
      : !result.rows.length ? <p role="status" className="ap-comms-notice">No eligible players found for this event.</p>
      : <ul className="ap-comms-list ap-comms-member-results">{result.rows.map(row => <li key={row.id}>
        <button type="button" className="ap-comms-row-button" onClick={() => { setQuery(''); setResult(null); onSelect(row); }}>
          {row.name} · {row.home_club ? row.home_club + ' · ' : ''}#{row.id}
        </button>
      </li>)}</ul>}
  </div>;
}

function Audience({ view, canSend }) {
  const { audience, targetDivisions: selected, onTargetDivisions: onChange, audienceLoading: loading, busy,
    playerAccess, playerNotice, individual, player, onTargetPlayer, rpc } = view;
  const segmented = Array.isArray(selected);
  return <fieldset className="ap-comms-fields" disabled={busy}>
    <legend>Send to</legend>
    <label className="ap-comms-check"><input type="radio" name="event-message-audience" checked={!segmented && !individual} onChange={() => onChange(null)} /><span>All registered players</span></label>
    <label className="ap-comms-check"><input type="radio" name="event-message-audience" checked={segmented} onChange={() => onChange([])} /><span>Selected divisions</span></label>
    <label className="ap-comms-check"><input type="radio" name="event-message-audience" checked={individual}
      disabled={!playerAccess || !canSend || Boolean(playerNotice)} onChange={() => onTargetPlayer(null)} /><span>Individual player</span></label>
    {view.analytics && playerNotice && <p className="ap-comms-subtext">{playerNotice}</p>}
    {individual && playerAccess && !playerNotice && canSend && <EventPlayerSearch key={view.selected.id} eventId={view.selected.id}
      rpc={rpc} player={player} onSelect={onTargetPlayer} />}
    {segmented && <div className="ap-comms-fields">
      {audience?.divisions?.map(division => <label key={division.id} className="ap-comms-check"><input type="checkbox" checked={selected.includes(division.id)}
        onChange={event => onChange(event.target.checked ? [...selected, division.id].sort() : selected.filter(id => id !== division.id))} />
        <span>{division.name} · {count(division.count)} eligible app accounts</span>
      </label>)}
      {audience && !audience.divisions?.length && <p className="ap-comms-subtext">This event has no divisions yet.</p>}
    </div>}
    {!individual && <p className="ap-comms-subtext" role="status">
      {loading ? 'Updating audience…' : !audience ? 'Audience unavailable. Refresh to try again.' : segmented && !selected.length
        ? 'Select at least one division.' : `${count(segmented ? audience.selectedCount : audience.allCount)} eligible app accounts · one copy per player`}
    </p>}
    {segmented && audience?.unassignedCount > 0 && <p className="ap-comms-subtext">{audience.unassignedCount} event accounts lack a verified division link and receive only event-wide announcements.</p>}
  </fieldset>;
}

function Announcement({ row, pinned, busy, act }) {
  const isPinned = row.id === pinned?.id;
  const delivery = pushDeliveryStates.filter(([field]) => row[field] != null)
    .map(([field, label, tone]) => ({ label, tone, total: Number(row[field]) }));
  const totalShown = delivery.reduce((total, state) => total + state.total, 0);
  const jobs = row.pushJobs == null ? null : Number(row.pushJobs);
  if (jobs > totalShown) delivery.push({ label: 'status unavailable', tone: 'neutral', total: jobs - totalShown });
  const active = delivery.filter(state => state.total > 0);
  const noActivity = jobs === 0 ? 'No push jobs' : 'Push status unavailable';
  return <article className="ap-comms-announcement">
    <header className="ap-comms-inline-row">
      <div><strong>{row.sender?.name || 'Event team'}</strong><small>{communicationDate(row.createdAt)}{isPinned ? ' · Pinned' : ''}</small></div>
      <small>{count(row.read)} read · {count(row.audience)} eligible</small>
    </header>
    <details>
      <summary>{row.body}</summary>
      <p className="ap-comms-subtext">{row.audienceTarget?.all ? 'All registered players' : (row.audienceTarget?.divisions || []).join(', ') || 'Selected divisions'}</p>
      {delivery.length > 0 && <p className="ap-comms-subtext">{delivery.map(state => `${count(state.total)} ${state.label}`).join(' · ')}</p>}
      {jobs === 0 && <p className="ap-comms-subtext">No separate device job was recorded for this announcement.</p>}
      <div className="ap-comms-actions">
        <button type="button" className="ap-secondary" disabled={busy} onClick={() => void act('pin', { messageId: isPinned ? null : row.id }, isPinned ? 'Announcement unpinned.' : 'Announcement pinned.')}>{isPinned ? 'Unpin' : 'Pin announcement'}</button>
        <button type="button" className="ap-secondary" disabled={busy} onClick={() => void act('remove', { messageId: row.id }, 'Message removed.')}>Remove</button>
      </div>
    </details>
    <div className="ap-comms-delivery-status" role="group" aria-label="Push delivery">
      <span>Push delivery</span>
      {active.length ? active.map(state => <span className={`ap-status ap-status--${state.tone}`} key={state.label}>{count(state.total)} {state.label}</span>)
        : <span className="ap-status ap-status--neutral">{noActivity}</span>}
    </div>
  </article>;
}

function EventComposer({ view, conversation, announcement }) {
  const composer = useRef(null);
  const { audience, targetDivisions, audienceLoading, individual, player, playerAccess, reply, onCancelReply,
    body, onBody, review, busy, onPublish, onAction, selected, analytics } = view;
  const summary = analytics?.summary || {};
  const chosen = targetDivisions === null ? null : (audience?.divisions || []).filter(division => targetDivisions.includes(division.id));
  const recipientCount = chosen === null ? audience?.allCount : audience?.selectedCount;
  const limit = 4000;
  const valid = !busy && body.trim() && body.length <= limit && conversation?.canSend
    && (!announcement || (individual ? playerAccess && !view.playerNotice && player : !audienceLoading && audience && targetDivisions?.length !== 0));
  useEffect(() => { if (reply) composer.current?.focus(); }, [reply]);
  return <section className="ap-section ap-comms-panel" aria-label="Compose event message">
    <h3>{individual ? 'Private message' : announcement ? 'New announcement' : reply ? 'Reply to a message' : 'Join the discussion'}</h3>
    {announcement && <p className="ap-comms-subtext">{individual
      ? 'Your message goes straight to the selected player’s inbox. Replies stay private in Player messages.'
      : 'Announcements appear in the 4M app Messages inbox for eligible registered players. Players may also receive a push alert based on their notification settings.'}</p>}
    {announcement ? <Audience view={view} canSend={conversation?.canSend} />
      : <p className="ap-comms-subtext">{count(summary.discussionAudience)} confirmed discussion participants</p>}
    {!individual && conversation?.pinned && <div className="ap-comms-review"><strong>Pinned announcement</strong><p>{conversation.pinned.body}</p>
      <div className="ap-comms-actions"><button type="button" className="ap-secondary" disabled={busy} onClick={() => void onAction('pin', { messageId: null }, 'Announcement unpinned.')}>Unpin</button></div>
    </div>}
    {!announcement && <ReplyDraft reply={reply} onCancel={onCancelReply} />}
    {selected.accessMode === 'super_admin' && <p className="ap-comms-subtext">Your Admin role is visible to players. This action is recorded.</p>}
    <label className="ap-comms-field"><span>{reply ? 'Your reply' : 'Message'}</span>
      <textarea id="em-message" ref={composer} disabled={busy || !conversation?.canSend} rows={5} maxLength={limit} value={body} onChange={event => onBody(event.target.value)} />
    </label>
    <p className="ap-comms-subtext">{Array.from(body).length}/4,000 · Push alerts keep your message text private.</p>
    {review && <div className="ap-comms-review"><strong>Review · {selected.title}</strong><p>{body}</p>
      <p>{individual ? `Private message to ${player.name} · #${player.id}` : announcement ? `${chosen ? chosen.map(item => item.name).join(', ') : 'All registered players'} · ${count(recipientCount)} eligible app accounts` : 'Authorised discussion participants'}</p>
    </div>}
    {!conversation?.canSend && conversation?.reason && <p className="ap-comms-notice">{conversation.reason}</p>}
    <div className="ap-comms-actions"><button type="button" className="ap-primary" disabled={!valid} onClick={onPublish}>
      {busy ? 'Sending…' : review ? individual ? 'Send private message' : announcement ? 'Publish announcement' : 'Send message' : 'Review message'}
    </button></div>
    <div className="ap-comms-review"><strong>Notification preview</strong><p>{selected.title} · {announcement && !individual ? 'New event announcement' : 'You have a new message'}</p></div>
  </section>;
}

function EventModeration({ view, conversation }) {
  const { busy, channels, onAction, onReports, onEntrants, reports, entrants, approval, onApproval, analytics } = view;
  const paused = Boolean(channels.find(channel => channel.kind === 'event_discussion')?.paused);
  return <section className="ap-section ap-comms-panel" aria-label="Event moderation">
    <h3>Event controls</h3>
    <div className="ap-comms-actions">
      <button className="ap-secondary" type="button" disabled={busy || !conversation} onClick={() => void onAction('pause', { paused: !paused }, paused ? 'Discussion resumed.' : 'Discussion paused.')}>{paused ? 'Resume discussion' : 'Pause discussion'}</button>
      <button className="ap-secondary" type="button" disabled={!conversation} onClick={onReports}>Event reports{analytics?.summary?.openReports ? ` · ${analytics.summary.openReports}` : ''}</button>
      <button className="ap-secondary" type="button" disabled={!conversation} onClick={onEntrants}>Discussion access</button>
    </div>
    {entrants.length > 0 && <div className="ap-comms-fields ap-comms-max-form">
      <label className="ap-comms-field"><span>Approve an active entrant for discussion</span><SearchableDropdown value={approval} onChange={event => onApproval(event.target.value)}>
        <option value="">Choose a player</option>{entrants.filter(player => !player.confirmed).map(player => <option key={player.id} value={String(player.id)}>{player.name}</option>)}
      </SearchableDropdown></label>
      <div className="ap-comms-actions"><button className="ap-secondary" type="button" disabled={busy || !approval} onClick={() => void onAction('approve', { playerId: Number(approval) }, 'Discussion access approved.')}>Approve access</button></div>
    </div>}
    {reports.map(report => <article key={report.id} className="ap-comms-message">
      <strong>{report.reason}</strong><p>{report.evidence?.body}</p>
      <div className="ap-comms-actions"><button type="button" className="ap-secondary" disabled={busy} onClick={() => void onAction('resolve_report', { reportId: report.id }, 'Report reviewed.')}>Mark reviewed</button></div>
    </article>)}
  </section>;
}

function EventMessages({ view, eventOnly, accountPreview, canOpenPushBroadcasts, canOpenEmailBroadcast }) {
  const { events, selected, eventQuery, directoryLoading, directoryError, onSearch, onSelect, analytics, page, channels, kind, onKind, onRefresh, onEarlier, onAction, onReply, busy } = view;
  const activeId = selected ? String(selected.id) : '';
  const selectedOutsideResults = activeId && !events.some(event => String(event.id) === activeId);
  const summary = analytics?.summary;
  const announcements = kind === 'event_announcements';
  const players = kind === 'players';
  const { unread } = useEventInbox();
  const conversation = channels.find(channel => channel.kind === kind);
  const query = eventQuery.trim();
  const noEvents = !directoryLoading && !directoryError && !query && events.length === 0;
  const announcementOpen = selected?.announcementOpen ?? selected?.postingOpen;
  const discussionClosed = selected?.postingOpen === false;
  const eventLabel = event => [event.title, eventDateLabel(event.date), event.organisation, event.venue].filter(Boolean).join(' · ');
  const searchMessage = directoryLoading ? 'Searching your events…' : directoryError
    || (query ? 'No matching events. Try another name, organiser or venue.' : 'No events are available in your workspace.');
  return <>
    <section className="ap-section ap-comms-panel" aria-label={eventOnly ? 'Messaging summary' : 'Event selection'}>
      {!eventOnly && <>
        {accountPreview && <div className="ap-comms-actions">{accountPreview}</div>}
        <label className="ap-comms-field ap-comms-event-picker">
          <span>Event</span>
          <SearchableDropdown value={activeId} onChange={event => onSelect(event.target.value)} remoteSearch={{
            onQueryChange: onSearch, loading: directoryLoading, maxLength: 120, placeholder: 'Event, organiser or venue', message: searchMessage,
          }}>
            <option value="" hidden>Choose an event</option>
            {selectedOutsideResults && <option value={activeId} hidden>{eventLabel(selected)}</option>}
            {events.map(event => <option key={event.id} value={String(event.id)}>{eventLabel(event)}</option>)}
          </SearchableDropdown>
        </label>
        {noEvents && !selected && <p className="ap-comms-subtext">Search by event name, organiser or venue.</p>}
      </>}
      {selected && <div className="ap-comms-inline-row">
        {eventOnly ? <h2>Messaging</h2> : <div className="ap-comms-title"><h2>{selected.title}</h2><p className="ap-comms-subtext">
          {[eventDateLabel(selected.date), selected.organisation || selected.venue, selected.past ? 'Past event' : ''].filter(Boolean).join(' · ')}
        </p></div>}
        {announcementOpen != null && <span className={`ap-status ap-status--${announcementOpen ? 'positive' : 'neutral'}`}>
          {announcementOpen ? 'Announcements available' : 'Announcements read only'}
        </span>}
      </div>}
      {!eventOnly && (discussionClosed || noEvents) && (canOpenPushBroadcasts || canOpenEmailBroadcast) && <div className="ap-comms-actions">
        {canOpenPushBroadcasts && <Link className="ap-secondary" to={activeId
          ? { pathname: '/admin/push', search: new URLSearchParams({ event: activeId }).toString() }
          : '/admin/push'}>Open Push broadcasts</Link>}
        {canOpenEmailBroadcast && <Link className="ap-secondary" to="/admin/email">Open Email broadcast</Link>}
      </div>}
      {summary && <dl className="ap-comms-definition">
        <div><dt>App audience</dt><dd>{count(summary.audience)}</dd></div><div><dt>Announcements</dt><dd>{count(summary.announcements)}</dd></div>
        <div><dt>Marked read</dt><dd>{summary.readAudience ? `${Math.round(summary.read / summary.readAudience * 100)}%` : '—'}</dd></div>
        <div><dt>Open reports</dt><dd>{count(summary.openReports)}</dd></div>
        {summary.pushIssues > 0 && <div><dt>Push delivery</dt><dd><span className="ap-status ap-status--danger">{count(summary.pushIssues)} failed</span></dd></div>}
      </dl>}
    </section>
    {selected && <>
      <div className={players ? undefined : 'ap-comms-grid'}>
        <section className="ap-section ap-comms-panel" aria-label="Event message activity">
          <div className="ap-comms-inline-row">
            <nav className="ap-record-tabs ap-comms-tab-bar" aria-label="Event channel">
              <button data-tour-tab="Announcements" type="button" aria-pressed={announcements} className={announcements ? 'is-active' : ''} onClick={() => onKind('event_announcements')}>Announcements {count(summary?.announcements)}</button>
              <button data-tour-tab="Discussions" type="button" aria-pressed={!announcements && !players} className={!announcements && !players ? 'is-active' : ''} onClick={() => onKind('event_discussion')}>
                Discussions {count(summary?.discussionMessages)}{unread?.discussions > 0 && <span className="ap-tab-count" data-tone="entries">{unread.discussions} unread</span>}
              </button>
              {view.playerAccess && <button data-tour-tab="Player messages" type="button" aria-pressed={players} className={players ? 'is-active' : ''} onClick={() => onKind('players')}>
                Player messages{unread?.players > 0 && <span className="ap-tab-count" data-tone="entries">{unread.players} unread</span>}
              </button>}
            </nav>
            {!players && <button type="button" className="ap-secondary" disabled={busy} onClick={onRefresh}>Refresh messages</button>}
          </div>
          {players ? view.playerAccess && analytics && <PlayerMessagesWorkspace key={activeId} rpc={view.rpc} owner={view.owner} eventScope={'event:' + activeId} />
            : announcements ? analytics?.announcements?.length ? analytics.announcements.map(row => <Announcement key={row.id} row={row} pinned={conversation?.pinned} busy={busy} act={onAction} />)
            : <p className="ap-comms-notice">No announcements yet.</p>
            : <>
              {discussionClosed && <p className="ap-comms-subtext">{selected.past ? 'Event discussions are read only after the final event day.' : 'Event discussion is read only.'}</p>}
              <CommunicationThread messages={page?.messages} earlier={page?.next ? onEarlier : undefined} busy={busy}
                onReply={conversation?.canSend ? onReply : undefined} onRemove={message => void onAction('remove', { messageId: message.id }, 'Message removed.')} />
            </>}
          {announcements && analytics?.announcements?.length > 0 && <p className="ap-comms-subtext">Expo acceptance comes before provider confirmation. Reads are recorded separately in the app.</p>}
        </section>
        {!players && <EventComposer view={view} conversation={conversation} announcement={announcements} />}
      </div>
      {!players && <EventModeration view={view} conversation={conversation} />}
    </>}
  </>;
}

function SupportEvidence({ state }) {
  return <details className="ap-section ap-comms-panel">
    <summary>Reported private-message evidence</summary>
    <p className="ap-comms-subtext">Only evidence submitted with a report is available here.</p>
    <button type="button" className="ap-secondary" disabled={state.busy} onClick={state.loadSupport}>Review reported evidence</button>
    {state.support.map(report => <article key={report.id} className="ap-comms-message">
      <strong>{report.reason}</strong><p>{report.evidence?.body}</p><div className="ap-comms-actions">
        <button type="button" className="ap-secondary" disabled={state.busy} onClick={() => void state.act('support_resolve', { reportId: report.id }, 'Report reviewed.')}>Mark reviewed</button>
        <button type="button" className="ap-secondary" disabled={state.busy} onClick={() => void state.act('support_suspend', { reportId: report.id }, 'Reported sender messaging suspended.')}>Suspend reported sender’s messaging</button>
      </div>
    </article>)}
  </details>;
}

function Messenger({ actor, initialEventId, eventOnly, canPreviewOrganiserAccess, canOpenPushBroadcasts, canOpenEmailBroadcast }) {
  const { refresh: refreshCounts } = useEventInbox();
  const state = useEventMessaging({ initialEventId, initialActorId: actor.id, eventOnly, refreshCounts });
  const { status, workspace, setWorkspace, canUsePlayerMessages, error, feedback, busy } = state;
  const refresh = () => void (workspace === 'events' && status?.enabled && state.eventId ? state.open() : state.load());
  const waitingForEvent = eventOnly && !state.eventPanel.selected;
  if (eventOnly && state.eventId !== initialEventId) {
    return <p className="ap-comms-error" role="alert">Your account changed. Reopen this event to load its messages.</p>;
  }
  return <section className="ap-communications ap-messaging" aria-label="Messaging">
    {!eventOnly && <CommunicationHeading eyebrow="Operate" title="Messaging" description="Event announcements, player conversations and group messages." onRefresh={refresh} refreshing={busy} />}
    <CommunicationFeedback error={error} message={feedback} />
    {!status && !error && <p role="status">Checking messaging access…</p>}
    {status && !status.enabled && <p className="ap-comms-notice">Messaging is awaiting activation.</p>}
    {waitingForEvent && (error || status?.enabled === false) &&
      <div><button type="button" className="ap-secondary" onClick={refresh} disabled={busy}>Retry messaging</button></div>}
    {status?.enabled && <>
      {!status.rulesAccepted && <section className="ap-section ap-comms-panel"><h2>Messaging community rules</h2><p>Respect other players. Threats, harassment, exploitation, scams, spam and sharing private contact or identity details are prohibited. Authorised teams review reports.</p>
        <div className="ap-comms-actions"><button className="ap-primary" type="button" disabled={busy} onClick={() => void state.act('accept_rules', { version: '2026-11-05' }, 'Messaging rules accepted.')}>Accept messaging rules</button></div>
      </section>}
      {canUsePlayerMessages && <nav className="ap-record-tabs ap-comms-tab-bar" aria-label="Messaging workspace">
        <button data-tour-tab="Event messages" type="button" className={workspace === 'events' ? 'is-active' : ''} aria-pressed={workspace === 'events'} onClick={() => setWorkspace('events')}>Event messages</button>
        <button data-tour-tab="Player messages" type="button" className={workspace === 'players' ? 'is-active' : ''} aria-pressed={workspace === 'players'} onClick={() => setWorkspace('players')}>Player messages</button>
      </nav>}
      {workspace === 'players' && (status.needsBirthDate
        ? <div className="ap-section ap-comms-panel"><h2>Complete your private profile</h2><p>Add your date of birth to use private player messages.</p><div className="ap-comms-actions"><a className="ap-primary" href={`${FOURM_PUBLIC_ORIGIN}/profile`}>Update my profile</a></div></div>
        : <PlayerMessagesWorkspace rpc={state.rpc} owner={state.owner.current} />)}
      {waitingForEvent && !error && <p role="status">Loading event messages…</p>}
      {workspace === 'events' && !waitingForEvent && <EventMessages view={state.eventPanel} eventOnly={eventOnly}
        canOpenPushBroadcasts={canOpenPushBroadcasts} canOpenEmailBroadcast={canOpenEmailBroadcast}
        accountPreview={canPreviewOrganiserAccess && <EventMessagingAccessPreview client={supabase} actor={actor} />} />}
      {!eventOnly && status.supportAllowed && <SupportEvidence state={state} />}
    </>}
  </section>;
}

export default function MessagingWorkspace({ session, fixedEventId, canPreviewOrganiserAccess = false, canOpenPushBroadcasts = false, canOpenEmailBroadcast = false }) {
  const { search } = useLocation();
  const initialEventId = eventContext(search);
  const eventOnly = fixedEventId !== undefined;
  if (eventOnly && (!initialEventId || initialEventId !== String(fixedEventId))) {
    return <p className="ap-comms-error" role="alert">Reopen this event to load its messages.</p>;
  }
  const actor = session?.user;
  return actor?.id ? <Messenger key={`${actor.id}:${actor.email}:${initialEventId}:${eventOnly}`} actor={actor} eventOnly={eventOnly}
    initialEventId={initialEventId} canPreviewOrganiserAccess={canPreviewOrganiserAccess}
    canOpenPushBroadcasts={canOpenPushBroadcasts} canOpenEmailBroadcast={canOpenEmailBroadcast} /> : null;
}
