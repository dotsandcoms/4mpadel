import { useEffect, useId, useState } from 'react';
import { useEventOperation } from './useEventOperation.js';
import { confirmNativeLeagueCancellation, processLeagueCancellationRefunds, reviewNativeLeagueCancellation } from './nativeLeagueCancellation.js';
import './EventPaymentDialog.css';
import './EventCancellationDialog.css';

const timestamp = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });

function ReviewCounts({ receipt }) {
  return <dl className="ap-details-list" aria-label="Entries and payments covered by the cancellation review">
    <div><dt>Pending entries</dt><dd>{receipt.pendingEntries}</dd></div>
    <div><dt>Approved entries</dt><dd>{receipt.approvedEntries}</dd></div>
    {receipt.kind === 'club' && <>
      <div><dt>Paid Club League fees</dt><dd>{receipt.paidFees}</dd></div>
      <div><dt>Payments started</dt><dd>{receipt.startedFees}</dd></div>
    </>}
    {receipt.legacyEntries > 0 && <div><dt>Legacy entries for Finance review</dt><dd>{receipt.legacyEntries}</dd></div>}
  </dl>;
}

function RefundProgress({ result }) {
  if (!result) return null;
  if (result.refundError) return <div role="alert">
    <p>{result.refundError}</p>
    <p>Open the saved cancellation and choose Process pending refunds to check progress. Contact Finance if you need help.</p>
  </div>;
  const { refund } = result;
  if (!refund) return null;
  const heading = { complete: 'Refund processing complete', processing: 'Refunds are processing', needs_attention: 'Some refunds need Finance follow-up' }[refund.status];
  return <section aria-label="Club League refund processing">
    <p role="status"><strong>{heading}</strong></p>
    <dl className="ap-details-list">
      <div><dt>Refunds completed</dt><dd>{refund.processed}</dd></div>
      <div><dt>Processing</dt><dd>{refund.processing}</dd></div>
      <div><dt>Pending</dt><dd>{refund.pending}</dd></div>
      <div><dt>Need Finance review</dt><dd>{refund.needsAttention}</dd></div>
    </dl>
  </section>;
}

export default function NativeLeagueCancellationDialog({ client, event, session, scopeId, expected, saved = false, onClose }) {
  const title = useId(), actorId = session?.user?.id;
  const [review, setReview] = useState(null), [readError, setReadError] = useState('');
  const [confirmedReceipt, setConfirmedReceipt] = useState(null);
  const [reason, setReason] = useState(''), [acknowledged, setAcknowledged] = useState(false);
  const { bindDialog, busy, error, result, run, close } = useEventOperation({ client, event, session, scopeId, onClose, timeoutMs: 300_000 });
  useEffect(() => {
    const controller = new AbortController(), isCurrent = () => !controller.signal.aborted;
    const timer = setTimeout(() => {
      controller.abort();
      setReadError('The league review timed out. Reopen the event to try again.');
    }, 25_000);
    reviewNativeLeagueCancellation({ client, event, session: { user: { id: actorId } }, scopeId, expected, signal: controller.signal, isCurrent })
      .then(receipt => { if (isCurrent()) setReview(receipt); })
      .catch(issue => { if (isCurrent()) setReadError(issue.message); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [actorId, client, event, expected, scopeId]);

  const confirmed = confirmedReceipt || (review?.state === 'cancelled' ? review : null);
  const receipt = confirmed || review;
  const ready = !saved && !confirmed && review?.state === 'ready';
  const mayProcess = Boolean(saved && confirmed?.kind === 'club' && !result && !error);
  const refund = async (receipt, checks) => {
    const access = { client, event, session, scopeId, expected, ...checks };
    try { return { refund: await processLeagueCancellationRefunds({ receipt, ...access }) }; }
    catch (issue) { return { refundError: issue.message || 'Refund processing could not be confirmed.' }; }
  };
  const confirm = submit => {
    submit.preventDefault();
    if (!ready || !acknowledged) return;
    run(async checks => {
      const receipt = await confirmNativeLeagueCancellation({ client, event, session, scopeId, expected, review, reason, ...checks });
      if (checks.isCurrent()) setConfirmedReceipt(receipt);
      return receipt.kind === 'club' ? refund(receipt, checks) : { receipt };
    });
  };
  const process = () => {
    if (mayProcess) run(checks => refund(confirmed, checks));
  };

  return <dialog ref={bindDialog} className="ap-payment-dialog ap-native-league-cancellation" aria-labelledby={title}
    onCancel={e => { e.preventDefault(); close(); }}>
    <header><div><p>{receipt?.eventName || event.event_name}</p><h2 id={title}>{saved ? 'League cancellation' : 'Review league cancellation'}</h2></div>
      <button type="button" className="ap-icon-button" aria-label="Close league cancellation" disabled={busy} onClick={close}>×</button>
    </header>
    <form onSubmit={confirm}>
      {!receipt && !readError && <p role="status">Checking the league, entries and payments…</p>}
      {receipt && <>
        <p><strong>{receipt.kind === 'club' ? `Club League · Round ${receipt.round}` : 'Team league'}</strong> · Event #{receipt.eventId}</p>
        {review?.state === 'blocked' && <p role="status">{review.reason || 'This league cannot be cancelled through Event Manager.'}</p>}
        {confirmed && <div role="status">
          <h3>League cancelled</h3>
          <p>Saved on <time dateTime={confirmed.cancelledAt}>{timestamp.format(new Date(confirmed.cancelledAt))} SAST</time>.</p>
          {confirmed.reason && <p>{confirmed.reason}</p>}
        </div>}
        {(ready || confirmed) && <ReviewCounts receipt={receipt} />}
        {(ready || confirmed) && receipt.legacyEntries > 0 && <p className="ap-payment-live-note">Contact Finance to review the listed legacy entries and any related payments.</p>}
      </>}
      {ready && <>
        <p>{review.kind === 'club' ? `This cancels the full Club League event and closes registration. Fee processing only covers the unfinished Round ${review.round}. Completed rounds are available in league history.`
          : 'This cancels the full Team league event and closes registration. Review any payments with Finance.'}</p>
        <label>Reason for cancellation (optional)<textarea rows={3} maxLength={500} disabled={busy || Boolean(error)} value={reason}
          onChange={e => { setReason(e.target.value); setAcknowledged(false); }} /></label>
        <label className="ap-cancellation-confirm"><input type="checkbox" checked={acknowledged} disabled={busy || Boolean(error)}
          onChange={e => setAcknowledged(e.target.checked)} /><span>I confirm cancellation of this league event.</span></label>
      </>}
      {confirmed?.kind === 'club' && busy && <p role="status">Processing Club League refunds…</p>}
      {mayProcess && <p>Check for pending refunds on this round’s fees, including payments that settled after cancellation.</p>}
      <RefundProgress result={result} />
      {(readError || error) && <p role="alert">{readError || error}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{ready && !error ? 'Keep league' : 'Done'}</button>
        {ready && <button type="submit" className="ap-danger-button" disabled={busy || !acknowledged || Boolean(error)}>
          {busy ? 'Cancelling league…' : 'Cancel league event'}
        </button>}
        {mayProcess && <button type="button" className="ap-primary" disabled={busy} onClick={process}>Process pending refunds</button>}
      </footer>
    </form>
  </dialog>;
}
