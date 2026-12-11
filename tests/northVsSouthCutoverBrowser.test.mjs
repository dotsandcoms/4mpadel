import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const route = 'http://fixture.invalid/tournaments/north-vs-south?admin=true';
const challengeId = '6404918';
const savedScores = {
    overall: { north: 23, south: 11 },
    friday: { north: 0, south: 5 },
    saturday: { north: 23, south: 6 },
    sunday: { north: -1, south: 8 },
    unknownCategory: { north: 77, south: 90 },
};

test('North vs South keeps the edition page available without RankedIn or browser scores', async t => {
    const bundle = env => build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
            import { createRoot } from 'react-dom/client';
            import NorthVsSouth from './src/pages/NorthVsSouth.jsx';

            const { scenario } = window;
            const calls = window.calls = { scores: [], provider: [], providerCache: [], localScores: [], polling: 0, auth: 0 };
            const getItem = Storage.prototype.getItem;
            Storage.prototype.getItem = function(key) {
                if (key === 'nvs_manual_scores') calls.localScores.push(key);
                return getItem.call(this, key);
            };
            localStorage.setItem('nvs_manual_scores', JSON.stringify({
                overall:{north:991,south:22}, friday:{north:12,south:6},
                saturday:{north:12,south:10}, sunday:{north:8,south:6},
            }));
            const setInterval = window.setInterval;
            window.setInterval = function(callback, delay, ...args) {
                if (delay === 5 * 60 * 1000) calls.polling++;
                return setInterval(callback, delay, ...args);
            };
            window.fetch = async input => {
                const url = new URL(String(input));
                calls.provider.push([url.hostname, url.pathname, url.searchParams.get('challengeId')]);
                if (url.hostname !== 'api.rankedin.com') throw new Error('Unexpected fetch');
                const payloads = {
                    GetTournamentForChallengeAsync: { TournamentId: 68674 },
                    GetTournamentTeamsMatchesAsync: [{ Matches: { Matches: [{
                        Challenger:{Name:'Provider Match Fixture'}, Challenged:{Name:'Opposing Fixture'},
                        MatchResult:{ IsPlayed:true, Score:{ FirstParticipantScore:6, SecondParticipantScore:1, IsFirstParticipantWinner:true } },
                    }] } }],
                    GeTournamentTeamMatchStandingsAsync: { ScoresViewModels: [
                        { ParticipantId:1, ParticipantName:'North', Score:6 },
                        { ParticipantId:2, ParticipantName:'South', Score:1 },
                    ] },
                };
                return { ok:true, json:async()=>payloads[url.pathname.split('/').at(-1)] };
            };
            window.fixtureClient = {
                auth:{ getUser:async()=>{ calls.auth++; return { data:{user:null} }; } },
                from(table) {
                    let columns;
                    let filter;
                    return {
                        select(value){columns=value;return this},
                        eq(...value){filter=value;return this},
                        order(){return this},
                        range:async()=>({data:[],error:null}),
                        abortSignal(){return this},
                        maybeSingle:async()=>{
                            if (table === 'nvs_scores') {
                                calls.scores.push([columns, ...filter]);
                                return {data:scenario.record,error:scenario.error};
                            }
                            if (table === 'rankedin_cache') calls.providerCache.push(filter[1]);
                            return {data:null,error:null};
                        },
                    };
                },
            };
            createRoot(document.getElementById('root')).render(<NorthVsSouth />);
        ` },
        jsx: 'automatic', bundle: true, write: false, outfile: 'fixture.js',
        define: { 'import.meta.env': JSON.stringify(env), 'import.meta.url': JSON.stringify(route) },
        plugins: [{ name: 'north-vs-south-fixture', setup(builder) {
            builder.onResolve({ filter: /(?:\/supabaseClient|\/Navbar|\/InstagramFeed|\.(?:png|jpeg))$/ }, args =>
                ({ path: args.path, namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
                contents: path.endsWith('/supabaseClient')
                    ? 'export const supabase = new Proxy({}, { get: (_, key) => window.fixtureClient[key] });'
                    : /\.(?:png|jpeg)$/.test(path) ? 'export default "/fixture-image";' : 'export default () => null;',
            }));
        } }],
    });
    const [legacyBundle, savedBundle] = await Promise.all([
        bundle({}), bundle({ VITE_PUBLIC_RANKEDIN_EVENTS: 'false' }),
    ]);
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    async function withPage({ legacy = false, record = null, error = null }, check) {
        const page = await browser.newPage();
        const pageErrors = [];
        page.on('pageerror', err => pageErrors.push(err.message));
        page.setDefaultTimeout(8000);
        try {
            await page.setRequestInterception(true);
            page.on('request', request => request.url() === route
                ? request.respond({ contentType: 'text/html', body: '<div id="root"></div>' }) : request.abort());
            await page.goto(route);
            await page.evaluate(scenario => { window.scenario = scenario; }, { record, error });
            await page.addScriptTag({ content: (legacy ? legacyBundle : savedBundle).outputFiles[0].text });
            await check(page);
            assert.deepEqual(pageErrors, []);
        } finally {
            await page.close();
        }
    }

    async function assertSavedMode(page, message) {
        await page.waitForFunction(value => document.querySelector('#results [role="status"]')?.textContent.includes(value), {}, message);
        assert.deepEqual(await page.evaluate(() => window.calls), {
            scores: [['id,scores', 'id', challengeId]], provider: [], providerCache: [], localScores: [], polling: 0, auth: 0,
        });
        const results = await page.$eval('#results', node => node.textContent);
        assert.match(results, /TEAM NORTH WINS/);
        assert.match(results, /Roll of Honour Plaque/);
        assert.match(results, /Full match and category results are unavailable in 4M for the 2026 edition/);
        assert.doesNotMatch(results, /Live Tournament Results|Edit Scores|Manual Score Entry|Total Matches Complete|991/);
        assert.equal(await page.$eval('#results', node => [...node.querySelectorAll('button')].some(button => button.textContent.trim() === 'Matches')), false);
        assert.match(await page.$eval('#the-event', node => node.textContent), /The Rotunda/);
        return results;
    }

    await t.test('shows only valid totals from the exact saved challenge', () => withPage({ record: { id: challengeId, scores: savedScores } }, async page => {
        const results = await assertSavedMode(page, 'These team totals are saved in 4M.');
        assert.deepEqual(await page.$$eval('#results dl > div', rows => rows.map(row => row.textContent)), [
            'overallNorth 23South 11', 'fridayNorth 0South 5', 'saturdayNorth 23South 6',
        ]);
        assert.doesNotMatch(results, /sunday|unknownCategory|34-22/);
    }));

    await t.test('fails closed when the edition row belongs to a different challenge', () => withPage({ record: { id: '68674', scores: savedScores } }, async page => {
        await assertSavedMode(page, 'No team scores are available in 4M for this edition.');
        assert.equal(await page.$('#results dl'), null);
    }));

    await t.test('a missing or inaccessible saved table leaves the edition and honest status visible', () => withPage({ error: { code: 'PGRST205' } }, async page => {
        await assertSavedMode(page, 'No team scores are available in 4M for this edition.');
        assert.equal(await page.$('#results dl'), null);
    }));

    await t.test('the default build still loads provider results and the existing editor', () => withPage({ legacy: true }, async page => {
        await page.waitForFunction(() => window.calls.provider.length === 3);
        assert.deepEqual(await page.evaluate(() => window.calls.provider.map(([host, , challenge]) => [host, challenge])), [
            ['api.rankedin.com', challengeId], ['api.rankedin.com', challengeId], ['api.rankedin.com', challengeId],
        ]);
        assert.ok(await page.evaluate(() => window.calls.polling > 0));
        assert.ok(await page.evaluate(() => window.calls.localScores.includes('nvs_manual_scores')));
        await page.evaluate(() => [...document.querySelectorAll('#results button')].find(button => button.textContent.trim() === 'Matches').click());
        await page.waitForFunction(() => document.querySelector('#results')?.textContent.includes('Provider Match Fixture'));
        await page.evaluate(() => [...document.querySelectorAll('#results button')].find(button => button.textContent.trim() === 'Edit Scores').click());
        await page.waitForFunction(() => document.querySelector('#results')?.textContent.includes('Manual Score Entry'));
    }));
});
