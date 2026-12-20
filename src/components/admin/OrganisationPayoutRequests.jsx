import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, ShieldCheck } from 'lucide-react';
import { isActivePayoutRequest, MAX_PAYOUT_PAID_AMOUNT, organisationBanking } from '../../utils/organisationBanking';
import { clearOverviewCache } from '../../utils/eventFinanceOverviewCache.js';
import { supabase } from '../../supabaseClient';
import BankingVerification from './BankingVerification';
import RevealedBankingDetails from './RevealedBankingDetails';

const money = n => `R ${Number(n).toLocaleString('en-ZA', { minimumFractionDigits: 2 })}`;
const statusLabel = { pending: 'Awaiting approval', approved: 'Pending payout', paid: 'Settled', cancelled: 'Cancelled' };
const requestButton = 'min-h-10 px-3 rounded-lg bg-white/5 border border-white/10 text-xs text-padel-green inline-flex items-center gap-2 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-padel-green';

export default function OrganisationPayoutRequests({ organisationId, eventId, refreshKey = 0, onProcessed }) {
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    const [action, setAction] = useState(null);
    const [revealed, setRevealed] = useState(null);
    const operationEpoch = useRef(0);
    const revealEpoch = useRef(0);
    const load = useCallback(async () => {
        if (!organisationId) return;
        const epoch = operationEpoch.current;
        setError('');
        try {
            const data = await organisationBanking('list', organisationId, eventId ? { event_id: eventId } : {});
            if (!Array.isArray(data?.requests)) throw new Error('Payout requests could not be verified.');
            if (epoch === operationEpoch.current) setResult(data);
        } catch (e) {
            if (epoch === operationEpoch.current) setError(e.message);
        }
    }, [organisationId, eventId]);
    useEffect(() => {
        operationEpoch.current += 1;
        setResult(null); setRevealed(null); setAction(null); load();
        return () => { operationEpoch.current += 1; };
    }, [load, refreshKey]);
    useEffect(() => {
        const clear = () => { operationEpoch.current += 1; setRevealed(null); setAction(null); };
        const hidden = () => { if (document.hidden) { revealEpoch.current += 1; setRevealed(null); } };
        document.addEventListener('visibilitychange', hidden);
        const { data: { subscription } } = supabase.auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') clear(); });
        return () => { document.removeEventListener('visibilitychange', hidden); subscription.unsubscribe(); };
    }, []);
    useEffect(() => {
        if (!revealed) return;
        const timeout = setTimeout(() => setRevealed(null), 60000);
        return () => clearTimeout(timeout);
    }, [revealed]);
    const startAction = (request, type, purpose) => {
        setError('');
        setRevealed(null);
        setAction({ id: request.id, type, purpose });
    };
    const reviewPayment = event => {
        event.preventDefault();
        const amount = Number(new FormData(event.currentTarget).get('amount'));
        if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_PAYOUT_PAID_AMOUNT
            || Math.round(amount * 100) / 100 !== amount) {
            setError('Enter a valid amount paid.');
            return;
        }
        setError('');
        setAction({ ...action, type: 'settle', amount, purpose: 'record this completed payout' });
    };
    const complete = async () => {
        const epoch = operationEpoch.current;
        const visibility = revealEpoch.current;
        const { id, type, amount } = action;
        const input = { request_id: id };
        if (type === 'resolve') input.status = 'cancelled';
        if (type === 'settle') input.amount = amount;
        try {
            const data = await organisationBanking(type, organisationId, input);
            if (type === 'settle') clearOverviewCache();
            if (epoch !== operationEpoch.current) return;
            setAction(null);
            if (type === 'reveal') {
                if (visibility === revealEpoch.current && !document.hidden) setRevealed({ id, details: data });
                return;
            }
            if (type === 'settle' || type === 'resolve') onProcessed?.(data);
            setResult(null);
            await load();
        } catch (e) { if (epoch === operationEpoch.current) { setError(e.message); setAction(null); } }
    };
    if (!organisationId) return null;
    return <section className="rounded-xl border border-white/10 bg-black/20 p-4 space-y-4">
        <div><h3 className="text-sm font-bold text-white flex items-center gap-2"><ShieldCheck size={17} className="text-padel-green" />Payout requests</h3>
            <p className="text-xs text-gray-400 mt-1">4M processes payments manually. Saved requests retain the account confirmed when they were submitted.</p></div>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {!result ? error
            ? <button type="button" onClick={load} className="text-sm text-padel-green min-h-10">Retry loading requests</button>
            : <p role="status" className="text-sm text-gray-400">Loading requests…</p>
            : !result.requests.length ? <p className="text-sm text-gray-500">No payout requests yet.</p> : result.requests.map(request => {
                const active = isActivePayoutRequest(request.status);
                const currentAction = action?.id === request.id ? action : null;
                return <div key={request.id} className="border-t border-white/10 pt-4 space-y-3">
                    <div className="flex flex-wrap justify-between gap-2 text-sm">
                        <div>
                            <p className="font-semibold text-white">{request.event_name}</p>
                            <p className="text-xs text-gray-400 mt-1">{new Date(request.created_at).toLocaleDateString('en-ZA')} · Account ending {request.last_four}</p>
                        </div>
                        <div className="text-right">
                            <p className="text-white font-semibold">{money(request.amount)} requested</p>
                            {request.status === 'paid' && <p className="text-white font-semibold">{money(request.paid_amount ?? request.amount)} paid</p>}
                            <p className="text-xs text-gray-400">{statusLabel[request.status]}</p>
                        </div>
                    </div>
                    {request.account_changed && active && <p className="text-xs text-amber-300">The saved account has changed or was removed. This request still uses its original banking details. Confirm with the organisation before paying, or cancel and request again.</p>}
                    {result.can_process && active && <div className="flex flex-wrap gap-3">
                        <button type="button" disabled={Boolean(action)} onClick={() => startAction(request, 'reveal', 'view banking for this payout')} className={requestButton}><Eye size={14} />View banking securely</button>
                        {request.status === 'pending'
                            ? <button type="button" disabled={Boolean(action)} onClick={() => startAction(request, 'approve', 'approve this payout')} className={requestButton}>Approve payout</button>
                            : <button type="button" disabled={Boolean(action)} onClick={() => startAction(request, 'record')} className={requestButton}>Record payout</button>}
                        <button type="button" disabled={Boolean(action)} onClick={() => startAction(request, 'resolve', 'cancel this payout request')} className="min-h-10 text-xs text-gray-400 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-padel-green">Cancel request</button>
                    </div>}
                    {currentAction?.type === 'record' && <form onSubmit={reviewPayment} className="rounded-xl border border-white/10 p-3 space-y-3">
                        <p className="text-sm text-gray-300">Enter the amount after completing the bank transfer.</p>
                        <label className="block text-sm text-gray-300">Amount paid (R)
                            <input type="number" name="amount" inputMode="decimal" min="0.01" max={MAX_PAYOUT_PAID_AMOUNT} step="0.01" required
                                className="block mt-1 w-40 rounded-lg bg-black/40 border border-white/20 px-3 py-2.5 text-base text-white focus:outline-2 focus:outline-padel-green" />
                        </label>
                        <div className="flex flex-wrap gap-3">
                            <button type="submit" className={requestButton}>Review payment</button>
                            <button type="button" onClick={() => setAction(null)} className="min-h-10 text-xs text-gray-400">Cancel</button>
                        </div>
                    </form>}
                    {currentAction?.type === 'settle' && <p className="text-xs text-amber-300">Record {money(currentAction.amount)} in the event payout ledger and settle this request.</p>}
                    {currentAction && currentAction.type !== 'record' && <BankingVerification key={`${currentAction.id}-${currentAction.type}`} purpose={currentAction.purpose} onVerified={complete} onCancel={() => setAction(null)} />}
                    {revealed?.id === request.id && <RevealedBankingDetails details={revealed.details} onHide={() => setRevealed(null)} />}
                </div>;
            })}
    </section>;
}
