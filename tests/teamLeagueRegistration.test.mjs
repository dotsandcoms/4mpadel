import assert from 'node:assert/strict';
import test from 'node:test';
import { pooledSeason } from './fixtures/nativeTeamLeaguePools.mjs';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { readMyTeamLeagueRegistration, readTeamLeagueRegistration, saveTeamLeagueRegistration } from '../src/utils/teamLeagueRegistration.js';
import { rebaseLeagueSignupDraft } from '../src/pages/admin-preview/nativeTeamLeague.js';
import clubRounds from '../mobile/scripts/fixtures/club-league-round.cjs';

const eventId = '65';
const teamId = '10000000-0000-4000-8000-000000000001';
const otherTeamId = '10000000-0000-4000-8000-000000000002';
const registration = { eventId, open: true, teams: [{ id: teamId, name: 'Aces' }, { id: otherTeamId, name: 'Bulls' }] };

test('a fresh approval cannot silently duplicate a player across an unsaved organiser roster', () => {
    const player = { id: '8', name: 'Lee' };
    const saved = { state: 'draft', fixtures: [], rules: { gamesPerFixture: 1 }, teams: registration.teams.map(team => ({ ...team, players: [] })) };
    const refreshed = { ...saved, teams: [{ ...saved.teams[0], players: [player] }, saved.teams[1]] };
    const moved = [saved.teams[0], { ...saved.teams[1], name: 'Match club', players: [player] }];
    assert.throws(() => rebaseLeagueSignupDraft(saved, refreshed, moved, saved.rules), /different team/);
    assert.deepEqual(moved[1].players, [player]);
    const renamed = [saved.teams[0], { ...saved.teams[1], name: 'Match club' }];
    const rebased = rebaseLeagueSignupDraft(saved, refreshed, renamed, saved.rules);
    assert.deepEqual(rebased.teams[0].players, [player]);
    assert.equal(rebased.teams[1].name, 'Match club');
});

test('registration scope distinguishes a pre-migration server from malformed and mismatched receipts', async () => {
    const client = receipt => ({ rpc: async (name, args) => {
        assert.equal(name, 'get_public_native_team_league_registration');
        assert.deepEqual(args, { p_event: eventId });
        return receipt;
    } });
    assert.equal(await readTeamLeagueRegistration(client({ error: { code: 'PGRST202' } }), eventId), null);
    assert.equal(await readTeamLeagueRegistration(client({ data: null }), eventId), null);
    assert.deepEqual(await readTeamLeagueRegistration(client({ data: { ...registration, internal: ['private'] } }), eventId), registration);
    await assert.rejects(readTeamLeagueRegistration(client({ data: { ...registration, eventId: '66' } }), eventId), /verify/);
    await assert.rejects(readTeamLeagueRegistration(client({ data: { ...registration, teams: [registration.teams[0], registration.teams[0]] } }), eventId), /verify/);
    await assert.rejects(readTeamLeagueRegistration(client({ error: new Error('offline') }), eventId), /offline/);
});

test('a claimed Club League is a distinct closed registration receipt for the exact event', async () => {
    const club = { eventId, open: false, teams: [], format: 'club' };
    const client = data => ({ rpc: async () => ({ data }) });
    assert.deepEqual(await readTeamLeagueRegistration(client({ ...club, eventId: Number(eventId) }), eventId), club);
    for (const invalid of [
        { ...club, eventId: '66' },
        { ...club, open: true },
        { ...club, teams: registration.teams },
        { ...club, format: 'unknown' },
    ]) {
        await assert.rejects(readTeamLeagueRegistration(client(invalid), eventId), /verify/);
    }
});

