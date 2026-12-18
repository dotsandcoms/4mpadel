import { RecordTour } from './AdminTour.jsx';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, X, Zap, Banknote, Users, CheckCheck, ClipboardCheck, ChevronRight, MessageSquare } from 'lucide-react';
import './ReviewNavigationDialogs.css';
import { calendarApprovalPath } from './calendarApprovalNavigation.js';

export function ReviewDialog({ title, onClose, children, tour }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className="ap-payment-dialog" aria-label={title} onCancel={event => {
    event.preventDefault();
    onClose();
  }}>
    <header>
      <h2>{title}</h2>
      {tour && <RecordTour name={tour} />}
      <button type="button" className="ap-icon-button" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`}><X size={19} /></button>
    </header>
    {children}
  </dialog>;
}

export function CreateEventMenu({ onClose, onSelect }) {
  return <ReviewDialog tour="Create an event" title="Create an event" onClose={onClose}>
    <div className="ap-export-options ap-create-choices">
      <button type="button" onClick={() => onSelect('full')}>
        <CalendarDays size={21} /><span><b>Full event</b><small>Set up divisions, registration and payments</small></span>
      </button>
      <button type="button" onClick={() => onSelect('quick')}>
        <Zap size={21} /><span><b>Quick event</b><small>Open a simple registration for one date</small></span>
      </button>
    </div>
  </ReviewDialog>;
}

const actions = {
  payment: ['Payment received', 'Open payments', Banknote],
  player: ['New player', 'View profile', Users],
  event: ['New event', 'Open calendar', CalendarDays],
  calendar_event: ['New event', 'View event', CalendarDays],
  event_approval: ['Event pending approval', 'Review event approval', CalendarDays],
  federation_approval: ['Federation sanction requested', 'Review federation', ClipboardCheck],
  amendment: ['Event changes requested', 'Review changes', ClipboardCheck],
  organisation: ['Organisation application', 'Review organisation', Users],
  club: ['Club application', 'Review club', ClipboardCheck],
  claim: ['Club claim', 'Review claim', ClipboardCheck],
  coach: ['Coach application', 'Review coach', Users],
  payout: ['Payout requested', 'Review payouts', Banknote],
  help: ['Help request', 'Open help requests', MessageSquare],
};

function relativeTime(date) {
  if (!date) return '';
  const age = Math.max(0, Math.round((Date.now() - Date.parse(date)) / 60000));
  if (age < 1) return 'Just now';
  if (age < 60) return age + ' min ago';
  if (age < 1440) return Math.floor(age / 60) + ' hr ago';
  return new Date(date).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function ReviewNotifications({ inbox, onClose, go }) {
  const { items, loading, error, markRead, retry } = inbox;
  // The feed puts pending work first, even when it's already been read.
  const unread = items.filter(item => !item.read)
    .sort((a, b) => (Date.parse(b.happened) || 0) - (Date.parse(a.happened) || 0));
  const groups = [
    ['Unread', unread],
    ['Needs attention', items.filter(item => item.read && item.pending)],
    ['Recent activity', items.filter(item => item.read && !item.pending)],
  ];
  return <ReviewDialog tour="Notifications" title="Notifications" onClose={onClose}>
    <div className="ap-inbox">
      <div className="ap-inbox-tools">
        <strong role="status">{loading ? 'Loading notifications…' : unread.length + ' unread'}</strong>
        <button type="button" className="ap-text-button" disabled={!unread.length}
          onClick={() => markRead(unread.map(item => item.id))}>
          <CheckCheck size={16} />Mark all as read
        </button>
      </div>
      {error && <p role="alert">Couldn’t sync notifications. <button className="ap-text-button" onClick={retry}>Try again</button></p>}
      {!loading && !error && !items.length && <p>No recent notifications.</p>}
      {groups.map(([heading, group]) => {
        if (!group.length) return null;
        return <section key={heading} aria-label={heading}>
          {heading !== 'Unread' && <h3>{heading}</h3>}
          {group.map(item => {
            const [title, label, Icon] = actions[item.kind] || ['Update', 'View', ClipboardCheck];
            const visit = () => {
              if (!item.read) markRead([item.id]);
              if (item.kind === 'player') go('player', { registration: { player_id: item.source } });
              else if (item.kind === 'calendar_event') go('calendar', { event: { id: item.source } });
              else if (item.kind !== 'event_approval') go(item.page);
              onClose();
            };
            const content = <><span className="ap-inbox-icon"><Icon size={18} /></span>
              <span className="ap-inbox-copy">
                <strong>{title}{!item.read && <span className="ap-inbox-unread">Unread</span>}</strong>
                {item.detail && <span className="ap-inbox-detail">{item.detail}</span>}
                <span className="ap-inbox-link">{label}<ChevronRight size={13} /></span>
              </span></>;
            return <div key={item.id} className="ap-inbox-row" data-unread={!item.read}>
              {item.kind === 'event_approval'
                ? <Link to={calendarApprovalPath(item.source)} onClick={visit}>{content}</Link>
                : <button type="button" onClick={visit}>{content}</button>}
              <div className="ap-inbox-meta">
                <time dateTime={item.happened}>{relativeTime(item.happened)}</time>
                {!item.read && <button type="button" className="ap-text-button"
                  aria-label={'Mark as read · ' + title + ' · ' + item.detail} onClick={() => markRead([item.id])}>Mark read</button>}
              </div>
            </div>;
          })}
        </section>;
      })}
    </div>
  </ReviewDialog>;
}
