import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import EventPlayerSearch from './EventPlayerSearch.jsx';
import { hostDirectoryInviteDelivery, HostDirectoryInviteUnconfirmed, saveHostDirectoryInvite, searchHostDirectoryInvitePlayers } from './hostDirectoryInvite.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const canRetry = error => error instanceof HostDirectoryInviteUnconfirmed;

function InvitationDelivery({ client, event, session, scopeId, receipt, newlySaved }) {
  const current = useRef(null);
  const [delivery, setDelivery] = useState('loading');
  const update = useCallback(async send => {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const signal = controller.signal;
    setDelivery('loading');
    const timer = setTimeout(() => {
      if (current.current !== controller) return;
      current.current = null;
      controller.abort();
      setDelivery('unknown');
    }, 16000);
    try {
      const state = await hostDirectoryInviteDelivery({ client, event, session, scopeId, signal }, receipt, send);
      if (!signal.aborted) setDelivery(state);
    } catch {
      if (!signal.aborted) setDelivery('unknown');
    } finally {
      clearTimeout(timer);
      if (current.current === controller) current.current = null;
    }
  }, [client, event, session, scopeId, receipt]);
  useEffect(() => {
    void update(newlySaved);
    return () => { current.current?.abort(); current.current = null; };
  }, [update, newlySaved]);

  if (delivery === 'loading') return <p role="status">Checking the invitation email…</p>;
  if (delivery === 'sent') return <p role="status">Invitation email accepted by the provider.</p>;
  if (delivery === 'simulated') return <p role="status">Invitation recorded in the rehearsal. Email delivery is disabled here.</p>;
  if (delivery === 'needs_review') return <p role="alert">The partner was added. Support needs to check the email status.</p>;
  return <div>
    <p role="status">{delivery === 'pending' ? 'The invitation email is pending.' : '4M could not verify the email status.'}</p>
    <button type="button" className="ap-secondary" onClick={() => update(true)}>Check and retry email</button>
  </div>;
}

export default function HostDirectoryInviteDialog({ client, event, session, scopeId, registration, division, savedInvitation, onClose }) {
  const titleId = useId(), phaseHeading = useRef(null), pendingReview = useRef(null);
  const [profile, setProfile] = useState(null);
  const [review, setReview] = useState(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const { bindDialog, busy, error, result, close, run, retry } = useEventOperation({
    client, event, session, scopeId, onClose, canRetryError: canRetry,
  });
  const saved = result || savedInvitation;
  const search = useCallback((query, signal) => searchHostDirectoryInvitePlayers({
    client, event, session, scopeId, registration, signal,
  }, query), [client, event, session, scopeId, registration]);
  useEffect(() => () => pendingReview.current?.abort(), []);
  useEffect(() => { if (review || saved) phaseHeading.current?.focus(); }, [review, saved]);

  function selectPlayer(next) {
    setProfile(next);
    setReview(null);
    setReviewError('');
  }
  async function submit(e) {
    e.preventDefault();
    if (!profile || saved || busy || error || pendingReview.current) return;
    const context = { client, event, session, scopeId, registration, profile, division };
    if (review) {
      run(checks => saveHostDirectoryInvite({ ...context, ...checks }, review));
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    pendingReview.current = controller;
    setReviewing(true);
    setReviewError('');
    const timer = setTimeout(() => {
      if (pendingReview.current !== controller) return;
      pendingReview.current = null;
      controller.abort();
      setReviewing(false);
      setReviewError('The invitation review took too long. Try again.');
    }, 15000);
    try {
      const prepared = await saveHostDirectoryInvite({ ...context, signal });
      if (!signal.aborted) setReview(prepared);
    } catch (failure) {
      if (!signal.aborted) setReviewError(failure.message || 'The invitation could not be reviewed.');
    } finally {
      clearTimeout(timer);
      if (pendingReview.current === controller) {
        pendingReview.current = null;
        setReviewing(false);
      }
    }
  }

  return <dialog ref={bindDialog} className="ap-payment-dialog ap-pair-dialog" aria-labelledby={titleId} onCancel={e => { e.preventDefault(); close(); }}>
    <header><div><p>{event.event_name || event.name}</p><h2 id={titleId}>Partner invitation</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} onClick={close} aria-label="Close partner invitation"><X size={20} aria-hidden="true" /></button>
    </header>
    <form onSubmit={submit}>
      {saved || review ? <>
        <section className="ap-payment-person">
          <h3 ref={phaseHeading} tabIndex={-1}>{saved ? 'Partner entry saved' : 'Review partner invitation'}</h3>
          <strong>{(saved || review).playerName} / {(saved || review).invitedPlayerName}</strong>
          <span>{(saved || review).division}</span>
          <div className="ap-payment-amount">{(saved || review).amountCents ? 'Partner fee · ' + currency.format((saved || review).amountCents / 100) : 'Free entry'}</div>
        </section>
        {saved ? <InvitationDelivery {...{ client, event, session, scopeId }} receipt={saved} newlySaved={Boolean(result)} />
          : <p>Confirm to add the partner to this division and send their invitation. The email includes a link to their 4M entry.</p>}
      </> : <>
        <div className="ap-payment-person"><strong>{registration.full_name || registration.name}</strong><span>{division.name}</span></div>
        <EventPlayerSearch selected={profile} onSelect={selectPlayer} search={search} disabled={reviewing} maxLength={120} placeholder="Search the 4M player directory…" />
      </>}
      {reviewing && <p role="status">Checking player availability and entry fee…</p>}
      {(reviewError || error) && <p role="alert">{reviewError || error}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{saved ? 'Done' : 'Cancel'}</button>
        {review && !saved && !error && <button type="button" className="ap-secondary" disabled={busy} onClick={() => setReview(null)}>Back</button>}
        {retry && <button type="button" className="ap-primary" disabled={busy} onClick={retry}>Check and retry invitation</button>}
        {!saved && !error && <button type="submit" className="ap-primary" disabled={!profile || reviewing || busy}>
          {busy ? 'Saving…' : review ? 'Confirm invitation' : 'Review invitation'}
        </button>}
      </footer>
    </form>
  </dialog>;
}
