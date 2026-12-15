import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './src/pages/admin-preview/tournament/TournamentWorkspace.css';
import Schedule from './src/pages/admin-preview/tournament/Schedule.jsx';

const data = {
    event: { id: 77, event_name: 'Fixture', is_visible: true },
    divisions: [{ id: 'open', name: 'Open doubles' }],
    draws: [{ id: 'draw', division_id: 'open', draw_kind: 'main', format: 'knockout', status: 'published' }],
    entries: [{ id: 'a', team_name: 'Pair A' }, { id: 'b', team_name: 'Pair B' }],
    matches: [{ id: 'final', draw_id: 'draw', status: 'pending', stage: 'knockout', round_number: 1,
        round_label: 'Final', bracket_position: 1, entry_one_id: 'a', entry_two_id: 'b' }],
    capabilities: ['schedule'], settings: {}, sourceFingerprint: 'test',
    playDays: ['2034-10-03', '2034-10-04'].map(play_date => ({
        play_date, start_time: '08:00', end_time: '22:00', courts_count: 10, is_active: true,
    })),
    schedule: { revision: 1, status: 'draft', source_fingerprint: 'test', assignments: {
        final: { court_name: 'Court 1', scheduled_start: '2034-10-03T08:00:00Z', scheduled_end: '2034-10-03T09:00:00Z' },
    } },
};
function App({ snapshot }) {
    const [division, setDivision] = useState(null);
    return <Schedule data={snapshot} client={{}} selectedDivision={division} hostResults
        go={(workspace, id) => { window.destination = workspace; setDivision(id); }}
        onOpenEventMessages={() => { window.destination = 'messaging'; }} />;
}
const root = createRoot(document.getElementById('root'));
root.render(<App snapshot={data} />);
window.showHistory = (status, finishedAt, stale = true) => {
    const snapshot = { ...data, tournamentFinish: { finishedAt },
        matches: [{ ...data.matches[0], status: 'completed' }],
        draws: [{ ...data.draws[0], status: 'completed' }],
        schedule: status ? { ...data.schedule, status, source_fingerprint: stale ? 'previous' : 'test',
            published_assignments: data.schedule.assignments } : null,
    };
    root.render(<App key={status + finishedAt + stale} snapshot={snapshot} />);
};
window.showLongNames = () => {
    const entries = data.entries.map((entry, i) => ({...entry, team_name: 'Fictional Review Player ' + i + ' / Fictional Review Player ' + (i+2)}));
    root.render(<App key="long" snapshot={{ ...data, entries, tournamentFinish: { finishedAt: '2034-10-04T18:42:00Z' },
        schedule: { ...data.schedule, status: 'published' } }} />);
};
window.leave = () => root.unmount();
`;

async function openSchedule(t) {
    const { outputFiles } = await build({
        stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, jsx: 'automatic',
        bundle: true, write: false, outdir: 'out', format: 'iife',
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<style>body{margin:0;min-height:2000px}</style><button id="background">Admin</button><div id="root" class="ap-tournament"></div>');
    await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
    await page.waitForSelector('.tm-screen-toggle');
    t.after(() => assert.deepEqual(errors, []));
    return page;
}

test('schedule fills the viewport without losing draft moves, scroll or nested dialog focus', async t => {
    const page = await openSchedule(t);
    const toggle = '.tm-screen-toggle';
    const modal = 'dialog.tm-schedule-screen[open]';
    const board = '.tm-calendar-scroll';
    const offset = () => page.$eval(board, node => [node.scrollLeft, node.scrollTop]);
    for (const [width, height] of [[1280, 800], [768, 1024], [844, 390], [360, 700]]) {
        await page.setViewport({ width, height });
        await page.$eval(board, node => node.scrollTo(95, 112));
        await page.click(toggle);
        await page.waitForSelector(modal);
        assert.deepEqual(await offset(), [95, 112]);
        const layout = await page.$eval(modal, node => {
            document.getElementById('background').focus();
            const grid = node.querySelector('.tm-calendar-scroll').getBoundingClientRect();
            return [node.offsetWidth, node.offsetHeight, node.scrollWidth, node.contains(document.activeElement),
                getComputedStyle(document.documentElement).overflow, grid.height > innerHeight / 2];
        });
        assert.deepEqual(layout, [width, height, width, true, 'hidden', true]);
        await page.click('button[aria-label="Show division"]');
        await page.waitForSelector('.ap-select-popover.is-open input', { visible: true });
        await page.keyboard.press('Escape');
        await page.waitForSelector('.ap-select-popover.is-open', { hidden: true });
        assert(await page.$(modal));
        await page.keyboard.press('Escape');
        await page.waitForSelector(modal, { hidden: true });
        assert.equal(await page.$eval(toggle, node => document.activeElement === node), true);
        assert.deepEqual(await offset(), [95, 112]);
    }
    await page.setViewport({ width: 844, height: 390 });
    await page.click(toggle);
    await page.select('select[aria-label="Schedule day"]', '2034-10-04');
    assert.equal(await page.$('.tm-match-card'), null);
    await page.click('button[aria-label="Show division"]');
    await page.click('.ap-select-popover.is-open [data-option-index="1"]');
    assert.equal(await page.$eval('button[aria-label="Show division"]', node => node.innerText), 'Open doubles');
    await page.click('.tm-schedule-booking .ap-select-trigger');
    await page.click('.ap-select-popover.is-open [data-option-index="1"]');
    await page.waitForSelector('.tm-match-card.selected');
    await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.textContent === 'Publish schedule').click());
    await page.waitForSelector('dialog.tm-dialog[open]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.tm-dialog', { hidden: true });
    assert(await page.$(modal));
    await page.select('.tm-schedule-booking form select', '2034-10-04');
    await page.click('.tm-schedule-booking button[type=submit]');
    await page.waitForFunction(() => document.body.innerText.includes('Unsaved moves'));
    await page.click(toggle);
    assert.equal(await page.$eval('.tm-schedule-booking form select', node => node.value), '2034-10-04');
    assert(await page.$('.tm-match-card.selected'));
    await page.click(toggle);
    await page.evaluate(() => window.leave());
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), 'visible');
});

test('phone timetables keep results, exit and match times visible with long names', async t => {
    const page = await openSchedule(t);
    await page.evaluate(() => window.showLongNames());
    await page.waitForFunction(() => document.body.innerText.includes('Tournament finished'));
    await page.click('.tm-screen-toggle');
    await page.waitForSelector('dialog.tm-schedule-screen[open]');
    for (const width of [320, 360, 390]) {
        await page.setViewport({ width, height: 680 });
        const metrics = await page.$eval('.tm-schedule-screen', screen => {
            const buttons = [...screen.querySelectorAll('.tm-schedule-heading button')];
            const time = screen.querySelector('.tm-match-card small');
            const bounds = time.closest('button').getBoundingClientRect();
            const stamp = time.getBoundingClientRect();
            return {
                actions: buttons.filter(button => {
                    const rect = button.getBoundingClientRect();
                    return rect.width && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
                }).map(button => button.textContent.trim()),
                time: stamp.top >= bounds.top && stamp.bottom <= bounds.bottom && stamp.right <= bounds.right && time.textContent,
            };
        });
        assert(metrics.actions.includes('Exit full screen') && metrics.actions.includes('Open results'), width + 'px toolbar');
        assert.equal(metrics.time, '10:00–11:00');
    }
    await page.click('.tm-match-card');
    await page.waitForSelector('.tm-schedule-booking h3');
    assert.match(await page.$eval('.tm-schedule-booking h3', n => n.textContent), /Player 0 .* vs .*Player 3/);
});

test('only a verified tournament finish locks the timetable and removes draft instructions', async t => {
    const page = await openSchedule(t);
    await page.setViewport({ width: 768, height: 1024 });
    const finished = '2034-10-04T18:42:00.000Z';
    const waitForText = text => page.waitForFunction(value => document.body.innerText.includes(value), {}, text);
    const click = text => page.evaluate(value => [...document.querySelectorAll('button')].find(node => node.textContent === value).click(), text);
    const assertReadOnly = async () => {
        assert.doesNotMatch(await page.$eval('body', body => body.innerText),
            /Rebuild|Shift bookings|Advanced settings|Round planning|Publish schedule|Save draft|Private draft|availability changed|Unpin|Move booking|Generate private schedule/);
        assert.equal(await page.$('button.tm-slot, .tm-match-card[draggable="true"], .tm-schedule-booking form'), null);
    };

    // A resolved draw alone is not a tournament finish.
    await page.evaluate(() => window.showHistory('draft', 'bad timestamp'));
    await waitForText('Rebuild schedule draft');
    await waitForText('Publish schedule');
    await page.evaluate(() => window.showHistory('draft', null, false));
    await waitForText('Shift bookings');
    for (const status of ['published', 'draft']) {
        await page.evaluate((state, time) => window.showHistory(state, time), status, finished);
        await waitForText('Tournament finished');
        await assertReadOnly();
        await page.click('.tm-screen-toggle');
        await page.waitForSelector('dialog.tm-schedule-screen[open]');
        await page.click('button[aria-label="Show division"]');
        await page.click('.ap-select-popover.is-open [data-option-index="1"]');
        await page.click('.tm-schedule-booking .ap-select-trigger');
        await page.click('.ap-select-popover.is-open [data-option-index="1"]');
        await page.waitForSelector('.tm-match-card.selected');
        await waitForText('Pair A vs Pair B');
        await assertReadOnly();
        await click('Open results');
        assert.equal(await page.evaluate(() => window.destination), 'results');
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog.tm-schedule-screen', { hidden: true });
    }
    await page.evaluate(time => window.showHistory('published', time, false), finished);
    await waitForText('Message players');
    await click('Message players');
    assert.equal(await page.evaluate(() => window.destination), 'messaging');

    await page.evaluate(time => window.showHistory(null, time), finished);
    await waitForText('No court timetable is available');
    await assertReadOnly();
    await waitForText('Open results');
});
