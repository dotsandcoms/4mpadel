import { useEffect, useId, useRef, useState } from 'react';
import { callEntryBalance, canPayReviewedDivisionBalance, checkedEntryBalanceQuote,
    checkedReviewedBalance, entryBalanceCheckoutUrl, entryBalanceReference } from '../hooks/useReviewedDivisionBalances.js';

const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const statusOnlyMessage = 'Your payment attempt was saved. Check its status before paying again.';

async function verifyWebBalance(client, actorId, eventId, reference, signal, registrationId) {
    const response = await callEntryBalance(client, actorId, 'confirm', { reference, eventId, registrationId }, signal);
    if (response.pending === true) return { message: response.message || 'Your payment is awaiting confirmation.' };
    if (response.paid !== true && response.needsReview !== true) throw new Error('The payment status could not be verified.');
    let balance;
    try {
        balance = checkedReviewedBalance(response.balance, registrationId);
    } catch {
        throw new Error('The verified payment did not match this entry.');
    }
    if (String(response.eventId) !== String(eventId) || response.paid === true && !balance.known
        || balance.paymentReference && balance.paymentReference !== reference) throw new Error('The verified payment did not match this entry.');
    if (response.needsReview === true) return { message: response.message || 'Your payment needs review. Contact the organiser before paying again.' };
    return { paid: true, due: balance.due };
}

function paymentConfirmation(due) {
    return due > 0 ? `Payment confirmed. Outstanding balance ${money.format(due)}.` : 'Entry balance paid.';
}

export default function ReviewedDivisionBalances({ client, eventId, actorId, balanceRead, reference,
    registrationEntries = [], showReadStatus = false, onPaymentConfirmed }) {
    const [selected, setSelected] = useState(null);
    const [result, setResult] = useState(null);
    const [retry, setRetry] = useState(0);
    const { refresh } = balanceRead;
    useEffect(() => {
        if (!entryBalanceReference(reference)) return;
        const controller = new AbortController();
        verifyWebBalance(client, actorId, eventId, reference, controller.signal)
            .then(response => {
                if (controller.signal.aborted) return;
                setResult({ reference, retry, ...response });
                if (response.paid) {
                    refresh();
                    void onPaymentConfirmed?.();
                }
            }).catch(issue => {
                if (!controller.signal.aborted) setResult({ reference, retry, error: issue.message });
            });
        return () => controller.abort();
    }, [actorId, client, eventId, onPaymentConfirmed, reference, refresh, retry]);
    const status = result?.reference === reference && result?.retry === retry ? result : null;
    const readStatus = showReadStatus && ['loading', 'unavailable'].includes(balanceRead.status);
    if (!balanceRead.entries.length && !readStatus && !entryBalanceReference(reference) && !selected) return null;

    return <section id="reviewed-division-balance" tabIndex={-1} aria-labelledby="reviewed-division-balance-title"
        className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 id="reviewed-division-balance-title" className="text-base font-semibold text-slate-950">Your entry balance</h2>
        {entryBalanceReference(reference) && (!status ? <p role="status">Checking the return from Paystack…</p>
            : status.paid ? <p role="status">{paymentConfirmation(status.due)}</p>
                : <div className="space-y-2"><p role={status.error ? 'alert' : 'status'}>{status.error || status.message}</p>
                    <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold"
                        onClick={() => setRetry(value => value + 1)}>Check payment status</button></div>)}
        {readStatus && balanceRead.status === 'loading' && <p role="status">Checking your entry balances…</p>}
        {readStatus && balanceRead.status === 'unavailable' && <div className="space-y-2">
            <p role="alert" className="text-sm text-slate-700">Your entry balances could not be checked.</p>
            <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold" onClick={refresh}>Check entry balances again</button>
        </div>}
        {balanceRead.entries.map(balance => <div key={balance.registrationId} className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <div><p className="font-semibold text-slate-950">{registrationEntries.find(entry => entry.id === balance.registrationId)?.division || 'Moved division'}</p>
                <p className="text-sm text-slate-600">{balance.state === 'paid' ? 'Entry balance paid'
                    : balance.state === 'pending' ? 'Payment awaiting confirmation'
                        : balance.state === 'due' && balance.canPayBalance ? 'A balance remains after your original payment'
                            : 'The organiser can check the original payment for this move.'}</p></div>
            {(balance.canPayBalance || balance.state === 'pending') && <button type="button"
                className="min-h-11 rounded-lg bg-slate-950 px-4 text-sm font-semibold text-white"
                onClick={() => setSelected(balance.registrationId)}>{balance.state === 'pending' ? 'Check saved payment' : 'Review balance'}</button>}
        </div>)}
        {selected && <BalanceCheckout key={selected} client={client} actorId={actorId} eventId={eventId}
            registrationId={selected} onClose={() => setSelected(null)} onStatusOnly={refresh} onPaymentConfirmed={() => {
                refresh();
                void onPaymentConfirmed?.();
            }} />}
    </section>;
}

