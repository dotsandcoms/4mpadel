import SearchableDropdown from "../../components/SearchableDropdown";
import React, { useEffect, useId, useRef, useState } from 'react';
import { saveEventMove } from './saveEventMove';
import { resolveRegistrationDivision } from '../../utils/registrationDivision.js';
import { confirmHostDivisionMove, reviewHostDivisionMove } from './hostDivisionMove.js';
import { sendHostDivisionMoveNotices } from './hostDivisionMoveNotices.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

export default function EventMoveDialog({ event, team, stayingPlayer, divisions, client, session, scopeId, onClose, save = saveEventMove }) {
  const dialog = useRef(null), lock = useRef(false), attempted = useRef(false), title = useId();
  const [targetId, setTargetId] = useState(''), [busy, setBusy] = useState(false), [done, setDone] = useState(false), [error, setError] = useState('');
  const source = resolveRegistrationDivision(team[0], divisions);
  const target = divisions.find(row => String(row.id) === targetId);
  const close = () => { if (!lock.current) onClose({ refresh: attempted.current }); };
  useEffect(() => { const node = dialog.current, trigger = document.activeElement, overflow = document.body.style.overflow; node.showModal(); document.body.style.overflow = 'hidden'; return () => { node.close(); document.body.style.overflow = overflow; if (trigger?.isConnected) trigger.focus(); }; }, []);
  async function submit(e) {
    e.preventDefault(); if (!target || lock.current || attempted.current) return;
    lock.current = true; attempted.current = true; setBusy(true);
    try {
      const expectedFees = { source: Number(source?.entry_fee || 0), target: Number(target.entry_fee || 0) };
      await save({ event, team, targetId, stayingPlayer, expectedFees, client, session, scopeId });
      setDone(true);
    } catch (err) {
      setError(err.message || 'The move could not be verified. Close and refresh the event before retrying.');
    }
    finally { lock.current = false; setBusy(false); }
  }
  return <dialog ref={dialog} className="ap-payment-dialog" aria-labelledby={title} onCancel={e => { e.preventDefault(); close(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>{stayingPlayer ? 'Move one player' : team.length > 1 ? 'Move whole team' : 'Move player'}</h2></div><button type="button" disabled={busy} onClick={close} aria-label="Close move dialog">×</button></header>
    <form onSubmit={submit}>
      <div className="ap-payment-person">
        <strong>{team.map(row => row.full_name || row.email).join(' / ')}</strong>
        <span>{stayingPlayer ? 'Moving from' : 'From'} {team[0].division}</span>
      </div>
      {stayingPlayer && <div className="ap-payment-person">
        <strong>{stayingPlayer.full_name || stayingPlayer.email}</strong>
        <span>Stays in {stayingPlayer.division}</span>
      </div>}
      {done ? <p role="status">{stayingPlayer ? `${team[0].full_name || team[0].email} moved to ${target.name}.` : 'Entries moved.'} Close to refresh the event.</p> : <>
        <label>New division<SearchableDropdown required disabled={busy || Boolean(error)} value={targetId} onChange={e => setTargetId(e.target.value)}><option value="">Select a division</option>{divisions.filter(row => row.is_active !== false && row.id !== source?.id && row.name !== team[0].division).map(row => <option key={row.id} value={row.id}>{row.name} · R {Number(row.entry_fee || 0)}</option>)}</SearchableDropdown></label>
        {target && <p>The new entry fee is R {Number(target.entry_fee || 0)} per player. A higher fee requires a balance review. Contact the organiser about any refund for a lower fee.</p>}
        <p className="ap-payment-live-note">{stayingPlayer
          ? 'This unpairs the team and emails the player who moves.'
          : `Confirming changes live registrations and sends division-change emails. ${team.length > 1 ? 'Both players stay paired.' : 'The existing pairing is cleared.'}`} Duplicate entries are checked before moving.</p>
        {error && <p role="alert">{error}</p>}
      </>}
      <footer><button type="button" className="ap-secondary" disabled={busy} onClick={close}>{done ? 'Done' : 'Cancel'}</button>{!done && <button className="ap-primary" disabled={!target || busy || Boolean(error)}>{busy ? 'Moving…' : stayingPlayer ? 'Confirm player move' : 'Confirm move'}</button>}</footer>
    </form>
  </dialog>;
}

const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const displayPayment = value => value ? value.replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase()) : 'Not recorded';

export function HostDivisionMoveDialog({ client, event, session, scopeId, team, source, targets, onClose }) {
  const title = useId(), reviewHeading = useRef(null), resultHeading = useRef(null), targetSelect = useRef(null), read = useRef(null);
  const [targetId, setTargetId] = useState('');
  const [review, setReview] = useState(null), [reviewError, setReviewError] = useState(''), [reviewing, setReviewing] = useState(false);
  const { bindDialog, busy, error, result, close, run } = useEventOperation({ client, event, session, scopeId, onClose });
  const target = targets.find(item => String(item.id) === targetId);
  useEffect(() => () => read.current?.abort(), []);
  useEffect(() => { if (review) reviewHeading.current?.focus(); }, [review]);
  useEffect(() => { if (result) resultHeading.current?.focus(); }, [result]);
  const submit = async submitEvent => {
    submitEvent.preventDefault();
    if (!target || read.current || result) return;
    const access = { client, event, session, scopeId, source, team, target };
    if (review) {
      run(checks => confirmHostDivisionMove({ ...access, review, ...checks }));
      return;
    }
    const controller = new AbortController();
    read.current = controller;
    setReviewing(true);
    setReviewError('');
    const isCurrent = () => read.current === controller && !controller.signal.aborted;
    const timer = setTimeout(() => {
      if (!isCurrent()) return;
      controller.abort();
      read.current = null;
      setReviewing(false);
      setReviewError('The division move review timed out. Try reviewing again.');
    }, 25_000);
    try {
      const confirmed = await reviewHostDivisionMove({ ...access, isCurrent, signal: controller.signal });
      if (isCurrent()) setReview(confirmed);
    } catch (issue) {
      if (isCurrent()) setReviewError(issue.message || 'The division move could not be reviewed.');
    } finally {
      clearTimeout(timer);
      if (isCurrent()) { read.current = null; setReviewing(false); }
    }
  };
  const dismiss = () => {
    read.current?.abort();
    close();
  };

  return <dialog ref={bindDialog} className="ap-payment-dialog ap-host-division-move" aria-labelledby={title}
    onCancel={e => { e.preventDefault(); dismiss(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>{team.length > 1 ? 'Move whole team' : 'Move player'}</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} onClick={dismiss} aria-label="Close move dialog">×</button>
    </header>
    <form onSubmit={submit}>
      <div className="ap-payment-person"><strong>{team.map(row => row.full_name || row.email).join(' / ')}</strong><span>From {source.name}</span></div>
      {result ? <>
        <p role="status" ref={resultHeading} tabIndex={-1}>Entries moved to {result.target.name}.</p>
        <HostMoveNotices client={client} receipt={result} />
      </> : review ? <>
        <section aria-label="Reviewed division move">
          <h3 ref={reviewHeading} tabIndex={-1}>Review division and fees</h3>
          <dl className="ap-details-list">
            <div><dt>{review.source.name}</dt><dd>{money.format(review.source.feeCents / 100)} per player</dd></div>
            <div><dt>{review.target.name}</dt><dd>{money.format(review.target.feeCents / 100)} per player</dd></div>
          </dl>
          <dl className="ap-details-list" aria-label="Reviewed payment status">
            {review.entries.map(entry => <div key={entry.id}><dt>{entry.name}</dt><dd>{displayPayment(entry.paymentStatus)}
              {entry.paymentStatus !== entry.nextPaymentStatus && ` → ${displayPayment(entry.nextPaymentStatus)}`}</dd></div>)}
          </dl>
          {review.entries.some(entry => entry.paymentStatus === 'paid' && entry.nextPaymentStatus === 'pending') &&
            <p className="ap-payment-live-note">Players can pay a verified balance from the event page. Finance reviews balances without a verified payment.</p>}
        </section>
        <p className="ap-payment-live-note">{team.length > 1 && 'Both entries move together. '}
          Confirming moves the reviewed entries and queues a division-change notice. The organiser handles any refund separately.</p>
        <p className="ap-payment-live-note">If either division has a private draw, regenerate it before publishing.</p>
      </> : <label>New division<SearchableDropdown ref={targetSelect} required disabled={reviewing} value={targetId} onChange={e => {
        setTargetId(e.target.value); setReviewError('');
      }}><option value="">Select a division</option>{targets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</SearchableDropdown></label>}
      {reviewing && <p role="status">Checking the entries, division and fees…</p>}
      {(reviewError || error) && <p role="alert">{reviewError || error}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={dismiss}>{result || error ? 'Done' : 'Cancel'}</button>
        {review && !result && !error && <button type="button" className="ap-secondary" disabled={busy} onClick={() => {
          setReview(null);
          requestAnimationFrame(() => targetSelect.current?.focus());
        }}>Change division</button>}
        {!result && !error && <button type="submit" className="ap-primary" disabled={!target || reviewing || busy}>
          {review ? (busy ? 'Moving…' : 'Confirm move') : 'Review move'}
        </button>}
      </footer>
    </form>
  </dialog>;
}

function HostMoveNotices({ client, receipt }) {
  const controller = useRef(null);
  const [progress, setProgress] = useState({ loading: true });
  const { eventId, organisationId, reviewToken } = receipt;
  const send = React.useCallback(async () => {
    if (controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setProgress({ loading: true });
    try {
      const response = await sendHostDivisionMoveNotices({ client, eventId, organisationId, reviewToken, signal: active.signal });
      if (!active.signal.aborted) setProgress(response);
    } catch {
      if (!active.signal.aborted) setProgress({ failed: true });
    } finally {
      if (controller.current === active) controller.current = null;
    }
  }, [client, eventId, organisationId, reviewToken]);
  useEffect(() => {
    void send();
    return () => { controller.current?.abort(); controller.current = null; };
  }, [send]);

  if (progress.loading) return <p role="status">Sending division-change email…</p>;
  if (progress.failed || progress.pending > 0) return <div>
    <p role="alert">The move was saved. {progress.pending > 0 ? `${progress.pending} ${progress.pending === 1 ? 'email is' : 'emails are'} pending.`
      : 'Email delivery could not be confirmed.'}</p>
    <button type="button" className="ap-secondary" onClick={send}>Retry email</button>
  </div>;
  return progress.accepted > 0 ? <p role="status">Division-change email accepted by the provider.</p> : null;
}
