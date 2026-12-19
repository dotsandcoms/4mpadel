import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import Workspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';

let sequence = 0;
if (!crypto.randomUUID) crypto.randomUUID = () => 'fixture-' + ++sequence;
const event = { id: 19, event_name: 'Morning doubles', start_date: '2026-12-19', end_date: '2026-12-19',
    is_manual: true, is_visible: true, is_quick_event: true, event_status: 'active' };
const draw = { id: 'draw', division_id: 'division', event_id: 19, draw_kind: 'main', format: 'group_knockout',
    group_count: 2, advancers_per_group: 4, status: 'in_progress',
    scoring_rules: { sets_to_win: 1, match_format: { group: 'first_to_3', r3: 'first_to_4', r2: 'one_set', r1: 'one_set' } } };
const scheduleGroups = [{ id: 'b', name: 'Group A', draw_id: 'draw' }, { id: 'a', name: 'Group B', draw_id: 'draw' }];
const entries = scheduleGroups.flatMap(g => [1,2,3,4].map(position => ({
    id: g.id + position, draw_id: 'draw', group_id: g.id, team_name: g.name.slice(-1) + position + ' pair', position,
})));
const matches = scheduleGroups.flatMap((g, i) => [[1,4],[2,3],[1,3],[2,4],[1,2],[3,4]].map(([a,b], index) => ({
    id: g.id + '-' + index, draw_id: 'draw', group_id: g.id, stage: 'group', round_label: 'Groups',
    round_code: 'group_r1', entry_one_id: g.id + a, entry_two_id: g.id + b, court_name: 'Court ' + (i+1),
    status: 'completed', winner_entry_id: g.id + a,
})));
const last = matches.at(-1);
Object.assign(last, { status: 'in_progress', winner_entry_id: null });
const bookings = { token: 'current', fixtures: {} };
for (const [i, time] of ['09:00','08:40','09:00','08:40'].entries()) {
    bookings.fixtures['r1-m' + (i+1)] = { scheduled_start: '2026-12-19T' + time + ':00+02:00',
        court_name: 'Court ' + (i < 2 ? 2 : 1), published: true };
}
const snapshot = { event, draws: [draw], matches, entries, sets: [], confirmations: [], registrations: [],
    standings: entries.map(e => ({ entry_id: e.id, position: e.position, group_id: e.group_id, draw_id: 'draw' })),
    divisions: [{ id: 'division', name: 'Intermediate', is_active: true }], settings: { rest: 10 },
    hostDrawPreparation: true, hostSchedule: true, capabilities: ['draws','schedule','host_schedule_settings'],
    scheduleGroups, schedule: { status: 'published' }, playDays: [{ play_date: event.start_date, courts_count: 2, is_active: true }],
    groupPlacementReservations: { draw: bookings } };
window.confirmations = 0;
window.revise = () => { bookings.token = 'changed'; };
window.delay = () => { last.actual_finish = '2026-12-19T08:31:45+02:00'; };
window.restore = () => { last.actual_finish = '2026-12-19T08:30:00+02:00'; };
window.advance = code => {
    for (const m of matches.filter(m => m.round_code === code)) {
        m.status = 'completed';
        m.winner_entry_id = m.entry_one_id;
        const next = matches.find(n => n.id === m.winner_to_match_id);
        if (next) next[m.winner_to_slot === 1 ? 'entry_one_id' : 'entry_two_id'] = m.winner_entry_id;
    }
};
const client = {
    load: async () => structuredClone(snapshot),
    saveHostScore: async (data, draw, match, score) => {
        if (match.id !== last.id || score.winner !== last.entry_one_id) throw Error('Unexpected score');
        Object.assign(last, { winner_entry_id: score.winner, status: 'completed' });
        snapshot.standings[0].requires_manual_resolution = true;
    },
    reviewGroupTies: async () => [{ groupName: 'Group A', token: 'tie', firstPlace: 1, entryIds: ['b1','b2'] }],
    resolveGroupTie: async () => { snapshot.standings[0].requires_manual_resolution = false; },
    qualify: async (data, draw, bracket, ranked, override, token) => {
        if (token !== bookings.token || bracket.length !== 7) throw Error('Unreviewed bracket');
        window.confirmations++;
        matches.push(...bracket.map(m => ({...m, draw_id: draw.id, ...bookings.fixtures[m.key]})));
    },
    completeHostDraw: async () => { draw.status = 'completed'; },
    reviewTournamentFinish: async () => ({ state: 'needs-finalisation' }),
};
window.enableFinishReview = () => { snapshot.tournamentFinish = { finishedAt: null }; };
createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={['/admin/event?event=19&workspace=results']}>
    <Workspace client={client} hostEvent={{ id: 19, organisationId: 'org' }} scopeId="org:org" returnHref="/event" />
