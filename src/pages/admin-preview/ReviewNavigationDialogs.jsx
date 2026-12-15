import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, X, Zap } from 'lucide-react';
import { useAdminFeedNotifications } from '../../hooks/useAdminFeedNotifications.admin.js';
import { calendarApprovalPath } from './calendarApprovalNavigation.js';

export function ReviewDialog({ title, onClose, children }) {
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
      <button type="button" className="ap-icon-button" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`}><X size={19} /></button>
    </header>
    {children}
  </dialog>;
}

export function CreateEventMenu({ onClose, onSelect }) {
  return <ReviewDialog title="Create an event" onClose={onClose}>
    <div className="ap-export-options">
      <button type="button" onClick={() => onSelect('full')}>
        <CalendarDays size={21} /><span><b>Full event</b><small>Set up divisions, registration and payments</small></span>
      </button>
      <button type="button" onClick={() => onSelect('quick')}>
        <Zap size={21} /><span><b>Quick event</b><small>Open a simple registration for one date</small></span>
      </button>
    </div>
  </ReviewDialog>;
}

const notificationDestinations = { payment: 'payments', player: 'players', event: 'calendar', event_approval: 'calendar' };

export function ReviewNotifications({ adminAccountId, onClose, canOpen, go }) {
  const { notifications, loading } = useAdminFeedNotifications(adminAccountId);
  const visible = notifications.filter(item => {
    const destination = notificationDestinations[item.type];
    return typeof destination === 'string' && canOpen(destination);
  });
  return <ReviewDialog title="Notifications" onClose={onClose}>
    {loading ? <p role="status">Loading notifications…</p> : !visible.length ? <p>No recent notifications.</p> :
      <div className="ap-export-options">
        {visible.map(item => {
          const destination = notificationDestinations[item.type];
          return <div key={item.id}>
            <p><strong>{item.title}</strong><br />{item.subtitle} · {item.timeAgo}</p>
            {item.type === 'event_approval'
              ? <Link className="ap-secondary" to={calendarApprovalPath(item.eventId)} onClick={onClose}>Review event approval</Link>
              : <button className="ap-secondary" type="button" onClick={() => {
                go(destination);
                onClose();
              }}>Open {destination}</button>}
          </div>;
        })}
      </div>}
  </ReviewDialog>;
}
