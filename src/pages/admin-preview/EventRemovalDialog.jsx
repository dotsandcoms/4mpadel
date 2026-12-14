import SearchableDropdown from "../../components/SearchableDropdown";
import React, { useEffect, useId, useRef, useState } from 'react';
import { confirmHostEntryWithdrawal, HostEntryWithdrawalUnconfirmed, reviewHostEntryWithdrawal, saveEventRemoval } from './saveEventRemoval';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

export default function EventRemovalDialog({ event, team, onClose, save = saveEventRemoval }) {
  const dialog = useRef(null), lock = useRef(false), attempted = useRef(false), title = useId();
  const [mode, setMode] = useState(''), [busy, setBusy] = useState(false), [done, setDone] = useState(false), [error, setError] = useState('');
  const close = () => { if (!lock.current) onClose({ refresh: attempted.current }); };
  const [warnings, setWarnings] = useState([]);
  useEffect(() => { const node = dialog.current, trigger = document.activeElement, overflow = document.body.style.overflow; node.showModal(); document.body.style.overflow = 'hidden'; return () => { node.close(); document.body.style.overflow = overflow; if (trigger?.isConnected) trigger.focus(); }; }, []);
  async function submit(e) {
    e.preventDefault(); if (!mode || lock.current || attempted.current) return;
    lock.current = true; attempted.current = true; setBusy(true);
    try { const result = await save({ event, team, mode }); setWarnings(result?.warnings || []); setDone(true); }
    catch (err) { setError(`${err.message || 'Removal failed.'} Some entries or refunds may already have changed. Close and review the refreshed event before trying again.`); }
    finally { lock.current = false; setBusy(false); }
  }
  return <dialog ref={dialog} className="ap-payment-dialog" aria-labelledby={title} onCancel={e => { e.preventDefault(); close(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>Remove {team.length > 1 ? 'whole team' : 'player'}</h2></div><button type="button" disabled={busy} onClick={close} aria-label="Close removal dialog">×</button></header>
    <form onSubmit={submit}>
      <div className="ap-payment-person"><strong>{team.map(row => row.full_name || row.email).join(' / ')}</strong><span>{team[0].division} · {team.length} {team.length === 1 ? 'entry' : 'entries'} will be withdrawn</span></div>
      {done ? <div role="status"><p>{warnings.length ? 'Removal processed with refund warnings.' : 'Removal request completed.'} Close to reload the registration and refund status. A submitted gateway refund may still be processing.</p>{warnings.map(warning => <p key={warning} role="alert">{warning}</p>)}</div> : <>
        <label>Refund handling<SearchableDropdown required value={mode} disabled={busy || Boolean(error)} onChange={e => setMode(e.target.value)}><option value="">Choose an option</option><option value="no_refund">Remove without refund</option><option value="refund">Remove and request refund</option><option value="cash_refund">Record offline refund and remove</option></SearchableDropdown></label>
        <p className="ap-payment-live-note">{mode === 'cash_refund' ? 'Only choose this if the refund was handled outside Paystack. This records it as refunded; it does not send money through Paystack.' : mode === 'refund' ? 'The existing refund service determines refundable amounts and processes eligible refunds. This can send money back to the payer.' : 'Removing entries withdraws them from the event. No refund will be requested with the no-refund option.'} This applies to every player listed above.</p>
        {error && <p role="alert">{error}</p>}
      </>}
      <footer><button type="button" className="ap-secondary" disabled={busy} onClick={close}>{done ? 'Done' : 'Cancel'}</button>{!done && <button className="ap-danger-button" disabled={!mode || busy || Boolean(error)}>{busy ? 'Removing…' : 'Confirm removal'}</button>}</footer>
    </form>
  </dialog>;
}

const withdrawalModes = {
  no_refund: { label: 'Withdraw without a refund', note: 'The entries will be withdrawn and their payments will stay as recorded.' },
  cash_refund: { label: 'Record an offline refund', note: 'Choose this only after returning the funds outside 4M. Confirming records the offline refund.' },
  refund: { label: 'Request a Paystack refund', note: '4M will only request refunds against eligible Paystack payments. The provider can take time to return the funds.' },
};
const canRetryWithdrawal = error => error instanceof HostEntryWithdrawalUnconfirmed;
const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const paymentStatus = value => value?.replaceAll('_', ' ').replace(/^./, char => char.toUpperCase()) || 'Not recorded';

function WithdrawalResult({ result, mode, isTeam, heading }) {
  const offline = mode === 'cash_refund';
  return <section className="ap-payment-person">
    <strong ref={heading} tabIndex={-1} role="status">{isTeam ? 'Team withdrawn' : 'Player withdrawn'}</strong>
    {mode === 'no_refund' && <p>Withdrawn without a refund.</p>}
    {result.state === 'processing' && <p role="status">Refund status is processing. Check the entry again before taking any payment action.</p>}
    {(result.state === 'needs_review' || result.needsFollowUp) && <p role="alert">A refund needs Finance review. Refresh the event to check its status.</p>}
    {result.state === 'completed' && mode !== 'no_refund' && <p>{result.totalRefunded > 0
      ? offline ? 'Offline refund recorded · ' + money.format(result.totalRefunded)
        : 'Paystack refund recorded · ' + money.format(result.totalRefunded)
      : 'No refundable payment was recorded.'}</p>}
  </section>;
}

export function HostEntryWithdrawalDialog({ client, event, session, scopeId, team, onClose }) {
  const title = useId(), heading = useRef(null), modeSelect = useRef(null), pendingRead = useRef(null);
  const [mode, setMode] = useState('');
  const [review, setReview] = useState(null), [reviewing, setReviewing] = useState(false), [readError, setReadError] = useState('');
  const operation = useEventOperation({ client, event, session, scopeId, onClose, timeoutMs: 180_000, canRetryError: canRetryWithdrawal });
  const { bindDialog, busy, error, close, run, retry, result } = operation;
  const isTeam = team.length === 2;
  useEffect(() => () => pendingRead.current?.abort(), []);
  useEffect(() => {
    if (review || result) heading.current?.focus();
    else modeSelect.current?.focus();
  }, [review, result]);

  async function submit(eventSubmit) {
    eventSubmit.preventDefault();
    if (!mode || busy || error || result || pendingRead.current) return;
    const context = { client, event, session, scopeId, team, mode };
    if (review) {
      run(checks => confirmHostEntryWithdrawal({ ...context, review, ...checks }));
      return;
    }
    const controller = new AbortController();
    const isCurrent = () => pendingRead.current === controller && !controller.signal.aborted;
    pendingRead.current = controller;
    setReviewing(true);
    setReadError('');
    const timer = setTimeout(() => {
      if (!isCurrent()) return;
      controller.abort();
      pendingRead.current = null;
      setReviewing(false);
      setReadError('The withdrawal review timed out. Try reviewing the entries again.');
    }, 25_000);
    try {
      const checked = await reviewHostEntryWithdrawal({ ...context, signal: controller.signal, isCurrent });
      if (isCurrent()) setReview(checked);
    } catch (issue) {
      if (isCurrent()) setReadError(issue.message || '4M could not review this withdrawal.');
    } finally {
      clearTimeout(timer);
      if (isCurrent()) {
        pendingRead.current = null;
        setReviewing(false);
      }
    }
  }

  function dismiss() {
    pendingRead.current?.abort();
    close();
  }

  return <dialog ref={bindDialog} className="ap-payment-dialog ap-host-withdrawal" aria-labelledby={title}
    onCancel={e => { e.preventDefault(); dismiss(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>{isTeam ? 'Withdraw whole team' : 'Withdraw player'}</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} onClick={dismiss} aria-label="Close withdrawal dialog">×</button>
    </header>
    <form onSubmit={submit}>
      {result ? <WithdrawalResult result={result} mode={mode} isTeam={isTeam} heading={heading} /> : <>
        {!review && <div className="ap-payment-person">
          <strong>{team.map(entry => entry.full_name?.trim() || 'Player').join(' / ')}</strong>
          {team[0]?.division && <span>{team[0].division}</span>}
        </div>}
        {review ? <section className="ap-payment-person">
          <strong ref={heading} tabIndex={-1}>Review withdrawal</strong>
          {review.entries.map(entry => <p key={entry.id}><b>{entry.name}</b> · {entry.division} · {paymentStatus(entry.paymentStatus)}</p>)}
          <p className="ap-payment-amount">{withdrawalModes[mode].label}</p>
          <p>{withdrawalModes[mode].note}</p>
        </section> : <label>Refund handling
          <SearchableDropdown ref={modeSelect} searchable={false} required disabled={reviewing} value={mode} onChange={e => {
            setMode(e.target.value);
            setReadError('');
          }}>
            <option value="">Choose how to handle payment</option>
            {Object.entries(withdrawalModes).map(([id, choice]) => <option key={id} value={id}>{choice.label}</option>)}
          </SearchableDropdown>
        </label>}
        {reviewing && <p role="status">Checking the entries and refund option…</p>}
        {(readError || error) && <p role="alert">{readError || error}</p>}
      </>}
      <footer>
        <button type="button" className="ap-secondary" onClick={dismiss} disabled={busy}>{result ? 'Done' : error ? 'Close' : 'Cancel'}</button>
        {review && !result && !error && <button type="button" className="ap-secondary" disabled={busy} onClick={() => setReview(null)}>Change refund handling</button>}
        {retry && <button type="button" className="ap-primary" disabled={busy} onClick={retry}>Retry same withdrawal</button>}
        {!result && !error && <button type="submit" className={review ? 'ap-danger-button' : 'ap-primary'} disabled={!mode || reviewing || busy}>
          {busy ? 'Withdrawing…' : review ? 'Confirm withdrawal' : 'Review withdrawal'}
        </button>}
      </footer>
    </form>
  </dialog>;
}
