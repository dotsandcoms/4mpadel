import { useId, useState } from 'react';
import { southAfricanToday } from '../../utils/licenseReporting';
import { MAX_PAYOUT_PAID_AMOUNT } from '../../utils/organisationBanking';
import { saveHistoricalPayment } from './payoutOperations';
import { useEventOperation } from './useEventOperation';
import './EventPaymentDialog.css';

const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });

export default function HistoricalPaymentDialog({ client, session, event, balance, onClose }) {
  const title = useId();
  const [amount, setAmount] = useState('');
  const [paidAt, setPaidAt] = useState('');
  const [reference, setReference] = useState('');
  const [review, setReview] = useState(false);
  const { bindDialog, busy, error, result, close, run } = useEventOperation({
    client, session, event, scopeId: event.organisation_id, onClose,
  });
  const value = Number(amount.replace(',', '.'));
  const validAmount = /^\d+(?:[.,]\d{1,2})?$/.test(amount) && value > 0 && value <= MAX_PAYOUT_PAID_AMOUNT;
  const today = southAfricanToday();
  const valid = validAmount && paidAt && paidAt <= today && reference.trim().length > 0;
  const similar = review && event.organiser_interim_payments?.some(row =>
    row.paid_at === paidAt && Number(row.amount) === value);
  const remaining = (Math.round(balance * 100) - Math.round(value * 100)) / 100;
  function submit(e) {
    e.preventDefault();
    if (result || error) return close();
    if (busy || !valid) return;
    if (!review) return setReview(true);
    run(checks => saveHistoricalPayment({ client, session, event, amount: value, paidAt, reference: reference.trim(), ...checks }));
  }

  return <dialog ref={bindDialog} className="ap-payment-dialog ap-fee-dialog po-historical" data-private="true"
    aria-labelledby={title} onCancel={e => { e.preventDefault(); close(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>{review && !result ? 'Review historical payment' : 'Record historical payment'}</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} aria-label="Close historical payment" onClick={close}>×</button>
    </header>
    <form onSubmit={submit} autoComplete="off">
      {result ? <p role="status">Historical payment of {money.format(value)} recorded. You can find the reference in Recorded payouts.</p> : <>
        <p>Only record a transfer already made to the organiser. This updates the balance without sending money, emails or notifications. Results and rankings stay unchanged.</p>
        {review ? <>
          <div className="ap-payment-person">
            <strong>{money.format(value)}</strong>
            <span>Paid on {paidAt}</span>
            <span>Reference {reference.trim()}</span>
          </div>
          <p className="ap-payment-amount">New balance due {money.format(remaining)}</p>
          {similar && <p role="alert">A payment with this date and amount already exists. Check the transfer reference before recording another.</p>}
          {remaining < 0 && <p role="alert">This exceeds the balance by {money.format(-remaining)}. Check for a previous payment before confirming.</p>}
          <p>Check the date, amount and reference. Historical records cannot be edited or removed here.</p>
        </> : <>
          <div className="ap-fee-fields">
            <label>Amount paid (R)<input name="amount" required inputMode="decimal" placeholder="0,00"
              value={amount} aria-invalid={Boolean(amount && !validAmount)} onChange={e => setAmount(e.target.value)} /></label>
            <label>Date paid<input name="paidAt" type="date" required max={today} value={paidAt} onChange={e => setPaidAt(e.target.value)} /></label>
          </div>
          {amount && !validAmount && <p role="alert">Enter a positive amount up to {money.format(MAX_PAYOUT_PAID_AMOUNT)} with at most two decimal places.</p>}
          <label>Transfer reference<input name="reference" required maxLength={120} value={reference} onChange={e => setReference(e.target.value)} /></label>
          <p>Use a unique reference for this event. Only Super Admins can view it.</p>
        </>}
      </>}
      {error && <p role="alert">{error}</p>}
      <footer>
        {!result && !error && <button type="button" className="ap-secondary" disabled={busy} onClick={review ? () => setReview(false) : close}>
          {review ? 'Edit details' : 'Cancel'}
        </button>}
        <button type="submit" className="ap-primary" disabled={busy || !valid}>
          {busy ? 'Saving…' : result ? 'Done' : error ? 'Close' : review ? 'Confirm historical payment' : 'Review historical payment'}
        </button>
      </footer>
    </form>
  </dialog>;
}