</MemoryRouter>);
`;

test('on mobile the last score leads to tie review, explicit quarterfinal approval and draw completion', { timeout: 45000 }, async t => {
    const { outputFiles } = await build({
        stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, jsx: 'automatic',
        bundle: true, write: false, outdir: 'build', format: 'iife', define: { 'import.meta.env': '{}' },
        plugins: [{ name: 'offline', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'unused', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({
                contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;',
            }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => t.diagnostic(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.setViewport({ width: 375, height: 812 });
    await page.setRequestInterception(true);
    page.on('request', req => req.abort().catch(() => {}));
    await page.setContent('<style>body { margin:0; font-family:Arial }</style><div id="root"></div>');
    await page.addStyleTag({ content: outputFiles.find(f => f.path.endsWith('.css')).text });
    await page.addScriptTag({ content: outputFiles.find(f => f.path.endsWith('.js')).text });
    const wait = text => page.waitForFunction(text => document.body.innerText.includes(text), { polling: 75 }, text);
    const click = text => page.evaluate(text => {
        const button = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === text && !b.disabled);
        if (!button) throw Error('Unavailable ' + text + ' · ' + document.body.innerText.slice(0, 620));
        button.click();
    }, text);
    const prompt = '.tm-day-guide';
    const check = '.tm-day-guide input[type=checkbox]';
    try {
        await wait('11 of 12 group results saved');
        await wait('last result on Court 2');
        await click('Full screen');
        await page.waitForSelector('dialog.tm-control-screen[open]');
        await click('Enter result');
        await page.waitForSelector('.ap-native-match-score-pair input');
        const scores = await page.$$('.ap-native-match-score-pair input');
        await scores[0].type('3');
        await scores[1].type('1');
        await click('Review result');
        await click('Save reviewed score');
        await wait('Resolve tied positions before the quarterfinals');
        assert.equal(await page.$eval(prompt, el => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().top < innerHeight), true);
        assert.equal(await page.$(check), null);
        await click('Review group ties');
        await wait('Review positions');
        await click('Group A · Review positions 1–2');
        await page.type(prompt + ' textarea', 'Tie reviewed');
        await click('Save group order');
        await wait('Group stage complete');
        await wait('Play is scheduled for 08:40 SAST');
        await click('Review quarterfinals');
        await page.waitForSelector(check);
        await wait('QF1 · 08:40 SAST · Court 1');
        await wait('QF4 · 09:00 SAST · Court 2');
        assert.equal(await page.$eval(prompt + ' .tm-button.primary', b => b.disabled), true);
        assert.equal(await page.$eval(prompt, el => el.scrollWidth <= el.clientWidth), true);
        assert.deepEqual(await page.$$eval('.tm-day-pairs > div', rows => rows.map(row => row.querySelector('span').innerText)),
            ['A1 pair vs B4 pair', 'A2 pair vs B3 pair', 'A3 pair vs B2 pair', 'A4 pair vs B1 pair']);
        await page.click(check);
        await click('Exit full screen');
        await page.evaluate(() => window.delay());
        await click('Refresh');
        await wait('at least 2 minutes later');
        await page.evaluate(() => window.restore());
        await click('Refresh');
        await wait('Review quarterfinals');
        await click('Review quarterfinals');
        await page.click(check);
        await page.evaluate(() => window.revise());
        await click('Refresh');
        await wait('The results or bookings changed');
        assert.equal(await page.evaluate(() => window.confirmations), 0);
        await click('Review quarterfinals');
        await page.click(check);
        await click('Confirm quarterfinals');
        await wait('Quarterfinals · 0 of 4');
        assert.equal(await page.evaluate(() => window.confirmations), 1);
        for (const [code, title] of [['r3','Semifinals · 0 of 2'], ['r2','Final · 0 of 1'], ['r1','All results saved']]) {
            await page.evaluate(code => window.advance(code), code);
            await click('Refresh');
            await wait(title);
        }
        await click('Mark draw complete');
        await wait('All results have been recorded');
        // A Quick Event completed on the previous backend can still be finalised.
        await page.evaluate(() => window.enableFinishReview());
        await click('Refresh');
        await wait('Finalise division');
        const results = await page.$eval('.tm-results', el => el.innerText);
        assert.match(results, /19 of 19 matches resolved/);
        assert.doesNotMatch(results, /Mark draw complete|All results have been recorded/);
    } catch (error) {
        t.diagnostic((await page.evaluate(() => document.body.innerText)).slice(0, 860));
        throw error;
    }
});
