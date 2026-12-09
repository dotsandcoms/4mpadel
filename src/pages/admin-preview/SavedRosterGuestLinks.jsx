import { useEffect, useRef, useState } from 'react';
import RecordLoading from './RecordLoading.jsx';
import { loadSavedGuestLinks } from './calendarRosterReconciliation.js';

export default function SavedRosterGuestLinks({ client, event, expectedUserId, scopeId, onReview, onBack }) {
  const heading = useRef(null);
  const [revision, setRevision] = useState(0);
  const [load, setLoad] = useState(null);
  const current = load?.revision === revision ? load : null;

  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    const show = result => { if (isCurrent()) setLoad({ revision, ...result }); };
    const timer = setTimeout(() => { show({ error: 'Loading recorded guest links timed out.' }); controller.abort(); }, 30_000);
    loadSavedGuestLinks({ client, event, expectedUserId, scopeId, signal: controller.signal, isCurrent })
      .then(links => show({ links })).catch(error => show({ error: error.message })).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, event, expectedUserId, scopeId, revision]);

  return <>
    <div className="rr-body rr-guest-body">
      <p tabIndex={-1} ref={heading}>Open a saved decision to review its removal.</p>
      {!current && <RecordLoading label="Loading recorded guest links…" />}
      {current?.error && <p role="alert">{current.error}</p>}
      {current?.links?.length === 0 && <p role="status">There are no active saved guest links for this tournament.</p>}
      {current?.links?.length > 0 && <ul className="rr-teams rr-saved-links" aria-label="Active guest links">
        {current.links.map(link => <li key={link.decisionId} className="rr-team">
          <span><strong>{link.knownName} / {link.guestName}</strong>
            <small>{link.divisionName && `${link.divisionName} · `}RankedIn class #{link.classId} · Entry #{link.entryId}</small>
          </span>
          <div className="rr-team-actions"><button type="button" className="ap-secondary"
            onClick={() => onReview({ classId: link.classId, entryId: link.entryId, savedDecisionId: link.decisionId })}>Review saved link</button></div>
        </li>)}
      </ul>}
    </div>
    <footer className="rr-footer">
      <button type="button" className="ap-secondary" onClick={onBack}>Back to comparison</button>
      <button type="button" className="ap-secondary rr-refresh" onClick={() => setRevision(value => value + 1)} disabled={!current}>Refresh links</button>
    </footer>
  </>;
}
