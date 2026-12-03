import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const men = Array.from({ length: 1003 }, (_, index) => ({
    providerId: `R${60000 + index}`, participantId: String(90000 + index),
    name: index === 0 ? 'Same Name' : index === 1002 ? 'Complete Board Fixture' : `Ranked Player ${index + 1}`,
    rank: index === 1 ? 1 : index + 1, points: 4000 - index, change: index === 0 ? 0 : null,
}));
const women = [{ providerId: 'R70000', participantId: '100000', name: 'Women Edition Fixture', rank: 1, points: 198.5, change: -2 }];
const exactBigintPlayer = '9007199254740993';
const nativeMen = Array.from({ length: 42 }, (_, index) => ({
    playerId: index === 1 ? exactBigintPlayer : String(142 + index), name: index < 2 ? 'Same Name' : `4M Player ${index + 1}`,
    rank: index < 2 ? 2 : index + 2, points: index < 2 ? 100 : 100 - index, change: index ? 0 : null,
}));
const nativeWomen = [];

test('web SAPA Main surfaces read and label verified editions', async t => {
    const bundle = await build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter, Route, Routes } from 'react-router-dom';
            import Rankings from './src/pages/Rankings.jsx';
            import Broll from './src/pages/Broll.jsx';
            import FederationPage from './src/pages/FederationPage.jsx';
            import Players from './src/pages/Players.jsx';
            import PublishedPlayerRankings from './src/components/PublishedPlayerRankings.jsx';

            const { path, men, women, nativeMen, nativeWomen, initialMode } = window.scenario;
            window.mode = initialMode;
            window.editionCalls = [];
            window.nativeEditionCalls = [];
            window.circuitEditionCalls = [];
            window.providerCalls = [];
            window.profileFilters = [];
            window.breakdownCalls = [];
            const federations = [
                {id:1,name:'SAPA Fixture Federation',slug:'sapa',status:'published',rankedin_rankings_org_id:'15809'},
                {id:2,name:'Other Fixture Federation',slug:'other',status:'published',rankedin_rankings_org_id:'16317'},
            ];
            const profiles = [
                {id:42,name:'Same Name',rankedin_id:'r60000'},
                {id:99,name:'Same Name',rankedin_id:'R99999'},
                {id:142,name:'Same Name',image_url:'/native-avatar'},
                {id:9007199254740992,player_id_text:'9007199254740993',name:'Same Name'},
            ];
            window.fetch = async input => {
                const url = new URL(String(input));
                if (url.hostname !== 'api.rankedin.com' || !url.pathname.includes('GetRankingsAsync')) throw new Error('Unexpected provider request '+url);
                const org = url.searchParams.get('rankingId');
                const category = url.searchParams.get('rankingType')==='3' ? 'Men' : 'Women';
                window.providerCalls.push({org,take:Number(url.searchParams.get('take')),category});
                if (window.mode.startsWith('native')) throw new Error('RankedIn offline');
                return { ok:true, json:async()=>({Payload:[{Name:category+' Provider '+org,Standing:1,StandingDiff:0,
                    RankedinId:'R99911',Participant:{Id:11},ParticipantPoints:{Points:100},ParticipantUrl:'/en/player/R99911'}]}) };
            };
            window.fixtureClient = { auth:{getSession:async()=>({data:{session:null}})}, rpc(name,args) {
                if (name === 'get_public_native_ranking_breakdown') {
                    window.breakdownCalls.push(args);
                    return Promise.resolve({error:null,data:args.p_player_id === nativeMen[1].playerId ? {
                        version:1,category:'men',editionRevision:7,revision:2,edition:'2026-12-01',playerId:args.p_player_id,rank:2,points:100,
                        rows:[{eventId:'61',divisionId:'00000000-0000-4000-8000-000000000001',eventName:'Synthetic Nationals',
                               divisionName:'Open',eventDate:'2026-11-23',position:'1',points:100,counted:true,source:'native',tier:'Major',eventType:'tournament'},
                              {eventId:'69',divisionId:'archive:24',eventName:'Synthetic archived event',divisionName:'Open',eventDate:'2026-11-06',
                               position:'9th–16th',points:20,counted:false,source:'archive',tier:'Gold',eventType:'tournament'}],
                    } : null});
                }
                if (name === 'get_public_native_circuit_ranking_edition') {
                    window.circuitEditionCalls.push([args.p_category,args.p_take]);
                    const rows = args.p_category === 'broll-men' ? nativeMen.slice(0,3)
                        : args.p_category === 'broll-women' ? []
                        : [{playerId:'142',name:'Grand Tour '+args.p_category.split('-').at(-1),rank:1,points:411,change:null}];
                    const response = window.mode === 'native-circuit-error' && args.p_category === 'broll-men'
                        ? {data:null,error:{code:'42501'}}
                        : window.mode.startsWith('native-circuit') ? {data:{category:args.p_category,edition:'2026-12-02',
                            verifiedAt:'2026-12-02T13:00:00+00:00',sourceCount:rows.length,rows:rows.slice(0,args.p_take)},error:null}
                            : {data:null,error:{code:'PGRST202'}};
                    const request = Promise.resolve(response);
                    request.abortSignal = () => request;
                    return request;
                }
                if (name === 'get_public_native_sapa_main_ranking_edition') {
                    window.nativeEditionCalls.push([name,args]);
                    const rows = args.p_category === 'men' ? nativeMen : nativeWomen;
                    const data = {category:args.p_category, edition:'2026-12-01',
                        ...(window.mode === 'native-results' ? {revision:7} : {}),
                        verifiedAt:'2026-12-02T13:00:00+00:00',sourceCount:rows.length,rows:rows.slice(0,args.p_take)};
                    const result = ['native','native-results'].includes(window.mode) ? {data,error:null}
                        : window.mode === 'native-error' ? {data:null,error:{code:'42501'}}
                        : window.mode === 'no-native-edition' ? {data:null,error:null} : {data:null,error:{code:'PGRST202'}};
                    const request = Promise.resolve(result);
                    request.abortSignal = () => request;
                    return request;
                }
                window.editionCalls.push([name,args]);
                const request = (async()=>{
                    if (name!=='get_public_sapa_main_ranking_edition') throw new Error('Unexpected RPC '+name);
                    if (window.mode==='missing') return {error:{code:'PGRST202'},data:null};
                    if (window.mode==='unavailable') return {error:{code:'42501'},data:null};
                    if (window.mode==='empty') return {error:null,data:null};
                    const rows=args.p_category==='men' ? men : women;
                    return {error:null,data:{category:args.p_category,edition:args.p_category==='men'?'2026-11-30':'2026-11-23',
                        verifiedAt:'2026-12-01T13:00:00+00:00',sourceCount:rows.length,rows:rows.slice(0,args.p_take)}};
                })();
                request.abortSignal=()=>request;
                return request;
            }, from(table) {
                let rows = {federations,players_public:profiles}[table] || [];
                const query={
                    select(fields){if(fields && !fields.includes('player_id_text:id::text')) rows=rows.map(({player_id_text,...row})=>row);return query;},
                    eq(column,value){rows=rows.filter(row=>String(row[column])===String(value));return query;},
                    neq(){return query;},gte(){return query;},in(){return query;},order(){return query;},limit(){return query;},
                    range(start,end){rows=rows.slice(start,end+1);return query;},
                    or(filter){if(table==='players_public') window.profileFilters.push(filter);return query;},
                    async maybeSingle(){return {data:rows[0]||null};},
                    then(resolve,reject){return Promise.resolve({data:rows}).then(resolve,reject);},
                };
                return query;
            }};
            createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[path]}><Routes>
                <Route path="/rankings" element={<Rankings/>} />
                <Route path="/tournaments/broll" element={<Broll/>} />
                <Route path="/federations/:slug" element={<FederationPage/>} />
                <Route path="/players" element={<Players/>} />
                <Route path="/fixture/published-player" element={<PublishedPlayerRankings player={{id:nativeMen[1].playerId}}
                    editions={{men:{edition:'2026-12-01',revision:7,row:nativeMen[1]}}}/>} />
            </Routes></MemoryRouter>);
        ` },
        bundle: true, write: false, outfile: 'fixture.js', jsx: 'automatic',
        loader: { '.png': 'dataurl', '.svg': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
        define: { 'import.meta.env': '{}' },
        plugins: [{ name: 'ranking-edition-fixture', setup(builder) {
            builder.onResolve({ filter: /(?:\/supabaseClient|framer-motion|react-helmet-async|RankingDetailsModal|\/PlayerModal|\/Navbar)$/ }, args =>
                ({ path: args.path, namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
                loader: 'jsx', resolveDir: process.cwd(), contents: path.endsWith('supabaseClient')
                    ? 'export const supabase = new Proxy({}, { get: (_, key) => window.fixtureClient[key] });'
                    : path === 'framer-motion'
                        ? `export const motion={div:({initial,animate,exit,transition,layoutId,whileInView,whileHover,viewport,...props})=><div {...props}/>,
                            button:({initial,animate,transition,...props})=><button {...props}/>};
                            export const AnimatePresence=({children})=>children;`
                        : path === 'react-helmet-async' ? 'export const Helmet=()=>null;'
                            : path.endsWith('/Navbar') ? 'export default function Navbar(){return null;}'
                            : path.endsWith('/PlayerModal') ? 'export default ({player})=><output>Opened 4M player {player.id}</output>;'
                            : `export default ({player,playerRecord,onClose})=><div role="dialog">Local profile {playerRecord?.id}
                                <a href={player.rankedinProfile}>RankedIn profile</a><button onClick={onClose}>Close profile</button></div>;`,
            }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    async function withPage(path, mode, assertions) {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => console.error(path, error.message));
        try {
            await page.emulateTimezone('America/Los_Angeles');
            await page.setRequestInterception(true);
            page.on('request', request => {
                if (request.url() === 'http://fixture.invalid/') return request.respond({ contentType: 'text/html', body: '<div id="root"></div>' });
                if (request.url() === 'http://fixture.invalid/native-avatar') return request.respond({ contentType: 'image/svg+xml',
                    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' });
                return request.abort();
            });
            await page.goto('http://fixture.invalid/');
            await page.evaluate(scenario => { window.scenario = scenario; }, { path, initialMode: mode, men, women, nativeMen, nativeWomen });
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await assertions(page);
        } finally {
            await page.close();
        }
    }
    const text = (page, selector, value) => page.waitForFunction((selector, value) =>
        [...document.querySelectorAll(selector)].some(node => node.textContent.includes(value)), { polling: 50, timeout: 8000 }, selector, value);
    const button = (page, selector, value) => page.evaluate((selector, value) =>
        [...document.querySelectorAll(selector)].find(node => node.textContent.trim() === value).click(), selector, value);
    const edition = (page, selector, date) => page.waitForSelector(`${selector} time[datetime="${date}"]`);
    const editionReads = page => page.evaluate(() => window.editionCalls.map(([,args]) => [args.p_category,args.p_take]));
    const nativeEditionReads = page => page.evaluate(() => window.nativeEditionCalls.map(([,args]) => [args.p_category,args.p_take]));
    const providerReads = page => page.evaluate(() => window.providerCalls);
    const selectOrg = (page, org) => page.$eval('select[aria-label="Ranking organisation"]', (node, value) => {
        node.value = value;
        node.dispatchEvent(new Event('change', { bubbles: true }));
    }, org);

    await t.test('the full page shows official ties, exact profiles, and players beyond 1,000', () => withPage('/rankings', 'verified', async page => {
        await edition(page, 'body', '2026-11-30');
        assert.equal(await page.$eval('time[datetime="2026-11-30"]', node => node.textContent.trim()), 'Verified edition 30 Nov 2026');
        assert.deepEqual(await editionReads(page), [['men',10000],['women',10000]]);
        assert.deepEqual(await providerReads(page), []);
        assert.deepEqual(await page.$$eval('tbody tr', rows => rows.slice(0,2).map(row => row.cells[0].textContent.trim())), ['#1','#1']);
        await page.$eval('tbody tr:first-child td:nth-child(2) > div', node => node.click());
        await text(page, '[role=dialog]', 'Local profile 42');
        assert.equal(await page.$eval('[role=dialog] a', link => link.href), 'https://www.rankedin.com/en/player/R60000');
        await button(page, '[role=dialog] button', 'Close profile');
        await page.$eval('input[placeholder="Search player name..."]', node => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, 'Complete Board Fixture');
            node.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await text(page, 'tbody tr', 'Complete Board Fixture');
        assert.match(await page.$eval('tbody tr', node => node.textContent), /#1003/);
        await button(page, 'button', 'Women');
        await edition(page, 'body', '2026-11-23');
        await selectOrg(page, '16317');
        assert.equal(await page.$('body time[datetime="2026-11-23"]'), null);
        await page.$eval('input[placeholder="Search player name..."]', node => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, '');
            node.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await text(page, 'tbody tr', 'Women Provider 16317');
        assert.deepEqual(await editionReads(page), [['men',10000],['women',10000]]);
        assert.deepEqual(await providerReads(page), [{org:'16317',take:1000,category:'Men'},{org:'16317',take:1000,category:'Women'}]);
    }));

    await t.test('only a missing RPC falls back and an authoritative empty refresh clears the edition', async () => {
        await withPage('/rankings', 'missing', async page => {
            await text(page, 'tbody tr', 'Men Provider 15809');
            assert.deepEqual(await editionReads(page), [['men',10000],['women',10000]]);
            assert.deepEqual(await providerReads(page), [{org:'15809',take:1000,category:'Men'},{org:'15809',take:1000,category:'Women'}]);
            assert.equal(await page.$('body time[datetime]'), null);
        });
        await withPage('/rankings', 'unavailable', async page => {
            await text(page, 'tbody tr', 'Rankings unavailable right now.');
            assert.deepEqual(await providerReads(page), []);
        });
        await withPage('/rankings', 'verified', async page => {
            await edition(page, 'body', '2026-11-30');
            await page.evaluate(() => { window.mode = 'empty'; window.dispatchEvent(new Event('focus')); });
            await text(page, 'tbody tr', 'No verified SAPA ranking edition is available.');
            assert.equal(await page.$('body time[datetime]'), null);
            assert.deepEqual(await providerReads(page), []);
        });
    });

    await t.test('the federation shows each dated 40-player preview and leaves other organisations on their provider', async () => {
        await withPage('/federations/sapa', 'verified', async page => {
            await edition(page, '#rankings', '2026-11-30');
            await text(page, '#rankings button', 'Ranked Player 40');
            assert.doesNotMatch(await page.$eval('#rankings', node => node.textContent), /Ranked Player 41\b/);
            assert.deepEqual(await editionReads(page), [['men',40],['women',40]]);
            assert.match((await page.evaluate(() => window.profileFilters))[0], /rankedin_id\.ilike\.R60000/);
            await button(page, '#rankings button', 'Women');
            await edition(page, '#rankings', '2026-11-23');
            await text(page, '#rankings button', 'Women Edition Fixture');
            assert.deepEqual(await providerReads(page), []);
        });
        await withPage('/federations/other', 'verified', async page => {
            await text(page, '#rankings button', 'Men Provider 16317');
            assert.deepEqual(await editionReads(page), []);
            assert.deepEqual(await providerReads(page), [{org:'16317',take:40,category:'Men'},{org:'16317',take:40,category:'Women'}]);
            assert.equal(await page.$('#rankings time[datetime]'), null);
        });
    });

    await t.test('published 4M standings and exact profiles work with RankedIn offline', () => withPage('/rankings', 'native', async page => {
        await edition(page, 'body', '2026-12-01');
        assert.match(await page.$eval('time[datetime="2026-12-01"]', node => node.textContent.trim()), /^Published by 4M · 0?1 Dec 2026$/);
        assert.deepEqual(await nativeEditionReads(page), [['men',10000],['women',10000]]);
        assert.deepEqual(await editionReads(page), []);
        assert.deepEqual(await providerReads(page), []);
        assert.deepEqual(await page.$$eval('tbody tr', rows => rows.slice(0, 2).map(row => row.cells[0].textContent.trim())), ['#2','#2']);
        assert.deepEqual(await page.$$eval('tbody a', nodes => nodes.slice(0, 2).map(node => node.getAttribute('href'))), ['/players?id=142', `/players?id=${exactBigintPlayer}`]);
        await page.waitForSelector('tbody a[href="/players?id=142"] img[src="/native-avatar"]');
        await button(page, 'button', 'Women');
        await text(page, 'tbody tr', 'No ranked players found.');
        assert.deepEqual(await editionReads(page), []);
        await button(page, 'button', 'Men');
        await page.$eval(`tbody a[href="/players?id=${exactBigintPlayer}"]`, node => node.click());
        await text(page, 'output', `Opened 4M player ${exactBigintPlayer}`);
        assert.equal(await page.$('[role=dialog]'), null);
        assert.deepEqual(await providerReads(page), []);
    }));

    await t.test('4M ranking details show Best 8, full results and trophies for the exact player and revision', () => withPage('/rankings', 'native-results', async page => {
        await edition(page, 'body', '2026-12-01');
        const action = 'tbody tr:nth-child(2) button[aria-label="View ranking results for Same Name"]';
        await page.$eval(action, node => { node.focus(); node.click(); });
        await text(page, 'dialog[open]', 'Synthetic Nationals');
        assert.match(await page.$eval('dialog[open]', node => node.textContent), /Major 1/);
        assert.equal(await page.$('dialog a[href="/calendar/69?tab=results"]'), null);
        await button(page, 'dialog button', 'All results');
        await text(page, 'dialog[open]', '9th–16th');
        assert.equal(await page.$eval('dialog a[href="/calendar/69?tab=results"]', node => node.textContent), 'Synthetic archived event');
        assert.deepEqual(await page.evaluate(() => window.breakdownCalls), [{p_category:'men',p_edition_revision:7,p_player_id:exactBigintPlayer}]);
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog[open]', { hidden:true });
        assert.equal(await page.$eval(action, node => node === document.activeElement), true);
        await page.$eval('tbody tr:first-child button[aria-label="View ranking results for Same Name"]', node => node.click());
        await text(page, 'dialog', 'Result breakdown unavailable for this edition.');
        assert.deepEqual(await providerReads(page), []);
    }));

    await t.test('published profile standings open the same 4M results by exact revision', () => withPage('/fixture/published-player', 'native-results', async page => {
        await page.waitForSelector('button[aria-label="View SAPA Men-Main results"]');
        await button(page, 'button', 'View results');
        await text(page, 'dialog[open]', 'Synthetic Nationals');
        assert.deepEqual(await page.evaluate(() => window.breakdownCalls), [{p_category:'men',p_edition_revision:7,p_player_id:exactBigintPlayer}]);
        assert.deepEqual(await providerReads(page), []);
    }));

    await t.test('the federation caps the native preview and links by exact 4M IDs', () => withPage('/federations/sapa', 'native', async page => {
        await edition(page, '#rankings', '2026-12-01');
        await text(page, '#rankings a', '4M Player 40');
        assert.equal(await page.$('#rankings a[href="/players?id=182"]'), null);
        assert.deepEqual(await nativeEditionReads(page), [['men',40],['women',40]]);
        assert.deepEqual(await editionReads(page), []);
        assert.deepEqual(await providerReads(page), []);
        const [filters] = await page.evaluate(() => window.profileFilters);
        assert.match(filters, /id\.eq\.142/);
        assert.doesNotMatch(filters, /rankedin_id|name\.ilike/);
        assert.equal(await page.$$(`#players a[href="/players?id=142"], #players a[href="/players?id=${exactBigintPlayer}"]`).then(rows => rows.length), 2);
        await button(page, '#rankings button', 'Women');
        await text(page, '#rankings p', 'No ranked players found.');
        await button(page, '#rankings button', 'Men');
        await page.$eval('#rankings a[href="/players?id=142"]', node => node.click());
        await text(page, 'output', 'Opened 4M player 142');
    }));

    await t.test('only an uncovered native edition uses saved legacy standings', async () => {
        await withPage('/rankings', 'native-error', async page => {
            await text(page, 'tbody tr', 'Rankings unavailable right now.');
            assert.deepEqual(await editionReads(page), []);
            assert.deepEqual(await providerReads(page), []);
        });
        await withPage('/rankings', 'no-native-edition', async page => {
            await edition(page, 'body', '2026-11-30');
            assert.deepEqual(await editionReads(page), [['men',10000],['women',10000]]);
            assert.deepEqual(await providerReads(page), []);
        });
    });

    await t.test('the rankings selector reads all five Grand Tour categories from 4M', () => withPage('/rankings', 'native-circuits', async page => {
        await edition(page, 'body', '2026-11-30');
        await selectOrg(page, '16482');
        await edition(page, 'body', '2026-12-02');
        await text(page, 'tbody tr', 'Grand Tour 35');
        await button(page, 'button', 'Men Over 55');
        await text(page, 'tbody tr', 'Grand Tour 55');
        assert.deepEqual(await page.evaluate(() => window.circuitEditionCalls), [35,40,45,50,55].map(age => [`grand-tour-men-${age}`,10000]));
        assert.deepEqual(await providerReads(page), []);
    }));

    await t.test('Broll publishes the edition date, opens the requested player, and respects an empty category', () => withPage('/tournaments/broll', 'native-circuits', async page => {
        await edition(page, 'body', '2026-12-02');
        assert.deepEqual(await page.$$eval('button:has(h4)', cards => cards.map(card => card.firstElementChild.firstElementChild.textContent.trim())), ['2','2','4']);
        await button(page, 'button', 'Women');
        await text(page, 'tbody tr', 'No ranked players found.');
        await button(page, 'button', 'Men');
        await page.type('input[placeholder="Search player name..."]', 'Same Name');
        const links = await page.$$('tbody button');
        assert.equal(links.length, 2);
        await links[1].focus();
        await page.keyboard.press('Enter');
        await text(page, 'output', `Opened 4M player ${exactBigintPlayer}`);
        assert.deepEqual(await page.evaluate(() => window.circuitEditionCalls), [['broll-men',10000],['broll-women',10000]]);
        assert.deepEqual(await providerReads(page), []);
    }));

    await t.test('Broll withholds old standings if an existing 4M circuit lookup fails', () => withPage('/tournaments/broll', 'native-circuit-error', async page => {
        await text(page, 'tbody tr', 'Rankings unavailable right now.');
        await button(page, 'button', 'Women');
        await edition(page, 'body', '2026-12-02');
        assert.deepEqual(await providerReads(page), []);
    }));
});
