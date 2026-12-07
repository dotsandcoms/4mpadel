import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { pooledSeason } from './fixtures/nativeTeamLeaguePools.mjs';

test('the linked Team League fixture accepts a private captain report after review', async t => {
    const browserFixture = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import PublicNativeTeamLeague from './src/components/PublicNativeTeamLeague.jsx';
        window.actor = 'captain';
        window.calls = [];
        window.submission = null;
        window.remoteRevision = window.season.revision;
        const envelope = () => ({ eventId: window.season.eventId, fixtureId: window.matchId,
            teamId: window.captain.teamId, seasonRevision: window.remoteRevision, open: true, submission: window.submission });
        const client = { auth: { getUser: async () => ({ data: { user: { id: window.actor } } }) },
            async rpc(name, payload) {
                window.calls.push([name, payload]);
                if (name === 'get_my_native_team_league_lineups') return { data: window.actor === 'captain' ? window.captain : null };
                if (name === 'get_my_native_team_league_score_submission') return {
                    data: window.actor === 'captain' && payload.p_fixture === window.matchId ? envelope() : null,
                };
                if (name !== 'save_my_native_team_league_score_submission') throw Error('Unexpected call');
                if (window.nextVersionChanged) {
                    window.nextVersionChanged = false;
                    window.remoteRevision += 1;
                    window.submission = { ...window.submission, revision: 2, status: 'superseded',
                        games: window.submission.games.map(game => ({ ...game, awayPlayerIds: ['900', '901'] })) };
                    return { error: { code: '40001' } };
                }
                window.submission = { id: '40000000-0000-4000-8000-000000000001', fixtureId: payload.p_fixture,
                    teamId: window.captain.teamId, status: 'pending', revision: payload.p_expected_revision + 1, games: payload.p_games };
                return { data: envelope() };
            }
        };
        function Page() {
            const [actor, setActor] = useState(window.actor);
            const [season, setSeason] = useState(window.season);
            return <><button onClick={() => { window.actor = 'viewer'; setActor('viewer'); }}>Switch account</button>
                <PublicNativeTeamLeague actorId={actor} client={client} season={season} tab="league-fixtures"
                    matchId={window.matchId} onRefreshSeason={() => setSeason({ ...season, revision: window.remoteRevision })} /></>;
        }
        createRoot(document.getElementById('root')).render(<Page />);
    ` }, bundle: true, write: false, jsx: 'automatic' });
    const [first, match] = pooledSeason.fixtures.slice(1, 3);
    const team = pooledSeason.teams.find(item => item.id === match.homeTeamId);
    const opponents = ['Cobras', 'Eagles'];
    const captain = {
        eventId: pooledSeason.eventId, teamId: team.id, teamName: team.name, gamesPerFixture: 1, players: team.players,
        fixtures: [first, match].map((item, index) => ({
            id: item.id, round: item.round, startsAt: item.startsAt, court: item.court, opponentName: opponents[index],
            revision: index, pairs: index ? [['7', '8']] : null, editable: index === 0,
        })),
    };
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 740, isMobile: true, hasTouch: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>');
    await page.evaluate(data => Object.assign(window, data), { season: pooledSeason, captain, matchId: match.id });
    await page.addScriptTag({ content: browserFixture.outputFiles[0].text });
    const waitText = value => page.waitForFunction(label => document.body.textContent.includes(label), { polling: 50 }, value);
    const click = value => page.evaluate(label => {
        [...document.querySelectorAll('button')].find(button => button.textContent.trim() === label).click();
    }, value);
    const saveCalls = () => page.evaluate(() => window.calls.filter(([name]) => name === 'save_my_native_team_league_score_submission'));
    const scoreInput = (set, side) => `dialog input[aria-label="Game 1 set ${set} ${side} score"]`;

    await waitText('Report fixture scores');
    assert.match(await page.$eval('ul li[aria-current="true"]', row => row.textContent), /DovesvsEagles/);
    assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name === 'get_my_native_team_league_score_submission')),
        [['get_my_native_team_league_score_submission', { p_event: '65', p_fixture: match.id }]]);
    const publicFixture = await page.$eval('ul li[aria-current="true"]', row => row.textContent);
    await click('Report fixture scores');
    await page.waitForSelector('dialog[open]');
    const rosterValue = (side, slot) => page.$eval(`select[aria-label="Game 1 ${side} player ${slot}"]`, input => input.value);
    assert.equal(await rosterValue('home', 1), '7');
    assert.equal(await rosterValue('away', 1), '');
    assert.equal(await page.$('dialog select[aria-label*="away"] option[value="7"]'), null);
    await click('Review score report');
    await waitText('Choose two different players');
    await page.select('select[aria-label="Game 1 away player 1"]', '9');
    await page.select('select[aria-label="Game 1 away player 2"]', '10');
    const scores = [[1, 'home', '6'], [1, 'away', '4'], [2, 'home', '7'], [2, 'away', '6']];
    for (const [set, side, score] of [...scores, [3, 'home', '1']]) {
        await page.type(scoreInput(set, side), score);
    }
    await click('Review score report');
    await waitText('Enter a completed best-of-three score');
    await page.focus(scoreInput(3, 'home'));
    await page.keyboard.press('Backspace');
    await click('Review score report');
    await waitText('6–4 · 7–6');
    assert.deepEqual(await saveCalls(), []);
    await click('Send score report');
    await waitText('Awaiting organiser review');
    const games = [{ homePlayerIds: ['7', '8'], awayPlayerIds: ['9', '10'], sets: [[6, 4], [7, 6]] }];
    assert.deepEqual(await saveCalls(), [['save_my_native_team_league_score_submission', {
        p_event: '65', p_fixture: match.id, p_expected_season_revision: 7, p_expected_revision: 0, p_games: games,
    }]]);
    assert.equal(await page.$eval('ul li[aria-current="true"]', row => row.textContent), publicFixture);

    await click('Edit score report');
    await page.waitForSelector('dialog[open]');
    assert.equal(await rosterValue('away', 2), '10');
    assert.equal(await page.$eval(scoreInput(1, 'home'), input => input.value), '6');
    await click('Review score report');
    await page.evaluate(() => { window.nextVersionChanged = true; });
    await click('Send score report');
    await waitText('The fixture or score report changed');
    await click('Reload score report');
    await waitText('Previous report closed');
    await click('Report fixture scores');
    await page.waitForSelector('dialog[open]');
    assert.equal(await rosterValue('away', 1), '');
    assert.equal(await page.$eval(scoreInput(1, 'home'), input => input.value), '');
    await page.select('select[aria-label="Game 1 away player 1"]', '9');
    await page.select('select[aria-label="Game 1 away player 2"]', '10');
    for (const [set, side, score] of scores) await page.type(scoreInput(set, side), score);
    await click('Review score report');
    await waitText('6–4 · 7–6');
    await click('Send score report');
    await waitText('Awaiting organiser review');
    assert.deepEqual((await saveCalls()).at(-1), ['save_my_native_team_league_score_submission', {
        p_event: '65', p_fixture: match.id, p_expected_season_revision: 8, p_expected_revision: 2, p_games: games,
    }]);
    await click('Edit score report');
    await page.waitForSelector('dialog[open]');
    await click('Switch account');
    await page.waitForSelector('dialog', { hidden: true });
    await page.waitForSelector('[aria-label="Captain line-ups and scores"]', { hidden: true });
    assert.equal(await page.$eval('ul li[aria-current="true"]', row => row.textContent), publicFixture);
    assert.equal((await saveCalls()).length, 3);
});
