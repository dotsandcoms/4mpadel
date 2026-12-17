import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { calculateEventSettlement, eventPayoutRequestLimit } from '../src/utils/eventSettlement.js';
import { organiserPayout, registrationFinanceAmounts } from '../src/utils/registrationFinance.js';
import { buildEventFinanceWorkbook } from '../src/utils/eventFinanceExport.js';
import { buildFinanceOverviewSummaries } from '../src/utils/eventFinanceSummary.js';
import { calculateEventSettlement as adminSettlement } from '../src/utils/eventSettlement.admin.js';
import { buildEventFinanceWorkbook as adminWorkbook } from '../src/utils/eventFinanceExport.admin.js';
import { buildFinanceOverviewSummaries as workerSummaries } from '../supabase/functions/event-finance-summary/summary.mjs';

const registration = id => ({ id, event_id: 479, full_name: id, email: `${id}@example.com`, division: 'Open', status: 'registered', payment_status: 'paid' });
const payment = (id, recipient = '4m') => ({ id, event_id: 479, reference: `receipt-${id}`, amount: 600,
    status: 'success', payment_type: 'event_entry_fee', payment_method: recipient === '4m' ? 'paystack' : 'eft',
    metadata: { registration_id: id, collection_recipient: recipient } });
const metric = (sheet, label) => {
    let result;
    sheet.eachRow(row => { if (row.getCell(1).value === label) result = row.getCell(3); });
    assert.ok(result, `Missing ${label}`);
    return result;
};

test('each event fee applies once to payments held by 4M across settlements, payout limits, summaries and exports', () => {
    const registrations = [registration('paid'), registration('direct')];
    const payments = [payment('paid'), payment('direct', 'organiser')];
    const event = { id: 479, is_manual: true, entry_fee: 600, end_date: '2026-10-18',
        organiser_interim_payments: [{ id: 'payout', amount: 100 }] };
    for (const [rate, fee, due] of [[500, 30, 470], [325, 19.5, 480.5], [0, 0, 500], [10000, 600, -100]]) {
        const snapshot = { ...event, organiser_fee_bps: rate };
        const admin = adminSettlement({ event: snapshot, registrations, payments });
        const embedded = calculateEventSettlement({ event: { ...event, event_organiser_fees: { rate_bps: rate } }, registrations, payments });
        const summary = workerSummaries({ events: [snapshot], registrations, payments })[0].settlement;
        for (const result of [admin, embedded, summary]) {
            assert.deepEqual([result.commissionBps, result.commission, result.dueToOrg], [rate, fee, due]);
        }
        assert.equal(eventPayoutRequestLimit(event, admin, Date.parse('2026-10-22')).maxRequestable, Math.max(0, due));
        for (const build of [adminWorkbook, buildEventFinanceWorkbook]) {
            for (const reportType of ['full', 'organiser']) {
                const sheet = build({ reportType, registrations: admin.allocations.map(registrationFinanceAmounts),
                    commissionBps: admin.commissionBps, interimPaid: admin.interimPaid }).getWorksheet('Summary');
                const cell = metric(sheet, '4M fee on entry sales');
                assert.equal(sheet.getRow(cell.row).getCell(2).value, rate / 10000);
                assert.equal(cell.value.result ?? 0, fee ? -fee : 0);
                assert.equal(metric(sheet, 'Amount due to organiser').result, due);
            }
        }
    }
    assert.equal(organiserPayout({ collected4M: 0.1 }, 500).commission, 0.01);
    for (const rate of [-1, 10001, 300.5, NaN]) assert.throws(() => organiserPayout({ collected4M: 600 }, rate));
});

