import { useTableSort } from './useTableSort.jsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, FileSpreadsheet, Search, Trash2 } from 'lucide-react';
import { checkEventSubaccountPayouts, loadEventIncomeStatement, prepareEventIncomeWorkbook } from './eventIncomeStatementData.js';
import EventInterimPayoutDialog, { EventInterimPayoutForm } from './EventInterimPayoutDialog.jsx';
import EventReceiptRecipientDialog from './EventReceiptRecipientDialog.jsx';
import { reviewableEventReceipts } from './eventReceiptRecipient.js';
import { canRecordEventPayout, canRemoveRecordedPayout } from './payoutOperations.js';
import { payoutRequestRules } from './settlementReview.js';
import { buildEventIncomeLines, organiserPayoutLabel, reconcileEventReceipts, summarizeEventCheckouts } from './eventIncomeCalculations.js';
import { formatEventFee } from '../../utils/registrationFinance.js';
import ManualCancellationRefunds from './ManualCancellationRefunds.jsx';
import EventFeeEditor from './EventFeeEditor.jsx';
import './EventIncomeStatement.css';

const money = value => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(value);
const date = value => value ? new Intl.DateTimeFormat('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' }).format(new Date(value)) : '—';
const pageSize = 25;
const reportNames = { full: 'Full Event Report', organiser: 'Organisers Consolidated Event Report' };
const downloadWorkbook = async (payload, options) => {
    const { downloadEventFinanceWorkbook } = await import('../../utils/eventFinanceExport.admin.js');
    return downloadEventFinanceWorkbook(payload, options);
};

const statusTones = {
    success: 'positive', processed: 'processed', pending: 'warning', processing: 'warning',
    failed: 'danger', cancelled: 'danger', refunded: 'info', comped: 'violet',
};

function ledgerDescription(row) {
    // The player column already shows the division for allocated entry payments.
    if (row.type === 'payment' && row.division && !row.description.startsWith('Unallocated entry')) return 'Entry fee';
    if (['pending', 'license', 'other'].includes(row.type)) {
        return row.description.replace(/^[a-z]+(?:_[a-z]+)+(?= — )/i, code =>
            code.replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase()));
    }
    return row.description;
}

function StatementAmount({ label, amount, detail, className }) {
    return <div className={className}>
        <dt>{label}{detail && <small>{detail}</small>}</dt>
        <dd>{money(amount)}</dd>
    </div>;
}

function PayoutBreakdown({ event, settlement, platform }) {
    const tiers = settlement.billedTierBreakdown;
    return <dl className="ap-finance-breakdown" aria-label="Payout calculation">
        <StatementAmount label="Total amount billed" amount={settlement.totalAmountBilled} className="is-subtotal" />
        {tiers.map(tier => {
            const label = Number(event.early_bird_fee) === tier.rate && event.early_bird_fee != null ? 'Early bird' : 'Regular';
            return <StatementAmount key={tier.rate} className="ap-statement-detail"
                label={`${label} · ${tier.count} × ${money(tier.rate)}`} amount={tier.total} />;
        })}
        {settlement.pendingAmount > 0 && <StatementAmount label="Outstanding entry fees (excluded)" amount={settlement.pendingAmount} />}
        {settlement.compedEntries > 0 && <StatementAmount label={`Complimentary entries · ${settlement.compedEntries}`} amount={0} />}
        <StatementAmount label="Paid directly to organiser / club" amount={settlement.organiserRetained} />
        {settlement.unconfirmedCollected > 0 && <StatementAmount label="Collection recipient unconfirmed (excluded)" amount={settlement.unconfirmedCollected} />}
        <StatementAmount label="Paid to 4M" amount={settlement.collected4M} className="is-subtotal" />
        <StatementAmount label="Paystack" amount={settlement.paystackCollected} className="ap-statement-detail" />
        <StatementAmount label="EFT / manual" amount={settlement.collectedManual} className="ap-statement-detail" />
        <StatementAmount label={`4M fee on entry sales (${formatEventFee(settlement.commissionBps)})`} amount={0 - settlement.entryCommission} />
        <StatementAmount label={`4M fee on refunds (${formatEventFee(settlement.refundFeeBps)})`} amount={0 - settlement.refundCommission}
            detail={`Based on ${money(settlement.refundFeeBase)} in completed refunds of 4M receipts.`} />
        <StatementAmount label="Total 4M fees" amount={0 - settlement.commission} className="is-subtotal" />
        {settlement.refundFundingAdjustment !== 0 && <StatementAmount label="Refund funding adjustment" amount={settlement.refundFundingAdjustment} />}
        {settlement.organiserRetained > 0 && <StatementAmount label="Organiser entitlement including direct payments" amount={settlement.organiserEntitlement} />}
        <StatementAmount label="Total due to organiser before payments" amount={settlement.dueBeforeInterim} className="is-subtotal" />
        <StatementAmount label="Already paid to organiser" amount={0 - settlement.interimPaid} />
        <StatementAmount label="Balance due from 4M" amount={settlement.dueToOrg} className="is-total" />
        {platform && settlement.licenseRevenue4M > 0 && <StatementAmount label="SAPA licence fees retained by 4M (excluded)" amount={settlement.licenseRevenue4M} />}
    </dl>;
}

