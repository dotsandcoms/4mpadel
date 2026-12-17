import React, { useId, useState } from 'react';
import { southAfricanToday } from '../../utils/licenseReporting.js';
import { saveStatementPayout } from './payoutOperations.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const money = value => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(value);

export function EventInterimPayoutForm({ disabled, onReview, maxAmount, hidden = false }) {
    const [amount, setAmount] = useState(String(maxAmount ?? ''));
    const [paidAt, setPaidAt] = useState(southAfricanToday);
    const [note, setNote] = useState('');
    const value = Number(amount.replace(',', '.'));
    const valid = /^\d+(?:[.,]\d{1,2})?$/.test(amount) && value > 0 && Number.isSafeInteger(Math.round(value * 100));
    const submit = e => {
        e.preventDefault();
        if (valid && !disabled) onReview({ amount: value, paidAt, note: note.trim() });
    };

    if (hidden) return null;
    return <form className="ap-record-payout" aria-label="Record payment to organiser" onSubmit={submit}>
        <p>Record a payment already made to the organiser. This won’t send money.</p>
        <label>Amount (R)
            <input required type={maxAmount == null ? 'text' : 'number'} min="0.01" step="0.01" max={maxAmount}
                inputMode="decimal" placeholder="0,00" value={amount} aria-invalid={!!amount && !valid}
                onChange={e => setAmount(e.target.value)} />
        </label>
        <label>Date paid
            <input required type="date" value={paidAt} max={southAfricanToday()} onChange={e => setPaidAt(e.target.value)} />
        </label>
        {amount && !valid && <p role="alert">Enter a positive amount with up to two decimal places.</p>}
        <label>Note (optional)
            <input maxLength={2000} value={note} onChange={e => setNote(e.target.value)} />
        </label>
        <button type="submit" className="ap-primary" disabled={disabled || !valid || !paidAt}>Review payment</button>
    </form>;
}

export default function EventInterimPayoutDialog({ client, session, scopeId, event, maxAmount, balance = maxAmount, payout, draft, onClose }) {
    const titleId = useId();
    const [entered, setEntered] = useState(null);
    const review = payout ? { amount: Number(payout.amount), paidAt: payout.paid_at, note: payout.note } : draft || entered;
    const newBalance = (Math.round(balance * 100) + (payout ? 1 : -1) * Math.round((review?.amount ?? 0) * 100)) / 100;
    const { bindDialog, close, run, busy, error, result } = useEventOperation({
        client, session, scopeId, event, onClose,
        onSaved: maxAmount == null ? () => onClose({ refresh: true, saved: true }) : undefined,
    });
    const submit = e => {
        e.preventDefault();
        const action = payout ? { kind: 'remove_interim', input: { recordId: payout.id } } : { kind: 'record_interim', input: review };
        run(checks => saveStatementPayout({ client, session, scopeId, event, action, ...checks }));
    };

    return <dialog ref={bindDialog} className="ap-payment-dialog ap-interim-payment-dialog" aria-labelledby={titleId}
        onCancel={e => { e.preventDefault(); close(); }}>
        <header><div><p>{event.event_name}</p><h2 id={titleId}>{payout ? 'Remove recorded payment' : review ? 'Review payment to organiser' : 'Record organiser payment'}</h2></div>
            <button type="button" className="ap-icon-button" onClick={close} disabled={busy} aria-label="Close payment review">×</button></header>
        {maxAmount != null && <EventInterimPayoutForm maxAmount={maxAmount} hidden={Boolean(review)}
            disabled={busy} onReview={setEntered} />}
        {result ? <form onSubmit={e => { e.preventDefault(); close(); }}>
            <p role="status">Organiser payment recorded.</p>
            <footer><button type="submit" className="ap-secondary">Done</button></footer>
        </form> : review && <form onSubmit={submit}>
            <div className="ap-payment-person"><strong>{money(review.amount)}</strong>
                {review.paidAt && <span>Date paid {review.paidAt}</span>}
                {review.note && <span>{review.note}</span>}
            </div>
            <p>{payout ? 'This removes the record only. It won’t reverse the transfer.' : 'Confirm that you already paid this amount. This won’t send money.'}</p>
            <p className="ap-payment-amount">New balance due from 4M {money(newBalance)}</p>
            {newBalance < 0 && <p role="alert">The organiser will be overpaid by {money(-newBalance)}.</p>}
            {error && <p role="alert">{error}</p>}
            <footer>
                <button type="button" className="ap-secondary" disabled={busy} onClick={entered && !error ? () => setEntered(null) : close}>{error ? 'Close' : payout ? 'Cancel' : 'Edit details'}</button>
                <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>
                    {busy ? 'Saving…' : payout ? 'Confirm removal' : 'Confirm payment'}
                </button>
            </footer>
        </form>}
    </dialog>;
}
