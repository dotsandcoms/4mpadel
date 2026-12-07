import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const uuid = suffix => `30000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`;
const drawId = uuid(1), matchId = uuid(2), divisionId = uuid(3);
const exactEventId = '9007199254740993';

test('public event pages and full draw links follow a tournament handover', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import { createRoot } from 'react-dom/client';
        import { MemoryRouter, Route, Routes } from 'react-router-dom';
        import { HelmetProvider } from 'react-helmet-async';
        import EventDetails from './src/pages/EventDetails.jsx';
        import TournamentDraw from './src/pages/TournamentDraw.jsx';
        createRoot(document.getElementById('root')).render(<HelmetProvider>
            <MemoryRouter initialEntries={[window.fixture.path]}><Routes>
                <Route path="/calendar/:slug" element={<EventDetails/>} />
                <Route path="/draws/:id" element={<TournamentDraw/>} />
                <Route path="/results/:id" element={<TournamentDraw/>} />
                <Route path="/native-draws/:id" element={<TournamentDraw/>} />
            </Routes></MemoryRouter>
        </HelmetProvider>);
    ` }, bundle: true, write: false, jsx: 'automatic',
    loader: { '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty', '.css': 'empty' }, define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'handover-fixture', setup(plugin) {
        plugin.onResolve({ filter: /\/(?:supabaseClient|useRankedin|Navbar)(?:\.js)?$/ }, args => ({ path: args.path, namespace: 'handover-fixture' }));
        plugin.onLoad({ filter: /./, namespace: 'handover-fixture' }, ({ path }) => {
            if (path.endsWith('Navbar')) return { contents: 'export default () => null;' };
            if (path.endsWith('useRankedin')) return { contents: `
                const methods = new Map();
                const client = new Proxy({}, { get(_, name) {
                    if (name === 'loading' || name === 'error') return false;
                    if (!methods.has(name)) methods.set(name, async (...args) => { window.providerCalls.push([name,args]); return []; });
                    return methods.get(name);
                }});
                export const useRankedin=()=>client;
            ` };
            return { contents: `
                const { phase, path, drawId, matchId, divisionId, exactEventId } = window.fixture;
                const eventId = path.startsWith('/native-draws/'+exactEventId) ? exactEventId : 470;
                const moved = { id:Number(eventId), event_id_text:String(eventId), slug:'moved-open', event_name:'Moved Open', is_manual:true, is_visible:true,
                    rankedin_id:null, rankedin_url:null, registration_access:'public', start_date:'2099-05-01', end_date:'2099-05-02' };
                const historical = { id:471, slug:'historical-open', event_name:'Historical Open', is_manual:false, is_visible:true,
                    rankedin_id:'70008', start_date:'2001-02-01', end_date:'2001-02-02' };
                const match = { id:matchId, draw_id:drawId, stage:'knockout', round_number:1, round_label:'Final', bracket_position:1, status:'completed',
                    entry_one_id:'native-a', entry_two_id:'native-b', winner_entry_id:'native-a', scheduled_start:'2099-05-01T09:00:00Z', court_name:'Court 4' };
                const mockTables = { calendar:[moved,historical], tournament_divisions:[{ id:divisionId, event_id:eventId, name:'Native Open', is_active:true }],
                    draws:[{ id:drawId, event_id:eventId, division_id:divisionId, draw_kind:'main', format:'knockout', status:phase, tournament_divisions:{name:'Native Open'} },
                        { id:'foreign', event_id:999, status:'completed', tournament_divisions:{name:'Foreign Open'} }],
                    draw_entries:[{ id:'native-a', draw_id:drawId, player_one_name:'Native Winner', team_name:'Native Winner' }, { id:'native-b', draw_id:drawId, player_one_name:'Native Opponent', team_name:'Native Opponent' }],
                    draw_matches:[match], draw_match_sets:[{ id:'set-one', match_id:matchId, set_number:1, entry_one_games:6, entry_two_games:3 }],
                    rankedin_results_cache:[{event_id:470, rankedin_id:'75153', has_draw:true, has_results:true, winners:[{winners:'Former Cache Champion'}]}],
                };
                window.dbReads=[];
                window.rpcReads=[];
                window.providerCalls=[];
                export const isSupabaseConfigured=()=>true;
                export const supabase={ auth:{ getSession:async()=>({data:{session:null}}), getUser:async()=>({data:{user:null}}),
                    onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}) },
                    storage:{from:()=>({getPublicUrl:()=>({data:{}})})},
                    from(table) {
                        let rows = mockTables[table] || [];
                        window.dbReads.push(table);
                        const query={select(){return query;}, eq(key,value){rows=rows.filter(row=>String(table==='calendar'&&key==='id' ? row.event_id_text??row.id : row[key])===String(value));return query;},
                            in(key,values){rows=rows.filter(row=>values.includes(row[key]));return query;},
                            ilike(key,value){rows=rows.filter(row=>String(row[key]||'').toLowerCase().includes(value.replaceAll('%','').toLowerCase()));return query;},
                            neq(){return query;},or(){return query;}, gt(){return query;},gte(){return query;},order(){return query;},limit(){return query;},is(){return query;}, abortSignal(){return query;},
                            async maybeSingle(){return {data:rows[0]||null};},
                            async range(start,end){return {data:rows.slice(start,end+1)};},
                            then(resolve){return Promise.resolve({data:rows,count:rows.length}).then(resolve);},
                        };
                        return query;
                    },
                    async rpc(name,args) {
                        window.rpcReads.push([name,args]);
                        if (name==='get_public_event_competition_handover') {
                            return {data:args.p_provider_id==='75153' ? {status:'moved',eventId:'470',slug:'moved-open'} : null};
                        }
                        if (name==='get_rankedin_event_publication' && args.p_event===historical.id && args.p_rankedin_id==='70008') {
                            if (phase==='legacy') return {data:null};
                            if (phase==='archive-unavailable' && args.p_section!=='summary') return {error:{message:'Archive read unavailable'}};
                            const classes=[{Id:701,Name:'Classic Open',IsPublished:true,TournamentDraws:[{Id:41,Name:'Knockout',Stage:0,Strength:0}]}];
                            const payload = args.p_section==='summary' ? {classes,winners:[],hasResults:true}
                                : args.p_section==='matches' ? [{Id:4,TournamentClassName:'Classic Open',Challenger:{Name:'Archived Champion'},Challenged:{Name:'Archived Opponent'}}] : null;
                            return {data:{source:'archive',eventId:471,providerId:'70008',section:args.p_section,updatedAt:'2026-12-01T08:00:00Z',payload}};
                        }
                        return {data:null};
                    }
                };
            ` };
        });
    } }] });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    async function withPage(path, phase, check) {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        try {
            await page.setRequestInterception(true);
            page.on('request', request => request.url() === 'http://handover.fixture.invalid/'
                ? request.respond({ contentType: 'text/html', body: '<main id="root"></main>' }) : request.abort());
            await page.goto('http://handover.fixture.invalid/');
            await page.evaluate(fixture => { window.fixture = fixture; }, { path, phase, drawId, matchId, divisionId, exactEventId });
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await check(page);
        } finally { await page.close(); }
    }

    const bodyIncludes = (page, text) => page.waitForFunction(value => document.body.textContent.includes(value), { polling: 50 }, text);
    const noFormerProvider = async page => {
        assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
        assert.deepEqual(await page.evaluate(() => window.dbReads.filter(table => /^rankedin_/.test(table))), []);
        assert.deepEqual(await page.evaluate(() => window.rpcReads.filter(([name]) => /get_rankedin_event/.test(name))), []);
        assert.doesNotMatch(await page.$eval('body', node => node.textContent), /Former Cache Champion|Foreign Open/);
    };

    await t.test('detached event pending state and old numeric link hide the private draw and former cache', async () => {
        await withPage('/calendar/moved-open?tab=draws', 'draft', async page => {
            await page.waitForFunction(() => window.dbReads.filter(table => table === 'draws').length >= 2, { polling: 50 });
            await bodyIncludes(page, 'Draws Coming Soon');
            assert.equal(await page.$('a[href="/native-draws/moved-open"]'), null);
            await noFormerProvider(page);
        });
        await withPage('/draws/75153', 'draft', async page => {
            await bodyIncludes(page, 'Draws will be published soon.');
            assert.equal(await page.$eval('.pt-event-header h1', node => node.textContent), 'Moved Open');
            await noFormerProvider(page);
        });
    });

    await t.test('published website event and old results link open the exact native draw and score', async () => {
        await withPage('/calendar/moved-open?tab=draws', 'completed', async page => {
            const link = await page.waitForSelector('a[href="/native-draws/moved-open"]');
            await link.evaluate(node => node.click());
            await bodyIncludes(page, 'Native Winner');
            await noFormerProvider(page);
        });
        await withPage(`/results/75153?draw=${drawId}&match=${matchId}`, 'completed', async page => {
            await page.waitForSelector('#tournament-panel-results');
            await page.waitForSelector('.pt-detail-winner');
            assert.match(await page.$eval('.pt-detail-winner', node => node.textContent), /Native Winner.*6/);
            assert.deepEqual(await page.evaluate(() => window.rpcReads.filter(([name]) => name==='get_public_event_competition_handover')),
                [['get_public_event_competition_handover', { p_provider_id: '75153' }]]);
            await noFormerProvider(page);
        });
        await withPage(`/native-draws/${exactEventId}?tab=results&match=${matchId}`, 'completed', async page => {
            await page.waitForSelector('#tournament-panel-results');
            await page.waitForSelector('.pt-detail-winner');
            assert.match(await page.$eval('.pt-detail-winner', node => node.textContent), /Native Winner.*6/);
            await noFormerProvider(page);
        });
    });

    await t.test('an unmoved historical event still reads its original archive', () => withPage('/results/historical-open', 'completed', async page => {
        await bodyIncludes(page, 'Archived Champion');
        assert.equal(await page.$('.pt-event-header'), null);
        const reads = await page.evaluate(() => window.rpcReads);
        assert.deepEqual(reads, ['summary','matches'].map(section => ['get_rankedin_event_publication', { p_event:471, p_rankedin_id:'70008', p_section:section }]));
        assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
    }));

    await t.test('an unavailable archived section never loads live results or a live bracket', async () => {
        await withPage('/results/70008', 'archive-unavailable', async page => {
            await bodyIncludes(page, 'Saved match results could not load.');
            assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
        });
        await withPage('/draws/historical-open', 'archive-unavailable', async page => {
            await page.waitForFunction(() => window.rpcReads.some(([, args]) => args.p_section === 'draw'), { polling: 50 });
            await bodyIncludes(page, 'Draw data not yet available for this event.');
            assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
        });
    });

    await t.test('a historical event still in the legacy source keeps its results link', () => withPage('/results/historical-open', 'legacy', async page => {
        await page.waitForFunction(() => window.providerCalls.some(([method]) => method === 'getTournamentMatches'), { polling: 50 });
        assert.deepEqual(await page.evaluate(() => window.providerCalls), [['getTournamentMatches', [{ tournamentId:'70008' }]]]);
    }));
});
