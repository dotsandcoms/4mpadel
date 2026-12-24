import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { buildEventIncomeLines, reconcileEventReceipts } from '../src/pages/admin-preview/eventIncomeCalculations.js';
import { calculateEventSettlement } from '../src/utils/eventSettlement.admin.js';

test('refund reserves, unused credit and unallocated club receipts reconcile with the ledger once', () => {
    const event = { entry_fee: 100.25 };
    const registrations = ['one', 'two', 'three'].map(id => ({
        id, email: id + '@example.test', division: 'Open', status: 'registered', payment_status: 'paid',
    }));
    const payment = (id, recipient, amount) => ({
        id, reference: 'receipt-' + id, amount, status: 'success', payment_type: 'event_entry_fee',
        payment_method: recipient === '4m' ? 'paystack' : 'eft', metadata: { registration_id: id, collection_recipient: recipient },
    });
    const payments = [payment('one', '4m', 100.25), payment('two', 'organiser', 100.25), payment('three', '4m', 100.25),
        payment('extra', '4m', 130.55), payment('extra-club', 'organiser', 44.44)];
    payments[3].metadata.unallocated_credit_amount = 24.55;
    const refunds = [
        { id: 'pending', payment_id: 'three', event_registration_id: 'three', amount: 30.03, status: 'pending' },
        { id: 'done', payment_id: 'one', event_registration_id: 'one', amount: 25.25, status: 'processed' },
    ];
    const reportStats = calculateEventSettlement({ event, registrations, payments, refunds });
    assert.deepEqual(reconcileEventReceipts(reportStats), { totalSales: 270.72, allocationAdjustment: -174.99, otherAdjustment: -44.44 });
    assert.equal(reportStats.grossEntryFees, 245.47);
    assert.equal(reportStats.unallocatedCredit4M, 24.55);
    const ledger = buildEventIncomeLines({ event, registrations, payments, refunds, reportStats });
    assert.equal(Math.round(ledger.reduce((sum, row) => sum + row.amount, 0) * 100) / 100, reportStats.dueToOrg);
});

