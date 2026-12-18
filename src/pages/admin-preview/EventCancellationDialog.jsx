import SearchableDropdown from "../../components/SearchableDropdown";
import { useId, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { cancelEventScope } from './eventCancellation';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';
import './EventCancellationDialog.css';

export default function EventCancellationDialog({ event, divisions, scope, session, scopeId = 'all', canReadRefundLedger = false,
  onClose, save = cancelEventScope, client = supabase }) {
  const title = useId(), description = useId();
  const [reviewedEvent] = useState(event);
  const [reviewedDivision, setReviewedDivision] = useState(null);
  const [reason, setReason] = useState(''), [confirmed, setConfirmed] = useState(false);
  const { bindDialog, busy, error, result, close, run } = useEventOperation({ client, event, session, scopeId, onClose, timeoutMs: 180_000 });
  const wholeEvent = scope === 'event';
  const availableDivisions = divisions.filter(division => !division.cancelled_at);
  const divisionId = reviewedDivision ? String(reviewedDivision.id) : '';
  function submit(e) {
    e.preventDefault();
    if (!confirmed || (!wholeEvent && !reviewedDivision)) return;
    run(checks => save({ client, event: reviewedEvent, session, scopeId, reason,
      divisionId: wholeEvent ? undefined : divisionId, reviewedDivision, ...checks }));
  }
  return <dialog ref={bindDialog} className="ap-payment-dialog" aria-labelledby={title} aria-describedby={result ? undefined : description} onCancel={e => { e.preventDefault(); close(); }}>
    <header><div><p>{reviewedEvent.event_name}</p><h2 id={title}>Cancel {wholeEvent ? 'event' : 'division'}</h2></div><button type="button" className="ap-icon-button" disabled={busy} onClick={close} aria-label="Close cancellation dialog">×</button></header>
    <form onSubmit={submit}>
      {result ? <div role="status">
        <h3>{wholeEvent ? 'Event cancelled' : 'Division cancelled'}</h3>
        <p>{result.registrations_processed} {result.registrations_processed === 1 ? 'entry' : 'entries'} processed. Refund status: {String(result.refund_status).replaceAll('_', ' ')}.</p>
        {wholeEvent && <p>{result.refund_status === 'complete' ? 'You can find this event in Archive.' : 'The event will move to Archive when all refunds clear.'}</p>}
        {result.refund_status === 'needs_attention'
          ? <p>Some refunds need follow-up. {canReadRefundLedger ? 'Review the refund ledger.' : 'Contact a 4M administrator about these refunds.'}</p>
          : <p>Paystack refunds may take time to reach the payer.{canReadRefundLedger && ' Review the refund ledger for individual results.'}</p>}
      </div> : <>
        {!wholeEvent && <label>Division<SearchableDropdown required disabled={busy || Boolean(error)} value={divisionId} onChange={e => {
          setReviewedDivision(availableDivisions.find(division => String(division.id) === e.target.value) ?? null);
          setConfirmed(false);
        }}><option value="">Select a division</option>{availableDivisions.map(division => <option key={division.id} value={division.id}>{division.name}{division.is_active === false ? ' · closed' : ''}</option>)}</SearchableDropdown></label>}
        <p id={description} className="ap-payment-live-note">{wholeEvent ? 'This withdraws every active entry, requests eligible refunds, removes the event from player schedules and marks the event cancelled publicly. Registered players receive a cancellation notification.' : 'This closes the selected division, withdraws its active players and requests eligible Paystack refunds. Registered players in this division receive a cancellation notification.'}</p>
        <p className="ap-payment-live-note">A Super Admin records cash and EFT repayments in the income statement after the money is returned. {canReadRefundLedger ? 'Review the refund ledger before retrying a refund.' : 'Contact a 4M administrator if a refund needs follow-up.'}</p>
        <label>Reason for cancellation (optional)<textarea value={reason} disabled={busy || Boolean(error)} onChange={e => { setReason(e.target.value); setConfirmed(false); }} placeholder="Explain the cancellation to registered players" rows={3}/></label>
        <label className="ap-cancellation-confirm"><input type="checkbox" checked={confirmed} disabled={busy || Boolean(error)} onChange={e => setConfirmed(e.target.checked)}/><span>I understand this changes live entries and can refund money to payers.</span></label>
        {error && <p role="alert">{error}</p>}
      </>}
      <footer><button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result || error ? 'Close' : 'Keep unchanged'}</button>{!result && <button type="submit" className="ap-danger-button" disabled={busy || Boolean(error) || !confirmed || (!wholeEvent && !reviewedDivision)}>{busy ? 'Processing cancellation…' : `Cancel ${wholeEvent ? 'event' : 'division'} and refund players`}</button>}</footer>
    </form>
  </dialog>;
}