test('a player request checks the auth actor and the exact receipt for the event and revision', async () => {
    const actorId = 'player-session';
    let auth = actorId;
    let calls = 0;
    const current = { status: 'none', teamId: null, revision: 0 };
    const client = { auth: { getUser: async () => ({ data: { user: { id: auth } } }) }, rpc: async () => {
        calls += 1;
        auth = 'another-player';
        return { data: { eventId, status: 'pending', teamId, revision: 1 } };
    } };
    await assert.rejects(saveTeamLeagueRegistration(client, registration, current, actorId, 'request', 'foreign-team'), /Review/);
    assert.equal(calls, 0);
    await assert.rejects(saveTeamLeagueRegistration(client, registration, current, actorId, 'request', teamId), /Sign in again/);
    assert.equal(calls, 1);
    await assert.rejects(readMyTeamLeagueRegistration(client, registration, actorId), /Sign in again/);
    assert.equal(calls, 1);
    auth = actorId;
    client.rpc = async () => ({ data: { eventId, status: 'pending', teamId, revision: 9 } });
    await assert.rejects(saveTeamLeagueRegistration(client, registration, current, actorId, 'request', teamId), /check whether/);
    const rostered = { status: 'rostered', teamId, revision: 3 };
    client.rpc = async () => ({ data: { eventId, ...rostered } });
    assert.deepEqual(await readMyTeamLeagueRegistration(client, registration, actorId), rostered);
});

