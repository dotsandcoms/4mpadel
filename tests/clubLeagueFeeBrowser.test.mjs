import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { operateClubLeagueFee, readClubLeagueFee } from '../mobile/src/lib/club-league-fee.ts';

const reference = 'CLUB-00000000-0000-4000-8000-000000000019';
const entry = { eventId: '614', round: 1, id: '00000000-0000-4000-8000-000000000017',
    requestId: '00000000-0000-4000-8000-000000000018', payerId: '17', amountCents: 12500, status: 'due', canPay: true };

test('Club League payment clients only open an approved Paystack URL for an exact fee, account and event', async () => {
    let actor = 'one', calls = 0;
    const response = { status: 'checkout', reference, eventId: entry.eventId, feeId: entry.id,
        authorizationUrl: 'https://checkout.paystack.com/synthetic-attempt' };
    const client = {
        auth: { getSession: async () => ({ data: { session: { user: { id: actor } } } }) },
        rpc: async (name, args) => {
            assert.deepEqual([name, args], ['get_my_native_club_league_fee', { p_event: '614' }]);
            return { data: entry };
        },
        functions: { invoke: async (name, options) => {
            calls++;
            assert.equal(name, 'club-league-checkout');
            assert.deepEqual(options.body, { action: 'start', feeId: entry.id, platform: 'native' });
            return { data: response };
        } },
    };
    assert.deepEqual(await readClubLeagueFee(client, '614', 'one'), entry);
    assert.deepEqual(await operateClubLeagueFee(client, entry, 'one', 'start', 'native'), {
        status: 'checkout', authorizationUrl: response.authorizationUrl,
    });
    response.authorizationUrl = 'https://checkout.paystack.com.example.test/padelfee';
    await assert.rejects(operateClubLeagueFee(client, entry, 'one', 'start', 'native'), /saved checkout/);
    response.feeId = entry.requestId;
    await assert.rejects(operateClubLeagueFee(client, entry, 'one', 'start', 'native'), /could not be verified/);
    await assert.rejects(operateClubLeagueFee(client, { ...entry, canPay: false }, 'one', 'start', 'native'), /Reload your entry/);
    actor = 'switched';
    await assert.rejects(operateClubLeagueFee(client, entry, 'one', 'start', 'native'), /account changed/);
    assert.equal(calls, 3);
});

test('authenticated event fee checks reconcile the exact pending payment and disappear on account change', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import ClubLeagueRegistration, { ClubLeagueEntryFee } from './src/components/ClubLeagueRegistration.jsx';
        const original = window.entry;
        let actor = 'payer', status = 'due', ref = undefined, cancelled = false;
        window.calls = [];
        window.registrationReads = 0;
        const client = {
            auth: { getSession: async () => ({ data: { session: { user: { id: actor } } } }) },
            rpc: async (name, args) => {
                if (args.p_event !== original.eventId) throw new Error('Wrong event');
                if (name === 'get_public_native_club_league_registration') { window.registrationReads++; return { data: null }; }
                if (name !== 'get_my_native_club_league_fee') throw new Error('Wrong read');
                return { data: ['payer','partner'].includes(actor) ? {
                    ...original, status, canPay: !cancelled && actor === 'payer' && status === 'due',
                    ...(actor === 'payer' && ref && (!cancelled || status === 'pending') ? { reference:ref } : {}),
                    ...(cancelled && { cancelled: true, refundStatus: status === 'pending' ? 'awaiting_payment' : 'queued' }),
                } : null };
            },
            functions: { invoke: async (name, { body }) => {
                if (name !== 'club-league-checkout' || actor !== 'payer' || body.feeId !== original.id || body.platform !== 'web') {
                    throw new Error('Wrong payment call');
                }
                window.calls.push(body);
                if (body.action === 'start') { status = 'pending'; ref = window.reference; }
                else if (body.action === 'verify' && status === 'pending') status = 'paid';
                else throw new Error('Unexpected checkout action');
                return { data: { status, feeId: original.id, eventId: original.eventId, reference:ref } };
            } },
        };
        function Page() {
            const [viewer, setViewer] = useState(actor);
            const [history, setHistory] = useState(false);
            window.switchActor = next => { actor = next; setViewer(next); };
            window.showCancelledFee = () => {
                actor = 'payer'; status = 'pending'; ref = window.reference; cancelled = true;
                setViewer(actor); setHistory(true);
            };
            return history ? <ClubLeagueEntryFee key={original.eventId + ':' + viewer} client={client}
                eventId={original.eventId} actorId={viewer} cancelledOnly />
                : <ClubLeagueRegistration client={client} eventId={original.eventId} actorId={viewer} />;
        }
        createRoot(document.getElementById('app')).render(<Page />);
    ` }, jsx: 'automatic', bundle: true, write: false });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewport({ width: 390, height: 760, isMobile: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="app"></main>');
    await page.evaluate((fee, code) => { window.entry = fee; window.reference = code; }, entry, reference);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const waitText = value => page.waitForFunction(text => document.querySelector('#app').textContent.includes(text), { timeout: 8000 }, value)
        .catch(async error => { throw new Error(`Missing ${value}. ${await page.$eval('#app', node => node.textContent)} ${errors.join(' ')}`, { cause:error }); });
    const click = value => page.evaluate(text => {
        const button = [...document.querySelectorAll('button')].find(node => node.textContent.trim() === text && !node.disabled);
        if (!button) throw new Error('Missing button ' + text);
        button.click();
    }, value);
    const status = () => page.$eval('#app', node => node.textContent);

    await waitText('Pay entry fee');
    await page.evaluate(() => window.switchActor('partner'));
    await page.waitForFunction(() => document.querySelector('#app').textContent.includes('Entry fee due')
        && !document.querySelector('#app').textContent.includes('Pay entry fee'));
    assert.doesNotMatch(await status(), /Pay entry fee|Check payment/);
    await page.evaluate(() => window.switchActor('payer'));
    await waitText('Pay entry fee');
    await click('Pay entry fee');
    await waitText('Payment awaiting confirmation');
    assert.doesNotMatch(await status(), /Paid|Pay entry fee/);
    await click('Check payment');
    await waitText('Entry fee paid');
    await page.evaluate(() => window.switchActor('outsider'));
    await page.waitForSelector('[aria-label="Club League entry fee"]', { hidden: true });
    assert.doesNotMatch(await status(), /Entry fee|125/);
    assert.deepEqual(await page.evaluate(() => window.calls), ['start', 'verify'].map(action => ({ action, feeId: entry.id, platform: 'web' })));

    const registrationReads = await page.evaluate(() => window.registrationReads);
    await page.evaluate(() => window.showCancelledFee());
    await waitText('Payment awaiting confirmation');
    assert.doesNotMatch(await status(), /Pay entry fee|Resume checkout|125/);
    await click('Check payment');
    await waitText('Refund queued');
    assert.doesNotMatch(await status(), /Check payment|Entry fee paid|125/);
    await page.evaluate(() => window.switchActor('outsider'));
    await page.waitForSelector('[aria-label="Club League entry fee"]', { hidden: true });
    assert.equal(await page.evaluate(() => window.registrationReads), registrationReads);
    assert.deepEqual(await page.evaluate(() => window.calls), ['start', 'verify', 'verify'].map(action => ({ action, feeId: entry.id, platform: 'web' })));
});
