import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import Preparation from './src/pages/admin-preview/tournament/Preparation.jsx';
import Schedule from './src/pages/admin-preview/tournament/Schedule.jsx';
import NativeMatchResult, { NativeMatchResultReview } from './src/pages/admin-preview/NativeMatchResult.jsx';
import './src/pages/admin-preview/tournament/TournamentWorkspace.css';

let next = 0;
if (!crypto.randomUUID) crypto.randomUUID = () => 'id-' + ++next;
const day = '2026-12-18';
const confirmation = { division_id: 'open', players_confirmed_at: day, players_valid: true,
    review: { excluded: [], exceptions: {}, seeds: ['1','3','2','4'] },
    configuration: { format: 'group_only', groups: 4, sets_to_win: 2 } };
const draw = { id: 'draw', division_id: 'open', draw_kind: 'main', format: 'group_only', group_count: 4,
    scoring_rules: { sets_to_win: 2 }, status: 'draft' };
const data = {
    event: { id: 77, event_name: 'Morning doubles', start_date: day, end_date: day, is_visible: true },
    divisions: [{ id: 'open', name: 'Open doubles' }], settings: {}, players: [], confirmations: [confirmation],
    registrations: [1,2,3,4].map(i => ({ id: String(i), division_id: 'open', payment_status: 'paid', status: 'registered',
        full_name: 'Player ' + i, partner_name: 'Partner ' + i, email: i + '@example.org', partner_email: 'p' + i + '@example.org' })),
    entries: [], draws: [draw], matches: [], scheduleGroups: [], privateSchedulePlanning: true, privateScheduleBlockers: [],
    capabilities: ['settings','players','seeds','draws','schedule'],
    playDays: [{ play_date: day, start_time: '06:00', end_time: '07:30', courts_count: 2, minimum_break_minutes: 10, is_active: true }],
};
const root = createRoot(document.getElementById('root'));
const show = view => root.render(<MemoryRouter>{view}</MemoryRouter>);
const act = action => action();
const client = {
    load: async () => data,
    confirm: async (_, division, kind, payload) => {
        if (kind === 'format') {
            confirmation.configuration = payload;
            confirmation.format_confirmed_at = day;
        } else if (kind === 'seeds') {
            confirmation.review.seeds = payload.seeds;
            confirmation.seeds_confirmed_at = day;
            openPanel('draws');
        }
    },
    saveDraw: async (_, division, preview) => {
        draw.group_count = preview.groups.length;
        draw.scoring_rules = confirmation.configuration;
        data.entries = preview.entries;
        data.matches = preview.matches.map(m => ({ ...m, draw_id: draw.id }));
        data.scheduleGroups = preview.groups;
        show(<Schedule data={data} client={client} act={act} />);
    },
    saveSchedule: async (_, plan) => {
        const team = id => data.entries.find(e => e.id === id).player_one_name;
        window.bookings = data.matches.map(m => [team(m.entry_one_id), team(m.entry_two_id), plan.assignments[m.id]?.court_name]);
        show(<NativeMatchResult draw={draw} match={{ ...data.matches[0], status: 'in_progress' }} entries={data.entries}
            onReview={action => show(<NativeMatchResultReview action={action} entries={data.entries} />)} />);
    },
};
const openPanel = workspace => show(<Preparation key={workspace} data={data} workspace={workspace} selectedDivision="open" client={client} act={act} />);
openPanel('divisions');
`;

test('Admin replaces a four-group draft, schedules two numbered courts and reviews a golden point result', async t => {
    const { outputFiles } = await build({
        stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, jsx: 'automatic',
        bundle: true, write: false, outdir: 'out', format: 'iife',
        define: { 'import.meta.env': '{}' },
        plugins: [{ name: 'fixture', setup(builder) {
            builder.onLoad({ filter: /\/supabaseClient\.[jt]s$/ }, () => ({
                contents: 'export const supabase = {}, isSupabaseConfigured = () => false;',
            }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    await page.setContent('<div id="root" class="ap-tournament"></div>');
    await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
    const press = label => page.evaluate(name => {
        const button = [...document.querySelectorAll('button')].find(node => node.textContent.trim() === name);
        if (!button || button.disabled) throw new Error(name + ' unavailable. ' + document.body.innerText.slice(0, 800));
        button.click();
    }, label);
    const selector = 'select[aria-label="Match format"]';
    await page.waitForSelector(selector);
    await page.select(selector, 'timed_games_30');
    await page.waitForSelector('input[max="9999"]');
    assert.match(await page.evaluate(() => document.body.innerText), /3 rounds × 30 minutes · 6 matches/);
    const courts = await page.$$('input[max="9999"]');
    for (const [i, number] of ['9','8'].entries()) {
        await courts[i].click({ clickCount: 3 });
        await page.keyboard.type(number);
    }
    await page.click('button[aria-label="Move Player 2 / Partner 2 up"]');
    await press('Confirm seeds');
    await page.waitForSelector('.tm-draw-layout');
    await press('Regenerate draw preview');
    const rounds = await page.$$eval('.tm-draw-layout tbody tr td:first-child', cells =>
        cells.map(cell => cell.innerText.match(/Court [89]/)?.[0]).filter(Boolean));
    assert.deepEqual(rounds, ['Court 9','Court 8','Court 9','Court 8','Court 9','Court 8']);
    await press('Save draft');
    await page.waitForSelector('.tm-stage-times');
    await press('Generate private schedule');
    assert.deepEqual(await page.evaluate(() => window.bookings), [
        ['Player 1','Player 2','Court 9'], ['Player 3','Player 4','Court 8'],
        ['Player 1','Player 3','Court 9'], ['Player 2','Player 4','Court 8'],
        ['Player 2','Player 3','Court 9'], ['Player 1','Player 4','Court 8'],
    ]);
    await page.waitForSelector('.ap-native-match-score-pair');
    for (const input of await page.$$('.ap-native-match-score-pair input')) await input.type('4');
    await press('Review result');
    assert.match(await page.$eval('[role="alert"]', el => el.textContent), /golden point winner/);
    await page.select('.ap-native-match-score label:nth-of-type(2) select', '2');
    await press('Review result');
    await page.waitForFunction(() => document.body.innerText.includes('4–4 games · Golden point'));
    assert.match(await page.evaluate(() => document.body.innerText), /Winner · Player 2/);
});
