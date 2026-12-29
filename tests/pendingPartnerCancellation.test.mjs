import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { isPartnerBookingOwner, resolvePartnerPaid } from '../src/utils/partnerPaymentStatus.js';

const ownerEmail = 'zeke@example.com';
const partnerEmail = 'finlay@example.com';
const divisions = [
    { id: 'advanced', event_id: 101, name: "Men's Advanced", entry_fee: 800, is_active: true },
    { id: 'open', event_id: 101, name: "Men's Open", entry_fee: 800, is_active: true },
];
const rows = divisions.flatMap(division => [
    { id: `owner-${division.id}`, event_id: 101, division_id: division.id, division: division.name,
        full_name: 'Zeke Roulstone', email: ownerEmail, registered_by: ownerEmail, status: 'registered',
        payment_status: 'paid', partner_name: 'Finlay Ferguson', partner_email: partnerEmail,
        partner_payment_status: 'paid' }, // Deliberately stale: the partner's own row is authoritative.
    { id: `partner-${division.id}`, event_id: 101, division_id: division.id, division: division.name,
        full_name: 'Finlay Ferguson', email: partnerEmail, registered_by: ownerEmail, status: 'registered',
        payment_status: 'pending', partner_name: 'Zeke Roulstone', partner_email: ownerEmail,
        partner_payment_status: 'paid' },
]);

