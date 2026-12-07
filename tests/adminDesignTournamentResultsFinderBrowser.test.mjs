import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
    import { createRoot } from 'react-dom/client';
    import { MemoryRouter } from 'react-router-dom';
    import TournamentWorkspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';

    const actor = { id: 'delegated-operator' };
    const event = { id: 77, event_name: 'Fictional national tournament', is_manual: true };
    const open = { id: 'open', name: 'Open doubles' };
    const completed = { id: 'completed', name: 'Earlier division' };
    const draw = { id: 'main-draw', event_id: event.id, division_id: open.id, draw_kind: 'main',
        format: 'knockout', status: 'published', scoring_rules: { sets_to_win: 1 } };
    const closedDraw = { ...draw, id: 'finished-draw', division_id: completed.id, status: 'completed' };
    const matches = Array.from({ length: 36 }, (_, index) => {
        const round = index + 1;
        return { id: 'match-' + round, draw_id: draw.id, stage: 'knockout', status: round === 4 ? 'completed' : 'scheduled',
            round_number: 1, round_label: 'Opening round', bracket_position: round,
            updated_at: 'version-' + round, court_name: 'Court ' + round,
            entry_one_id: 'one-' + round, entry_two_id: 'two-' + round };
    });
    matches.push({ ...matches[3], id: 'closed-match', draw_id: closedDraw.id, court_name: 'Archived court' });
    const entries = matches.slice(0, 36).flatMap((match, index) => [
        { id: match.entry_one_id, draw_id: draw.id, team_name: 'First Pair ' + (index + 1) },
        { id: match.entry_two_id, draw_id: draw.id, team_name: 'Second Pair ' + (index + 1) },
    ]);
    const data = { event, capabilities: [window.capability], divisions: [open, completed], draws: [draw, closedDraw],
        entries, matches, sets: [], standings: [], confirmations: [], registrations: [], audit: [], access: [] };
    const client = { auth: { getUser: async () => ({ data: { user: actor } }) }, async rpc(name, payload) {
        window.calls.push([name, payload]);
        if (name === 'tm_snapshot') return { data };
        if (name === 'tm_record_result') return { data: null };
        throw new Error('Unexpected operation: ' + name);
    } };
    createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={['/?event=77&workspace=results']}>
        <TournamentWorkspace client={client} session={{ user: actor }} />
    </MemoryRouter>);
`;

async function clickButton(page, label, container = 'body') {
    await page.waitForFunction((label, container) => Array.from(document.querySelectorAll(container + ' button'))
        .some(button => !button.disabled && button.textContent.trim() === label), { polling: 50 }, label, container);
    await page.evaluate((label, container) => Array.from(document.querySelectorAll(container + ' button'))
        .find(button => !button.disabled && button.textContent.trim() === label).click(), label, container);
}

test('delegated Tournament Manager staff can find playable matches beyond the live court queue', async t => {
    const code = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() },
        bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
        define: { 'import.meta.env': '{}' }, plugins: [{ name: 'local-only', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'unused', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;' }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const withPage = async (capability, run) => {
        const page = await browser.newPage();
        page.setDefaultTimeout(6000);
        try {
            await page.setContent('<div id="root"></div>');
            await page.evaluate(capability => { window.capability = capability; window.calls = []; }, capability);
            await page.addScriptTag({ content: code.outputFiles[0].text });
            await page.waitForSelector('nav[aria-label="Tournament workspaces"]');
            await run(page);
        } finally { await page.close(); }
    };
    const finder = '[aria-label="Find match"]';

    await t.test('a results-only operator finds and scores the 30th match', () => withPage('results', async page => {
        assert.deepEqual(await page.$$eval('nav[aria-label="Tournament workspaces"] a', links => links.map(link => link.textContent)),
            ['Overview', 'Results', 'Activity log']);
        assert.equal(await page.$$eval('.tm-live-card', cards => cards.length), 12);
        await clickButton(page, 'Find match');
        await page.waitForFunction(finder => document.querySelector(finder)?.textContent.includes('Showing 24 of 37 matches'), { polling: 50 }, finder);
        assert.equal(await page.$$eval(finder + ' article button', buttons => buttons.some(button => button.textContent.trim() === 'Correct result')), false);
        await clickButton(page, 'Show more matches', finder);
        await page.waitForFunction(finder => document.querySelector(finder)?.textContent.includes('Showing 37 of 37 matches'), { polling: 50 }, finder);
        await page.type(finder + ' input[type=search]', 'Court 30');
        await page.waitForFunction(finder => document.querySelector(finder)?.textContent.includes('First Pair 30 vs Second Pair 30')
            && document.querySelector(finder)?.textContent.includes('Showing 1 of 1 match'), { polling: 50 }, finder);
        await clickButton(page, 'Enter result', finder);
        await page.waitForSelector('dialog[open]');
        await page.select('dialog select[required]', 'one-30');
        const [winnerScore, loserScore] = await page.$$('dialog input[type=number]');
        await winnerScore.type('6');
        await loserScore.type('4');
        assert.deepEqual(await page.evaluate(() => window.calls.map(([name]) => name)), ['tm_snapshot']);
        await clickButton(page, 'Save result', 'dialog');
        await page.waitForFunction(() => document.querySelector('.tm-body')?.textContent.includes('Result saved'), { polling: 50 });
        assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name !== 'tm_snapshot')), [
            ['tm_record_result', { p_event: 77, p_match: 'match-30', p_expected: 'version-30',
                p_result: { kind: 'played', winner: 'one-30', reason: '', sets: [[6, 4]] } }],
        ]);
    }));

    await t.test('a corrections-only operator sees only editable results', () => withPage('corrections', async page => {
        await clickButton(page, 'Find match');
        await page.waitForSelector(finder + ' article');
        const actions = await page.$$eval(finder + ' article button', buttons => buttons.map(button => button.textContent.trim()));
        assert.deepEqual(actions, ['Correct result']);
        await page.type(finder + ' input[type=search]', 'Archived court');
        await page.waitForFunction(finder => document.querySelector(finder)?.textContent.includes('Showing 1 of 1 match'), { polling: 50 }, finder);
        assert.equal(await page.$(finder + ' article button'), null);
        assert.deepEqual(await page.evaluate(() => window.calls.map(([name]) => name)), ['tm_snapshot']);
    }));
});
