import React, { useId, useState } from 'react';
import { Pencil } from 'lucide-react';
import { DEFAULT_ORGANISER_FEE_BPS, formatEventFee, organiserPayout } from '../../utils/registrationFinance.js';
import { clearOverviewCache } from '../../utils/eventFinanceOverviewCache.js';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });

function FeeDialog({ client, session, scopeId, event, settlement, onClose }) {
    const title = useId();
    const [draft, setDraft] = useState(String(settlement.commissionBps / 100));
    const { bindDialog, close, run, busy, error } = useEventOperation({
        client, session, scopeId, event, onClose, onSaved: () => onClose({ refresh: true }),
    });
    const value = draft.trim().replace(',', '.');
    const bps = /^\d{1,3}(?:\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : null;
    const preview = bps !== null && bps <= 10000 ? organiserPayout(settlement, bps) : null;
    const canSave = preview && bps !== settlement.commissionBps && !busy && !error;
    const submit = e => {
        e.preventDefault();
        if (!canSave) return;
        run(async ({ isCurrent, onAttempt }) => {
            await verifyCalendarPlatformActor({ client, expectedUserId: session.user.id, scopeId, isCurrent });
            onAttempt();
            const { data, error } = await client.rpc('set_event_organiser_fee', {
                p_event_id: Number(event.id), p_expected_bps: settlement.commissionBps, p_rate_bps: bps,
            });
            if (error?.code === '40001') throw new Error('Another admin changed this fee.');
            if (error || data !== bps) throw new Error('The fee change could not be confirmed.');
            clearOverviewCache();
            return { bps };
        });
    };
    return <dialog ref={bindDialog} className="ap-payment-dialog ap-fee-dialog" aria-labelledby={title}
        onCancel={e => { e.preventDefault(); close(); }}>
        <header><div><p>{event.event_name}</p><h2 id={title}>Edit 4M fee</h2></div>
            <button className="ap-icon-button" type="button" aria-label="Close fee editor" disabled={busy} onClick={close}>×</button>
        </header>
        <form onSubmit={submit}>
            <p>This rate applies to all entry payments received by 4M for this event, including payments already collected.</p>
            <div className="ap-fee-field">
                <label>4M fee (%)
                    <input inputMode="decimal" required value={draft} disabled={busy || Boolean(error)}
                        aria-invalid={!preview} aria-describedby={`${title}-hint`}
                        onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)} />
                </label>
                <button type="button" className="ap-text-button" disabled={busy || Boolean(error)}
                    onClick={() => setDraft(String(DEFAULT_ORGANISER_FEE_BPS / 100))}>Use default ({formatEventFee(DEFAULT_ORGANISER_FEE_BPS)})</button>
            </div>
            <p className="ap-payment-live-note" id={`${title}-hint`} role={preview ? undefined : 'alert'}>
                {preview ? `Current rate ${formatEventFee(settlement.commissionBps)}` : 'Enter 0 to 100 with up to two decimal places.'}
            </p>
            <dl className="ap-finance-breakdown" aria-label="Payout preview" aria-live="polite">
                <div><dt>Paid to 4M</dt><dd>{money.format(settlement.collected4M)}</dd></div>
                <div><dt>4M fee</dt><dd>{preview ? money.format(0 - preview.commission) : '—'}</dd></div>
                {settlement.refundFundingAdjustment !== 0 && <div><dt>Refund funding adjustment</dt><dd>{money.format(settlement.refundFundingAdjustment)}</dd></div>}
                {settlement.interimPaid > 0 && <div><dt>Already paid to organiser</dt><dd>{money.format(-settlement.interimPaid)}</dd></div>}
                <div className="is-total"><dt>New balance due from 4M</dt><dd>{preview ? money.format(preview.dueToOrg) : '—'}</dd></div>
            </dl>
            {error && <p role="alert">{error}</p>}
            <footer>
                <button type="button" className="ap-secondary" onClick={close} disabled={busy}>{error ? 'Close' : 'Cancel'}</button>
                <button type="submit" className="ap-primary" disabled={!canSave}>{busy ? 'Saving…' : 'Save fee'}</button>
            </footer>
        </form>
    </dialog>;
}

export default function EventFeeEditor({ client, session, scopeId, event, settlement, onRefresh, disabled }) {
    const [open, setOpen] = useState(false);
    if (scopeId !== 'all' || !session?.user?.id) return null;
    return <>
        <button type="button" className="ap-secondary" disabled={disabled} onClick={() => setOpen(true)}>
            <Pencil size={15} aria-hidden="true" /> Edit 4M fee
        </button>
        {open && <FeeDialog {...{ client, session, scopeId, event, settlement }} onClose={({ refresh }) => {
            setOpen(false);
            if (refresh) onRefresh();
        }} />}
    </>;
}
