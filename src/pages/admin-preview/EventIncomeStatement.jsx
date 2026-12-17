import { useTableSort } from './useTableSort.jsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, FileSpreadsheet, Search } from 'lucide-react';
import { checkEventSubaccountPayouts, loadEventIncomeStatement, prepareEventIncomeWorkbook } from './eventIncomeStatementData.js';
import EventInterimPayoutDialog from './EventInterimPayoutDialog.jsx';
import EventReceiptRecipientDialog from './EventReceiptRecipientDialog.jsx';
import { reviewableEventReceipts } from './eventReceiptRecipient.js';
import { canRemoveRecordedPayout } from './payoutOperations.js';
import { buildEventIncomeLines, summarizeEventCheckouts } from './eventIncomeCalculations.js';
import { formatEventFee } from '../../utils/registrationFinance.js';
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
    client, session, scopeId, eventId, onRequestPayout, onRegistration, canManagePayments = false, includeClubFees = false,
    read = loadEventIncomeStatement, prepare = prepareEventIncomeWorkbook, download = downloadWorkbook,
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
    const [payoutReview, setPayoutReview] = useState(null);
    const pending = useRef(null);
    const operation = useRef(null);
    operation.current = { client, userId, scopeId, eventId, includeClubFees };
    const key = JSON.stringify([userId, scopeId, eventId, revision]);
    const current = response?.key === key && response.client === client ? response : null;
    const data = current?.data;

    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            controller.abort();
            setResponse({ key, client, error: 'Loading finance records took too long.' });
        }, 25000);
        read({ client, session: { user: { id: userId } }, scopeId, eventId, signal: controller.signal })
            .then(data => { if (!controller.signal.aborted) setResponse({ key, client, data }); })
            .catch(error => { if (!controller.signal.aborted) setResponse({ key, client, error: error.message }); })
            .finally(() => clearTimeout(timer));
        return () => { controller.abort(); clearTimeout(timer); pending.current?.abort(); };
    }, [client, eventId, key, read, scopeId, userId]);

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
    const canManageFinance = Boolean(data?.platform && canManagePayments && scopeId === 'all');
    const canRecordInterim = canManageFinance && data.event.is_manual === true && data.event.organisation_id === null
        && (data.event.organiser_interim_payments === null || Array.isArray(data.event.organiser_interim_payments));
    const reviewableReceipts = useMemo(() => canManageFinance ? reviewableEventReceipts(data) : new Map(), [canManageFinance, data]);
    const selectable = data?.platform ? onRegistration : undefined;
    const searchable = statement.filter(row => data?.platform || (row.type !== 'license' && row.category !== 'License refund'));
    const search = query.trim().toLowerCase();
    const rows = search ? searchable.filter(row => [
        row.description, ledgerDescription(row), row.player, row.division, row.email, row.method, row.note, row.reference, row.status, row.bucket,
    ].some(value => String(value || '').toLowerCase().includes(search))) : searchable;
    const pages = Math.max(1, Math.ceil(rows.length / pageSize)), currentPage = Math.min(page, pages);
    const openPayouts = onRequestPayout && <button type="button" className="ap-secondary" onClick={onRequestPayout}>Open payout requests <ArrowRight size={16} /></button>;
    if (!current) return <section className="ap-section ap-live-loading" role="status">Loading event finance records…</section>;
    if (!data) return <section className="ap-section ap-live-loading" role="alert"><h2>Income statement unavailable</h2>
        <p>{current.error}</p>{openPayouts}<button type="button" className="ap-secondary" onClick={() => setRevision(value => value + 1)}>Retry finance records</button></section>;

    const { settlement } = data;
    const issueRows = [...new Set([...settlement.issues, ...settlement.cashHistory.issues])];
    const cards = [
        ['Total billed', settlement.totalAmountBilled], ['Current entry fees collected', settlement.grossEntryFees],
        ['Net entry income', settlement.entryFeeBalance], ['Balance due from 4M', settlement.dueToOrg, 'is-accent'],
        ['Entry fee refunds', settlement.entryFeesRefunded, 'is-refund'], ['Outstanding entry fees (excluded)', settlement.pendingAmount, 'is-risk'],
        ['Manual / EFT collected by 4M', settlement.collectedManual, 'is-manual'], ['Paid directly to organiser', settlement.organiserRetained],
    ];
    return <div className="ap-statement-grid">
        <div className="ap-tab-heading"><div><h2>Income statement</h2><p>Entry fees, refunds, reserves and organiser settlement.</p></div>
            <div className="fo-report-actions">
                <button type="button" className="ap-secondary" onClick={() => setMenuOpen(value => !value)} aria-expanded={menuOpen}
                    disabled={exporting} aria-busy={exporting}><FileSpreadsheet size={16} />{exporting ? 'Preparing report…' : 'Export Excel'}</button>
                {menuOpen && <div className="fo-report-actions" aria-label="Excel reports">
                    {data.platform && <button type="button" className="ap-secondary" onClick={() => exportReport('full')}>{reportNames.full}</button>}
                    <button type="button" className="ap-secondary" onClick={() => exportReport('organiser')}>{reportNames.organiser}</button>
                </div>}
                <button type="button" className="ap-secondary" disabled={exporting} onClick={() => { setFeedback(null); setMenuOpen(false); setRevision(value => value + 1); }}>Refresh statement</button>
            </div>
        </div>
        {feedback?.error && <p className="ap-table-foot" role="alert">{feedback.error}</p>}
        {feedback?.message && <p className="ap-table-foot" role="status">{feedback.message}</p>}
        {!!issueRows.length && <section className="ap-section ap-settlement" role="alert"><h2>Reconciliation needs review</h2>
            <ul>{issueRows.map(issue => <li key={issue}>{issue}</li>)}</ul></section>}
        <section className="ap-section ap-income-summary ap-income-summary--eight">{cards.map(([label, value, tone]) =>
            <div key={label} className={tone}><span>{label}</span><strong>{money(value)}</strong></div>)}</section>
        <div className="ap-statement-breakdowns">
            <section className="ap-section ap-settlement">
                <div className="ap-section-heading"><h2>Payout calculation</h2>
                    {canManageFinance && <EventFeeEditor key={key} client={client} session={session} scopeId={scopeId}
                        event={data.event} settlement={settlement} disabled={exporting}
                        onRefresh={() => { setFeedback(null); setMenuOpen(false); setRevision(value => value + 1); }} />}
                </div>
                <dl className="ap-finance-breakdown" aria-label="Payout calculation">
                    <div><dt>Paid to 4M</dt><dd>{money(settlement.collected4M)}</dd></div>
                    <div><dt>4M fee ({formatEventFee(settlement.commissionBps)} of payments to 4M)</dt><dd>{money(0 - settlement.commission)}</dd></div>
                    {settlement.refundFundingAdjustment !== 0 && <div><dt>Refund funding adjustment</dt><dd>{money(settlement.refundFundingAdjustment)}</dd></div>}
                    {settlement.interimPaid > 0 && <div><dt>Already paid to organiser</dt><dd>{money(-settlement.interimPaid)}</dd></div>}
                    <div className="is-total"><dt>Balance due from 4M</dt><dd>{money(settlement.dueToOrg)}</dd></div>
                </dl>
                {(openPayouts || canRecordInterim) && <div className="ap-settlement-actions">
                    {openPayouts}
                    {canRecordInterim && data.hold && <p role="status">{data.hold}</p>}
                    {canRecordInterim && !data.hold && <button type="button" className="ap-secondary" onClick={() => setPayoutReview({ key, client })}>Record interim payment</button>}
                </div>}
            </section>
            <section className="ap-section ap-settlement">
                <div className="ap-section-heading"><h2>Receipt reconciliation</h2></div>
                <dl className="ap-finance-breakdown">
                    <div><dt>Entry receipts across all registrations</dt><dd>{money(settlement.cashHistory.grossEntryFees)}</dd></div>
                    {settlement.subaccountPayouts?.length > 0 && <>
                        <div><dt>Paystack subaccount receipts</dt><dd>{money(settlement.subaccountSummary.gross)}</dd></div>
                        <div><dt>Subaccount processing fees</dt><dd>{money(settlement.subaccountSummary.fees)}</dd></div>
                        <div><dt>Allocated subaccount payout</dt><dd>{money(settlement.subaccountSummary.net)}</dd></div>
                    </>}
                    {settlement.compedEntries > 0 && <div><dt>Complimentary entries</dt><dd>{settlement.compedEntries}</dd></div>}
                    <div><dt>Refunds pending</dt><dd>{money(settlement.refundReserve)}</dd></div>
                    <div><dt>Collection recipient unconfirmed</dt><dd>{money(settlement.unconfirmedCollected)}</dd></div>
                    <div><dt>4M cash excluded from current entry allocations</dt><dd>{money(settlement.unallocatedCash4M)}</dd></div>
                    <div><dt>Unused credit held by 4M</dt><dd>{money(settlement.unallocatedCredit4M)}</dd></div>
                </dl>
                {settlement.subaccountPayouts?.length > 0 && <SubaccountPayoutCheck key={key}
                    client={client} session={session} scopeId={scopeId} eventId={eventId} />}
            </section>
        </div>
        {(checkouts.activeCheckoutCount > 0 || checkouts.abandonedCheckoutCount > 0) && <section className="ap-section ap-settlement" aria-label="Checkout activity">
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
                                {canRemoveRecordedPayout(payout) && <button type="button" onClick={() => setPayoutReview({ key, client, payout })}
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
                if (refresh) setRevision(value => value + 1);
            }} />}
        {canRecordInterim && payoutReview?.key === key && payoutReview.client === client && <EventInterimPayoutDialog client={client} session={session}
            scopeId={scopeId} event={data.event} payout={payoutReview.payout} onClose={({ refresh }) => {
                setPayoutReview(null);
                if (refresh) setRevision(value => value + 1);
            }} />}
    </div>;
}