test('reciprocal invitation links preserve the original inviter as booking owner', () => {
    assert.equal(isPartnerBookingOwner(rows[0], ' ZEKE@EXAMPLE.COM '), true);
    assert.equal(isPartnerBookingOwner(rows[1], partnerEmail), false);
    assert.equal(isPartnerBookingOwner(rows[1], ownerEmail), false);
    assert.equal(isPartnerBookingOwner(rows[0], 'unrelated@example.com'), false);
    assert.equal(isPartnerBookingOwner(null, ''), false);
    assert.equal(isPartnerBookingOwner({ email: ownerEmail }, ownerEmail), false);
    assert.equal(resolvePartnerPaid(rows[0], rows[1]), false);
    assert.equal(resolvePartnerPaid(rows[0], { ...rows[1], payment_status: 'paid' }), true);
});

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), '4m-pending-partner-'));
const output = path.join(temporary, 'fixture.js');
const root = process.cwd();
const mockSupabase = `
import { applyRegistrationWithdrawal, checkRefundEligibility } from '${root}/supabase/functions/paystack-refund/refund-engine.ts';
const scenario = window.__scenario || {};
const viewerEmail = scenario.invitee ? '${partnerEmail}' : '${ownerEmail}';
const event = { id: 101, is_manual: true, event_name: 'Test tournament', start_date: '2099-11-01',
    registration_closes_at: scenario.closed ? '2020-01-01' : '2099-10-31' };
const registrations = ${JSON.stringify(rows)};
if (scenario.paid) for (const row of registrations) row.payment_status = 'paid';
if (scenario.organiserAdded) for (const row of registrations) row.registered_by = 'organiser@example.com';
if (scenario.paymentsClosed) {
    event.registration_closes_at = '2020-01-01';
    event.allow_payments_after_close = false;
}
const tables = { event_registrations: registrations, payments: [], tournament_divisions: ${JSON.stringify(divisions)},
    players: [{ id: 1, email: viewerEmail, name: scenario.invitee ? 'Finlay Ferguson' : 'Zeke Roulstone' }] };
if (scenario.licenseRequirements) {
    registrations.length = 0;
    event.sapa_status = 'Silver';
    event.weekly_payment_policy = 'allow_reserve';
    tables.tournament_divisions.forEach((division, index) => {
        division.license_required = scenario.licenseRequirements[index];
    });
}
if (scenario.mixedPayments) {
    event.registration_closes_at = '2020-01-01';
    event.allow_payments_after_close = scenario.eventDefault;
    tables.tournament_divisions[0].allow_payments_after_close = scenario.eventDefault ? null : true;
    tables.tournament_divisions[1].allow_payments_after_close = scenario.eventDefault ? false : null;
}
window.__tables = tables;
window.__calls = [];
export const fixtureEvent = event;
export const fixtureEmail = viewerEmail;
export const supabase = {
    auth: { getSession: async () => ({ data: { session: null } }) },
    rpc: async (name) => ({ data: name === 'get_event_registrations_for_matching'
        ? structuredClone(registrations.filter(row => row.status !== 'withdrawn')) : [] }),
    from(table) {
        const filters = [];
        let updates;
        const result = () => {
            const matched = (tables[table] || []).filter(row => filters.every(filter => filter(row)));
            if (updates) for (const row of matched) Object.assign(row, updates);
            return { data: structuredClone(matched), error: null };
        };
        const query = {
            select() { return this; }, order() { return this; }, limit() { return this; },
            eq(key, value) { filters.push(row => row[key] === value); return this; },
            is(key, value) { return this.eq(key, value); },
            neq(key, value) { filters.push(row => row[key] !== value); return this; },
            lt(key, value) { filters.push(row => row[key] < value); return this; },
            ilike(key, value) { filters.push(row => String(row[key] || '').toLowerCase() === String(value).toLowerCase()); return this; },
            in(key, values) { filters.push(row => values.includes(row[key])); return this; },
            update(values) { updates = values; return this; },
            insert(payment) { tables[table].push(structuredClone(payment)); return Promise.resolve({ error: null }); },
            maybeSingle: async () => ({ ...result(), data: result().data[0] || null }),
            then(resolve, reject) { return Promise.resolve(result()).then(resolve, reject); },
        };
        return query;
    },
    functions: { async invoke(name, { body }) {
        window.__calls.push({ name, body });
        if (name === 'confirm-manual-payment') {
            const payment = tables.payments.find(row => row.reference === body.reference);
            const [cover] = payment.metadata.covers;
            const partner = registrations.find(row => row.id === cover.registration_id);
            partner.payment_status = 'paid';
            registrations.find(row => row.id === cover.payer_registration_id).partner_payment_status = 'paid';
            return { data: { processed: true } };
        }
        if (window.__rejectRemoval) return { data: { processed: true, refunds: [{ status: 'skipped:closed' }] } };
        if (name !== 'paystack-refund' || body.action !== 'remove_partner') throw new Error('Unexpected operation');
        const owner = registrations.find(row => row.id === body.registration_id);
        if (owner.registered_by !== viewerEmail) throw new Error('Only the booking owner can remove a partner');
        const partner = registrations.find(row => row.email === owner.partner_email && row.division_id === owner.division_id);
        const eligibility = checkRefundEligibility(partner, tables.tournament_divisions, event, viewerEmail, false);
        if (!eligibility.eligible) throw new Error(eligibility.reason);
        await applyRegistrationWithdrawal(supabase, partner);
        return { data: { processed: true, total_refunded_rands: 0, refunds: [{ status: 'processing', registration_id: partner.id }] } };
    } },
};`;

