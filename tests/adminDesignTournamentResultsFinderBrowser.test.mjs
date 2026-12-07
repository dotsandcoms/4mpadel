import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
    import { createRoot } from 'react-dom/client';
    import { MemoryRouter } from 'react-router-dom';
    import TournamentWorkspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';

    const actor = { id: 'delegated-operator' };
    const event = { id: 77, event_name: 'Fictional national tournament', is_visible: true,
        start_date: '2035-01-21', end_date: '2035-01-22', venue: 'Fixture Venue', slug: 'fictional-national-tournament' };
    const open = { id: 'open', name: 'Open doubles' };
    const completed = { id: 'completed', name: 'Earlier division' };
    const draw = { id: 'main-draw', event_id: event.id, division_id: open.id, draw_kind: 'main',
        format: 'knockout', status: 'published', updated_at: '2035-01-20T17:30:00Z', scoring_rules: { sets_to_win: 1 } };
    const closedDraw = { ...draw, id: 'finished-draw', division_id: completed.id, status: 'completed' };
    const matches = Array.from({ length: 36 }, (_, index) => {
        const round = index + 1;
        const start = Date.UTC(2035, 0, index < 18 ? 21 : 22, 6, (index % 18) * 30);
        return { id: 'match-' + round, draw_id: draw.id, stage: 'knockout', status: round === 4 ? 'completed' : 'scheduled',
            round_number: 1, round_label: 'Opening round', bracket_position: round,
            updated_at: new Date(Date.UTC(2035, 0, 20, 18, 0, round)).toISOString(),
            scheduled_start: new Date(start).toISOString(), scheduled_end: new Date(start + 30 * 60000).toISOString(),
            court_name: 'Court ' + round,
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
        if (name === 'tm_snapshot') return { data: structuredClone(data) };
        if (name === 'tm_record_reviewed_result') {
            const match = matches.find(row => row.id === payload.p_match && row.draw_id === payload.p_draw);
            if (window.capability !== 'results' || payload.p_event !== event.id || payload.p_draw !== draw.id
                || payload.p_expected_draw !== draw.updated_at || !match || match.status !== 'scheduled'
                || payload.p_expected_match !== match.updated_at) return { error: { message: 'The reviewed match changed' } };
            const score = payload.p_result;
            Object.assign(match, { updated_at: '2035-01-22T12:05:00Z', status: 'completed', result_type: score.kind,
                winner_entry_id: score.winner, result_summary: score.summary });
            data.sets = score.sets.map((set, index) => ({ match_id: match.id, set_number: index + 1,
                entry_one_games: set.games[0], entry_two_games: set.games[1] }));
            const receipt = { eventId: String(event.id), drawId: draw.id, matchId: match.id,
                status: match.status, winnerEntryId: match.winner_entry_id, updatedAt: match.updated_at };
            window.savedReceipt = receipt;
            return { data: receipt };
        }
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
        assert.match(await page.$eval(finder + ' article', card => card.textContent), /Court 30.*2035-01-22 · 13:30 SAST/s);
        await clickButton(page, 'Enter result', finder);
        await page.waitForSelector('dialog[open] fieldset');
        const [winnerScore, loserScore] = await page.$$('dialog[open] fieldset input[type=number]:not(details input)');
        await winnerScore.type('6');
        await loserScore.type('4');
        await clickButton(page, 'Review result', 'dialog');
        await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('1–0 sets · 6–4'), { polling: 50 });
        assert.match(await page.$eval('dialog[open]', dialog => dialog.textContent), /Winner · First Pair 30/);
        assert.deepEqual(await page.evaluate(() => window.calls.map(([name]) => name)), ['tm_snapshot']);
        await clickButton(page, 'Save reviewed score', 'dialog');
        await page.waitForFunction(() => document.querySelector('.tm-body')?.textContent.includes('Result saved'), { polling: 50 });
        assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name !== 'tm_snapshot')), [
            ['tm_record_reviewed_result', { p_event: 77, p_draw: 'main-draw', p_match: 'match-30',
                p_expected_draw: '2035-01-20T17:30:00Z', p_expected_match: '2035-01-20T18:00:30.000Z',
                p_result: { kind: 'played', winner: 'one-30', summary: [1, 0],
                    sets: [{ games: [6, 4], tiebreak: null, duration: null, match_tiebreak: false }] } }],
        ]);
        assert.deepEqual(await page.evaluate(() => window.savedReceipt), { eventId: '77', drawId: 'main-draw', matchId: 'match-30',
            status: 'completed', winnerEntryId: 'one-30', updatedAt: '2035-01-22T12:05:00Z' });
        assert.match(await page.$eval(finder + ' article', card => card.textContent), /completed.*1–0 sets · 6–4.*2035-01-22 · 13:30 SAST/s);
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
