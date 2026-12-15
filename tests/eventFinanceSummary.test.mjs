import { getRegistrationEntryFeePaid, paymentStrictlyCoversRegistration } from '../src/utils/paymentRegistrationMatch.js';
import { buildFinanceOverviewSummaries as buildPackagedFinanceSummaries } from '../supabase/functions/event-finance-summary/summary.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildFinanceOverviewSummaries } from '../src/utils/eventFinanceSummary.js';
import { buildEventSettlements } from '../src/utils/eventSettlement.js';
import { createSummaryHandler } from '../supabase/functions/event-finance-summary/handler.mjs';
import { buildSummaryBundle } from '../scripts/build-event-finance-summary.mjs';
import { loadFinanceOverviewSummaries } from '../src/utils/eventFinanceOverviewData.js';
import { readOverviewCache, writeOverviewCache, invalidateOverviewSummary, clearOverviewCache } from '../src/utils/eventFinanceOverviewCache.js';

const source = {
    events: [{ id: 101, is_manual: true, organiser_interim_payments: [{ id: 'payout', amount: 100 }] }, { id: 102, entry_fee: 600 }],
    divisions: [{ id: 'open', event_id: 101, name: 'Open', entry_fee: 600 }],
    registrations: [
        { id: 'a', event_id: 101, email: 'full@example.com', full_name: 'Private Name', division_id: 'open', division: 'Open', status: 'registered', payment_status: 'paid' },
        { id: 'b', event_id: 101, email: 'temp@example.com', division_id: 'open', division: 'Open', status: 'registered', payment_status: 'paid' },
        { id: 'c', event_id: 101, email: 'unpaid@example.com', division_id: 'open', division: 'Open', status: 'registered', payment_status: 'pending' },
        { id: 'comp', event_id: 101, email: 'comp@example.com', division_id: 'open', division: 'Open', status: 'registered', payment_status: 'paid' },
        { id: 'old', event_id: 101, email: 'old@example.com', division_id: 'open', division: 'Open', status: 'withdrawn', payment_status: 'paid' },
    ],
    participants: [{ id: 'ranked', event_id: 102, email: 'ranked@example.com', profile_id: 8, full_name: 'Ranked Player', class_name: 'Open', is_paid: false }],
    payments: [
        { id: 'pay-a', event_id: 101, reference: 'A', amount: 600, status: 'success', payment_type: 'event_entry_fee', payment_method: 'paystack', metadata: { registration_id: 'a' } },
        { id: 'pay-b', event_id: 101, reference: 'B', amount: 600, status: 'success', payment_type: 'event_entry_fee', payment_method: 'cash', metadata: { registration_id: 'b', collection_recipient: 'organiser' } },
        { id: 'pay-comp', event_id: 101, reference: 'COMP', amount: 0, status: 'success', payment_type: 'event_entry_fee', metadata: { registration_id: 'comp', free_entry: true } },
        { id: 'pay-old', event_id: 101, reference: 'OLD', amount: 600, status: 'success', payment_type: 'event_entry_fee', payment_method: 'paystack', metadata: { registration_id: 'old' } },
    ],
    refunds: [{ id: 'refund', payment_id: 'pay-old', event_registration_id: 'old', amount: 550, status: 'processed' }],
    licenses: [{ event_id: 101, identity: 'full@example.com', eligibility: { full: true } }, { event_id: 101, identity: 'temp@example.com', eligibility: { temporary: true } }],
};

test('summary preserves report settlement values, licences and privacy', () => {
    const result = buildFinanceOverviewSummaries(source);
    for (const event of buildEventSettlements(source)) {
        const summary = result.find(row => row.id === event.id);
        for (const [key, value] of Object.entries(summary.settlement)) assert.deepEqual(value, event.settlement[key], key);
        assert.equal(summary.stats.entries, event.settlement.activeEntries);
    }
    assert.deepEqual(result[0].stats.licenses, { full: 1, temp: 1, none: 2 });
    assert.equal(result[0].stats.uniquePlayersCount, 4);
    assert.doesNotMatch(JSON.stringify(result), /Private Name|full@example.com|receiptRows|allocations|registration_id/);
});

test('server bundle is generated from the current report/summary rules', async () => {
    const bundle = await buildSummaryBundle(false);
    const saved = await readFile(new URL('../supabase/functions/event-finance-summary/summary.mjs', import.meta.url), 'utf8');
    assert.equal(saved, bundle.outputFiles[0].text);
    const server = await import('../supabase/functions/event-finance-summary/summary.mjs');
    assert.deepEqual(server.buildFinanceOverviewSummaries(source), buildFinanceOverviewSummaries(source));
});