test('200 current entries reconcile to the supplied R111,720 across payouts, overview and both Excel reports', async () => {
    const registrations = Array.from({ length: 200 }, (_, i) => registration(String(i)));
    const payments = registrations.map((r, i) => payment(r.id, i < 4 ? 'organiser' : '4m'));
    // Historical withdrawals, completed refunds and unused cash must not alter
    // the agreed 196 current 4M entries or their fee.
    registrations.push({ ...registration('old'), status: 'withdrawn' });
    payments.push(payment('old'), payment('credit'));
    const refunds = [{ id: 'refund-old', payment_id: 'old', event_registration_id: 'old', amount: 600, status: 'processed' }];
    const event = { id: 479, is_manual: true, entry_fee: 600, end_date: '2026-10-18' };
    const input = { event, registrations, payments, refunds };
    const s = calculateEventSettlement(input);
    assert.deepEqual([s.activeEntries, s.totalAmountBilled, s.collectedOrganiser, s.collected4M, s.commission, s.dueToOrg],
        [200, 120000, 2400, 117600, 5880, 111720]);
    assert.equal(s.cashHistory.grossEntryFees, 121200);
    assert.equal(s.unallocatedCash4M, 600);
    assert.equal(eventPayoutRequestLimit(event, s).maxRequestable, 111720);
    const overview = buildFinanceOverviewSummaries({ events: [event], registrations, payments, refunds })[0];
    assert.equal(overview.settlement.dueToOrg, 111720);
    assert.equal(overview.stats.collected, 120000);

    const amounts = new Map(s.allocations.map(a => [a.registration.id, registrationFinanceAmounts(a)]));
    for (const reportType of ['organiser', 'full']) {
        const wb = buildEventFinanceWorkbook({ eventName: 'Nationals example', reportType,
            registrations: registrations.map(r => ({ registrationId: r.id, name: r.full_name,
                registrationStatus: r.status, ...amounts.get(r.id) })), activeRegistrationIds: [...amounts.keys()],
            interimPaid: s.interimPaid, refundFundingAdjustment: s.refundFundingAdjustment });
        const reopened = new ExcelJS.Workbook(); await reopened.xlsx.load(await wb.xlsx.writeBuffer());
        const summary = reopened.getWorksheet('Summary');
        assert.equal(metric(summary, 'Total entry fees').result, 120000);
        assert.equal(metric(summary, 'Paid direct to organiser').result, 2400);
        assert.equal(metric(summary, 'Paid to 4M').result, 117600);
        assert.equal(metric(summary, 'Total 4M fees').result, -5880);
        assert.equal(metric(summary, 'Amount due to organiser').result, 111720);
        assert.match(metric(summary, 'Total entry fees').formula, /'Registrations'!M/);
        assert.match(metric(summary, 'Amount due to organiser').formula, /SUM/);
    }
});

test('Rockets Cup outstanding entries and complimentary entries are excluded from the payout', () => {
    const paidEntries = Array.from({ length: 46 }, (_, i) => registration(`paid-${i}`));
    const unpaidEntries = ['pending-a', 'pending-b'].map(id => ({ ...registration(id), payment_status: 'pending' }));
    const compedEntries = Array.from({ length: 4 }, (_, i) => registration(`comped-${i}`));
    const withdrawn = { ...registration('comped-withdrawn'), status: 'withdrawn' };
    const registrations = [...paidEntries, ...unpaidEntries, ...compedEntries, withdrawn];
    const payments = [
        ...paidEntries.map(r => ({ ...payment(r.id), amount: 650 })),
        ...[...compedEntries, withdrawn].map(r => ({
            ...payment(r.id), amount: 0, payment_method: 'manual',
            metadata: { registration_id: r.id, free_entry: true },
        })),
    ];
    const event = { entry_fee: 650, end_date: '2026-11-22' };
    const settlement = calculateEventSettlement({ event, registrations, payments });
    assert.deepEqual([
        settlement.activeEntries, settlement.compedEntries, settlement.totalAmountBilled, settlement.pendingAmount,
        settlement.collected4M, settlement.commission, settlement.dueToOrg,
    ], [52, 4, 31200, 1300, 29900, 1495, 28405]);
    assert.equal(eventPayoutRequestLimit(event, settlement, Date.parse('2026-11-24')).maxRequestable, 28405);

    const allocations = new Map(settlement.allocations.map(a => [a.registration.id, registrationFinanceAmounts(a)]));
    for (const reportType of ['organiser', 'full']) {
        const summary = buildEventFinanceWorkbook({ reportType, activeRegistrationIds: [...allocations.keys()],
            registrations: registrations.map(r => ({ registrationId: r.id, registrationStatus: r.status,
                comped: r === withdrawn, ...allocations.get(r.id) })),
        }).getWorksheet('Summary');
        const comped = metric(summary, 'Complimentary entries');
        assert.equal(comped.value, 0);
        const compedCount = summary.getRow(comped.row).getCell(2);
        const lastRow = reportType === 'organiser' ? 53 : 54;
        assert.deepEqual(compedCount.value, {
            formula: `COUNTIFS('Registrations'!W2:W${lastRow},"Yes",'Registrations'!N2:N${lastRow},"Yes")`, result: 4,
        });
        assert.equal(metric(summary, 'Outstanding entry fees (excluded)').result, 1300);
        const paid = metric(summary, 'Paid to 4M');
        const fee = metric(summary, 'Total 4M fees');
        const due = metric(summary, 'Amount due to organiser');
        assert.equal(paid.result, 29900);
        assert.equal(fee.result, -1495);
        assert.deepEqual(due.value, { formula: `SUM(C${paid.row},C${fee.row})`, result: 28405 });
    }
});