test('players can sign in, request, reload, withdraw and see their approved team in a closed league', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import TeamLeagueRegistration from './src/components/TeamLeagueRegistration.jsx';
        window.actor = null;
        window.calls = [];
        window.mine = { eventId: window.registration.eventId, status: 'none', teamId: null, revision: 0 };
        const client = { auth: { getUser: async () => ({ data: { user: { id: window.actor } } }) },
            async rpc(name, payload) {
                window.calls.push([name, payload]);
                if (name === 'get_my_native_team_league_registration') return { data: window.actor === 'player' ? window.mine : null };
                if (window.conflict) { window.conflict = false; return { error: { code: '40001' } }; }
                window.mine = { ...window.mine, status: payload.p_action === 'withdraw' ? 'withdrawn' : 'pending',
                    teamId: payload.p_team ?? window.mine.teamId, revision: payload.p_expected_revision + 1 };
                return { data: window.mine };
            }
        };
        function Page() {
            const [actor, setActor] = useState(null);
            const [registration, setRegistration] = useState(window.registration);
            const updateActor = value => { window.actor = value; setActor(value); };
            return <><button onClick={() => updateActor('viewer')}>Switch account</button>
                <button onClick={() => {
                    window.mine = { ...window.mine, status: 'approved', revision: window.mine.revision + 1 };
                    setRegistration({ ...registration, open: false });
                    document.dispatchEvent(new Event('visibilitychange'));
                }}>Approve and close</button>
                <TeamLeagueRegistration client={client} registration={registration} actorId={actor} onSignIn={() => updateActor('player')} />
            </>;
        }
        createRoot(document.getElementById('root')).render(<Page />);
    ` }, bundle: true, write: false, jsx: 'automatic' });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 740, isMobile: true, hasTouch: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>');
    await page.evaluate(value => { window.registration = value; }, registration);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const waitText = text => page.waitForFunction(value => document.body.textContent.includes(value), { polling: 50 }, text);
    const click = async label => {
        await waitText(label);
        await page.evaluate(name => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === name).click(), label);
    };
    await waitText('Sign in to request a place');
    assert.equal(await page.evaluate(() => window.calls.length), 0);
    await click('Sign in to request a place');
    await page.waitForSelector('#league-registration select');
    assert.equal(await page.$eval('select', elem => elem.labels[0].textContent), 'Team');
    assert.equal(await page.$eval('button[type="submit"]', elem => elem.disabled), true);
    await page.select('select', teamId);
    await click('Request a place');
    await waitText('Your request to join Aces is awaiting review.');
    assert.deepEqual(await page.evaluate(() => window.calls[1]), ['save_my_native_team_league_registration', {
        p_event: '65', p_team: teamId, p_expected_revision: 0, p_action: 'request',
    }]);

    await page.evaluate(() => { window.conflict = true; });
    await click('Withdraw request');
    await waitText('Your request changed.');
    await click('Reload request');
    await click('Withdraw request');
    await waitText('You withdrew your team request.');
    assert.deepEqual(await page.evaluate(() => window.calls.at(-1)[1]), {
        p_event: '65', p_team: null, p_expected_revision: 1, p_action: 'withdraw',
    });
    await page.select('select', otherTeamId);
    await click('Request a place');
    await waitText('Your request to join Bulls is awaiting review.');
    await click('Approve and close');
    await waitText('League registration is closed.');
    await waitText('You’re on Bulls.');
    assert.equal(await page.$('#league-registration select'), null);
    await click('Switch account');
    await waitText('You need an approved 4M player profile');
    assert.doesNotMatch(await page.$eval('#league-registration', elem => elem.textContent), /Bulls/);
});

test('the public event route opens team registration and pooled fixtures, and keeps Club League checkout entry-only', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
        import { HelmetProvider } from 'react-helmet-async';
        import EventDetails from './src/pages/EventDetails.jsx';
        createRoot(document.getElementById('root')).render(<HelmetProvider>
            <MemoryRouter initialEntries={[{ pathname:'/events/65', state:{ eventCta:'register' }}]}>
                <Link to="/events/66">Legacy event</Link>
                <Link to="/events/65?section=signup">My team request</Link>
                <Link to={'/events/65?tab=Draws&match='+window.linkedFixture}>Pooled fixture</Link>
                <Link to="/events/67?section=signup">Club League registration</Link>
                <Link to="/events/67?tab=fixtures">Unreleased Club League</Link>
                <Link to="/events/67" state={{eventCta:'pay'}}>Pay valid Club League balances</Link>
                <Link to="/events/68?tab=fixtures">Completed rounds from a cancelled league</Link>
                <Link to="/events/69">Cancelled Club fee without completed rounds</Link>
                <Routes><Route path="/events/:slug" element={<EventDetails />} /></Routes>
            </MemoryRouter></HelmetProvider>);
    ` }, bundle: true, write: false, jsx: 'automatic', loader: { '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty', '.css': 'empty' },
    define: { 'import.meta.env': '{}' }, plugins: [{ name: 'league-event-fixture', setup(plugin) {
        plugin.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'supabase', namespace: 'league-fixture' }));
        plugin.onResolve({ filter: /\.\.\/components\/(?:ManualEventRegistration|Navbar)$/ }, args => ({ path: args.path, namespace: 'league-fixture' }));
        plugin.onLoad({ filter: /./, namespace: 'league-fixture' }, args => {
            if (args.path.endsWith('ManualEventRegistration')) return { loader: 'jsx', resolveDir: process.cwd(), contents: `
                import React, { useEffect } from 'react';
                export default function ManualEventRegistration({ event, existingEntriesOnly, registrationActionsRef }) {
                    useEffect(() => {
                        registrationActionsRef.current = {
                            openRegistration: () => { window.divisionWizard = true; },
                            openPayFlow: () => { window.paidFromEvent = event.id; },
                        };
                        return () => { registrationActionsRef.current = null; };
                    }, [event.id, registrationActionsRef]);
                    return <div data-division-bookings={event.id}>{existingEntriesOnly ? 'Existing bookings' : 'New division sign-up'}</div>;
                }
            ` };
            if (args.path.endsWith('Navbar')) return { contents: 'export default () => null;' };
            return { contents: `
                const item = id => ({ id: Number(id), slug: id, event_name: id === '65' ? 'League test event' : 'Division test event',
                    is_manual: true, is_league: id !== '66', is_visible: true, venue: '4M Test Courts', start_date: '2034-07-01', end_date: '2034-07-08',
                    ...(['68','69'].includes(id) && { event_status:'cancelled' }),
                    ...(id === '69' && { is_visible:false, registration_access:'code' }) });
                const auth = { getSession: async () => ({ data: { session: { user: { id:'player', email:'player@example.invalid' } } } }),
                    getUser: async () => ({ data: { user: { id:'player' } } }), onAuthStateChange: () => ({ data: {} }) };
                export const isSupabaseConfigured = () => true;
                export const supabase = { auth, storage: { from: () => ({ getPublicUrl: () => ({ data: {} }) }) },
                    from(table) {
                        let scope;
                        const query = new Proxy({}, { get(_target, property) {
                            if (property === 'then') return resolve => resolve({ data: [], count: 0 });
                            if (['maybeSingle','single'].includes(property)) return async () => ({ data: table === 'calendar' && scope ? item(scope) : null });
                            if (property === 'eq') return (key,value) => { if (key === 'id') scope = String(value); return query; };
                            return () => query;
                        } });
                        return query;
                    },
                    async rpc(name, payload) {
                        if (['68','69'].includes(payload?.p_event)) window.cancelledReads.push([name, payload.p_event]);
                        if (name === 'get_public_cancelled_native_club_league') return { data: payload.p_event === '68' ? window.clubHistory : null };
                        if (name === 'get_my_native_club_league_fee' && payload.p_event === '69') return { data: {
                            eventId:'69', id:'00000000-0000-4000-8000-000000000017', requestId:'00000000-0000-4000-8000-000000000018',
                            round:1, payerId:'17', amountCents:12500, status:'void', canPay:false, cancelled:true,
                        } };
                        if (name === 'get_public_native_team_league_with_pools') return { data: payload.p_event === '65' ? window.poolPublication ?? null : null };
                        if (name === 'get_public_native_team_league_registration') return {
                            data: payload.p_event === '67' ? { eventId:67, open:false, teams:[], format:'club' } : await window.verifiedLeague,
                        };
                        if (name === 'get_my_native_team_league_registration') {
                            if (payload.p_event === '67') window.clubTeamRegistrationRequested = true;
                            return { data:{ eventId:payload.p_event, status:'none', teamId:null, revision:0, ...window.myLeagueRequest } };
                        }
                        if (name === 'get_public_native_club_league_registration') {
                            return { data: payload.p_event === '67' ? window.clubSignup ?? null : null };
                        }
                        if (name === 'get_my_native_club_league_registration') {
                            return { data: payload.p_event === '67' ? {
                                eventId:'67', round:1, signupRevision:1, playerId:'17', rostered:false, request:null,
                            } : null };
                        }
                        return { data:null };
                    }
                };
            ` };
        });
    } }] });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', request => (request.url() === 'http://league-registration.fixture.invalid/'
        ? request.respond({ status: 200, contentType: 'text/html', body: '<main id="root"></main>' }) : request.abort()).catch(() => {}));
    await page.goto('http://league-registration.fixture.invalid/');
    await page.evaluate((match, nativeReceipt) => {
        window.linkedFixture = match;
        window.verifiedLeague = new Promise(resolve => { window.setVerifiedLeague = resolve; });
        window.cancelledReads = [];
        window.clubHistory = { ...nativeReceipt, eventId:'68', rounds: nativeReceipt.rounds.slice(0, 1) };
    }, pooledSeason.fixtures[2].id, clubRounds.nativeReceipt);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.waitForSelector('[data-division-bookings="65"]');
    assert.equal(await page.$eval('[data-division-bookings="65"]', element => element.textContent), 'Existing bookings');
    assert.equal(await page.evaluate(() => !!window.divisionWizard), false);
    await page.evaluate(value => window.setVerifiedLeague(value), registration);
    await page.waitForSelector('#league-registration select');
    await page.waitForFunction(() => document.activeElement?.id === 'league-registration', { polling: 50 });
    assert.equal(await page.evaluate(() => !!window.divisionWizard), false);
    await page.$eval('a[href="/events/66"]', link => link.click());
    await page.waitForSelector('[data-division-bookings="66"]');
    assert.equal(await page.$eval('[data-division-bookings="66"]', element => element.textContent), 'New division sign-up');
    assert.equal(await page.$('#league-registration'), null);

    await page.evaluate(teamId => { window.myLeagueRequest = { status: 'pending', teamId, revision: 1 }; }, teamId);
    await page.$eval('a[href$="section=signup"]', link => link.click());
    await page.waitForFunction(() => document.activeElement?.id === 'league-registration'
        && document.activeElement.textContent.includes('Your request to join Aces is awaiting review.'), { polling: 50 });
    assert.equal(await page.evaluate(() => !!window.divisionWizard), false);

    await page.$eval('a[href="/events/66"]', link => link.click());
    await page.waitForSelector('[data-division-bookings="66"]');
    await page.evaluate(season => { window.poolPublication = season; }, pooledSeason);
    await page.$eval('a[href*="tab=Draws"]', link => link.click());
    await page.waitForSelector('#league-fixtures-heading');
    assert.equal(await page.$eval('select[aria-label="League pool"]', select => select.value), pooledSeason.pools[1].id);
    assert.match(await page.$eval('li[aria-current="true"]', card => card.textContent), /DovesvsEagles/);

    await page.$eval('a[href="/events/67?section=signup"]', link => link.click());
    await page.waitForFunction(() => document.activeElement?.id === 'league-registration'
        && document.activeElement.textContent.includes('Contact the organiser about entries.'), { polling: 50 });
    assert.equal(await page.$eval('[data-division-bookings="67"]', element => element.textContent), 'Existing bookings');
    assert.equal(await page.$('#league-registration select'), null);
    assert.equal(await page.evaluate(() => !!window.clubTeamRegistrationRequested || !!window.divisionWizard), false);

    await page.$eval('a[href="/events/67?tab=fixtures"]', link => link.click());
    await page.waitForFunction(() => document.body.textContent.includes('Club League round awaiting publication'));
    assert.equal(await page.$('#league-fixtures-heading'), null);
    assert.equal(await page.$('select[aria-label="Club League pool"]'), null);

    assert.equal(await page.$('[data-division-bookings="67"]'), null);
    await page.$eval('a[href="/events/67"]', link => link.click());
    await page.waitForFunction(() => window.paidFromEvent === 67, { polling: 50 });
    assert.equal(await page.$eval('[data-division-bookings="67"]', element => element.textContent), 'Existing bookings');

    await page.evaluate(() => {
        window.clubSignup = { eventId: '67', round: 1, entrySize: 1, open: true };
    });
    await page.$eval('a[href="/events/66"]', link => link.click());
    await page.waitForSelector('[data-division-bookings="66"]');
    await page.$eval('a[href="/events/67?section=signup"]', link => link.click());
    await page.waitForFunction(() => document.activeElement?.id === 'league-registration'
        && document.activeElement.textContent.includes('Request a singles place'), { polling: 50 });
    assert.equal(await page.$eval('[data-division-bookings="67"]', element => element.textContent), 'Existing bookings');

    await page.$eval('a[href="/events/68?tab=fixtures"]', link => link.click());
    await page.waitForFunction(() => document.querySelector('[aria-label="Club League"]')?.textContent.includes('North vs South'));
    const completed = await page.$eval('[aria-label="Club League"]', section => section.textContent);
    assert.match(completed, /6–2 · 6–2/);
    assert.doesNotMatch(completed, /Championship Pool|Enter result|Propose time/);
    assert.equal(await page.$('#league-registration'), null);

    await page.$eval('a[href="/events/69"]', link => link.click());
    await page.waitForFunction(() => window.cancelledReads.some(([method, id]) => id === '69' && method === 'get_public_cancelled_native_club_league'));
    await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Overview')?.click());
    await page.waitForFunction(() => document.querySelector('[aria-label="Club League entry fee"]')?.textContent.includes('Entry fee cancelled'));
    assert.match(await page.$eval('body', node => node.textContent), /hidden from the public calendar/);
    assert.equal(await page.$('#league-registration'), null);
    assert.doesNotMatch(await page.$eval('[aria-label="Club League entry fee"]', section => section.textContent), /Pay entry fee|Resume checkout|125/);
    assert.deepEqual(await page.evaluate(() => window.cancelledReads.filter(([name]) => /club_league/.test(name))), [
        ['get_public_cancelled_native_club_league', '68'],
        ['get_public_cancelled_native_club_league', '69'],
        ['get_my_native_club_league_fee', '69'],
    ]);
});