test('a participant without a profile cannot inherit a numeric namesake’s licence', () => {
    const summaries = buildFinanceOverviewSummaries({ ...source, events: [source.events[1]],
        participants: [source.participants[0], { id: 'no-profile', event_id: 102, full_name: '8', class_name: 'Open' }],
        licenses: [{ event_id: 102, identity: '8', eligibility: { full: true } }],
    });
    assert.deepEqual(summaries[0].stats.licenses, { full: 1, temp: 0, none: 1 });
});

const request = (ids = [101], authorization = 'Bearer user-token') => new Request('https://example.test/summary', {
    method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ event_ids: ids }),
});
function handler({ user = { id: 'actor' }, error = null, data = { ...source, events: [source.events[0]] } } = {}) {
    const calls = [];
    const serve = createSummaryHandler({ url: 'https://project.test', key: 'publishable', summarize: buildFinanceOverviewSummaries,
        createClient(url, key, options) {
            calls.push({ url, key, options });
            return { auth: { getUser: async () => ({ data: { user } }) }, rpc: async (name, args) => { calls.push({ name, args }); return { data, error }; } };
        },
    });
    return { serve, calls };
}

test('summary endpoint uses the caller token and returns compact results from one RPC', async () => {
    const { serve, calls } = handler();
    const response = await serve(request([101, 101]));
    assert.equal(response.status, 200);
    assert.deepEqual(calls[1], { name: 'event_finance_overview_source', args: { p_event_ids: [101] } });
    assert.equal(calls[0].options.global.headers.Authorization, 'Bearer user-token');
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.doesNotMatch(await response.text(), /full@example.com|Private Name|registration_id/);
});

test('summary endpoint rejects anonymous, invalid, oversized, forbidden and incomplete requests', async () => {
    let fixture = handler();
    assert.equal((await fixture.serve(request([101], ''))).status, 401);
    assert.equal(fixture.calls.length, 0);
    for (const ids of [[], [0], ['101'], [1.2], Array(26).fill(101)]) assert.equal((await fixture.serve(request(ids))).status, 400);
    fixture = handler({ user: null });
    assert.equal((await fixture.serve(request())).status, 401);
    assert.equal(fixture.calls.length, 1);
    fixture = handler({ error: { code: '42501', message: 'private database details' } });
    const denied = await fixture.serve(request());
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /private database details/);
    fixture = handler({ data: { events: [] } });
    assert.equal((await fixture.serve(request())).status, 500);
});

test('client batches summaries in groups of 5 and rejects missing or duplicate results', async () => {
    const calls = [];
    const ids = Array.from({ length: 13 }, (_, index) => index + 1);
    const client = { functions: { invoke: async (name, { body }) => {
        calls.push(body.event_ids);
        return { data: { summaries: body.event_ids.map(id => ({ ...buildFinanceOverviewSummaries(source)[0], id })) } };
    } } };
    const batches = [];
    await loadFinanceOverviewSummaries(client, ids, rows => batches.push(rows));
    assert.deepEqual(calls.map(rows => rows.length), [5, 5, 3]);
    assert.deepEqual(batches.flat().map(row => row.id), ids);
    for (const rows of [[], [{ id: 1, stats: {}, settlement: {} }, { id: 1, stats: {}, settlement: {} }]]) {
        await assert.rejects(loadFinanceOverviewSummaries({ functions: { invoke: async () => ({ data: { summaries: rows } }) } }, [1, 2], () => assert.fail('partial results')), /Incomplete/);
    }
    const stale = buildFinanceOverviewSummaries(source)[0];
    delete stale.settlement.basis;
    await assert.rejects(loadFinanceOverviewSummaries({ functions: { invoke: async () => ({ data: { summaries: [stale] } }) } }, [101], () => assert.fail('stale calculation basis')), /Incomplete/);
});

test('memory cache expires, separates account/permission/filter scopes and invalidates edited events everywhere', () => {
    clearOverviewCache();
    const rows = [{ id: 101, stats: { entries: 7 }, settlement: { grossEntryFees: 600 } }];
    writeOverviewCache('actor-a:events-101:gold', rows);
    writeOverviewCache('actor-a:events-101:bronze', rows);
    assert.equal(readOverviewCache('actor-b:events-101:gold'), null);
    assert.equal(readOverviewCache('actor-a:events-102:gold'), null);
    invalidateOverviewSummary(101);
    assert.equal(readOverviewCache('actor-a:events-101:gold')[0].stats, undefined);
    assert.equal(readOverviewCache('actor-a:events-101:bronze')[0].stats, undefined);
    assert.equal(readOverviewCache('actor-a:events-101:gold', Date.now() + 120_001), null);
    clearOverviewCache();
    assert.equal(readOverviewCache('actor-a:events-101:bronze'), null);
});