function ReceiptBreakdown({ settlement }) {
    const { totalSales, otherAdjustment } = reconcileEventReceipts(settlement);
    return <dl className="ap-finance-breakdown" aria-label="Receipt reconciliation">
        <StatementAmount label="Entry receipts across all registrations" amount={settlement.cashHistory.grossEntryFees} />
        <StatementAmount label="Unallocated 4M receipts" amount={0 - settlement.unallocatedCash4M}
            detail={settlement.unallocatedCredit4M > 0
                ? `Includes ${money(settlement.unallocatedCredit4M)} in unused credit. Excluded from the fee and payout.`
                : 'Excluded from the fee and payout.'} />
        {otherAdjustment !== 0 && <StatementAmount label="Other unallocated receipts" amount={otherAdjustment} />}
        <StatementAmount label="Refunds pending" amount={0 - settlement.refundReserve} />
        <StatementAmount label="Total sales before refunds" amount={totalSales} className="is-subtotal" />
        <StatementAmount label="Completed entry refunds" amount={0 - settlement.entryFeesRefunded} />
        <StatementAmount label="Final entry sales" amount={settlement.grossEntryFees} className="is-subtotal" />
        {settlement.subaccountPayouts.length > 0 && <>
            <StatementAmount label="Paystack subaccount receipts" amount={settlement.subaccountSummary.gross} />
            <StatementAmount label="Subaccount processing fees" amount={settlement.subaccountSummary.fees} />
            <StatementAmount label="Allocated subaccount payout" amount={settlement.subaccountSummary.net} />
            <StatementAmount label="Subaccount refunds" amount={settlement.subaccountSummary.refunded} />
        </>}
    </dl>;
}

function OrganiserPayments({ settlement, onRemove, disabled }) {
    return <div className="ap-organiser-payments">
        <h3>Payments to organiser <span>{money(settlement.interimPaid)}</span></h3>
        {settlement.payoutRows.length > 0 ? <dl className="ap-finance-breakdown" aria-label="Payments to organiser">
            {settlement.payoutRows.map((payout, index) => <div key={payout.id || payout.request_id || index}>
                <dt>{organiserPayoutLabel(payout)} · {date(payout.paid_at)}
                    {onRemove && canRemoveRecordedPayout(payout) && <button type="button" className="ap-icon-button" disabled={disabled}
                        aria-label={`Remove payment ${index + 1} of ${money(payout.amount)} on ${date(payout.paid_at)}`}
                        title="Remove recorded payment" onClick={() => onRemove(payout)}><Trash2 size={15} aria-hidden="true" /></button>}
                    {payout.note && <small>{payout.note}</small>}
                </dt>
                <dd>{money(payout.amount)}</dd>
            </div>)}
        </dl> : <p>No payments recorded yet.</p>}
    </div>;
}

