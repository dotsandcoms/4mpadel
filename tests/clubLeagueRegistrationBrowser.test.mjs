import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('Club League entry reviews the exact doubles invitation and keeps account and round updates scoped', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import ClubLeagueRegistration from './src/components/ClubLeagueRegistration.jsx';
        const eventId = '615';
        const eligible = { one: { id:'71', name:'North Player' }, two: { id:'72', name:'East Player' } };
        const requestIds = ['00000000-0000-4000-8000-000000000017', '00000000-0000-4000-8000-000000000018'];
        const season = { eventId, round: 2, entrySize: 2, open: true };
        let signupRevision = 3, request = null, actor = null;
        window.writes = [];
        window.reads = [];
        const receipt = () => ({ eventId, round: season.round, signupRevision, rostered: false,
            playerId: eligible[actor].id, request: request?.players.some(p => p.id === eligible[actor].id) ? structuredClone(request) : null });
        const client = {
            auth: { getSession: async () => ({ data: { session: actor ? { user: { id:actor } } : null } }) },
            rpc: async (name, args) => {
                if (args.p_event !== eventId) throw new Error('Wrong event');
                if (name === 'get_public_native_club_league_registration') return window.older
                    ? { error:{ code:'PGRST202' } } : { data:structuredClone(season) };
                if (name === 'get_my_native_club_league_fee') return { error:{ code:'PGRST202' } };
                if (name === 'get_my_native_club_league_registration') {
                    window.reads.push(actor);
                    return { data: eligible[actor] ? receipt() : null };
                }
                if (name === 'search_native_club_league_partners') return actor === 'one' && args.p_query === 'East'
                    ? { data: [eligible.two] } : { data: [] };
                if (name !== 'save_my_native_club_league_registration' || args.p_round !== season.round
                    || args.p_expected_signup_revision !== signupRevision) throw new Error('Wrong operation');
                window.writes.push({ actor, args });
                const current = receipt().request;
                if ((current?.revision ?? 0) !== args.p_expected_revision || (current?.id ?? null) !== args.p_request) {
                    return { error:{ code:'40001' } };
                }
                if (args.p_action === 'request') {
                    if (!season.open || (args.p_partner !== null && args.p_partner !== eligible.two.id)) throw new Error('Wrong request');
                    request = { id: requestIds[season.round - 2], revision:1, inviterId: eligible[actor].id,
                        players: args.p_partner ? [eligible.one, eligible.two] : [eligible[actor]],
                        status: args.p_partner ? 'invited' : 'pending' };
                } else {
                    if (args.p_action === 'accept' && actor !== 'two') throw new Error('Wrong invitee');
                    request = { ...request, revision: request.revision + 1,
                        status: { accept:'pending', decline:'declined', withdraw:'withdrawn' }[args.p_action] };
                }
                return { data:receipt() };
            },
        };
        function Page() {
            const [viewer, setViewer] = useState(null);
            const [eventVersion, setEventVersion] = useState(0);
            window.changeActor = value => { actor = value; setViewer(value); };
            window.closeIntake = () => { season.open = false; window.reloadPanel(); };
            window.newRound = () => { season.round++; season.entrySize = 1; season.open = true; request = null; signupRevision = 1; window.reloadPanel(); };
            window.stale = () => { request.revision++; };
            window.reloadPanel = () => setEventVersion(value => value + 1);
            return <ClubLeagueRegistration key={eventVersion} client={client} eventId={eventId} actorId={viewer}
                onSignIn={() => window.changeActor('one')} />;
        }
        createRoot(document.getElementById('app')).render(<Page />);
    ` }, bundle: true, write: false, jsx: 'automatic' });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 780, isMobile: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="app"></main>');
    if (process.env.FOURM_CLUB_SCORE_CSS) await page.addStyleTag({ path: process.env.FOURM_CLUB_SCORE_CSS });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const waitText = text => page.waitForFunction(value => document.querySelector('#app')?.textContent.includes(value), {}, text);
    const click = text => page.evaluate(value => {
        const button = [...document.querySelectorAll('button')].find(node => node.textContent.trim() === value && !node.disabled);
        if (!button) throw new Error('Missing action ' + value);
        button.click();
    }, text);
    const content = () => page.$eval('#league-registration', el => el.textContent);

    await waitText('Sign in to request a place');
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    await click('Sign in to request a place');
    await waitText('Find and invite partner');
    await click('Find and invite partner');
    await page.type('input[type="search"]', 'East');
    await waitText('East Player');
    await click('East Player');
    await waitText('Send partner invitation');
    await click('Send partner invitation');
    await waitText('Waiting for your partner to accept.');
    assert.match(await content(), /North Player \/ East Player/);
    assert.doesNotMatch(await content(), /Accept invitation/);
    await page.evaluate(() => window.changeActor('other'));
    await waitText('You need an approved 4M player profile');
    assert.doesNotMatch(await content(), /North Player|East Player/);
    await page.evaluate(() => { window.changeActor('two'); window.closeIntake(); });
    await waitText('Entries closed');
    await waitText('Accept invitation');
    if (process.env.FOURM_CLUB_SCORE_SCREENSHOTS) await page.screenshot({
        path: path.join(process.env.FOURM_CLUB_SCORE_SCREENSHOTS, 'club-league-invitation.png'),
    });
    await page.evaluate(() => window.stale());
    await click('Accept invitation');
    await waitText('Your request or round changed.');
    await click('Reload request');
    await waitText('Accept invitation');
    await click('Accept invitation');
    await waitText('Awaiting organiser review.');
    await click('Withdraw request');
    await waitText('This entry request was withdrawn.');
    assert.doesNotMatch(await content(), /Find and invite partner/);
    await page.evaluate(() => window.newRound());
    await waitText('Round 3 · Singles · Entries open');
    await waitText('Request a singles place');
    await click('Request a singles place');
    await waitText('Awaiting organiser review.');
    await page.evaluate(() => { window.older = true; window.reloadPanel(); });
    await waitText('Contact the organiser about entries.');
    assert.deepEqual(await page.evaluate(() => window.writes.map(({ actor, args }) => [actor, args.p_round,
        args.p_expected_signup_revision, args.p_expected_revision, args.p_action, args.p_partner])), [
        ['one', 2, 3, 0, 'request', '72'], ['two', 2, 3, 1, 'accept', null], ['two', 2, 3, 2, 'accept', null],
        ['two', 2, 3, 3, 'withdraw', null], ['two', 3, 1, 0, 'request', null],
    ]);
});