const paidNameRepairRows = [
    { id: 'entry-a', email: 'first@example.test', full_name: 'Alex Senior', event_id: 104,
        division: 'Open', division_id: 'open', status: 'registered', payment_status: 'paid' },
    { id: 'entry-b', email: 'partner@example.test', full_name: 'Alex Brown Jr.', event_id: 104,
        division: 'Open', division_id: 'open', status: 'registered', payment_status: 'paid' },
];

function nameRepairReceipt(rows, line_items, covers = rows.map(row => ({ type: 'entry', email: row.email, division: row.division }))) {
    return { id: 'paid-fixture', reference: 'REGEV-FIXTURE-NAME', event_id: 104, payment_type: 'event_entry_fee',
        payment_method: 'paystack', status: 'success', amount: line_items.reduce((sum, item) => sum + item.amount, 0),
        metadata: { source: 'manual_event', registration_rows: rows, covers, line_items } };
}

const nameRepairSettlement = (registrations, payments) => ({
    events: [{ id: 104, is_manual: true, entry_fee: 600 }],
    divisions: [{ id: 'open', event_id: 104, name: 'Open', entry_fee: 600 }],
    registrations,
    payments,
});

test('a corrected profile name leaves exact checkout allocations unchanged in reports and the protected preview', async () => {
    const [entry, partner] = paidNameRepairRows;
    const checkout = nameRepairReceipt([partner, entry], [
        { label: 'Alex Brown Jr. — Open', amount: 550 },
        { label: 'Alex Senior — Open', amount: 450 },
    ]);
    const corrected = { ...entry, full_name: 'Alex Brown' };
    const after = nameRepairSettlement([corrected, partner], [checkout]);
    const before = nameRepairSettlement([entry, partner], [checkout]);
    const originalMetadata = JSON.stringify(checkout.metadata);

    const [{ settlement }] = buildEventSettlements(after);
    assert.deepEqual(settlement.allocations.map(({ registration, amount, outstanding }) =>
        [registration.id, amount, outstanding]), [[entry.id, 450, 0], [partner.id, 550, 0]]);
    assert.deepEqual(buildFinanceOverviewSummaries(after), buildFinanceOverviewSummaries(before));
    assert.deepEqual(buildPackagedFinanceSummaries(after), buildFinanceOverviewSummaries(before));
    assert.equal(JSON.stringify(checkout.metadata), originalMetadata);

    const protectedReader = await import('../src/utils/paymentRegistrationMatch.admin.js');
    assert.equal(protectedReader.getRegistrationEntryFeePaid(checkout, corrected), 450);
    assert.equal(protectedReader.getRegistrationEntryFeePaid(checkout, partner), 550);
});

test('exact receipt prices use saved full label identity independently of checkout cover order', () => {
    const [entry, partner] = paidNameRepairRows;
    const mixedEntry = { ...entry, id: 'mixed-a', division: 'Mixed', division_id: 'mixed' };
    const checkout = nameRepairReceipt([entry, partner, mixedEntry], [
        { label: 'Open — Alex Senior', amount: 450 },
        { label: 'Mixed — Alex Senior', amount: 700 },
        { label: 'Open — Alex Brown Jr.', amount: 550 },
        { label: 'SAPA licence', amount: 100 },
    ]);
    const renamed = { ...partner, full_name: 'Alex Brown' };
    assert.equal(getRegistrationEntryFeePaid(checkout, renamed), 550);
    assert.equal(getRegistrationEntryFeePaid(checkout, { ...mixedEntry, full_name: 'Alex Brown' }), 700);

    const savedFees = {
        ...checkout,
        metadata: { ...checkout.metadata, registration_rows: [], division_entry_fees: { Open: 550, Mixed: 700 } },
    };
    assert.equal(getRegistrationEntryFeePaid(savedFees, renamed), 550);
});

test('historical receipts matched only by a stale contact and mutable name need reconciliation before correction', () => {
    const [entry] = paidNameRepairRows;
    const historical = { ...entry, email: 'historical@example.test' };
    const checkout = nameRepairReceipt([historical], [{ label: 'Alex Senior — Open', amount: 450 }]);
    const corrected = { ...entry, full_name: 'Alex Brown' };
    assert.equal(paymentStrictlyCoversRegistration(checkout, entry), true);
    assert.equal(paymentStrictlyCoversRegistration(checkout, corrected), false);
    assert.equal(buildFinanceOverviewSummaries(nameRepairSettlement([entry], [checkout]))[0].stats.outstanding, 0);
    const after = nameRepairSettlement([corrected], [checkout]);
    assert.equal(buildFinanceOverviewSummaries(after)[0].stats.outstanding, 600);
    assert.deepEqual(buildPackagedFinanceSummaries(after), buildFinanceOverviewSummaries(after));
});