test('empty exports have numeric zero totals and never reference their own footer', () => {
    const wb = buildEventFinanceWorkbook({ registrations: [], activeRegistrationIds: [] });
    assert.equal(wb.getWorksheet('Registrations').getCell('R2').formula, '0');
    assert.equal(wb.getWorksheet('Registrations').getCell('R2').result, 0);
    assert.equal(metric(wb.getWorksheet('Summary'), 'Amount due to organiser').result, 0);
});

test('an unconfirmed withdrawn receipt stays visible in history without blocking funded current entries', () => {
    const s = calculateEventSettlement({ event: { entry_fee: 600 }, registrations: [registration('a'), { ...registration('old'), status: 'withdrawn' }],
        payments: [payment('a'), { ...payment('old'), payment_method: 'manual', metadata: { registration_id: 'old' } }] });
    assert.deepEqual(s.issues, []);
    assert.equal(s.cashHistory.issues.length, 1);
    assert.equal(s.dueToOrg, 570);
    assert.equal(eventPayoutRequestLimit({ end_date: '2026-10-01' }, s).maxRequestable, 570);
});

test('a refund funded by the other holder adjusts the transfer once', () => {
    const input = { event: { entry_fee: 600 }, registrations: [registration('a'), registration('club')],
        payments: [payment('a'), payment('club', 'organiser')] };
    const s = calculateEventSettlement({ ...input, refunds: [{ id: 'cross', payment_id: 'club', event_registration_id: 'club',
        amount: 100, status: 'processed', metadata: { refund_funded_by: '4m' } }] });
    assert.equal(s.collected4M, 600);
    assert.equal(s.collectedOrganiser, 500);
    assert.equal(s.refundFundingAdjustment, -100);
    assert.equal(s.dueToOrg, 470);
    const reserved = calculateEventSettlement({ ...input, refunds: [{ id: 'cross', payment_id: 'a', event_registration_id: 'a',
        amount: 100, status: 'pending', metadata: { refund_funded_by: 'organiser' } }] });
    assert.equal(reserved.collected4M, 500);
    assert.equal(reserved.refundFundingAdjustment, 100);
    assert.equal(reserved.dueToOrg, 575);
});