function SubaccountPayoutCheck({ client, session, scopeId, eventId }) {
    const [state, setState] = useState(null);
    const pending = useRef(null);
    useEffect(() => () => pending.current?.abort(), []);

    const check = async () => {
        if (pending.current) return;
        const controller = new AbortController();
        pending.current = controller;
        setState({ loading: true });
        try {
            const { total, matched } = await checkEventSubaccountPayouts({ client, session, scopeId, eventId, signal: controller.signal });
            if (controller.signal.aborted) return;
            const message = total ? `${matched} of ${total} ${total === 1 ? 'receipt' : 'receipts'} matched a completed Paystack payout.`
                : 'There are no current Paystack subaccount receipts to check.';
            setState({ message, unconfirmed: total - matched });
        } catch (error) {
            if (!controller.signal.aborted) setState({ error: error.message || 'Could not check Paystack payouts.' });
        } finally {
            pending.current = null;
        }
    };

    return <div className="ap-settlement-actions">
        <button type="button" className="ap-secondary" disabled={state?.loading} onClick={check}>
            {state?.loading ? 'Checking payouts…' : 'Check Paystack payouts'}
        </button>
        <span role="status">{state?.message}{Boolean(state?.unconfirmed) && ` ${state.unconfirmed} ${state.unconfirmed === 1 ? 'receipt remains' : 'receipts remain'} unconfirmed.`}</span>
        {state?.error && <span role="alert">{state.error}</span>}
    </div>;
}

