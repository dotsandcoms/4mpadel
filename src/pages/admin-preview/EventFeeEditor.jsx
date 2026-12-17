import React, { useId, useState } from 'react';
import { Pencil } from 'lucide-react';
import { DEFAULT_ORGANISER_FEE_BPS, DEFAULT_REFUND_FEE_BPS, formatEventFee, organiserPayout } from '../../utils/registrationFinance.js';
import { clearOverviewCache } from '../../utils/eventFinanceOverviewCache.js';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });

function parseRate(draft) {
    const value = draft.trim().replace(',', '.');
    if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(value)) return null;
    const bps = Math.round(Number(value) * 100);
    return bps <= 10000 ? bps : null;
}

function FeeField({ label, draft, setDraft, current, defaultRate, disabled, invalid }) {
    const hintId = useId();
    return <div className="ap-fee-field">
        <label>{label} (%)
            <input inputMode="decimal" required value={draft} disabled={disabled}
                aria-invalid={invalid} aria-describedby={hintId}
                onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)} />
        </label>
        <p className="ap-payment-live-note" id={hintId} role={invalid ? 'alert' : undefined}>
            {invalid ? 'Enter 0 to 100 with up to two decimal places.' : `Current rate ${formatEventFee(current)}`}
        </p>
        <button type="button" className="ap-text-button" disabled={disabled}
            onClick={() => setDraft(String(defaultRate / 100))}>Use default ({formatEventFee(defaultRate)})</button>
    </div>;
}

function FeeDialog({ client, session, scopeId, event, settlement, onClose }) {
    const title = useId();
    const [sales, setSales] = useState(String(settlement.commissionBps / 100));
    const [refunds, setRefunds] = useState(String(settlement.refundFeeBps / 100));
    const { bindDialog, close, run, busy, error } = useEventOperation({
        client, session, scopeId, event, onClose, onSaved: () => onClose({ refresh: true }),
    });
    const bps = parseRate(sales);
    const refundBps = parseRate(refunds);
    const preview = bps !== null && refundBps !== null ? organiserPayout(settlement, bps, refundBps) : null;
    const changed = bps !== settlement.commissionBps || refundBps !== settlement.refundFeeBps;
    const disabled = busy || Boolean(error);
    const canSave = preview && changed && !disabled;
    const submit = e => {
        e.preventDefault();
        if (!canSave) return;
        run(async ({ isCurrent, onAttempt }) => {
            await verifyCalendarPlatformActor({ client, expectedUserId: session.user.id, scopeId, isCurrent });
            onAttempt();
            const { data, error } = await client.rpc('set_event_organiser_fees', {
                p_event_id: Number(event.id),
                p_expected_bps: settlement.commissionBps, p_expected_refund_bps: settlement.refundFeeBps,
                p_rate_bps: bps, p_refund_rate_bps: refundBps,
            });
            if (error?.code === '40001') throw new Error('Another admin changed the fees.');
            if (error || data?.rate_bps !== bps || data?.refund_rate_bps !== refundBps) {
                throw new Error('The fee changes could not be confirmed.');
            }
            clearOverviewCache();
            return data;
        });
    };
    return <dialog ref={bindDialog} className="ap-payment-dialog ap-fee-dialog" aria-labelledby={title}
        onCancel={e => { e.preventDefault(); close(); }}>
        <header><div><p>{event.event_name}</p><h2 id={title}>Edit 4M fees</h2></div>
            <button className="ap-icon-button" type="button" aria-label="Close fee editor" disabled={busy} onClick={close}>×</button>
        </header>
        <form onSubmit={submit}>
            <p>Rates apply to this event’s entry payments collected by 4M. The sales fee covers current entries. The refund fee covers completed refunds, including withdrawals.</p>
            <div className="ap-fee-fields">
                <FeeField label="Entry sales" draft={sales} setDraft={setSales} invalid={bps === null}
                    current={settlement.commissionBps} defaultRate={DEFAULT_ORGANISER_FEE_BPS} disabled={disabled} />
                <FeeField label="Refunds" draft={refunds} setDraft={setRefunds} invalid={refundBps === null}
                    current={settlement.refundFeeBps} defaultRate={DEFAULT_REFUND_FEE_BPS} disabled={disabled} />
            </div>
            <dl className="ap-finance-breakdown" aria-label="Payout preview" aria-live="polite">
                <div><dt>Paid to 4M</dt><dd>{money.format(settlement.collected4M)}</dd></div>
                <div><dt>4M fee on entry sales</dt><dd>{preview ? money.format(0 - preview.entryCommission) : '—'}</dd></div>
                <div><dt>4M fee on refunds of {money.format(settlement.refundFeeBase)}</dt><dd>{preview ? money.format(0 - preview.refundCommission) : '—'}</dd></div>
                <div><dt>Total 4M fees</dt><dd>{preview ? money.format(0 - preview.commission) : '—'}</dd></div>
                {settlement.refundFundingAdjustment !== 0 && <div><dt>Refund funding adjustment</dt><dd>{money.format(settlement.refundFundingAdjustment)}</dd></div>}
                {settlement.interimPaid > 0 && <div><dt>Already paid to organiser</dt><dd>{money.format(-settlement.interimPaid)}</dd></div>}
                <div className="is-total"><dt>New balance due from 4M</dt><dd>{preview ? money.format(preview.dueToOrg) : '—'}</dd></div>
            </dl>
            {error && <p role="alert">{error}</p>}
            <footer>
                <button type="button" className="ap-secondary" onClick={close} disabled={busy}>{error ? 'Close' : 'Cancel'}</button>
                <button type="submit" className="ap-primary" disabled={!canSave}>{busy ? 'Saving…' : 'Save fees'}</button>
            </footer>
        </form>
    </dialog>;
}

export default function EventFeeEditor({ client, session, scopeId, event, settlement, onRefresh, disabled }) {
    const [open, setOpen] = useState(false);
    if (scopeId !== 'all' || !session?.user?.id) return null;
    return <>
        <button type="button" className="ap-secondary" disabled={disabled} onClick={() => setOpen(true)}>
            <Pencil size={15} aria-hidden="true" /> Edit 4M fees
        </button>
        {open && <FeeDialog {...{ client, session, scopeId, event, settlement }} onClose={({ refresh }) => {
            setOpen(false);
            if (refresh) onRefresh();
        }} />}
    </>;
}
