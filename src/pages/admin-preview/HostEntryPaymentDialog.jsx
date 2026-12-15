import React, { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { HostEntryPaymentUnconfirmed, sendHostEntryPayment } from './hostEntryPayments.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const methodLabels = { eft: 'EFT', cash: 'Cash', comp: 'Complimentary' };
const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });

export default function HostEntryPaymentDialog({ action, event, division, client, session, scopeId, onClose }) {
  const { registration, type, previousMethod } = action;
  const correcting = type === 'correct';
  const removing = type === 'remove-comp';
  const recording = !correcting && !removing;
  const titleId = useId();
  const reviewHeading = useRef(null);
  const reviewing = useRef(null);
  const [method, setMethod] = useState(removing ? 'remove_comp' : type === 'comp' ? 'comp' : previousMethod === 'eft' ? 'cash' : 'eft');
  const [note, setNote] = useState('');
  const [review, setReview] = useState(null);
  const [checking, setChecking] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const { bindDialog, busy, error, result, close, run, retry } = useEventOperation({
    client, event, session, scopeId, onClose, canRetryError: failure => failure instanceof HostEntryPaymentUnconfirmed,
  });
  useEffect(() => () => reviewing.current?.abort(), []);
  useEffect(() => { if (review) reviewHeading.current?.focus(); }, [review]);
  const isComp = method === 'comp';
  const args = { client, event, registration, division, session, scopeId, method, previousMethod, note };
  const display = result || review;
  const title = correcting ? 'Edit payment method' : removing ? 'Remove complimentary entry'
    : isComp ? 'Complimentary entry' : 'Record payment';
  const confirmLabel = correcting ? 'Confirm method change' : removing ? 'Confirm removal'
    : isComp ? 'Confirm complimentary entry' : 'Confirm payment';
  const reviewLabel = recording ? 'Review payment record' : 'Review payment change';
  const successLabel = recording ? 'Payment record saved' : 'Payment change saved';
  const noteLabel = removing ? 'Reason for removal' : isComp ? 'Reason for complimentary entry'
    : correcting ? 'Correction note' : 'Payment note';
  async function submit(e) {
    e.preventDefault();
    if (reviewing.current || busy || result || error || !note.trim()) return;
    if (review) {
      run(operation => sendHostEntryPayment({ ...args, ...operation }, review));
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    reviewing.current = controller;
    setReviewError('');
    setChecking(true);
    const timeout = setTimeout(() => {
      setReviewError('The review took too long. Check your connection and try again.');
      setChecking(false);
      reviewing.current = null;
      controller.abort();
    }, 12000);
    try {
      const verified = await sendHostEntryPayment({ ...args, signal });
      if (!signal.aborted) setReview(verified);
    } catch (failure) {
      if (!signal.aborted) setReviewError(failure.message);
    } finally {
      clearTimeout(timeout);
      if (reviewing.current === controller) {
        reviewing.current = null;
        setChecking(false);
      }
    }
  }
  function back() {
    setReview(null);
    setReviewError('');
  }
  return <dialog ref={bindDialog} className="ap-payment-dialog" aria-labelledby={titleId}
    onCancel={e => { e.preventDefault(); close(); }}>
    <header>
      <div><p>{event.event_name || event.name}</p><h2 id={titleId}>{title}</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} onClick={close} aria-label="Close payment dialog"><X size={20} aria-hidden="true" /></button>
    </header>
    <form onSubmit={submit}>
      <div className="ap-payment-person">
        <strong>{display?.playerName || registration.full_name || registration.name || registration.email}</strong>
        <span>{display?.division || division.name}</span>
      </div>
      {display ? <>
        <div className="ap-payment-person">
          <h3 ref={reviewHeading} tabIndex={-1}>{result ? successLabel : reviewLabel}</h3>
          <div className="ap-payment-amount">{correcting && methodLabels[display.previousMethod] + ' → '}{methodLabels[removing ? 'comp' : display.method]} · {currency.format(display.amountCents / 100)}</div>
          {correcting ? <p>The paid status and amount stay the same.</p> : removing
            ? <p>{result ? 'The player’s payment status is pending.' : 'This returns the player’s payment status to pending.'}</p>
            : <p>{result ? (isComp ? 'The entry is now complimentary.' : 'The entry is marked as paid to the organiser.')
              : (isComp ? 'The entry will be recorded as complimentary.' : 'This records a payment already received by the organiser.')}</p>}
        </div>
        {!result && <p><strong>{noteLabel}</strong><br />{note.trim()}</p>}
      </> : <>
        {correcting ? <p>Change the recorded method from <strong>{methodLabels[previousMethod]}</strong> to <strong>{methodLabels[method]}</strong>.</p>
          : !isComp && !removing && <label>Payment method<select value={method} disabled={checking} onChange={e => setMethod(e.target.value)}>
            <option value="eft">EFT</option><option value="cash">Cash</option>
          </select></label>}
        <label>{noteLabel}
          <textarea required maxLength={2000} value={note} disabled={checking}
            onChange={e => setNote(e.target.value)} />
        </label>
      </>}
      {result && <p role="status">Done. The registration will refresh when you close this window.</p>}
      {(reviewError || error) && <p role="alert">{reviewError || error}</p>}
      <footer>
        <button type="button" className="ap-secondary" onClick={close} disabled={busy}>{result ? 'Done' : 'Cancel'}</button>
        {review && !result && !error && <button type="button" className="ap-secondary" disabled={busy} onClick={back}>Back</button>}
        {retry ? <button type="button" className="ap-primary" disabled={busy} onClick={retry}>Check and retry</button>
          : !result && !error && <button type="submit" className="ap-primary" disabled={busy || checking || !note.trim()}>
            {busy ? 'Saving…' : checking ? 'Checking entry…' : review ? confirmLabel : 'Review'}
          </button>}
      </footer>
    </form>
  </dialog>;
}
