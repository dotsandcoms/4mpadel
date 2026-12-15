import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BirthDateField, PlayerProfileDetailsFields } from '../../components/PlayerProfileDetailsFields.admin.jsx';
import { privateProfileChanged, privateProfileForm } from '../../utils/adminPlayerProfile.admin.js';
import { birthDateError, playtomicDetailsError } from '../../utils/profileDetails.js';
import { verifyPlayerEditAccess } from './playerProfileAccess.js';
import { loadEditablePrivateDetails, saveReviewedPrivateDetails } from './playerPrivateProfileEdit.js';
import RecordLoading from './RecordLoading';

function reviewedChanges(original, draft) {
  const previous = privateProfileForm(original);
  const display = value => String(value ?? '') || 'Not set';
  const rows = [
    { key: 'date_of_birth', label: 'Date of birth', display },
    { key: 'playtomic_no_profile', label: 'No Playtomic profile or level', display: value => value ? 'Confirmed' : 'Not confirmed' },
    { key: 'playtomic_level', label: 'Playtomic level', display },
    { key: 'playtomic_proof_path', label: 'Playtomic screenshot', display: (value, before) => value
      ? (before ? 'Saved screenshot' : 'New screenshot') : 'No screenshot' },
  ];
  return rows.filter(({ key }) => String(previous[key] ?? '') !== String(draft[key] ?? ''))
    .map(({ key, label, display }) => ({ key, label, from: display(previous[key], true), to: display(draft[key], false) }));
}

export default function PrivatePlayerProfileEditor({ client, playerId, context, fallbackAge, onBack, onBusyChange }) {
  const [original, setOriginal] = useState(null);
  const [draft, setDraft] = useState(null);
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [proofBusy, setProofBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const active = useRef(false);
  const saveLock = useRef(false);
  const proofLock = useRef(false);
  const heading = useRef(null);
  const form = useRef(null);
  const isCurrent = useCallback(() => active.current && context.isCurrent(), [context]);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, [context]);

  useEffect(() => {
    let fetching = true;
    loadEditablePrivateDetails(client, playerId, { ...context, isCurrent: () => fetching && isCurrent() }).then(details => {
      if (!fetching || !isCurrent()) return;
      setOriginal(details);
      setDraft(privateProfileForm(details));
    }).catch(issue => { if (fetching && isCurrent()) setError(issue.message); });
    return () => { fetching = false; };
  }, [client, context, isCurrent, playerId]);
  useLayoutEffect(() => { heading.current?.focus(); }, [review]);

  const trackProof = useCallback(pending => {
    proofLock.current = pending;
    setProofBusy(pending);
    onBusyChange(pending || saveLock.current);
  }, [onBusyChange]);

  async function submit(event) {
    event.preventDefault();
    if (!isCurrent() || saveLock.current || proofLock.current || !draft || blocked) return;
    const birthIssue = birthDateError(draft.date_of_birth);
    const profileIssue = playtomicDetailsError(draft);
    if (birthIssue || profileIssue) {
      setError(birthIssue || profileIssue);
      const field = birthIssue ? 'date_of_birth' : draft.playtomic_level ? 'playtomic_proof' : 'playtomic_level';
      form.current?.elements.namedItem(field)?.focus();
      return;
    }
    if (!privateProfileChanged(draft, original)) {
      setError('Make a private detail change before reviewing.');
      return;
    }
    setError('');
    if (!review) { setReview(true); return; }
    saveLock.current = true;
    setSaving(true);
    onBusyChange(true);
    try {
      const { proofCleanupFailed } = await saveReviewedPrivateDetails(client, playerId, original, draft, { ...context, isCurrent });
      if (isCurrent()) onBack({ saved: true, proofCleanupFailed });
    } catch (issue) {
      if (isCurrent()) {
        setError(issue.message);
        setBlocked(true);
      }
    } finally {
      saveLock.current = false;
      onBusyChange(proofLock.current);
      if (isCurrent()) setSaving(false);
    }
  }

  const busy = saving || proofBusy;
  const changed = !!draft && privateProfileChanged(draft, original);
  return <form ref={form} className="pp-action-form pp-private-form" onSubmit={submit} aria-busy={busy || (!draft && !error)}>
    <h3 ref={heading} tabIndex={-1}>{review ? 'Review private changes' : 'Birth date and Playtomic details'}</h3>
    {error && <p className="pp-notice" role="alert">{error}</p>}
    {!draft && !error && <RecordLoading label="Loading private details…" />}
    {draft && (review ? <>
      <dl className="pp-private-review">
        {reviewedChanges(original, draft).map(({ key, label, from, to }) => <div key={key}>
          <dt>{label}</dt><dd><span>From</span>{from}</dd><dd><span>To</span>{to}</dd>
        </div>)}
      </dl>
      <p className="pp-private-note">Confirm saves these private details and recalculates the player’s public age.</p>
    </> : <fieldset disabled={saving} className="pp-private-fields">
      <BirthDateField admin adminPreview value={draft.date_of_birth} fallbackAge={fallbackAge}
        onChange={value => setDraft(current => ({ ...current, date_of_birth: value }))} />
      <PlayerProfileDetailsFields admin adminPreview client={client} playerId={playerId} value={draft} onChange={setDraft}
        onBusyChange={trackProof} isCurrent={isCurrent} beforeProofUpload={() => verifyPlayerEditAccess(client, { ...context, isCurrent })} />
    </fieldset>)}
    <footer className="pp-actions pp-private-actions">
      <button type="button" className="ap-secondary" disabled={busy} onClick={() => {
        if (!saveLock.current && !proofLock.current) onBack();
      }}>{changed ? 'Discard private changes' : 'Back to profile'}</button>
      {review && !blocked && <button type="button" className="ap-secondary" disabled={busy}
        onClick={() => { setError(''); setReview(false); }}>Back to private editing</button>}
      {draft && !blocked && <button className="ap-primary" disabled={busy}>
        {saving ? 'Saving private details…' : review ? 'Confirm private changes' : 'Review private changes'}
      </button>}
    </footer>
  </form>;
}
