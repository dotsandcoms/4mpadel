import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('the statement previews, saves and reloads independent sales and refund fees only for a platform Super Admin', { timeout: 30000 }, async t => {
    const { outputFiles } = await build({
        bundle: true, write: false, outdir: 'dist', platform: 'browser', jsx: 'automatic',
        define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
        plugins: [{ name: 'offline', setup(builder) {
            builder.onResolve({ filter: /supabaseClient/ }, () => ({ path: 'client', namespace: 'mock' }));
            builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const supabase = window.client;' }));
        } }],
        stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
            import { createRoot } from 'react-dom/client';
            import './src/pages/AdminPreview.css';
            import Statement from './src/pages/admin-preview/EventIncomeStatement.jsx';
            import Participants from './src/pages/admin-preview/EventParticipantsWorkspace.jsx';
            import { loadPayoutSettlement } from './src/pages/admin-preview/payoutOperations.js';
            const root = createRoot(document.getElementById('app'));
            const session = { user: { id: 'actor' } };
            window.payoutLimit = async () => (await loadPayoutSettlement(window.client, 'club', 42)).rules.maxRequestable;
            window.show = (scopeId, manage) => root.render(<Statement key={scopeId + manage}
                client={window.client} eventId={42} session={session} scopeId={scopeId} canManagePayments={manage}
                onRequestPayout={() => {}} download={payload => { window.report = payload; }} />);
            window.show('all', true);
            window.showImported = () => root.render(<Participants event={window.importedEvent} client={window.client}
                session={session} scopeId="all" initialView="dashboard" canEditFee canManagePayments />);
        ` },
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewport({ width: 1440, height: 980 });
    await page.setContent('<!doctype html><div class="ap-root" style="display:block"><main id="app" class="ap-main"></main></div>');
    await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
    await page.evaluate(() => {
        const event = { id: 42, is_manual: true, event_name: 'Summer Open', organisation_id: 'club', end_date: '2025-05-02' };
        const entry = { id: 'r', event_id: 42, full_name: 'Player', email: 'player@example.test',
            division: 'Open', status: 'registered', payment_status: 'paid' };
        const payment = { id: 'p', reference: 'REGEV-42-p', event_id: 42, payment_type: 'event_entry_fee',
            status: 'success', amount: 4000, payment_method: 'paystack', metadata: { registration_id: entry.id, email: entry.email } };
        window.platform = true;
        window.importedEvent = { ...event, organiser_interim_payments: [], is_manual: false, id: 43, event_name: 'Imported Cup' };
        const withdrawn = { ...entry, id: 'old', email: 'old@example.test', status: 'withdrawn', payment_status: 'refunded' };
        const oldPayment = { ...payment, id: 'old', reference: 'REGEV-42-old', amount: 1000,
            metadata: { registration_id: withdrawn.id, email: withdrawn.email } };
        const refunds = [{ id: 'rf', payment_id: oldPayment.id, event_registration_id: withdrawn.id, amount: 1000, status: 'processed' }];
        window.rate = 500;
        window.refundRate = 0;
        window.writes = [];
        window.client = {
            auth: { getUser: async () => ({ data: { user: { id: 'actor', email: 'actor@example.test' } } }) },
            functions: { invoke: async () => ({ data: {} }) },
            from: table => ({
                select() { return this; }, eq() { return this; }, abortSignal() { return this; },
                in() { return this; }, order() { return this; },
                range: start => ({ abortSignal() { return this; }, data: table === 'tournament_participants' && !start
                    ? [{ ...entry, event_id: 43, class_name: entry.division, is_paid: true }] : table === 'payment_refunds' ? refunds : [] }),
                single: () => ({ data: window.imported ? window.importedEvent : event }),
                maybeSingle: () => ({ data: window.importedEvent }),
                update(patch) { Object.assign(window.importedEvent, patch); return this; },
            }),
            rpc(name, args) {
                if (name === 'event_settlement_status') return { data: [{ event_id: args.p_event_ids[0], stage: 'Complete', days: 2, sapa: !!window.hold, hold: window.hold || null }] };
                if (name === 'event_finance_overview_source' && window.imported) return { abortSignal() { return this; }, data: {
                    events: [{ ...window.importedEvent, entry_fee: 4000, organiser_fee_bps: window.rate }],
                    payments: [{ ...payment, event_id: 43, metadata: { participant_id: entry.id } }],
                    participants: [], divisions: [], refunds: [],
                } };
                if (name === 'event_finance_overview_source') return { data: {
                    events: [{ ...event, entry_fee: 4000, organiser_fee_bps: window.rate, organiser_refund_fee_bps: window.refundRate }],
                    payments: [payment, oldPayment], registrations: [entry, withdrawn], divisions: [], refunds,
                } };
                if (name === 'set_event_organiser_fees') {
                    window.writes.push(args);
                    if (args.p_expected_bps !== window.rate || args.p_expected_refund_bps !== window.refundRate) return { error: { code: '40001' } };
                    window.rate = args.p_rate_bps;
                    window.refundRate = args.p_refund_rate_bps;
                    return { data: { rate_bps: window.rate, refund_rate_bps: window.refundRate } };
                }
                if (name === 'is_super_admin') return { data: window.platform, abortSignal() { return this; } };
                if (!['can_manage_event', 'account_is_active', 'is_organisation_admin'].includes(name)) throw Error(name);
                return { data: true, abortSignal() { return this; } };
            },
        };
    });
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
    const panel = '.ap-statement-breakdowns';
    const edit = panel + ' .ap-section-heading > button';
    const amount = selector => page.$eval(selector + ' .is-total dd', node => node.textContent.replace(/\s/g, ''));
    const setRate = async (value, index = 1) => {
        const selector = 'dialog .ap-fee-field:nth-child(' + index + ') input';
        await page.click(selector, { clickCount: 3 });
        await page.keyboard.press('Backspace');
        await page.type(selector, value);
    };
    await page.waitForSelector(edit);
    assert.equal(await amount(panel), 'R3800,00');
    assert.equal(await page.$eval(panel, el => el.children[0].offsetTop === el.children[1].offsetTop), true);
    await page.click(edit);
    await setRate('100.01');
    assert.equal(await page.$eval('dialog [type=submit]', el => el.disabled), true);
    await setRate('3,25');
    assert.equal(await amount('dialog'), 'R3870,00');
    await setRate('2.555', 2);
    assert.equal(await page.$eval('dialog [type=submit]', el => el.disabled), true);
    await setRate('1.75', 2);
    assert.equal(await amount('dialog'), 'R3852,50');
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    await page.click('dialog [type=submit]');
    await page.waitForFunction(() => document.body.innerText.includes('4M fee on entry sales (3.25%)'));
    assert.deepEqual(await page.evaluate(() => window.writes), [{ p_event_id: 42, p_expected_bps: 500, p_rate_bps: 325,
        p_expected_refund_bps: 0, p_refund_rate_bps: 175 }]);
    assert.equal(await amount(panel), 'R3852,50');
    assert.equal(await page.evaluate(() => window.payoutLimit()), 3852.5);
    const ledger = await page.$eval('.ap-event-ledger', el => el.textContent);
    assert.match(ledger, /4M fee on entry sales \(3\.25%/);
    assert.match(ledger, /4M fee on refunds \(1\.75%/);
    assert.equal(await page.evaluate(() => { window.hold = 'signoff'; return window.payoutLimit(); }), 0);
    await page.click('[aria-expanded=false]');
    await page.click('[aria-label="Excel reports"] button');
    await page.waitForFunction(() => window.report?.commissionBps === 325);
    assert.deepEqual(await page.evaluate(() => [window.report.refundFeeBps, window.report.refundFeeBase]), [175, 1000]);

    await page.setViewport({ width: 390, height: 844 });
    assert.equal(await page.$eval(panel, el => el.children[0].getBoundingClientRect().bottom
        < el.children[1].getBoundingClientRect().top && el.scrollWidth <= el.clientWidth), true);
    await page.click(edit);
    assert.deepEqual(await page.$$eval('dialog input', inputs => inputs.map(node => node.value)), ['3.25', '1.75']);
    assert.ok(await page.$eval('dialog', el => el.scrollWidth <= el.clientWidth));
    await setRate('0', 2);
    assert.equal(await amount('dialog'), 'R3870,00');
    await page.click('dialog [type=submit]');
    await page.waitForFunction(() => document.body.innerText.includes('4M fee on refunds (0%)'));
    assert.equal(await amount(panel), 'R3870,00');
    assert.deepEqual(await page.evaluate(() => window.writes.at(-1)), { p_event_id: 42, p_expected_bps: 325, p_rate_bps: 325,
        p_expected_refund_bps: 175, p_refund_rate_bps: 0 });
    await page.click(edit);
    await setRate('0');
    assert.equal(await amount('dialog'), 'R4000,00');
    await page.evaluate(() => { window.rate = 250; });
    await page.click('dialog [type=submit]');
    await page.waitForSelector('dialog [role=alert]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.body.innerText.includes('4M fee on entry sales (2.5%)'));
    await page.evaluate(() => { window.platform = false; window.show('org:club', true); });
    await page.waitForFunction(() => document.querySelector('[aria-label="Payout calculation"]')
        && !document.body.innerText.includes('Edit 4M fee'));
    assert.equal(await amount(panel), 'R3900,00');
    await page.evaluate(() => { window.hold = null; window.imported = true; window.platform = true; window.rate = 500; window.showImported(); });
    const dashboard = '.ap-imported-dashboard';
    await page.waitForSelector(dashboard + ' .ap-section-heading > button');
    assert.equal(await amount(dashboard), 'R3800,00');
    await page.click(dashboard + ' .ap-section-heading > button');
    await setRate('0');
    await page.click('dialog [type=submit]');
    await page.waitForFunction(() => document.body.innerText.includes('4M fee on entry sales (0%)'));
    assert.equal(await amount(dashboard), 'R4000,00');
    assert.deepEqual(await page.evaluate(() => window.writes.at(-1)), { p_event_id: 43, p_expected_bps: 500, p_rate_bps: 0,
        p_expected_refund_bps: 0, p_refund_rate_bps: 0 });
    await page.waitForFunction(() => document.body.innerText.includes('Record organiser payment'));
    await page.evaluate(() => {
        if (!crypto.randomUUID) crypto.randomUUID = () => 'fixture-id';
        [...document.querySelectorAll('button')].find(b => b.textContent === 'Record organiser payment').click();
    });
    await page.waitForSelector('dialog [type=number]');
    assert.equal(await page.$eval('dialog [type=number]', n => n.max), '4000');
    await page.click('dialog [type=submit]');
    await page.click('dialog [type=submit]');
    await page.waitForSelector('dialog [role=status]');
    assert.equal(await page.evaluate(() => window.importedEvent.organiser_interim_payments[0].amount), 4000);
    assert.deepEqual(errors, []);
});
