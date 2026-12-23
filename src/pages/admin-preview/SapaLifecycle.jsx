import { useEffect, useRef, useState } from 'react';
import { ChevronDown, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  agreementTitle, agreementIntro, agreementTerms, agreementConfirmation, agreementText,
} from '../../../supabase/functions/_shared/sapa-host-agreement.js';
import { dateLabel } from './playersData.js';
import { calendarApprovalPath } from './calendarApprovalNavigation.js';

export function RulesQueue({ events, hostId, client, session, refresh, expanded = false }) {
  const pending = events.filter(e => e.sapa_rules_status === 'pending' && e.organisation_id === hostId
    && !e.cancelled_at && e.event_status !== 'cancelled');
  return pending.map(event => <SapaLifecycle key={event.sapa_review_key} event={event} client={client}
    session={session} scopeId={'org:' + hostId} refresh={refresh} expanded={expanded} />);
}

export default function SapaLifecycle({ event, session, client, scopeId, refresh, entries, cancel, platform, openDraws, expanded = false }) {
  const [notes, setNotes] = useState('');
  const [checked, setChecked] = useState(false);
  const [status, setStatus] = useState({});
  const pending = useRef(false);
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  if (!event.sapa_review_key) return null;
  const host = scopeId === 'org:' + event.organisation_id;
  const rules = event.sapa_rules_status;
  const decide = async action => {
    if (pending.current || !session?.user?.id || (action === 'accept' && !checked)) return;
    pending.current = true;
    setStatus({ busy: true });
    try {
      const auth = await client.auth.getUser();
      if (!live.current) return;
      if (auth.error || auth.data.user?.id !== session.user.id) throw Error('The account changed. Reopen this review.');
      const { data, error } = await client.rpc('decide_sapa_event', {
        p_event_id: event.id, p_review_key: event.sapa_review_key, p_action: action,
        p_reason: action === 'decline' ? notes.trim() : null,
        ...(action === 'proceed' ? {} : { p_agreement: agreementText, p_confirmed: action === 'accept' && checked }),
      });
      if (error) throw error;
      if (String(data?.event_id) !== String(event.id) || data.action !== action
        || (action === 'proceed' ? !data.reviewed_at : data.status !== (action === 'accept' ? 'accepted' : 'declined'))) {
        throw Error('Refresh the event to verify your decision.');
      }
      if (live.current) {
        setStatus({ saved: true });
        refresh?.();
      }
    } catch (problem) {
      pending.current = false;
      if (live.current) setStatus({ error: problem.message || 'Refresh the event before trying again.' });
    }
  };
  const feedback = status.error && <p role="alert">{status.error}</p>;
  if (status.saved) return <p role="status" className="pp-notice">Decision saved. Refreshing the event…</p>;
  if (event.cancelled_at || event.event_status === 'cancelled') return null;
  if (rules === 'pending' && host) return <details className="ap-section ap-sapa-review ap-host-agreement" open={expanded}>
    <summary>
      <span className="ap-host-agreement-icon"><FileText size={20} aria-hidden="true" /></span>
      <span className="ap-host-agreement-label">
        <strong>Review host agreement</strong>
        <span>{event.event_name} · {event.sapa_status} · {dateLabel(event.start_date)}
          {event.end_date && event.end_date !== event.start_date && ' – ' + dateLabel(event.end_date)}</span>
      </span>
      <ChevronDown className="ap-host-agreement-chevron" size={18} aria-hidden="true" />
    </summary>
    <div className="ap-host-agreement-body">
      <div className="ap-sapa-terms">
        <h3>{agreementTitle}</h3>
        <p>{agreementIntro}</p>
        <ol>{agreementTerms.map(([heading, text]) => <li key={heading}>
          <strong>{heading}</strong><p>{text}</p>
        </li>)}</ol>
      </div>
      <p>Registration can open once you accept the agreement and the scheduled opening date arrives. Every player needs a valid SAPA licence.</p>
      <label className="ap-sapa-confirm"><input type="checkbox" checked={checked} disabled={status.busy}
        onChange={e => setChecked(e.target.checked)} /><span>{agreementConfirmation}</span></label>
      <div className="ap-heading-actions">
        <button type="button" className="ap-primary" disabled={!checked || status.busy} onClick={() => decide('accept')}>Accept agreement</button>
        <input aria-label="Reason for declining" placeholder="Reason for declining" maxLength={2000} value={notes} onChange={e => setNotes(e.target.value)} />
        <button type="button" className="ap-secondary" disabled={!notes.trim() || status.busy} onClick={() => decide('decline')}>Decline offer</button>
      </div>{feedback}
    </div>
  </details>;
  if (rules === 'pending') return <p className="pp-notice">Registration is on hold until the organiser accepts the agreement in the host Calendar.</p>;
  if (event.sanction_status !== 'approved') return <div className="pp-notice">
    {event.sanction_status === 'pending' ? 'Waiting for SAPA review' : event.sanction_status === 'draft' ? 'Draft' : event.rejection_notes?.startsWith('Changes requested:') ? 'Changes requested' : 'Declined'}
    {event.rejection_notes && <p>{event.rejection_notes}</p>}
    {platform && event.sanction_status === 'pending' && <Link to={calendarApprovalPath(event.id)}>Review submission</Link>}
  </div>;
  if (entries == null || !(Date.parse(event.registration_closes_at) <= Date.now())) return null;
  if (event.sapa_entries_reviewed_at) return openDraws && <div className="pp-notice">Entries reviewed · {dateLabel(event.sapa_entries_reviewed_at)}
    <button type="button" className="ap-text-button" onClick={openDraws}>Open draws and scheduling</button></div>;
  return <section className="ap-section ap-sapa-review">
    <h2>Review entries · {entries} registered</h2>
    <p>Registration has closed. Check each division and partner before releasing the draw.</p>
    {(host || platform) && <div className="ap-heading-actions">
      <button type="button" className="ap-primary" disabled={!entries || status.busy} onClick={() => decide('proceed')}>Enough entries · proceed to draw</button>
      {cancel && <button type="button" className="ap-secondary" disabled={status.busy} onClick={() => cancel('event')}>Too few entries · review cancellation</button>}
    </div>}{feedback}
  </section>;
}