test('Admin reconciles entry sales and records completed organiser transfers against the same event', { timeout: 45000 }, async t => {
    const { outputFiles } = await build({
        bundle: true, write: false, outdir: 'dist', platform: 'browser', jsx: 'automatic',
        loader: { '.woff2': 'dataurl' },
        define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
        plugins: [{ name: 'offline', setup(builder) {
            builder.onResolve({ filter: /supabaseClient/ }, () => ({ path: 'client', namespace: 'mock' }));
            builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const supabase = window.client;' }));
        } }],
        stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
            import { createRoot } from 'react-dom/client';
            import Statement from './src/pages/admin-preview/EventIncomeStatement.jsx';
            import './src/pages/AdminPreview.css';
            import './src/HostedAdminReview.css';
            const root = createRoot(document.getElementById('app'));
            const session = { user: { id: 'actor' } };
            window.show = (scopeId = 'all') => root.render(<Statement key={scopeId}
                client={window.client} eventId={42} session={session} scopeId={scopeId} canManagePayments
                onRequestPayout={() => {}} />);
            window.show();
        ` },
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(5000);
    await page.setViewport({ width: 1280, height: 1100 });
    // A local secure origin supplies crypto.randomUUID for the actual save operation.
    await page.setRequestInterception(true);
    page.on('request', req => req.respond({ contentType: 'text/html', body:
        '<!doctype html><div class="ap-root" style="display:block"><main id="app" class="ap-main"></main></div>' }));
    await page.goto('https://admin.example.test');
    await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
    await page.evaluate(() => {
        const event = window.record = { id: 42, event_name: 'Bronze Open', is_manual: true, organisation_id: 'club',
            start_date: '2025-12-01', entry_fee: 290, organiser_interim_payments: [
                { id: 'first', paid_at: '2025-11-23', amount: 5568, note: 'Men’s division' },
            ] };
        const registrations = Array.from({ length: 50 }, (_, i) => ({
            event_id: 42, id: 'r' + i, email: i + '@example.test', division: 'Open', full_name: 'Player ' + i,
            status: i < 34 ? 'registered' : 'withdrawn', payment_status: i >= 35 ? 'refunded' : 'paid',
        }));
        const payments = registrations.map(r => ({
            event_id: 42, id: r.id, reference: 'REGEV-42-' + r.id, payment_type: 'event_entry_fee',
            status: 'success', amount: 290, payment_method: 'paystack', metadata: { registration_id: r.id, email: r.email },
        }));
        const refunds = payments.slice(35).map(p => ({
            id: 'refund-' + p.id, event_registration_id: p.id, payment_id: p.id, amount: 290, status: 'processed',
        }));
        window.writes = [];
        window.platform = true;
        window.client = {
            auth: { getUser: async () => ({ data: { user: { id: 'actor', email: 'actor@example.test' } } }) },
            rpc(name) {
                if (name === 'event_settlement_status') return { data: [{
                    event_id: 42, stage: 'Complete', days: 0, sapa: true, hold: window.hold || null,
                    signed_at: window.hold ? null : '2025-12-02T09:00:00Z',
                }] };
                if (name === 'event_finance_overview_source') return { data: structuredClone({
                    events: [event], registrations, payments, divisions: [], refunds,
                }) };
                if (name === 'is_super_admin') return { data: window.platform };
                if (!['can_manage_event', 'account_is_active', 'is_organisation_admin', 'log_event_activity'].includes(name)) throw Error(name);
                return { data: true, abortSignal() { return this; } };
            },
            from(table) {
                const filters = {};
                let change;
                return {
                    select() { return this; }, abortSignal() { return this; }, order() { return this; }, in() { return this; },
                    eq(key, value) { filters[key] = value; return this; },
                    is(key, value) { filters[key] = value; return this; },
                    range: () => ({ data: table === 'payment_refunds' ? refunds : [] }),
                    single: () => ({ data: structuredClone(event) }),
                    update(data) { change = data; return this; },
                    maybeSingle() {
                        if (table !== 'calendar') throw Error(table);
                        if (change) {
                            window.writes.push(filters);
                            Object.assign(event, change);
                        }
                        return { data: structuredClone(event) };
                    },
                };
            },
        };
    });
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
    const form = '.ap-record-payout';
    const balance = '.ap-statement-breakdowns .is-total dd';
    const waitBalance = amount => page.waitForFunction((selector, expected) =>
        document.querySelector(selector)?.textContent.replace(/\s/g, '') === expected, {}, balance, amount);
    await waitBalance('R3799,00');
    await page.evaluate(() => document.fonts.ready);
    const amounts = await page.$$eval('.ap-statement-breakdowns dl > div', rows =>
        Object.fromEntries(rows.map(row => [row.querySelector('dt').firstChild.textContent.replace(/\s+/g, ' '),
            row.querySelector('dd').textContent.replace(/\s/g, '')])));
    assert.equal(amounts['Regular · 34 × R 290,00'], 'R9860,00');
    assert.equal(amounts.Paystack, 'R9860,00');
    assert.equal(amounts['EFT / manual'], 'R0,00');
    assert.equal(amounts['Entry receipts across all registrations'], 'R14500,00');
    assert.equal(amounts['Unallocated 4M receipts'], '-R290,00');
    assert.equal(amounts['Total sales before refunds'], 'R14210,00');
    assert.equal(amounts['Completed entry refunds'], '-R4350,00');
    assert.equal(amounts['Final entry sales'], 'R9860,00');
    assert.equal(amounts['Total due to organiser before payments'], 'R9367,00');
    assert.match(await page.$eval('.ap-organiser-payments', node => node.innerText), /23 Nov 2025[\s\S]*Men’s division/);
    // A linked SAPA event can lose its sign-off while a payment is being reviewed.
    await page.type(form + ' [inputmode=decimal]', '100');
    await page.click(form + ' button');
    await page.evaluate(() => { window.hold = 'signoff'; });
    await page.click('dialog [type=submit]');
    await page.waitForSelector('dialog [role=alert]');
    assert.match(await page.$eval('dialog [role=alert]', node => node.textContent), /sign off the SAPA results/);
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    await page.keyboard.press('Escape');
    await page.click('.ap-tab-heading button:last-child');
    await page.waitForFunction(() => document.body.innerText.includes('sign off the SAPA results'));
    assert.equal(await page.$(form), null);
    await page.evaluate(() => { window.hold = null; });
    await page.click('.ap-tab-heading button:last-child');
    await page.waitForSelector(form);
    await page.type(form + ' [inputmode=decimal]', '0');
    assert.ok(await page.$eval(form + ' button', button => button.disabled));
    await page.keyboard.press('Backspace');
    await page.type(form + ' [inputmode=decimal]', '1000,25');
    await page.$eval(form + ' input[type=date]', input => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2025-12-02');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.type(form + ' label:last-of-type input', 'Second payment');
    await page.click(form + ' button');
    await page.waitForSelector('dialog[open]');
    assert.match(await page.$eval('dialog', node => node.innerText.replace(/\s/g, '')), /R2798,75/);
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    await page.click('dialog [type=submit]');
    await waitBalance('R2798,75');
    const { writes, record } = await page.evaluate(() => ({ writes: window.writes, record: window.record }));
    const [first, second] = record.organiser_interim_payments;
    assert.deepEqual(writes, [{ id: 42, organisation_id: 'club', event_name: record.event_name, is_manual: true,
        organiser_interim_payments: JSON.stringify([first]) }]);
    assert.deepEqual([second.paid_at, second.amount, second.note], ['2025-12-02', 1000.25, 'Second payment']);
    await page.setViewport({ width: 390, height: 844 });
    assert.equal(await page.$eval('.ap-statement-breakdowns', el => el.scrollWidth <= el.clientWidth), true);
    await page.click('.ap-organiser-payments [aria-label^="Remove payment 2"]');
    await page.click('dialog [type=submit]');
    await waitBalance('R3799,00');
    assert.deepEqual(await page.evaluate(() => window.record.organiser_interim_payments), [first]);

    // Both scopes have the same balance. Wait for React to replace the platform
    // statement before checking the organiser's read-only controls.
    const platformStatement = await page.$(balance);
    await page.evaluate(() => {
        window.platform = false;
        window.record.end_date = '2025-12-02';
        Date.now = () => Date.parse('2025-12-02T15:00:00+02:00');
        window.record.organiser_interim_payments[0].request_id = 'processed';
        window.show('org:club');
    });
    await page.waitForFunction(node => !node.isConnected, {}, platformStatement);
    await waitBalance('R3799,00');
    assert.match(await page.$eval('.ap-settlement-actions', node => node.textContent), /full available balance/);
    assert.equal(await page.$(form), null);
    assert.equal(await page.$('.ap-organiser-payments button'), null);
    await page.evaluate(() => { window.platform = true; window.show(); });
    await page.waitForSelector(form);
    assert.equal(await page.$('.ap-organiser-payments button'), null);
    await page.type(form + ' [inputmode=decimal]', '75');
    await page.click(form + ' button');
    await page.evaluate(() => { window.record.organiser_interim_payments.push({ id: 'another', amount: 75 }); });
    await page.click('dialog [type=submit]');
    await page.waitForSelector('dialog [role=alert]');
    assert.match(await page.$eval('dialog [role=alert]', node => node.textContent), /Payout history changed/);
    assert.equal(await page.evaluate(() => window.writes.length), 2);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
        window.record.organisation_id = null;
        window.record.organiser_interim_payments = null;
        document.querySelector('.ap-tab-heading button:last-child').click();
    });
    await waitBalance('R9367,00');
    await page.type(form + ' [inputmode=decimal]', '9367.00');
    await page.click(form + ' button');
    await page.click('dialog [type=submit]');
    await waitBalance('R0,00');
    assert.deepEqual(await page.evaluate(() => window.writes.at(-1)),
        { id: 42, organisation_id: null, event_name: record.event_name, is_manual: true, organiser_interim_payments: null });
    assert.deepEqual(errors, []);
});