test('the manual reconciliation charges 4% separately on current sales and withdrawn refunds', () => {
    const event = { id: 479, is_manual: true, entry_fee: 290, end_date: '2025-12-01',
        organiser_fee_bps: 400, organiser_refund_fee_bps: 400, organiser_interim_payments: [{ id: 'first', amount: 5568 }] };
    const registrations = Array.from({ length: 50 }, (_, i) => ({
        ...registration(String(i)), status: i < 34 ? 'registered' : 'withdrawn',
    }));
    const payments = registrations.map(row => ({ ...payment(row.id), amount: 290 }));
    const refunds = payments.slice(35).map(row => ({
        id: 'refund-' + row.id, payment_id: row.id, event_registration_id: row.id, status: 'processed', amount: 290,
    }));
    const source = { registrations, payments, refunds };
    const admin = adminSettlement({ ...source, event });
    const legacy = calculateEventSettlement({ ...source, event: { entry_fee: 290,
        organiser_interim_payments: event.organiser_interim_payments,
        event_organiser_fees: { rate_bps: 400, refund_rate_bps: 400 } } });
    const summary = workerSummaries({ ...source, events: [event] })[0].settlement;
    for (const result of [admin, legacy, summary]) {
        assert.deepEqual([result.grossEntryFees, result.refundFeeBase, result.entryCommission, result.refundCommission,
            result.commission, result.dueToOrg], [9860, 4350, 394.40, 174, 568.40, 3723.60]);
    }
    assert.equal(admin.dueBeforeInterim, 9291.60);
    assert.equal(eventPayoutRequestLimit(event, admin, Date.parse('2025-12-03')).maxRequestable, 3723.60);
    for (const build of [adminWorkbook, buildEventFinanceWorkbook]) {
        for (const reportType of ['full', 'organiser']) {
            const sheet = build({ reportType, registrations: admin.allocations.map(registrationFinanceAmounts),
                commissionBps: admin.commissionBps, refundFeeBps: admin.refundFeeBps, refundFeeBase: admin.refundFeeBase,
                receiptReport: { receipts: admin.receiptRows, withdrawals: [] }, interimPaid: admin.interimPaid }).getWorksheet('Summary');
            const sales = metric(sheet, '4M fee on entry sales');
            const base = metric(sheet, 'Completed entry refunds via 4M');
            const refundFee = metric(sheet, '4M fee on refunds');
            const total = metric(sheet, 'Total 4M fees');
            assert.equal(base.formula, "'4M receipts'!G52");
            assert.equal(refundFee.formula, `-ROUND(C${base.row}*B${refundFee.row},2)`);
            assert.equal(total.formula, `SUM(C${sales.row},C${refundFee.row})`);
            assert.deepEqual([sales.result, base.result, refundFee.result, total.result, metric(sheet, 'Amount due to organiser').result],
                [-394.40, 4350, -174, -568.40, 3723.60]);
        }
    }
});

test('refund fees count completed 4M entry refunds once and ignore reserves, direct receipts and licences', () => {
    const event = { id: 479, is_manual: true, entry_fee: 600, organiser_fee_bps: 0, organiser_refund_fee_bps: 275 };
    const registrations = [registration('4m'), registration('club')];
    const payments = [payment('4m'), payment('club', 'organiser'), { ...payment('lic'), payment_type: 'temp_license' }];
    const refunds = [
        { id: 'paid', payment_id: '4m', amount: 100, status: 'processed', paystack_refund_id: '55' },
        { id: 'pending', payment_id: '4m', amount: 90, status: 'pending' },
        { id: 'failed', payment_id: '4m', amount: 70, status: 'failed' },
        { id: 'direct', payment_id: 'club', amount: 60, status: 'processed' },
        { id: 'license', payment_id: 'lic', amount: 10, status: 'processed', metadata: { cover_type: 'license' } },
    ];
    const verification = { gateway_refunds: [{ reference: 'receipt-4m', refund_id: '55', amount: 100, status: 'processed' }] };
    for (const settle of [calculateEventSettlement, adminSettlement]) {
        const result = settle({ event, registrations, payments, refunds, verification });
        assert.deepEqual([result.entryFeesRefunded, result.refundFeeBase, result.refundReserve, result.entryCommission,
            result.refundCommission, result.dueToOrg], [160, 100, 90, 0, 2.75, 407.25]);
    }
    assert.equal(organiserPayout({ collected4M: 0.10, refundFeeBase: 0.10 }, 500, 500).commission, 0.02);
    for (const rate of [-1, 10001, 300.5, NaN]) assert.throws(() => organiserPayout({ collected4M: 600 }, 0, rate));
});
