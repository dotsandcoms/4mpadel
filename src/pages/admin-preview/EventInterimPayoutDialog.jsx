import React, { useId, useState } from 'react';
import { southAfricanToday } from '../../utils/licenseReporting.js';
import { saveStatementPayout } from './payoutOperations.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const money = value => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(value);

export default function EventInterimPayoutDialog({ client, session, scopeId, event, payout, maxAmount, onClose }) {
    const titleId = useId();
    const [draft, setDraft] = useState({ amount: maxAmount ?? '', paidAt: southAfricanToday(), note: '' });
    const [review, setReview] = useState(payout ? { amount: Number(payout.amount), paidAt: payout.paid_at, note: payout.note } : null);
    const { bindDialog, close, run, result, busy, error } = useEventOperation({ client, session, scopeId, event, onClose });
    const title = payout ? 'Remove recorded payment' : review ? 'Review interim payment' : 'Record interim payment';
    const submit = submitEvent => {
        submitEvent.preventDefault();
        if (!review) {
            setReview({ ...draft, amount: Number(draft.amount), note: draft.note.trim() });
            return;
        }
        const action = payout ? { kind: 'remove_interim', input: { recordId: payout.id } } : { kind: 'record_interim', input: review };
        run(checks => saveStatementPayout({ client, session, scopeId, event, action, ...checks }));
    };
    return <dialog ref={bindDialog} className="ap-payment-dialog ap-interim-payment-dialog" aria-labelledby={titleId}
        onCancel={cancelEvent => { cancelEvent.preventDefault(); close(); }}>
        <header><div><p>{event.event_name}</p><h2 id={titleId}>{title}</h2></div>
            <button type="button" className="ap-icon-button" onClick={close} disabled={busy} aria-label="Close interim payment review">×</button></header>
        <form onSubmit={submit}>
            {result ? <p role="status">{payout ? 'Interim payment removed.' : 'Interim payment recorded.'}</p> : review ? <>
                <div className="ap-payment-person"><strong>{money(review.amount)}</strong>
                    {review.paidAt && <span>Date paid {review.paidAt}</span>}
                    {review.note && <span>{review.note}</span>}</div>
                <p>{payout ? 'Removing this record recalculates the organiser’s balance.' : 'Record this completed transfer in the organiser’s balance.'}</p>
                {error && <p role="alert">{error}</p>}
            </> : <>
                <p>Enter the details of a payment already made to the organiser.</p>
                <label>Amount (R)<input required type="number" min="0.01" max={maxAmount} step="0.01" value={draft.amount}
                    onChange={change => setDraft({ ...draft, amount: change.target.value })} /></label>
                <label>Date paid<input required type="date" value={draft.paidAt}
                    onChange={change => setDraft({ ...draft, paidAt: change.target.value })} /></label>
                <label>Payment note (optional)<textarea maxLength={2000} value={draft.note}
                    onChange={change => setDraft({ ...draft, note: change.target.value })} /></label>
            </>}
            <footer>
                {review && !payout && !result && !error && <button type="button" className="ap-secondary" disabled={busy} onClick={() => setReview(null)}>Edit details</button>}
                <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result ? 'Done' : 'Cancel'}</button>
                {!result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>
                    {busy ? 'Saving…' : payout ? 'Confirm removal' : review ? 'Confirm interim payment' : 'Review payment'}
                </button>}
            </footer>
        </form>
    </dialog>;
}
