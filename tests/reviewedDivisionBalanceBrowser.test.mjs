import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { checkedEntryBalanceQuote, entryBalanceCheckoutUrl } from '../src/hooks/useReviewedDivisionBalances.js';

test('balance quotes match the exact entry, event and difference in cents', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const quote = { registrationId: id, division: 'Advanced', known: true, paid: 299.85, price: 450.20,
        due: 150.35, total: 150.35, reviewedDivisionMove: true, canPayBalance: true, eventId: 17 };
    assert.equal(checkedEntryBalanceQuote(quote, id, 17), quote);
    assert.throws(() => checkedEntryBalanceQuote(quote, id, 18), /did not match this event/);
    assert.throws(() => checkedEntryBalanceQuote({ ...quote, total: 450.20, due: 450.20 }, id, 17), /did not match this entry/);
    assert.throws(() => checkedEntryBalanceQuote({ ...quote, paid: 299.855 }, id, 17), /did not match this entry/);
    assert.equal(entryBalanceCheckoutUrl('https://preview:secret@checkout.paystack.com/fictional'), null);
});

test('web reviews one moved entry, verifies every checkout target and confirms the returned reference', async t => {
    const registrationId = '11111111-1111-4111-8111-111111111111';
    const heldId = '22222222-2222-4222-8222-222222222222';
    const ordinaryId = '33333333-3333-4333-8333-333333333333';
    const reference = `MBAL-${'a'.repeat(48)}`;
    const receipt = { registrationId, division: 'Advanced', known: true, paid: 100, price: 250, due: 150,
        reviewedDivisionMove: true, canPayBalance: true };
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import ReviewedDivisionBalances from './src/components/ReviewedDivisionBalances.jsx';
        import { useReviewedDivisionBalances } from './src/hooks/useReviewedDivisionBalances.js';
        const fixture = window.fixture;
        const client = {
            auth: { async getSession() { return { data: { session: { user: { id: window.viewer } } } }; } },
            async rpc(name, args) {
                await window.record(name, args);
                if (name !== 'get_my_host_division_move_balances' || args.p_event !== 17 || args.p_is_test !== false) throw Error('Unexpected balance scope');
                if (window.readMode === 'malformed') return { data: [{ registrationId: 'crossed', state: 'due', canPayBalance: true }] };
                if (window.readMode === 'hold') await new Promise(resolve => { window.releaseRead = resolve; });
                const registrationId = fixture.receipt.registrationId;
                return { data: [
                    { registrationId, state: window.saved ? 'pending' : 'due', canPayBalance: !window.saved },
                    { registrationId: fixture.heldId, state: 'review', canPayBalance: false },
                ] };
            },
            functions: { async invoke(name, { body }) {
                await window.record(name, body);
                const balance = window.saved ? { ...fixture.receipt, canPayBalance: false, paymentReference: fixture.reference } : fixture.receipt;
                const quote = { ...balance, eventId: 17, eventName: 'Synthetic Event', total: 150 };
                if (body.action === 'quote') return { data: { quote, ...(window.saved && { reference: fixture.reference, authorizationUrl: null }) } };
                if (body.action === 'checkout') {
                    if (window.destination === null) window.saved = true;
                    return { data: { quote, reference: fixture.reference, authorizationUrl: window.destination } };
                }
                if (body.action === 'confirm') {
                    if (window.confirmResult === 'pending') return { data: { pending: true, message: 'Awaiting proof of payment.' } };
                    if (window.confirmResult === 'needs-review') return { data: { paid: false, needsReview: true, eventId: 17,
                        message: 'The organiser needs to review this saved payment.',
                        balance: { ...fixture.receipt, known: false, due: null, canPayBalance: false } } };
                    return { data: { paid: true, eventId: window.confirmResult === 'wrong' ? 39 : 17,
                        balance: { ...fixture.receipt, due: 0, paid: 250, canPayBalance: false } } };
                }
                throw new Error('Unexpected balance action');
            } },
        };
        function Page() {
            const balanceRead = useReviewedDivisionBalances(client, 17, 'viewer');
            return <>
                <ReviewedDivisionBalances client={client} eventId={17} actorId="viewer" balanceRead={balanceRead}
                    reference={fixture.returning} showReadStatus onPaymentConfirmed={window.refreshEntry} />
                {[fixture.receipt.registrationId, fixture.heldId, fixture.ordinaryId].map(id => balanceRead.canPayRegularEntryFee(id)
                    && <button type="button" key={id} data-full-pay={id}>Pay standard fee</button>)}
            </>;
        }
        createRoot(document.getElementById('root')).render(<Page />);
    ` }, bundle: true, write: false, jsx: 'automatic' });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const calls = [], destinations = [];
    let refreshedEntries = 0;
    async function open(returning, saved = false, readMode = 'normal') {
        const page = await browser.newPage();
        await page.setViewport({ width: 390, height: 750, isMobile: true, hasTouch: true });
        await page.setRequestInterception(true);
        page.on('request', request => {
            if (request.isNavigationRequest()) destinations.push(request.url());
            void request.respond({ status: 200, contentType: 'text/html', body: '<title>Synthetic checkout</title>' });
        });
        await page.exposeFunction('record', (name, body) => calls.push([name, body]));
        await page.exposeFunction('refreshEntry', () => { refreshedEntries += 1; });
        await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main>');
        await page.evaluate(fixture => {
            window.fixture = fixture;
            window.viewer = 'viewer';
            window.saved = fixture.saved;
            window.readMode = fixture.readMode;
            window.destination = 'https://checkout.paystack.com.evil.example/synthetic';
            window.confirmResult = 'pending';
        }, { receipt, heldId, ordinaryId, reference, returning, saved, readMode });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        return page;
    }
    const waitText = (page, label) => page.waitForFunction(text => document.body.textContent.includes(text), {}, label);
    const click = async (page, label, selector = 'button') => {
        await page.waitForFunction((text, selector) => [...document.querySelectorAll(selector)].some(button => !button.disabled && button.textContent.startsWith(text)), {}, label, selector);
        const handle = await page.evaluateHandle((text, selector) => [...document.querySelectorAll(selector)].find(button => !button.disabled && button.textContent.startsWith(text)), label, selector);
        await handle.asElement().click();
        await handle.dispose();
    };

    const page = await open();
    await waitText(page, 'The organiser can check the original payment');
    assert.equal(await page.$$eval('section > div > button', buttons => buttons.length), 1);
    await click(page, 'Review balance');
    await waitText(page, 'Balance due');
    await waitText(page, 'Verified entry credit');
    assert.deepEqual(calls.map(([name, body]) => body.action || name), ['get_my_host_division_move_balances', 'quote']);
    assert.deepEqual(calls.at(-1), ['native-entry-balance', { action: 'quote', registrationId, eventId: 17, platform: 'web' }]);
    assert.equal(await page.$eval('dialog', dialog => dialog.open && dialog.getBoundingClientRect().width <= window.innerWidth), true);
    await click(page, 'Pay balance');
    await waitText(page, 'Invalid payment destination');
    assert.deepEqual(destinations, []);
    assert.deepEqual(calls.find(([, body]) => body.action === 'checkout'), ['native-entry-balance', { action: 'checkout', registrationId, eventId: 17, platform: 'web', acceptedTotal: 150 }]);
    assert.equal(await page.$$eval('dialog button[type="submit"]', buttons => buttons.length), 0);
    assert.equal(await page.$$eval('dialog button', buttons => buttons.some(button => button.textContent === 'Check payment status')), true);

    await click(page, 'Close');
    await page.waitForFunction(() => !document.querySelector('dialog'));
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Review balance');
    await click(page, 'Review balance');
    await waitText(page, 'Balance due');
    const priorRequests = calls.length;
    await page.evaluate(() => { window.viewer = 'another-player'; });
    await click(page, 'Pay balance');
    await waitText(page, 'The signed-in account changed');
    assert.equal(calls.length, priorRequests);
    assert.deepEqual(destinations, []);

    await click(page, 'Close');
    await page.evaluate(() => {
        window.viewer = 'viewer';
        window.destination = 'https://checkout.paystack.com/synthetic';
    });
    await click(page, 'Review balance');
    await waitText(page, 'Balance due');
    const navigation = page.waitForNavigation();
    await click(page, 'Pay balance');
    await navigation;
    assert.deepEqual(destinations, ['https://checkout.paystack.com/synthetic']);

    const callback = await open(reference);
    await waitText(callback, 'Awaiting proof of payment.');
    assert.deepEqual(calls.find(([, body]) => body.action === 'confirm'), ['native-entry-balance', { action: 'confirm', reference, eventId: 17, platform: 'web' }]);
    await callback.evaluate(() => { window.confirmResult = 'wrong'; });
    await click(callback, 'Check payment status');
    await waitText(callback, 'The verified payment did not match this entry.');
    assert.equal(await callback.evaluate(() => document.body.textContent.includes('Entry balance paid.')), false);
    await callback.evaluate(() => { window.confirmResult = 'needs-review'; });
    await click(callback, 'Check payment status');
    await waitText(callback, 'The organiser needs to review this saved payment.');
    await callback.evaluate(() => { window.confirmResult = 'paid'; });
    await click(callback, 'Check payment status');
    await waitText(callback, 'Entry balance paid.');
    assert.equal(refreshedEntries, 1);
    assert.equal(calls.filter(([, body]) => body.action === 'checkout').length, 2);

    const unavailable = await open();
    await unavailable.evaluate(() => { window.destination = null; });
    await click(unavailable, 'Review balance');
    await waitText(unavailable, 'Balance due');
    await click(unavailable, 'Pay balance');
    await waitText(unavailable, 'Your payment attempt was saved.');
    assert.equal(await unavailable.$$eval('dialog button[type="submit"]', buttons => buttons.length), 0);
    await click(unavailable, 'Check payment status', 'dialog button');
    await waitText(unavailable, 'Awaiting proof of payment.');
    assert.deepEqual(calls.at(-1), ['native-entry-balance', { action: 'confirm', registrationId, reference, eventId: 17, platform: 'web' }]);

    const reloaded = await open(null, true);
    await click(reloaded, 'Check saved payment');
    await waitText(reloaded, 'Your payment attempt was saved.');
    assert.equal(await reloaded.$$eval('dialog button[type="submit"]', buttons => buttons.length), 0);
    await click(reloaded, 'Check payment status', 'dialog button');
    await waitText(reloaded, 'Awaiting proof of payment.');
    assert.deepEqual(calls.at(-1), ['native-entry-balance', { action: 'confirm', registrationId, reference, eventId: 17, platform: 'web' }]);
    assert.equal(calls.filter(([, body]) => body.action === 'checkout').length, 3);
    assert.deepEqual(destinations, ['https://checkout.paystack.com/synthetic']);

    const readbackFailure = await open(null, false, 'malformed');
    await waitText(readbackFailure, 'Your entry balances could not be checked.');
    assert.equal(await readbackFailure.$$eval('[data-full-pay]', buttons => buttons.length), 0);
    assert.equal(await readbackFailure.$$eval('button', buttons => buttons.some(button => button.textContent === 'Review balance')), false);
    await readbackFailure.evaluate(() => { window.readMode = 'normal'; });
    await click(readbackFailure, 'Check entry balances again');
    await waitText(readbackFailure, 'A balance remains after your original payment');
    assert.deepEqual(await readbackFailure.$$eval('[data-full-pay]', buttons => buttons.map(button => button.dataset.fullPay)), [ordinaryId]);

    const loadingReadback = await open(null, false, 'hold');
    await waitText(loadingReadback, 'Checking your entry balances');
    await loadingReadback.waitForFunction(() => typeof window.releaseRead === 'function');
    assert.equal(await loadingReadback.$$eval('[data-full-pay]', buttons => buttons.length), 0);
    await loadingReadback.evaluate(() => { window.readMode = 'normal'; window.releaseRead(); });
    await waitText(loadingReadback, 'A balance remains after your original payment');
    assert.deepEqual(await loadingReadback.$$eval('[data-full-pay]', buttons => buttons.map(button => button.dataset.fullPay)), [ordinaryId]);
});