function BalanceCheckout({ client, actorId, eventId, registrationId, onClose, onStatusOnly, onPaymentConfirmed }) {
    const dialog = useRef(null), locked = useRef(false), operation = useRef(null), title = useId();
    const [quote, setQuote] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    const [savedReference, setSavedReference] = useState(null), [message, setMessage] = useState(''), [paid, setPaid] = useState(false);
    const [statusOnly, setStatusOnly] = useState(false);
    useEffect(() => {
        const node = dialog.current, trigger = document.activeElement, controller = new AbortController();
        node.showModal();
        callEntryBalance(client, actorId, 'quote', { registrationId, eventId }, controller.signal)
            .then(response => {
                if (controller.signal.aborted) return;
                const reviewed = checkedEntryBalanceQuote(response.quote, registrationId, eventId);
                const reference = response.reference;
                if ((reference != null && !entryBalanceReference(reference))
                    || (reviewed.paymentReference && reference !== reviewed.paymentReference)) throw new Error('The saved payment did not match this entry. Reopen the review.');
                setQuote(reviewed);
                if (reference) {
                    setSavedReference(reference);
                    const canResume = canPayReviewedDivisionBalance(reviewed)
                        && (!response.authorizationUrl || entryBalanceCheckoutUrl(response.authorizationUrl));
                    setStatusOnly(!canResume);
                    if (!canResume) setMessage(response.message || statusOnlyMessage);
                }
            })
            .catch(issue => { if (!controller.signal.aborted) setError(issue.message); });
        return () => { controller.abort(); operation.current?.abort(); node.close(); if (trigger?.isConnected) trigger.focus(); };
    }, [actorId, client, eventId, registrationId]);
    const close = () => { if (!locked.current) onClose(); };
    const checkSavedPayment = async () => {
        if (locked.current || !savedReference) return;
        const controller = new AbortController();
        operation.current = controller;
        locked.current = true;
        setBusy(true);
        setError('');
        try {
            const result = await verifyWebBalance(client, actorId, eventId, savedReference, controller.signal, registrationId);
            if (result.paid) {
                setPaid(true);
                setMessage(paymentConfirmation(result.due));
                onPaymentConfirmed();
            } else setMessage(result.message);
        } catch (issue) {
            if (!controller.signal.aborted) setError(issue.message);
        } finally {
            locked.current = false;
            if (!controller.signal.aborted) setBusy(false);
        }
    };
    const checkout = async event => {
        event.preventDefault();
        if (locked.current || paid || error || statusOnly || !canPayReviewedDivisionBalance(quote)) return;
        const controller = new AbortController();
        operation.current = controller;
        locked.current = true;
        setBusy(true);
        let attempted = false;
        try {
            const result = await callEntryBalance(client, actorId, 'checkout', {
                registrationId, eventId, acceptedTotal: quote.total, reference: savedReference || undefined,
            }, controller.signal, () => { attempted = true; });
            const confirmed = checkedEntryBalanceQuote(result.quote, registrationId, eventId);
            if (!entryBalanceReference(result.reference) || confirmed.total !== quote.total
                || confirmed.price !== quote.price || confirmed.paid !== quote.paid
                || (savedReference && result.reference !== savedReference)
                || (confirmed.paymentReference && result.reference !== confirmed.paymentReference)) {
                throw new Error('Checkout did not match the reviewed amount. Reopen the review before paying.');
            }
            setSavedReference(result.reference);
            const target = entryBalanceCheckoutUrl(result.authorizationUrl);
            if (!target || !canPayReviewedDivisionBalance(confirmed)) {
                setStatusOnly(true);
                setMessage(result.authorizationUrl && !target ? `Invalid payment destination. ${statusOnlyMessage}` : result.message || statusOnlyMessage);
                onStatusOnly();
                return;
            }
            setStatusOnly(true);
            window.location.assign(target);
        } catch (issue) {
            if (!controller.signal.aborted) {
                setError(issue.message || 'Could not open the saved balance checkout. Reopen the review to check the saved payment.');
                if (attempted) onStatusOnly();
            }
        } finally {
            locked.current = false;
            if (!controller.signal.aborted) setBusy(false);
        }
    };
    return <dialog ref={dialog} aria-labelledby={title} className="m-auto max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-black/50"
        style={{ width: 'calc(100% - 2rem)' }}
        onCancel={event => { event.preventDefault(); close(); }}>
        <form onSubmit={checkout} className="space-y-4">
            <h2 id={title} className="text-lg font-semibold text-slate-950">Review your entry balance</h2>
            {!quote && !error && <p role="status">Checking the original payment…</p>}
            {quote && !paid && <div className="space-y-2"><p className="font-semibold">{quote.division}</p>
                <p>Verified entry credit · {quote.paid != null ? money.format(quote.paid) : 'Review needed'}</p>
                {quote.price != null && <p>New division fee · {money.format(quote.price)}</p>}
                {canPayReviewedDivisionBalance(quote) ? <p className="font-semibold">Balance due · {money.format(quote.total)}</p>
                    : !savedReference && <p>Contact the organiser to check the remaining balance.</p>}</div>}
            {message && <p role="status">{message}</p>}
            {error && <p role="alert" className="text-red-800">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
                <button type="button" disabled={busy} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold"
                    onClick={close}>Close</button>
                {savedReference && !paid && <button type="button" disabled={busy} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold"
                    onClick={checkSavedPayment}>Check payment status</button>}
                {!paid && !statusOnly && canPayReviewedDivisionBalance(quote) && !error && <button type="submit" disabled={busy}
                    className="min-h-11 rounded-lg bg-slate-950 px-4 text-sm font-semibold text-white">{busy ? 'Opening Paystack…' : `${savedReference ? 'Resume payment' : 'Pay balance'} · ${money.format(quote.total)}`}</button>}
            </div>
        </form>
    </dialog>;
}
