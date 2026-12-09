import { useEffect, useId, useState } from 'react';
import {
  CompetitionReceiptLinksChanged,
  confirmCompetitionReceiptLinks,
  reviewCompetitionReceiptLinks,
} from './calendarCompetitionHandover.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';
import './CalendarReceiptLinksDialog.css';

const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const number = new Intl.NumberFormat('en-ZA');
const receiptLabel = count => `${number.format(count)} ${count === 1 ? 'receipt' : 'receipts'}`;

function ReceiptRows({ links, selected, onToggle, busy }) {
  return <ul className="cw-receipt-list" aria-label={onToggle ? 'Existing receipts available to link' : 'Linked receipts'}>
    {links.map(link => {
      const details = <>
        <span className="cw-receipt-person">
          <strong>{link.playerName}</strong>
          <span>{link.divisionName}</span>
          <small>{link.receiptReference}</small>
        </span>
        <strong className="cw-receipt-amount">{money.format(link.amount)}</strong>
      </>;
      return <li key={link.receiptId}>
        {onToggle ? <label className="cw-receipt-option">
          <input type="checkbox" checked={selected.has(link.receiptId)} disabled={busy}
            onChange={event => onToggle(link.receiptId, event.target.checked)} />
          {details}
        </label> : <div className="cw-receipt-linked">{details}</div>}
      </li>;
    })}
  </ul>;
}

export default function CalendarReceiptLinksDialog({
  client, event, session, scopeId, rosterExport, blockedReasons, onAttempt, onClose, onBack, onReviewAgain,
}) {
  const title = useId();
  const expectedUserId = session?.user?.id;
  const [review, setReview] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [loadError, setLoadError] = useState('');
  const { bindDialog, busy, error, result, close, run } = useEventOperation({ client, event, session, scopeId, onClose });

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    const timer = setTimeout(() => {
      controller.abort();
      setLoadError('The receipt review timed out. Review the receipts again.');
    }, 25_000);
    reviewCompetitionReceiptLinks({ client, event, expectedUserId, scopeId, rosterExport, signal: controller.signal, isCurrent })
      .then(response => { if (isCurrent()) setReview(response); })
      .catch(issue => { if (isCurrent()) setLoadError(issue.message || 'The receipts could not be reviewed.'); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, event, expectedUserId, scopeId, rosterExport]);

  const current = result || review;
  const complete = current?.state === 'complete';
  const ready = current?.state === 'ready';
  const links = ready ? current.links : [];
  const allSelected = links.length > 0 && selected.size === links.length;
  const canReviewAgain = (complete && (review.moreAvailable || review.links.length > current.linked.length))
    || loadError || error || ['blocked', 'changed'].includes(current?.state);

  function toggleReceipt(receiptId, checked) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(receiptId);
      else next.delete(receiptId);
      return next;
    });
  }

  function confirm(submitEvent) {
    submitEvent.preventDefault();
    if (!ready || selected.size === 0) return;
    const receiptIds = links.filter(link => selected.has(link.receiptId)).map(link => link.receiptId);
    run(async checks => {
      try {
        return await confirmCompetitionReceiptLinks({ client, event, expectedUserId, scopeId, review, receiptIds, rosterExport, ...checks,
          onAttempt: () => { onAttempt(); checks.onAttempt(); } });
      } catch (issue) {
        if (issue instanceof CompetitionReceiptLinksChanged) return { state: 'changed', message: issue.message };
        throw issue;
      }
    });
  }

  return <dialog ref={bindDialog} className="ap-payment-dialog cw-receipt-links" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>Review receipt links</h2></div>
      <button type="button" className="ap-icon-button" aria-label="Close receipt review" disabled={busy} onClick={close}>×</button>
    </header>
    <form onSubmit={confirm}>
      {!current && !loadError && <p role="status">Checking existing receipts and paid 4M entries…</p>}
      {ready && <>
        <p>Link original manual receipts to their matching paid 4M entries. Receipt amounts and references stay the same.</p>
        {links.length ? <>
          {links.length > 1 && <div className="cw-receipt-selection">
            <p role="status">{receiptLabel(selected.size)} selected</p>
            <button type="button" className="ap-secondary" disabled={busy || Boolean(error)}
              onClick={() => setSelected(new Set(allSelected ? [] : links.map(link => link.receiptId)))}>
              {allSelected ? 'Clear selection' : 'Select all'}
            </button>
          </div>}
          <ReceiptRows links={links} selected={selected} onToggle={toggleReceipt} busy={busy || Boolean(error)} />
          {current.moreAvailable && <p>Showing the first {receiptLabel(links.length)}. Review the next receipts after saving these links.</p>}
        </> : <p role="status">There are no exact receipt links ready to confirm.</p>}
        <p className="ap-payment-live-note">Unmatched receipts stay in payment review.</p>
      </>}
      {current?.state === 'blocked' && <p role="status">{blockedReasons[current.reason] || '4M could not verify receipt links for this tournament.'}</p>}
      {current?.state === 'changed' && <p role="alert">{current.message}</p>}
      {complete && <>
        <p role="status">{receiptLabel(current.linked.length)} linked to paid 4M entries.</p>
        <ReceiptRows links={current.linked} />
      </>}
      {(loadError || error) && <p role="alert">{loadError || error}</p>}
      <footer>
        <button type="button" className={complete ? 'ap-primary' : 'ap-secondary'} disabled={busy} onClick={onBack}>
          {complete ? 'Recheck handover' : 'Back to handover'}
        </button>
        {canReviewAgain && <button type="button" className="ap-secondary" onClick={onReviewAgain}>
          {complete ? 'Review more receipts' : 'Review again'}
        </button>}
        {links.length > 0 && <button type="submit" className="ap-primary" disabled={!selected.size || busy || Boolean(error)}>
          {busy ? 'Linking receipts…' : selected.size ? `Link ${receiptLabel(selected.size)}` : 'Link selected receipts'}
        </button>}
      </footer>
    </form>
  </dialog>;
}
