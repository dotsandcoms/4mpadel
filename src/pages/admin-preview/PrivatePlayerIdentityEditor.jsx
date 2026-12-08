import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { loadEditablePlayerIdentity, playerIdentityValueError, saveReviewedPlayerIdentity } from './playerIdentityEdit.js';
import RecordLoading from './RecordLoading';

export default function PrivatePlayerIdentityEditor({ client, playerId, context, onBack, onBusyChange }) {
  const [saved, setSaved] = useState(null);
  const [newValue, setNewValue] = useState('');
  const [revealed, setRevealed] = useState(null);
  const [review, setReview] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [invalidValue, setInvalidValue] = useState(false);
  const active = useRef(false);
  const saveLock = useRef(false);
  const revealLock = useRef(false);
  const heading = useRef(null);
  const input = useRef(null);
  const id = useId();

  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, [context]);
  useLayoutEffect(() => { heading.current?.focus(); }, [review]);

  useEffect(() => {
    let fetching = true;
    const isCurrent = () => fetching && active.current && context.isCurrent();
    loadEditablePlayerIdentity(client, playerId, { ...context, isCurrent }).then(receipt => {
      if (isCurrent()) setSaved(receipt);
    }).catch(issue => { if (isCurrent()) setError(issue.message); });
    return () => { fetching = false; };
  }, [client, context, playerId]);

  async function toggleSavedNumber() {
    if (revealed !== null) { setRevealed(null); return; }
    if (saveLock.current || revealLock.current || !context.isCurrent()) return;
    const isCurrent = () => active.current && context.isCurrent();
    revealLock.current = true;
    setRevealing(true);
    setError('');
    try {
      const receipt = await loadEditablePlayerIdentity(client, playerId, { ...context, isCurrent }, saved);
      if (isCurrent()) setRevealed(receipt.idNumber);
    } catch (issue) {
      if (isCurrent()) setError(issue.message);
    } finally {
      revealLock.current = false;
      if (isCurrent()) setRevealing(false);
    }
  }

  function startReview(action) {
    setRevealed(null);
    setError('');
    setInvalidValue(false);
    setReview(action);
  }

  async function submit(event) {
    event.preventDefault();
    if (!saved || blocked || saveLock.current || revealLock.current || !context.isCurrent()) return;
    if (!review) {
      const missingValue = saved.hasValue ? 'Enter the replacement number or choose Remove saved number.' : 'Enter an ID or passport number.';
      const issue = newValue ? playerIdentityValueError(newValue) : missingValue;
      setInvalidValue(!!issue);
      if (issue) { setError(issue); input.current?.focus(); return; }
      startReview(saved.hasValue ? 'replace' : 'add');
      return;
    }
    saveLock.current = true;
    setSaving(true);
    onBusyChange(true);
    const isCurrent = () => active.current && context.isCurrent();
    try {
      await saveReviewedPlayerIdentity(client, playerId, saved, review === 'remove' ? '' : newValue, { ...context, isCurrent });
      if (isCurrent()) onBack({ identitySaved: true });
    } catch (issue) {
      if (isCurrent()) { setError(issue.message); setBlocked(true); }
    } finally {
      saveLock.current = false;
      onBusyChange(false);
      if (isCurrent()) setSaving(false);
    }
  }

  const actionLabel = review === 'remove' ? 'Remove the saved number' : review === 'add' ? 'Add a number' : 'Replace the saved number';
  return <form className="pp-action-form pp-private-form" data-sentry-mask onSubmit={submit} aria-busy={saving}>
    <h3 ref={heading} tabIndex={-1}>{review ? 'Review ID or passport change' : 'ID or passport number'}</h3>
    {error && <p className="pp-notice" id={`${id}-error`} role="alert">{error}</p>}
    {!saved && !error && <RecordLoading label="Loading document status…" />}
    {saved && (review ? <dl className="pp-private-review">
      <div><dt>{actionLabel}</dt><dd><span>From</span>{saved.hasValue ? 'Number on file' : 'No number on file'}</dd>
        <dd><span>To</span>{review === 'remove' ? 'No number on file' : 'New number entered'}</dd></div>
    </dl> : <fieldset className="pp-private-fields" disabled={saving}>
      <div className="pp-identity-status">
        <div><p>Saved number</p><p className="pp-identity-number" id={`${id}-number`}>
          {revealed !== null ? revealed : saved.hasValue ? 'Hidden' : 'None on file'}
        </p></div>
        {saved.hasValue && <button type="button" className="ap-secondary" aria-expanded={revealed !== null}
          aria-controls={`${id}-number`} disabled={revealing} onClick={toggleSavedNumber}>
          {revealing ? 'Checking access…' : revealed !== null ? 'Hide saved number' : 'Show saved number'}
        </button>}
      </div>
      <label>{saved.hasValue ? 'Replacement ID or passport number' : 'New ID or passport number'}
        <input ref={input} type="password" name="identity_document" autoComplete="off" spellCheck={false}
          value={newValue} aria-invalid={invalidValue} aria-describedby={invalidValue ? `${id}-error` : undefined}
          onChange={event => { setInvalidValue(false); setError(''); setNewValue(event.target.value); }} />
      </label>
      {saved.hasValue && <button type="button" className="ap-secondary pp-identity-remove" disabled={revealing}
        onClick={() => startReview('remove')}>Remove saved number</button>}
    </fieldset>)}
    <footer className="pp-actions pp-private-actions">
      <button type="button" className="ap-secondary" disabled={saving} onClick={() => { if (!saveLock.current) onBack(); }}>
        {newValue || review ? 'Discard document change' : 'Back to profile'}
      </button>
      {review && !blocked && <button type="button" className="ap-secondary" disabled={saving}
        onClick={() => { setError(''); setReview(null); }}>Back to editing</button>}
      {saved && !blocked && <button className="ap-primary" disabled={saving || revealing}>
        {saving ? 'Saving…' : review ? 'Confirm document change' : 'Review document change'}
      </button>}
    </footer>
  </form>;
}
