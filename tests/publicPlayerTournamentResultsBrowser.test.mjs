import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('public player modal shows verified tournament results while the legacy provider is pending and offline', async t => {
    const playerId = '9007199254740995';
    const rankedinId = 'R000012345';
    const archived = {
        source: 'archive', coverage: 'published-tournament-results', playerId, rankedinId,
        revision: '0123456789abcdef0123456789abcdef', total: 1,
        matches: [{
            MatchId: '9007199254740997',
            Info: { EventName: 'Saved Nationals round', EventStartDate: '2026-11-05',
                Challenger: { Name: 'Fixture Team One' }, Challenged: { Name: 'Fixture Team Two' } },
            Score: { Score: [{ Score1: 2, Score2: 0 }], IsSummary: true },
        }],
    };
    const js = await build({
        stdin: {
            contents: `import React from 'react'; import { createRoot } from 'react-dom/client';
                import PlayerModal from './src/components/PlayerModal.jsx';
                const player = { id: Number('${playerId}'), player_id_text: '${playerId}', rankedin_id: '${rankedinId}',
                    name: 'Fixture Player', rankings: [], hasLocalProfile: true };
                createRoot(document.getElementById('root')).render(<PlayerModal player={player} onClose={() => {}} />);`,
            resolveDir: process.cwd(), loader: 'jsx',
        },
        bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
        plugins: [{ name: 'public-result-fixtures', setup(build) {
            build.onResolve({ filter: /(?:supabaseClient|useRankedin|useLivePlayerRankings|PlayerPreferences)$/ },
                args => ({ path: args.path, namespace: 'fixture' }));
            build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
                if (path.endsWith('useLivePlayerRankings')) return { contents: 'export default function useRankings() { return { rankings: [] }; }' };
                if (path.endsWith('PlayerPreferences')) return { contents: 'export function PlayerPreferenceDetails() { return null; }' };
                if (path.endsWith('useRankedin')) return { contents: `
                    window.legacyState = 'pending';
                    const legacy = new Promise((_, reject) => { window.failProvider = () => {
                        window.legacyState = 'failed';
                        reject(new Error('Fixture provider offline'));
                    }; });
                    const getPlayerMatches = async (id, history) => history ? (window.legacyRequested = true, legacy) : [];
                    const getPlayerEventsAsync = async () => [];
                    export const useRankedin = () => ({ getPlayerMatches, getPlayerEventsAsync });` };
                return { contents: `
                    const receipt = ${JSON.stringify(archived)};
                    window.archiveCalls = [];
                    export const supabase = { async rpc(name, args) {
                        window.archiveCalls.push([name, args]);
                        if (name === 'get_public_player_archived_tournament_results') return { data: receipt };
                        return { error: { code: 'PGRST202' } };
                    } };` };
            });
        } }],
    });
    const server = createServer((request, response) => {
        if (request.url === '/fixture.js') {
            response.setHeader('Content-Type', 'application/javascript');
            response.end(js.outputFiles[0].contents);
        } else {
            response.setHeader('Content-Type', 'text/html');
            response.end('<div id="root"></div><script src="/fixture.js"></script>');
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    const origin = 'http://127.0.0.1:' + server.address().port;
    page.on('request', request => request.url().startsWith(origin) ? request.continue() : request.abort());
    try {
        await page.goto(origin);
        const click = async text => {
            const handle = await page.waitForFunction(label => [...document.querySelectorAll('button')]
                .find(button => button.textContent.trim().startsWith(label)), { polling: 50, timeout: 5000 }, text);
            await handle.asElement().click();
        };
        await click('Matches');
        await click('Past');
        const displayed = () => page.waitForFunction(() => {
            const text = document.body.innerText;
            return text.includes('Saved Nationals round') && text.includes('Event date ·') && text.includes('2-0');
        }, { polling: 50, timeout: 5000 });
        await displayed();
        assert.equal(await page.evaluate(() => window.legacyRequested && window.legacyState === 'pending'), true);
        const calls = await page.evaluate(() => window.archiveCalls);
        const [fallback] = calls.filter(([name]) => name === 'get_public_player_archived_tournament_results');
        assert.deepEqual(fallback[1], { p_player_id: playerId, p_rankedin_id: rankedinId, p_offset: 0, p_limit: 100 });
        await page.evaluate(() => window.failProvider());
        await displayed();
        assert.deepEqual(errors, []);
    } catch (error) {
        const surface = await page.evaluate(() => document.body.innerText.slice(0, 700));
        throw new Error(surface + ' ' + errors.join(' '), { cause: error });
    } finally {
        await page.close();
    }
});
