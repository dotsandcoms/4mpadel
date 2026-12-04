import { useEffect, useId, useState } from 'react';
import {
  CompetitionPaidPairsChanged, CompetitionPaidPairsUnconfirmed, confirmCompetitionPaidPairs, paidPairKey, reviewCompetitionPaidPairs,
} from './calendarCompetitionHandover.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';
import './CalendarReceiptLinksDialog.css';

const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const pairLabel = count => `${count} ${count === 1 ? 'pair' : 'pairs'}`;
const canRetryPaidPairs = error => error instanceof CompetitionPaidPairsUnconfirmed;

function PairReview({ pair, selected, disabled, onSelect }) {
  const key = paidPairKey(pair);
  return <li>
    <label className="cw-receipt-option cw-paid-pair-option">
      <input type="checkbox" checked={selected} disabled={disabled} onChange={event => onSelect(key, event.target.checked)} />
      <span className="cw-receipt-person">
        <strong>{pair.divisionName}</strong>
        {pair.players.map((name, index) => {
          const payment = pair.payments[index];
          const paid = payment.status === 'paid';
          return <span className="cw-paid-pair-member" key={index}>
            <strong>{name}</strong>
            <span className={`ap-status ap-status--${paid ? 'positive' : 'warning'}`}>
              {paid ? `Paid · ${currency.format(payment.amount)}` : 'Payment pending'}
            </span>
            {paid && <small>{payment.receiptReference}</small>}
          </span>;
        })}
      </span>
    </label>
  </li>;
}

export default function CalendarPaidPairsDialog({
  client, event, session, scopeId, rosterExport, blockedReasons, onAttempt, onClose, onBack, onReviewAgain,
}) {
  const title = useId();
  const expectedUserId = session?.user?.id;
  const [review, setReview] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const { bindDialog, busy, error, result, close, run, retry } = useEventOperation({
    client, event, session, scopeId, onClose, canRetryError: canRetryPaidPairs,
  });

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    const timer = setTimeout(() => {
      controller.abort();
      setLoadError('The paid pair review timed out. Try again.');
    }, 25_000);
    reviewCompetitionPaidPairs({ client, event, expectedUserId, scopeId, rosterExport, signal: controller.signal, isCurrent })
      .then(response => { if (isCurrent()) setReview(response); })
      .catch(issue => { if (isCurrent()) setLoadError(issue.message || 'The paid pairs could not be reviewed.'); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, event, expectedUserId, scopeId, rosterExport]);

  const current = result || review;
  const complete = current?.state === 'complete';
  const pairs = current?.state === 'ready' ? current.entries : [];
  const allSelected = pairs.length > 0 && selected.size === pairs.length;
  const canReviewAgain = !retry && ((complete && current.remaining > 0)
    || loadError || error || ['blocked', 'changed'].includes(current?.state));
  const confirmLabel = selected.size ? `Bring ${pairLabel(selected.size)} into 4M` : 'Bring selected pairs into 4M';

  function toggle(key, checked) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }
  function confirm(submitEvent) {
    submitEvent.preventDefault();
    if (busy || error || pairs.length === 0 || selected.size === 0) return;
    const selectedPairs = pairs.filter(pair => selected.has(paidPairKey(pair)));
    run(async checks => {
      try {
        return await confirmCompetitionPaidPairs({ client, event, expectedUserId, scopeId, review, pairs: selectedPairs, rosterExport, ...checks,
          onAttempt: () => { onAttempt(); checks.onAttempt(); } });
      } catch (issue) {
        if (issue instanceof CompetitionPaidPairsChanged) return { state: 'changed', message: issue.message };
        throw issue;
      }
    });
  }

  return <dialog ref={bindDialog} className="ap-payment-dialog cw-receipt-links" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>Review paid pairs</h2></div>
      <button type="button" className="ap-icon-button" aria-label="Close paid pair review" disabled={busy} onClick={close}>×</button>
    </header>
    <form onSubmit={confirm}>
      {!current && !loadError && <p role="status">Checking registered pairs and their existing receipts…</p>}
      {current?.state === 'ready' && <>
        <p>Bring selected pairs into 4M with their recorded payment status. Verified manual receipts keep their original amounts and references.</p>
        {pairs.length ? <>
          {pairs.length > 1 && <div className="cw-receipt-selection">
            <p role="status">{pairLabel(selected.size)} selected</p>
            <button type="button" className="ap-secondary" disabled={busy || Boolean(error)}
              onClick={() => setSelected(new Set(allSelected ? [] : pairs.map(paidPairKey)))}>
              {allSelected ? 'Clear selection' : 'Select all'}
            </button>
          </div>}
          <ul className="cw-receipt-list" aria-label="Pairs ready to bring into 4M">
            {pairs.map(pair => <PairReview key={paidPairKey(pair)} pair={pair} onSelect={toggle}
              selected={selected.has(paidPairKey(pair))} disabled={busy || Boolean(error)} />)}
          </ul>
          {current.moreAvailable && <p>Showing the first {pairLabel(pairs.length)}. Review more pairs after saving this group.</p>}
        </> : <p role="status">There are no additional pairs with verified manual receipts ready to transfer.</p>}
        <p className="ap-payment-live-note">Pending payments stay pending. Pairs with unresolved receipts stay in payment review.</p>
      </>}
      {current?.state === 'blocked' && <p role="status">{blockedReasons[current.reason] || '4M could not verify paid pairs for this tournament.'}</p>}
      {current?.state === 'changed' && <p role="alert">{current.message}</p>}
      {complete && <p role="status">{pairLabel(current.transferred)} added to 4M.
        {current.remaining > 0 && <> {pairLabel(current.remaining)} still ready to review.</>}
      </p>}
      {(loadError || error) && <p role="alert">{loadError || error}</p>}
      <footer>
        <button type="button" className={complete ? 'ap-primary' : 'ap-secondary'} disabled={busy} onClick={onBack}>
          {complete ? 'Recheck handover' : 'Back to handover'}
        </button>
        {canReviewAgain && <button type="button" className="ap-secondary" onClick={onReviewAgain}>
          {complete ? 'Review more pairs' : 'Review again'}
        </button>}
        {pairs.length > 0 && <button type={retry ? 'button' : 'submit'} className="ap-primary" onClick={retry || undefined}
          disabled={busy || (!retry && (!selected.size || Boolean(error)))}>
          {busy ? 'Adding pairs…' : retry ? 'Retry selected pairs' : confirmLabel}
        </button>}
      </footer>
    </form>
  </dialog>;
}