export default function EventIncomeStatement({
    client, session, scopeId, eventId, onRequestPayout, onRegistration, onSettlementRefresh, canManagePayments = false, includeClubFees = false,
    payoutReview = false, read = loadEventIncomeStatement, prepare = prepareEventIncomeWorkbook, download = downloadWorkbook,
}) {
    const table = useTableSort([
      ['Date', row => Date.parse(row.date)], ['Player / division', row => [row.player, row.division]],
      ['Description', ledgerDescription], ['Method', 'method'], ['Status', 'status'], ['Amount', 'amount'],
    ], { onChange: () => setPage(1) });
    const userId = session?.user?.id;
    const [revision, setRevision] = useState(0), [response, setResponse] = useState(null);
    const [query, setQuery] = useState(''), [page, setPage] = useState(1);
    const [menuOpen, setMenuOpen] = useState(false), [exporting, setExporting] = useState(false);
    const [feedback, setFeedback] = useState(null);
    const [receiptReview, setReceiptReview] = useState(null);
    const [payoutEdit, setPayoutEdit] = useState(null);
    const pending = useRef(null);
    const operation = useRef(null);
    operation.current = { client, userId, scopeId, eventId, includeClubFees };
    const key = JSON.stringify([userId, scopeId, eventId, revision, payoutReview]);
    const current = response?.key === key && response.client === client ? response : null;
    const data = current?.data;

    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            controller.abort();
            setResponse({ key, client, error: 'Loading finance records took too long.' });
        }, 25000);
        read({ client, session: { user: { id: userId } }, scopeId, eventId, signal: controller.signal, verifyCash: payoutReview })
            .then(data => { if (!controller.signal.aborted) setResponse({ key, client, data }); })
            .catch(error => { if (!controller.signal.aborted) setResponse({ key, client, error: error.message }); })
            .finally(() => clearTimeout(timer));
        return () => { controller.abort(); clearTimeout(timer); pending.current?.abort(); };
    }, [client, eventId, key, payoutReview, read, scopeId, userId]);

    const exportReport = async reportType => {
        if (!data || pending.current) return;
        const controller = new AbortController(), started = operation.current;
        pending.current = controller;
        const isCurrent = () => !controller.signal.aborted && Object.keys(started).every(field => started[field] === operation.current[field]);
        setMenuOpen(false);
        setExporting(true);
        setFeedback(null);
        try {
            const report = await prepare({ client, session, scopeId, eventId, signal: controller.signal, reportType, includeClubFees });
            if (!isCurrent()) return;
            setResponse({ key, client, data: report.data });
            await download(report.payload, { isCurrent });
            if (isCurrent()) setFeedback({ message: `${reportNames[reportType]} downloaded.` });
        } catch (error) {
            if (isCurrent()) setFeedback({ error: error.message || 'The Excel report could not be prepared.' });
        } finally {
            if (pending.current === controller) pending.current = null;
            setExporting(false);
        }
    };

    const statement = useMemo(() => data ? buildEventIncomeLines({ ...data, reportStats: data.settlement }) : [], [data]);
    const checkouts = useMemo(() => data ? summarizeEventCheckouts(data.payments.filter(payment => payment.is_test !== true)) : null, [data]);
    const canManageFinance = Boolean(!payoutReview && data?.platform && canManagePayments && scopeId === 'all');
    const canRecordInterim = canManageFinance && canRecordEventPayout(data.event);
    const reviewRemoval = payout => setPayoutEdit({ key, client, payout });
    const reviewableReceipts = useMemo(() => canManageFinance ? reviewableEventReceipts(data) : new Map(), [canManageFinance, data]);
    const selectable = !payoutReview && data?.platform ? onRegistration : undefined;
    const searchable = statement.filter(row => data?.platform || (row.type !== 'license' && row.category !== 'License refund'));
    const search = query.trim().toLowerCase();
    const rows = search ? searchable.filter(row => [
        row.description, ledgerDescription(row), row.player, row.division, row.email, row.method, row.note, row.reference, row.status, row.bucket,
    ].some(value => String(value || '').toLowerCase().includes(search))) : searchable;
    const pages = Math.max(1, Math.ceil(rows.length / pageSize)), currentPage = Math.min(page, pages);
    const openPayouts = !payoutReview && onRequestPayout && <button type="button" className="ap-secondary" onClick={onRequestPayout}>Open payout requests <ArrowRight size={16} /></button>;
    if (!current) return <section className="ap-section ap-live-loading" role="status">Loading event finance records…</section>;
    if (!data) return <section className="ap-section ap-live-loading" role="alert"><h2>{payoutReview ? 'Event reconciliation unavailable' : 'Income statement unavailable'}</h2>
        <p>{current.error}</p>{openPayouts}<button type="button" className="ap-secondary" onClick={() => setRevision(value => value + 1)}>Retry finance records</button></section>;

    const { settlement } = data;
    const payoutRules = payoutRequestRules(data.settlementState, settlement);
    const issueRows = [...new Set([...settlement.issues, ...settlement.cashHistory.issues])];
    const cards = [
        ['Total billed', settlement.totalAmountBilled], ['Current entry fees collected', settlement.grossEntryFees],
        ['Net entry income', settlement.entryFeeBalance], ['Balance due from 4M', settlement.dueToOrg, 'is-accent'],
        ['Entry fee refunds', settlement.entryFeesRefunded, 'is-refund'], ['Outstanding entry fees (excluded)', settlement.pendingAmount, 'is-risk'],
        ['Manual / EFT collected by 4M', settlement.collectedManual, 'is-manual'], ['Paid directly to organiser', settlement.organiserRetained],
    ];
    return <div className="ap-statement-grid" data-private={payoutReview || undefined}>
        <div className="ap-tab-heading"><div><h2>{payoutReview ? 'Event reconciliation' : 'Income statement'}</h2>
            <p>{payoutReview ? data.event.event_name : 'Entry fees, refunds, reserves and organiser settlement.'}</p></div>
            <div className="fo-report-actions">
                {!payoutReview && <button type="button" className="ap-secondary" onClick={() => setMenuOpen(value => !value)} aria-expanded={menuOpen}
                    disabled={exporting} aria-busy={exporting}><FileSpreadsheet size={16} />{exporting ? 'Preparing report…' : 'Export Excel'}</button>}
                {menuOpen && <div className="fo-report-actions" aria-label="Excel reports">
                    {data.platform && <button type="button" className="ap-secondary" onClick={() => exportReport('full')}>{reportNames.full}</button>}
                    <button type="button" className="ap-secondary" onClick={() => exportReport('organiser')}>{reportNames.organiser}</button>
                </div>}
                <button type="button" className="ap-secondary" disabled={exporting} onClick={() => { setFeedback(null); setMenuOpen(false); setRevision(value => value + 1); }}>
                    {payoutReview ? 'Refresh reconciliation' : 'Refresh statement'}
                </button>
            </div>
        </div>
        {feedback?.error && <p className="ap-table-foot" role="alert">{feedback.error}</p>}
        {feedback?.message && <p className="ap-table-foot" role="status">{feedback.message}</p>}
        {canManageFinance && <ManualCancellationRefunds key={key} client={client} session={session} data={data}
            refresh={() => { setRevision(value => value + 1); onSettlementRefresh?.(); }} />}
        {!!issueRows.length && <section className="ap-section ap-settlement" role="alert"><h2>Reconciliation needs review</h2>
            <ul>{issueRows.map(issue => <li key={issue}>{issue}</li>)}</ul></section>}
        {payoutReview && settlement.dueToOrg < 0 && <section className="ap-section ap-settlement" role="alert">
            <h2>Recorded payments exceed the amount due by {money(-settlement.dueToOrg)}</h2>
            <p>Compare the payments to organiser with the bank statement.</p>
        </section>}
        {!payoutReview && <section className="ap-section ap-income-summary ap-income-summary--eight">{cards.map(([label, value, tone]) =>
            <div key={label} className={tone}><span>{label}</span><strong>{money(value)}</strong></div>)}</section>}
        <div className="ap-statement-breakdowns">
            <section className="ap-section ap-settlement">
                <div className="ap-section-heading"><h2>Payout calculation</h2>
                    {canManageFinance && <EventFeeEditor key={key} client={client} session={session} scopeId={scopeId}
                        event={data.event} settlement={settlement} disabled={exporting}
                        onRefresh={() => { setFeedback(null); setMenuOpen(false); setRevision(value => value + 1); }} />}
                </div>
                <PayoutBreakdown event={data.event} settlement={settlement} platform={data.platform} />
                {openPayouts && <div className="ap-settlement-actions">
                    {(!canRecordInterim || !payoutRules.hold) && <p>{payoutRules.blockedReason || payoutRules.helperText}</p>}
                    {openPayouts}
                </div>}
            </section>
            <section className="ap-section ap-settlement">
                <div className="ap-section-heading"><h2>Receipt reconciliation</h2></div>
                <ReceiptBreakdown settlement={settlement} />
                {!payoutReview && settlement.subaccountPayouts.length > 0 && <SubaccountPayoutCheck key={key}
                    client={client} session={session} scopeId={scopeId} eventId={eventId} />}
                <OrganiserPayments settlement={settlement} disabled={exporting} onRemove={canRecordInterim ? reviewRemoval : undefined} />
                {canRecordInterim && payoutRules.hold && <div className="ap-settlement-actions"><p role="status">{payoutRules.hold}</p></div>}
                {canRecordInterim && !payoutRules.hold && <EventInterimPayoutForm key={key} disabled={exporting}
                    onReview={draft => setPayoutEdit({ key, client, draft })} />}
            </section>
        </div>
        {!payoutReview && (checkouts.activeCheckoutCount > 0 || checkouts.abandonedCheckoutCount > 0) && <section className="ap-section ap-settlement" aria-label="Checkout activity">
            <div className="ap-section-heading"><h2>Checkout activity</h2><p>Attempted amounts are excluded from settlement.</p></div>
            <dl className="ap-finance-breakdown">
                {checkouts.activeCheckoutCount > 0 && <div>
                    <dt>{checkouts.activeCheckoutCount} active {checkouts.activeCheckoutCount === 1 ? 'checkout' : 'checkouts'} started in the past hour</dt>
                    <dd>{money(checkouts.activeCheckoutTotal)}</dd>
                </div>}
                {checkouts.abandonedCheckoutCount > 0 && <div>
                    <dt>{checkouts.abandonedCheckoutCount} abandoned {checkouts.abandonedCheckoutCount === 1 ? 'checkout' : 'checkouts'}</dt>
                    <dd>{money(checkouts.abandonedCheckoutTotal)}</dd>
                </div>}
            </dl>
        </section>}
        <section className="ap-section ap-event-ledger">
            <header className="ap-section-heading">
                <div>
                    <h2>Payment ledger</h2>
                    <p role="status">{query.trim() ? `${rows.length} of ${searchable.length}` : rows.length} {searchable.length === 1 ? 'record' : 'records'}</p>
                </div>
                <label className="ap-filter-search">
                    <Search size={17} aria-hidden="true" />
                    <input type="search" aria-label="Search payment ledger" value={query}
                        onChange={event => { setQuery(event.target.value); setPage(1); }}
                        placeholder="Search player, division or reference" />
                </label>
            </header>
            <div role="region" aria-label="Income statement payment ledger">
                {rows.length ? <table aria-label="Payment ledger">
                    <thead><tr>{table.headers}</tr></thead>
                    <tbody>{table.order(rows).slice((currentPage - 1) * pageSize, currentPage * pageSize).map(row => {
                        const registration = selectable && data.registrations.find(record => record.id === row.registrationId);
                        const receipt = reviewableReceipts.get(row.paymentId);
                        const payout = canRecordInterim && row.payoutId ? settlement.payoutRows.find(record => record.id === row.payoutId) : null;
                        const tone = statusTones[row.status] || 'neutral';
                        return <tr key={row.id}>
                            <td className="el-date">{date(row.date)}</td>
                            <td className="el-player">
                                {registration ? <button type="button" onClick={() => selectable(registration)}>{row.player}</button> : row.player}
                                {row.division && <small>{row.division}</small>}
                            </td>
                            <td className="el-description">{ledgerDescription(row)}<small>{row.bucket}</small></td>
                            <td className="el-method">{row.method || '—'}
                                {receipt && <button type="button" onClick={() => setReceiptReview({ key, client, receipt })}
                                    aria-label={`Correct recipient for ${row.reference}`}>Correct recipient</button>}
                                {canRemoveRecordedPayout(payout) && <button type="button" disabled={exporting} onClick={() => reviewRemoval(payout)}
                                    aria-label={`Remove recorded payment of ${money(payout.amount)} on ${date(row.date)}`}>Remove recorded payment</button>}
                            </td>
                            <td className="el-status"><span className={`ap-status ap-status--${tone}`}>{row.status?.replaceAll('_', ' ') || '—'}</span></td>
                            <td className="el-amount">{money(row.amount)}</td>
                        </tr>;
                    })}</tbody>
                </table> : <p className="ap-table-foot" role="status">{query.trim() ? 'No payment ledger records match this search.' : 'No payment ledger records yet.'}</p>}
            </div>
            {pages > 1 && <nav className="ap-pagination" aria-label="Payment ledger pages">
                <button type="button" className="ap-secondary" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</button>
                <span>Page {currentPage} of {pages}</span>
                <button type="button" className="ap-secondary" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Next</button>
            </nav>}
        </section>
        {canManageFinance && receiptReview?.key === key && receiptReview.client === client && <EventReceiptRecipientDialog client={client} session={session}
            scopeId={scopeId} event={data.event} review={receiptReview.receipt} onClose={({ refresh }) => {
                setReceiptReview(null);
                if (refresh) { setRevision(value => value + 1); onSettlementRefresh?.(); }
            }} />}
        {canRecordInterim && payoutEdit?.key === key && payoutEdit.client === client && <EventInterimPayoutDialog client={client} session={session}
            scopeId={scopeId} event={data.event} balance={settlement.dueToOrg} payout={payoutEdit.payout} draft={payoutEdit.draft}
            onClose={({ refresh, saved }) => {
                setPayoutEdit(null);
                if (saved) setFeedback({ message: payoutEdit.payout ? 'Organiser payment removed.' : 'Organiser payment recorded.' });
                if (refresh) { setRevision(value => value + 1); onSettlementRefresh?.(); }
            }} />}
    </div>;
}
