import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('a captain reviews and submits a private fixture line-up from the public Fixtures tab', async t => {
    const fixture = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import PublicNativeTeamLeague from './src/components/PublicNativeTeamLeague.jsx';
        window.actor = 'captain';
        window.saved = null;
        window.calls = [];
        const client = { auth: { getUser: async () => ({ data: { user: { id: window.actor } } }) },
            async rpc(name, payload) {
                window.calls.push([name, payload]);
                if (name === 'get_my_native_team_league_lineups') {
                    if (window.actor !== 'captain') return { data: null };
                    const fixture = window.captain.fixtures[0];
                    return { data: { ...window.captain,
                        fixtures: [{ ...fixture, ...(window.saved && { pairs: window.saved.pairs, revision: window.saved.revision }) }] } };
                }
                if (name === 'get_my_native_team_league_score_submission') return { error: { code: 'PGRST202' } };
                const {p_pairs, p_expected_revision} = payload;
                if (window.nextVersionChanged) {
                    window.nextVersionChanged = false;
                    window.saved = { pairs: [['13','12'],['11','12']], revision: 2 };
                    return { error: { code: '40001' } };
                }
                window.saved = { fixtureId: payload.p_fixture, eventId: payload.p_event,
                    teamId: window.captain.teamId, pairs: p_pairs, revision: p_expected_revision + 1 };
                return { data: window.saved };
            }
        };
        function Page() {
            const [actor, setActor] = useState('captain');
            return <><button onClick={() => { window.actor = 'viewer'; setActor('viewer'); }}>Switch account</button>
                <PublicNativeTeamLeague actorId={actor} client={client} season={window.season} tab="league-fixtures" /></>;
        }
        createRoot(document.getElementById('root')).render(<Page />);
    ` }, bundle: true, write: false, jsx: 'automatic' });
    const teamId = '10000000-0000-4000-8000-000000000001';
    const awayId = '10000000-0000-4000-8000-000000000002';
    const fixtureId = '20000000-0000-4000-8000-000000000001';
    const startsAt = '2034-05-01T15:30:00Z';
    const players = ['Captain', 'Partner', 'Reserve'].map((name, i) => ({ id: String(i + 11), name }));
    const season = { eventId: '65', revision: 4, state: 'published', rules: { gamesPerFixture: 2 },
        teams: [{ id: teamId, name: 'Aces', captainId: '11', players }, { id: awayId, name: 'Wolves', players: [{ id: '21', name: 'Opponent' }] }],
        fixtures: [{ id: fixtureId, homeTeamId: teamId, awayTeamId: awayId, round: 1, startsAt, court: 'Centre Court', games: [] }],
    };
    const captain = { eventId: season.eventId, teamId, teamName: 'Aces', gamesPerFixture: 2, players, fixtures: [{
        id: fixtureId, round: 1, startsAt, court: 'Centre Court', opponentName: 'Wolves', revision: 0, pairs: null, editable: true,
    }] };
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 740, isMobile: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>');
    await page.evaluate((league, authorized) => { window.season = league; window.captain = authorized; }, season, captain);
    await page.addScriptTag({ content: fixture.outputFiles[0].text });
    const waitText = label => page.waitForFunction(name => document.body.textContent.includes(name), { polling: 50 }, label);
    const click = label => page.evaluate(name => {
        [...document.querySelectorAll('button')].find(button => button.textContent.trim() === name).click();
    }, label);

    await waitText('Your captain line-ups');
    await click('Set line-up');
    await page.waitForSelector('dialog[open]');
    await click('Review line-up');
    await page.waitForSelector('dialog [role="alert"]');
    assert.equal(await page.$('option[value="21"]'), null);
    for (const [game, slot, value] of [[1, 1, '11'], [1, 2, '12'], [2, 1, '12'], [2, 2, '13']]) {
        await page.select(`select[aria-label="Game ${game} player ${slot}"]`, value);
    }
    await click('Review line-up');
    await waitText('Partner / Reserve');
    assert.equal(await page.evaluate(() => window.calls.filter(([name]) => name === 'save_my_native_team_league_lineup').length), 0);
    await click('Submit line-up');
    await waitText('Line-up shared with your organiser.');
    assert.deepEqual(await page.evaluate(() => window.calls.find(([name]) => name === 'save_my_native_team_league_lineup')), ['save_my_native_team_league_lineup', {
        p_event: '65', p_fixture: fixtureId, p_expected_revision: 0, p_pairs: [['11', '12'], ['12', '13']],
    }]);

    await click('Edit line-up');
    await page.waitForSelector('dialog[open]');
    await page.select('select[aria-label="Game 2 player 2"]', '11');
    await click('Review line-up');
    await waitText('Partner / Captain');
    await page.evaluate(() => { window.nextVersionChanged = true; });
    await click('Submit line-up');
    await waitText('Reload the saved line-up');
    await click('Reload saved line-up');
    await page.waitForFunction(() => window.calls.filter(([name]) => name === 'get_my_native_team_league_lineups').length === 2, { polling: 50 });
    await click('Switch account');
    await page.waitForFunction(() => !document.querySelector('[aria-label="Captain line-ups and scores"]'), { polling: 50 });
    assert.match(await page.$eval('body', node => node.textContent), /AcesvsWolves/);
});
