import { useState } from 'react';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const money = amount => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(amount);

function RepaymentDialog({ client, session, event, refund, label, onClose }) {
  const [reference, setReference] = useState('');
  const { bindDialog, busy, error, result, close, run } = useEventOperation({ client, session, event, scopeId: 'all', onClose });
  function submit(e) {
    e.preventDefault();
    run(async ({ isCurrent, onAttempt }) => {
      await verifyCalendarPlatformActor({ client, expectedUserId: session.user.id, scopeId: 'all', isCurrent });
      onAttempt();
      const { data, error } = await client.rpc('confirm_manual_cancellation_refund', {
        p_event_id: event.id, p_refund_id: refund.id, p_amount: refund.amount, p_reference: reference.trim(),
      });
      if (error) throw error;
      if (data?.refund_id !== refund.id || data.status !== 'processed') throw new Error('Could not verify this repayment.');
      return data;
    });
  }
  return <dialog ref={bindDialog} aria-label="Record repayment" className="ap-payment-dialog"
    onCancel={e => { e.preventDefault(); close(); }}>
    <header><h2>Record repayment</h2></header>
    <form onSubmit={submit}>
      <p>{event.event_name} · {label}</p>
      {result ? <p role="status">Repayment recorded.</p> : <>
        <p>Only confirm after the payer has received the money. This records the refund without sending funds.</p>
        <label>Bank or receipt reference
          <input required minLength={3} maxLength={100} value={reference} onChange={e => setReference(e.target.value)} disabled={busy} />
        </label>
        {error && <p role="alert">{error}</p>}
      </>}
      <footer><button type="button" className="ap-secondary" onClick={close} disabled={busy}>Close</button>
        {!result && <button disabled={busy || !!error || reference.trim().length < 3} className="ap-primary">Confirm repayment</button>}</footer>
    </form>
  </dialog>;
}

export default function ManualCancellationRefunds({ client, session, data, refresh }) {
  const [review, setReview] = useState(null);
  const pending = data.refunds?.filter(row => row.metadata?.manual_cancellation === true
    && ['eft', 'cash', 'manual'].includes(row.metadata.method) && row.status === 'needs_attention');
  if (!pending?.length) return null;
  return <section className="ap-section ap-settlement">
    <h2>Cash and EFT refunds</h2>
    {pending.map(refund => {
      const entry = data.registrations.find(row => row.id === refund.event_registration_id);
      const payment = data.payments.find(row => row.id === refund.payment_id);
      const label = [entry?.full_name || entry?.email, entry?.division, payment?.reference, refund.metadata.cover_type,
        refund.metadata.method.toUpperCase(), money(refund.amount)].filter(Boolean).join(' · ');
      return <div className="ap-section-heading" key={refund.id}>
        <span>{label}</span>
        <button className="ap-secondary" type="button" onClick={() => setReview({ refund, label })}>Record repayment</button>
      </div>;
    })}
    {review && <RepaymentDialog {...review} client={client} session={session} event={data.event}
      onClose={outcome => { setReview(null); if (outcome.refresh) refresh(); }} />}
  </section>;
}
