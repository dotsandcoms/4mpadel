import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('web reviews one moved entry, verifies every checkout target and confirms the returned reference', async t => {
    const registrationId = '11111111-1111-4111-8111-111111111111';
    const heldId = '22222222-2222-4222-8222-222222222222';
    const reference = `MBAL-${'a'.repeat(48)}`;
    const receipt = { registrationId, division: 'Advanced', known: true, paid: 100, price: 250, due: 150,
        reviewedDivisionMove: true, canPayBalance: true };
    const heldReceipt = { ...receipt, registrationId: heldId, division: 'Open', known: false, paid: null, due: null, canPayBalance: false };
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import ReviewedDivisionBalances from './src/components/ReviewedDivisionBalances.jsx';
        import { useReviewedDivisionBalances } from './src/hooks/useReviewedDivisionBalances.js';
        const fixture = window.fixture;
        const client = {
            auth: { async getSession() { return { data: { session: { user: { id: window.viewer } } } }; } },
            functions: { async invoke(name, { body }) {
                await window.record(name, body);
                const balance = window.saved ? { ...fixture.receipt, canPayBalance: false, paymentReference: fixture.reference } : fixture.receipt;
                const quote = { ...balance, eventId: 17, eventName: 'Synthetic Event', total: 150 };
                if (body.action === 'summary') return { data: { balances: [balance, fixture.heldReceipt] } };
                if (body.action === 'quote') return { data: { quote, ...(window.saved && { reference: fixture.reference, authorizationUrl: null }) } };
                if (body.action === 'checkout') {
                    if (window.destination === null) window.saved = true;
                    return { data: { quote, reference: fixture.reference, authorizationUrl: window.destination } };
                }
                if (body.action === 'confirm') {
                    if (window.confirmResult === 'pending') return { data: { pending: true, message: 'Awaiting proof of payment.' } };
                    return { data: { paid: true, eventId: window.confirmResult === 'wrong' ? 39 : 17,
                        balance: { ...fixture.receipt, due: 0, paid: 250, canPayBalance: false } } };
                }
                throw new Error('Unexpected balance action');
            } },
        };
        function Page() {
            const balanceRead = useReviewedDivisionBalances(client, 17, 'viewer');
            return <ReviewedDivisionBalances client={client} eventId={17} actorId="viewer" balanceRead={balanceRead}
                reference={fixture.returning} onPaymentConfirmed={window.refreshEntry} />;
        }
        createRoot(document.getElementById('root')).render(<Page />);
    ` }, bundle: true, write: false, jsx: 'automatic' });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const calls = [], destinations = [];
    let refreshedEntries = 0;
    async function open(returning, saved = false) {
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
            window.destination = 'https://checkout.paystack.com.evil.example/synthetic';
            window.confirmResult = 'pending';
        }, { receipt, heldReceipt, reference, returning, saved });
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
    assert.deepEqual(calls.map(([, body]) => body.action), ['summary', 'quote']);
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
    await click(reloaded, 'Check payment status');
    await waitText(reloaded, 'Your payment attempt was saved.');
    assert.equal(await reloaded.$$eval('dialog button[type="submit"]', buttons => buttons.length), 0);
    await click(reloaded, 'Check payment status', 'dialog button');
    await waitText(reloaded, 'Awaiting proof of payment.');
    assert.deepEqual(calls.at(-1), ['native-entry-balance', { action: 'confirm', registrationId, reference, eventId: 17, platform: 'web' }]);
    assert.equal(calls.filter(([, body]) => body.action === 'checkout').length, 3);
    assert.deepEqual(destinations, ['https://checkout.paystack.com/synthetic']);
});
