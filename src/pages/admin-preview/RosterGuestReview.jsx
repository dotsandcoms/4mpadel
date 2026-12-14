import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import RecordLoading from './RecordLoading.jsx';
import { guestEvidenceLabels, guestReviewReasons, runGuestRosterReview, validGuestEvidenceReference } from './calendarRosterReconciliation.js';

export default function RosterGuestReview({ client, event, target, expectedUserId, scopeId, eventManagerHref,
  backLabel, onBack, onBusyChange, onReviewed }) {
  const heading = useRef(null);
  const resultMessage = useRef(null);
  const request = useRef(null);
  const [revision, setRevision] = useState(0);
  const [load, setLoad] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [remove, setRemove] = useState(false);
  const [kind, setKind] = useState('');
  const [reference, setReference] = useState('');
  const current = load?.revision === revision ? load : null;
  const review = current?.review;

  useEffect(() => {
    heading.current?.focus();
    return () => { request.current?.abort(); request.current = null; };
  }, []);
  useEffect(() => { if (notice) resultMessage.current?.focus(); }, [notice]);
  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    const timer = setTimeout(() => {
      setLoad({ revision, error: 'The guest review timed out. Try again.' });
      controller.abort();
    }, 30_000);
    runGuestRosterReview({ client, event, target, expectedUserId, scopeId, signal: controller.signal, isCurrent })
      .then(review => { if (isCurrent()) { setLoad({ revision, review }); onReviewed(review); } })
      .catch(error => { if (isCurrent()) setLoad({ revision, error: error.message }); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, event, target, expectedUserId, scopeId, revision, onReviewed]);

  const action = review?.allowedAction;
  const saved = Boolean(target.savedDecisionId);
  const showForm = action === 'link' || (action === 'revoke' && remove);
  const completeEvidence = Object.hasOwn(guestEvidenceLabels, kind) && validGuestEvidenceReference(reference);

  function reviewAgain() {
    setNotice('');
    setRemove(false);
    setRevision(value => value + 1);
  }

  async function confirm(eventToSubmit) {
    eventToSubmit.preventDefault();
    if (request.current || !showForm || !completeEvidence) return;
    const controller = new AbortController();
    request.current = controller;
    const isCurrent = () => request.current === controller && !controller.signal.aborted;
    setBusy(true);
    onBusyChange(true);
    setNotice('');
    const timer = setTimeout(() => {
      if (isCurrent()) {
        setLoad({ revision, error: 'The request timed out. Review the guest entry to check its current status.' });
        request.current = null;
        controller.abort();
        setBusy(false);
        onBusyChange(false);
      }
    }, 30_000);
    try {
      const receipt = await runGuestRosterReview({ client, event, target, expectedUserId, scopeId, action, review,
        evidenceKind: kind, evidenceReference: reference, signal: controller.signal, isCurrent });
      if (isCurrent()) {
        setLoad({ revision, review: receipt });
        setNotice(action === 'link' ? 'Guest link recorded for this tournament.' : 'Guest link removed from this tournament.');
        setRemove(false);
        setKind('');
        setReference('');
        onReviewed(receipt);
      }
    } catch (error) {
      if (isCurrent()) setLoad({ revision, error: error.message });
    } finally {
      clearTimeout(timer);
      if (isCurrent()) {
        request.current = null;
        setBusy(false);
        onBusyChange(false);
      }
    }
  }

  return <>
    <div className="rr-body rr-guest-body">
      <h3 ref={heading} tabIndex={-1}>RankedIn entry #{target.entryId}</h3>
      {!current && <RecordLoading label={saved ? 'Checking the saved guest link…' : 'Checking the guest and registered 4M pair…'} />}
      {notice && <p role="status" tabIndex={-1} ref={resultMessage}>{notice}</p>}
      {current?.error && <p role="alert">{current.error}</p>}
      {review && <>
        {review.reason && <p role="status">{guestReviewReasons[review.reason]}</p>}
        {review.state === 'linked' && <p><span className="ap-status ap-status--positive">Guest link recorded</span></p>}
        {review.divisionName && <p>{review.divisionName} · RankedIn class #{target.classId}</p>}
        {review.knownPlayer && review.guestPlayer && <dl className="rr-guest-pair" aria-label="Exact 4M pair">
          <div><dt>{saved ? 'Recorded player' : 'Linked player'}</dt><dd>{review.knownPlayer.name}</dd></div>
          <div><dt>{saved ? 'Recorded guest teammate' : 'Registered teammate for the guest slot'}</dt><dd>{review.guestPlayer.name}</dd></div>
          {review.evidenceKind && <div><dt>Recorded evidence</dt><dd>{guestEvidenceLabels[review.evidenceKind]}</dd></div>}
        </dl>}
        {review.registrationId && eventManagerHref && <div><Link className="ap-secondary"
          to={`${eventManagerHref}&registration=${encodeURIComponent(review.registrationId)}`} target="_blank" rel="noreferrer">Open 4M registration</Link></div>}
        {action === 'revoke' && !remove && <div><button type="button" className="ap-secondary" onClick={() => setRemove(true)}>Review link removal</button></div>}
        {showForm && <form className="rr-guest-form" onSubmit={confirm}>
          <p>{action === 'link' ? 'Record the evidence that connects this guest slot to the registered teammate.'
            : 'Record the evidence for removing this guest link.'}</p>
          <label>Evidence used<select value={kind} onChange={event => setKind(event.target.value)} disabled={busy} required>
            <option value="">Choose the evidence</option>
            {Object.entries(guestEvidenceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>Evidence reference<input type="text" value={reference} onChange={event => setReference(event.target.value)}
            placeholder="e.g. Entry register 1042" autoComplete="off" disabled={busy} minLength={4} maxLength={120} required /></label>
          {reference && !validGuestEvidenceReference(reference) && <p>Use a record reference in 4 to 120 characters.</p>}
          <div className="rr-guest-actions">
            {action === 'revoke' && <button type="button" className="ap-secondary" disabled={busy} onClick={() => setRemove(false)}>Keep link</button>}
            <button type="submit" className={action === 'link' ? 'ap-primary' : 'ap-secondary'} disabled={busy || !completeEvidence}>
              {busy ? 'Recording…' : action === 'link' ? 'Confirm guest link' : 'Confirm link removal'}
            </button>
          </div>
        </form>}
      </>}
    </div>
    <footer className="rr-footer">
      <button type="button" className="ap-secondary" onClick={onBack} disabled={busy}>{backLabel}</button>
      <button type="button" className="ap-secondary rr-refresh" onClick={reviewAgain} disabled={busy || !current}>Review again</button>
    </footer>
  </>;
}
