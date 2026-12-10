import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('the signed-out player modal shows saved results and partial coverage offline', async t => {
    const playerId = '9007199254740995';
    const rankedinId = 'R000000003';
    const { outputFiles } = await build({
        stdin: {
            contents: `import React from 'react'; import { createRoot } from 'react-dom/client';
                import PlayerModal from './src/components/PlayerModal.jsx';
                const player = { id: Number('${playerId}'), player_id_text: '${playerId}',
                    rankedin_id: '${rankedinId}', name: 'Fictional player', rankings: [], hasLocalProfile: true };
                createRoot(document.getElementById('root')).render(<PlayerModal player={player} onClose={() => {}} />);`,
            resolveDir: process.cwd(),
            loader: 'jsx',
        },
        bundle: true,
        write: false,
        define: {
            'process.env.NODE_ENV': '"production"',
            'import.meta.env': JSON.stringify({ VITE_PUBLIC_RANKEDIN_EVENTS: 'false', VITE_PUBLIC_RANKEDIN_RANKINGS: 'false' }),
        },
        plugins: [{ name: 'fixtures', setup(bundler) {
            bundler.onResolve({ filter: /(?:supabaseClient|PlayerPreferences)$/ },
                ({ path }) => ({ path, namespace: 'fictional' }));
            bundler.onLoad({ filter: /.*/, namespace: 'fictional' }, ({ path }) => ({
                contents: path === './PlayerPreferences'
                    ? 'export function PlayerPreferenceDetails() { return null; }'
                    : `window.historyReads = [];
                    export const supabase = { async rpc(name, params) {
                        window.historyReads.push({ name, params });
                        if (name !== 'get_public_player_saved_match_history') return { error: { code: 'PGRST202' } };
                        return { data: {
                            playerId: '${playerId}', rankedinId: '${rankedinId}', coverage: 'partial',
                            matches: [{ MatchId: '11', Info: { EventName: 'Fictional open', Date: '2025-04-02',
                                Challenger: { Name: 'North' }, Challenged: { Name: 'South' } },
                                Score: { Score: [{ Score1: 6, Score2: 2 }] } }],
                        } };
                    } };`,
            }));
        } }],
    });
    const server = createServer((req, res) => {
        if (req.url === '/fixture.js') {
            res.setHeader('Content-Type', 'application/javascript');
            res.end(outputFiles[0].contents);
        } else {
            res.setHeader('Content-Type', 'text/html');
            res.end('<div id="root"></div><script src="/fixture.js"></script>');
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const origin = 'http://127.0.0.1:' + server.address().port;
    const providerRequests = [];
    await page.setRequestInterception(true);
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.hostname.endsWith('rankedin.com')) providerRequests.push(url.hostname);
        return url.origin === origin ? request.continue() : request.abort();
    });
    await page.goto(origin);
    const matches = await page.waitForFunction(() => [...document.querySelectorAll('button')]
        .find(button => button.textContent.trim() === 'Matches'));
    await matches.asElement().click();
    await page.waitForFunction(() => document.body.innerText.includes('Fictional open')
        && document.body.innerText.includes('Partial history from results saved in 4M.'));
    const reads = await page.evaluate(() => window.historyReads);
    assert.deepEqual(reads.find(read => read.name === 'get_public_player_saved_match_history').params,
        { p_player_id: playerId, p_rankedin_id: rankedinId });
    assert.deepEqual(providerRequests, []);
});
