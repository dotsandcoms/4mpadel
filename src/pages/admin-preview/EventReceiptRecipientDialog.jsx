import React, { useId, useState } from 'react';
import SearchableDropdown from '../../components/SearchableDropdown';
import { labelPaymentMethod } from '../../utils/eventIncomeStatement.js';
import { saveEventReceiptRecipient } from './eventReceiptRecipient.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const recipientNames = { '4m': '4M', organiser: 'Club / organiser' };

export default function EventReceiptRecipientDialog({ client, session, scopeId, event, review, onClose }) {
  const title = useId();
  const { payment } = review;
  const [recipient, setRecipient] = useState(review.recipient), [note, setNote] = useState(review.note);
  const { bindDialog, close, run, result, busy, error } = useEventOperation({ client, session, scopeId, event, onClose });
  const changed = recipient !== review.recipient || note.trim() !== review.note.trim();
  const submit = eventSubmit => {
    eventSubmit.preventDefault();
    if (changed && recipient && note.trim()) {
      run(checks => saveEventReceiptRecipient({ client, session, scopeId, event, payment, recipient, note, ...checks }));
    }
  };
  return <dialog ref={bindDialog} className="ap-payment-dialog" aria-labelledby={title}
    onCancel={eventCancel => { eventCancel.preventDefault(); close(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>Correct receipt recipient</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} onClick={close} aria-label="Close receipt recipient review">×</button></header>
    <form onSubmit={submit}>
      <div className="ap-payment-person"><strong>{payment.reference || `Payment ${payment.id}`}</strong>
        <span>{new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(Number(payment.amount))} · {labelPaymentMethod(payment.payment_method)}</span></div>
      {result ? <p role="status">Receipt recipient updated to {recipientNames[result.recipient]}.</p> : <>
        <p>Recorded recipient <strong>{recipientNames[review.recipient] || 'Unconfirmed'}</strong></p>
        <label>Payment received by<SearchableDropdown searchable={false} value={recipient} onChange={eventChange => setRecipient(eventChange.target.value)} disabled={busy || Boolean(error)} required>
          <option value="">Select recipient</option><option value="4m">4M</option><option value="organiser">Club / organiser</option>
        </SearchableDropdown></label>
        <label>Payment note<textarea value={note} onChange={eventChange => setNote(eventChange.target.value)} maxLength={2000} required disabled={busy || Boolean(error)} /></label>
        <p className="ap-payment-live-note">The income statement uses this recipient for settlement, and the event audit records the correction.</p>
        {error && <p role="alert">{error}</p>}
      </>}
      <footer><button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result ? 'Done' : 'Cancel'}</button>
        {!result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error) || !changed || !recipient || !note.trim()}>
          {busy ? 'Saving…' : 'Save receipt recipient'}</button>}</footer>
    </form>
  </dialog>;
}