await build({
    stdin: { contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { MemoryRouter } from 'react-router-dom';
        import { Toaster } from 'sonner';
        import Registration from './src/components/ManualEventRegistration.jsx';
        import { fixtureEvent, fixtureEmail } from './src/supabaseClient';
        window.__actions = {};
        createRoot(document.getElementById('root')).render(<MemoryRouter><Toaster />
            <Registration event={fixtureEvent} userEmail={fixtureEmail} theme={{ fill: '#CCFF00' }} registrationActionsRef={window.__actions}
                onStatusChange={status => { window.__status = status; }} />
        </MemoryRouter>);`, resolveDir: root, loader: 'jsx' },
    outfile: output, bundle: true, platform: 'browser', format: 'iife',
    loader: { '.svg': 'dataurl' }, define: { 'process.env.NODE_ENV': '"test"', 'import.meta.env': '{"VITE_PAYSTACK_PUBLIC_KEY_TEST":"pk_test_fixture"}' },
    plugins: [{ name: 'registration-fixture', setup(builder) {
        builder.onResolve({ filter: /^@paystack\/inline-js$/ }, () => ({ path: 'paystack', namespace: 'mock' }));
        builder.onResolve({ filter: /supabaseClient$/ }, () => ({ path: 'supabase', namespace: 'mock' }));
        builder.onResolve({ filter: /\/utils\/licenses$/ }, () => ({ path: 'licenses', namespace: 'mock' }));
        builder.onResolve({ filter: /\/utils\/emails$/ }, () => ({ path: 'emails', namespace: 'mock' }));
        builder.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: {
            supabase: mockSupabase,
            licenses: `export const eventLicense = async () => {
                window.__licenseChecked = true;
                return { active: !window.__scenario.licenseRequirements, label: "Active" };
            };`,
            emails: 'export const sendEmail = async () => {};',
            paystack: 'export default class { checkout(options) { window.__checkout = options; } }',
        }[args.path], loader: 'js', resolveDir: root }));
    } }],
});

const clickText = async (page, text, index = 0) => {
    await page.waitForFunction((text, index) => [...document.querySelectorAll('button')].filter(el => el.textContent.trim() === text)[index], {}, text, index);
    await page.evaluate((text, index) => [...document.querySelectorAll('button')].filter(el => el.textContent.trim() === text)[index].click(), text, index);
};

const loadRegistration = async (page, scenario = {}) => {
    await page.goto('about:blank');
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
    await page.evaluate(value => { window.__scenario = value; }, scenario);
    const css = fs.readdirSync(path.join(root, 'dist/assets')).find(name => /^index-.*\.css$/.test(name));
    if (css) await page.addStyleTag({ path: path.join(root, 'dist/assets', css) });
    await page.addScriptTag({ path: output });
    if (scenario.licenseRequirements) {
        await page.waitForFunction(() => window.__status?.canStartRegistration);
        await page.evaluate(() => window.__actions.current.openRegistration());
        await page.waitForFunction(() => document.body.innerText.includes('Continue to Division'));
        return;
    }
    await page.waitForFunction(() => window.__status?.entries?.length === 2);
    await page.evaluate(() => window.__actions.current.openManageEntry());
};

after(() => fs.rmSync(temporary, { recursive: true, force: true }));

test('registration only prompts for a license when the chosen divisions require one', async () => {
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(10000);
        const visibleText = () => page.evaluate(() => document.body.innerText);
        await loadRegistration(page, { licenseRequirements: [true, true] });
        await page.waitForFunction(() => document.body.innerText.includes('SAPA license status'));
        for (const licenseRequirements of [[false, false], [true, false]]) {
            await loadRegistration(page, { licenseRequirements });
            assert.doesNotMatch(await visibleText(), /licen[cs]e/i);
            await clickText(page, 'No');
            await clickText(page, 'Continue to Division');
            const select = async name => {
                const selector = `button[aria-label="Select Men's ${name}"]`;
                await page.waitForSelector(selector);
                await page.click(selector);
            };
            if (licenseRequirements[0]) {
                await select('Advanced');
                await clickText(page, 'Continue to Review & Pay');
                await page.waitForSelector('input[name="self-license-choice"]');
                await clickText(page, 'Back');
                await select('Advanced');
            }
            await select('Open');
            await clickText(page, 'Continue to Review & Pay');
            await page.waitForFunction(() => document.body.innerText.includes('I confirm that my registration'));
            const review = await visibleText();
            assert.doesNotMatch(review, /licen[cs]e/i);
            assert.match(review, /SAPA rules and regulations/);
            assert.equal(await page.evaluate(() => !!window.__licenseChecked), licenseRequirements.some(Boolean));
        }
    } finally {
        await browser.close();
    }
});

test('pending partner cancellation keeps the paid entry and enables adding another partner', async () => {
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(10000);
        await page.setViewport({ width: 1280, height: 960 });
        await loadRegistration(page);
        await page.waitForFunction(() => [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Cancel pending entry').length === 2);
        await page.waitForFunction(() => [...document.querySelectorAll('.overflow-hidden')].every(el => !el.style.opacity || el.style.opacity === '1'));
        await page.screenshot({ path: '/tmp/4m-partner-entries-desktop.png' });
        await clickText(page, 'Cancel pending entry');
        await page.waitForFunction(() => document.body.textContent.includes('Your entry and payment stay active'));
        await clickText(page, 'Keep partner');
        assert.equal(await page.evaluate(() => window.__calls.length), 0);

        await page.setViewport({ width: 390, height: 844 });
        await clickText(page, 'Cancel pending entry');
        await page.waitForFunction(() => document.body.textContent.includes('Your entry and payment stay active'));
        await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.style.opacity === '1');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await page.screenshot({ path: '/tmp/4m-partner-confirmation-mobile.png' });
        await clickText(page, 'Cancel pending entry', 2);
        await page.waitForFunction(() => window.__status.entries.find(entry => entry.id === 'owner-advanced')?.canAddPartner);
        const state = await page.evaluate(() => ({ rows: window.__tables.event_registrations, calls: window.__calls }));
        assert.equal(state.calls.length, 1);
        assert.deepEqual(state.calls[0], { name: 'paystack-refund', body: { action: 'remove_partner', registration_id: 'owner-advanced' } });
        assert.equal(state.rows.find(row => row.id === 'partner-advanced').status, 'withdrawn');
        assert.equal(state.rows.find(row => row.id === 'owner-advanced').status, 'registered');
        assert.equal(state.rows.find(row => row.id === 'owner-advanced').payment_status, 'paid');
        assert.equal(state.rows.find(row => row.id === 'owner-advanced').partner_email, null);
        assert.equal(state.rows.find(row => row.id === 'partner-open').status, 'registered');
        assert.equal(state.rows.find(row => row.id === 'owner-open').partner_email, partnerEmail);
        await clickText(page, 'Add Partner');
        await page.waitForFunction(() => document.body.textContent.includes('Continue to Review'));

        await loadRegistration(page, { invitee: true });
        assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Cancel pending entry'))), false);
        await page.evaluate(() => window.__actions.current.openRemovePartner('partner-advanced'));
        assert.equal(await page.evaluate(() => document.body.textContent.includes('Cancel pending partner entry?')), false);
        await loadRegistration(page, { closed: true });
        assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Cancel pending entry'))), false);
        await loadRegistration(page, { paid: true });
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Remove partner'));
        assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('Cancel pending entry'))), false);

        await loadRegistration(page);
        await page.evaluate(() => { window.__rejectRemoval = true; });
        await clickText(page, 'Cancel pending entry');
        await page.waitForFunction(() => document.body.textContent.includes('Your entry and payment stay active'));
        await clickText(page, 'Cancel pending entry', 2);
        await page.waitForFunction(() => document.body.textContent.includes('Partner entry could not be cancelled'));
        assert.equal(await page.evaluate(() => window.__status.entries.every(entry => entry.hasPartner)), true);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
});


test('organiser-added teams can pay a pending partner in the selected division', async () => {
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(10000);
        await page.setViewport({ width: 320, height: 844 });
        await loadRegistration(page, { organiserAdded: true });
        await page.waitForFunction(() => document.querySelectorAll('button[aria-label^="Pay for partner"]:enabled').length === 2);
        const button = 'button[aria-label^="Pay for partner"]:enabled';
        const action = await page.$(button);
        assert.equal(await action.evaluate(el => el.textContent.trim()), 'Pay for partner');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        assert.equal(await action.evaluate(el => el.getBoundingClientRect().height >= 44), true);

        await action.focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => [...document.querySelectorAll('h2')].some(h => h.textContent === 'Review & Pay'));
        const review = await page.evaluate(() => {
            const heading = [...document.querySelectorAll('h2')].find(h => h.textContent === 'Review & Pay');
            const wizard = heading.closest('.fixed');
            return {
                text: wizard.textContent,
                checkoutOpened: !!window.__checkout,
                payments: window.__tables.payments.length,
                payDisabled: [...wizard.querySelectorAll('button')].find(b => b.textContent.trim() === 'Pay with Paystack').disabled,
            };
        });
        assert.match(review.text, /Men's Advanced/);
        assert.match(review.text, /Finlay Ferguson/);
        assert.match(review.text, /800,00/);
        assert.doesNotMatch(review.text, /Men's Open|Zeke Roulstone/);
        assert.equal(review.checkoutOpened, false);
        assert.equal(review.payments, 0);
        assert.equal(review.payDisabled, true);
        await page.evaluate(() => {
            const heading = [...document.querySelectorAll('h2')].find(h => h.textContent === 'Review & Pay');
            heading.closest('.fixed').querySelectorAll('input[type="checkbox"]').forEach(input => input.click());
        });
        await clickText(page, 'Pay with Paystack');
        await page.waitForFunction(() => window.__checkout);
        assert.deepEqual(await page.evaluate(() => ({ amount: window.__checkout.amount, covers: window.__checkout.metadata.covers })), {
            amount: 80000,
            covers: [{ type: 'entry', email: partnerEmail, division: "Men's Advanced",
                registration_id: 'partner-advanced', payer_registration_id: 'owner-advanced' }],
        });
        assert.equal(await page.$(button), null, 'disable partner payments while checkout is open');
        const cancelledReference = await page.evaluate(() => window.__checkout.reference);
        await page.evaluate(() => window.__checkout.onCancel());
        await page.waitForFunction(() => [...document.querySelectorAll('button:enabled')].some(b => b.textContent.trim() === 'Pay with Paystack'));
        assert.equal(await page.evaluate(() => window.__tables.payments[0].status), 'cancelled');

        await clickText(page, 'Pay with Paystack');
        await page.waitForFunction(reference => window.__checkout.reference !== reference, {}, cancelledReference);
        await page.evaluate(() => window.__checkout.onSuccess({ reference: window.__checkout.reference }));
        await page.waitForFunction(() => window.__status.entries.find(entry => entry.id === 'owner-advanced')?.partnerPaid);
        await page.waitForFunction(() => [...document.querySelectorAll('h2')].some(h => h.textContent === 'Partner entry paid'));
        await clickText(page, 'Done');
        assert.equal(await page.$$('button[aria-label^="Pay for partner"]').then(buttons => buttons.length), 1);
        assert.equal(await page.evaluate(() => window.__tables.event_registrations.find(row => row.id === 'partner-open').payment_status), 'pending');

        for (const eventDefault of [true, false]) {
            await loadRegistration(page, { mixedPayments: true, eventDefault });
            await page.waitForSelector(button);
            assert.equal((await page.$$(button)).length, 1);
            await page.click(button);
            await page.waitForFunction(() => [...document.querySelectorAll('h2')].some(h => h.textContent === 'Review & Pay'));
            const summary = await page.evaluate(() =>
                [...document.querySelectorAll('h2')].find(h => h.textContent === 'Review & Pay').closest('.fixed').textContent);
            assert.match(summary, /Men's Advanced/);
            assert.doesNotMatch(summary, /Men's Open/);
        }

        for (const scenario of [{ invitee: true }, { paid: true }, { paymentsClosed: true }]) {
            await loadRegistration(page, scenario);
            assert.equal(await page.$('button[aria-label^="Pay for partner"]'), null);
        }
    } finally {
        await browser.close();
    }
});
