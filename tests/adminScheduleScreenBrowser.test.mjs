import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './src/pages/admin-preview/tournament/TournamentWorkspace.css';
import Schedule from './src/pages/admin-preview/tournament/Schedule.jsx';
import HostRotationSchedule from './src/pages/admin-preview/tournament/HostRotationSchedule.jsx';
import HostRotationResults from './src/pages/admin-preview/tournament/HostRotationResults.jsx';
import { generateAmericano } from './src/pages/admin-preview/tournament/utils/americano.js';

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
window.showHistory = (status, finishedAt, stale = true, matchStatus = 'completed') => {
    const snapshot = { ...data, tournamentFinish: { finishedAt },
        matches: [{ ...data.matches[0], ...data.schedule.assignments.final, status: matchStatus }],
        draws: [{ ...data.draws[0], status: finishedAt ? 'completed' : 'published' }],
        schedule: status ? { ...data.schedule, status, source_fingerprint: stale ? 'previous' : 'test',
            published_assignments: data.schedule.assignments } : null,
    };
    root.render(<App key={status + finishedAt + stale + matchStatus} snapshot={snapshot} />);
};
window.showDelay = () => {
    const semifinal = {
        id: 'sf', draw_id: 'draw', status: 'completed', stage: 'knockout', round_label: 'Semifinal',
        round_number: 1, entry_one_id: 'a', entry_two_id: 'c', winner_to_match_id: 'final', winner_to_slot: 1,
        court_name: 'Court 1', scheduled_start: '2034-10-03T07:15:00Z', scheduled_end: '2034-10-03T07:50:00Z',
        actual_finish: '2034-10-03T07:57:18Z',
    };
    const snapshot = { ...data, supportsCourtExtensions: true, capabilities: ['schedule', 'host_schedule_settings'],
        matches: [semifinal, { ...data.matches[0], status: 'scheduled', round_number: 2 }],
        playDays: [{ ...data.playDays[0], end_time: '11:00', courts_count: 2 }],
        schedule: { ...data.schedule, status: 'published', source_fingerprint: 'previous',
            assignments: { ...data.schedule.assignments, sf: {
                court_name: semifinal.court_name, scheduled_start: semifinal.scheduled_start, scheduled_end: semifinal.scheduled_end,
            } } },
    };
    window.actions = [];
    const client = { saveSchedule: async (_, plan) => { window.actions.push('save'); window.repair = plan; } };
    root.render(<Schedule key="delay" data={snapshot} client={client} act={async save => save()} />);
};
window.showLongNames = () => {
    const entries = data.entries.map((entry, i) => ({...entry, team_name: 'Fictional Review Player ' + i + ' / Fictional Review Player ' + (i+2)}));
    root.render(<App key="long" snapshot={{ ...data, entries, tournamentFinish: { finishedAt: '2034-10-04T18:42:00Z' },
        schedule: { ...data.schedule, status: 'published' } }} />);
};
window.startPrivatePlan = (dedicated = false, canExtend = true) => {
    const entries = Array.from({ length: 8 }, (_, index) => ({ id: String(index), draw_id: 'draw',
        team_name: 'Pair ' + index, player_one_name: 'Player ' + index }));
    const games = [[0,1],[2,3],[0,2],[1,3],[0,3],[1,2]].flatMap(([one,two], i) =>
        [0,4].map(offset => ({ id: 'game-' + offset + '-' + i, draw_id: 'draw', group_id: 'group-' + offset,
            status: 'pending', stage: 'group', round_number: Math.floor(i / 2) + 1, bracket_position: i % 2 + 1,
            entry_one_id: String(one + offset), entry_two_id: String(two + offset) })));
    const snapshot = { ...data, capabilities: canExtend ? ['settings','schedule','draws'] : ['schedule','draws'],
        supportsCourtExtensions: true, entries, matches: games,
        privateSchedulePlanning: true, privateScheduleBlockers: [], schedule: null,
        scheduleGroups: dedicated ? [{ id: 'group-0', draw_id: 'draw', name: 'Group A' },
            { id: 'group-4', draw_id: 'draw', name: 'Group B' }] : [],
        draws: [{ ...data.draws[0], format: 'group_knockout', status: 'draft', group_count: 2, advancers_per_group: 4,
            updated_at: '2034-10-01T08:00:00Z', scoring_rules: {} }],
        playDays: [{ ...data.playDays[0], start_time: '07:00', end_time: '11:00', courts_count: 2, minimum_break_minutes: 10 }],
    };
    window.actions = [];
    const client = {
        saveSchedule: async (_, plan) => {
            window.actions.push('save');
            window.plan = plan.assignments;
            window.extensions = plan.extensions;
            for (const day of snapshot.playDays) day.end_time = plan.extensions[day.play_date] || day.end_time;
            snapshot.schedule = { ...plan, revision: 1, status: 'draft', source_fingerprint: 'test' };
        },
        drawPublication: async (_, choice) => {
            if (choice) window.actions.push('publish');
            return { available: true, scheduleRequired: true, scheduleReady: true, scheduleRevision: 1,
                draws: [{ ...snapshot.draws[0], notify: false, matches: 12, pairings: [], review: 'review' }] };
        },
    };
    const render = () => root.render(<Schedule key={'private-' + (snapshot.schedule?.revision ?? 0)}
        data={snapshot} client={client} act={async save => { await save(); render(); }} />);
    render();
};
window.showRotation = () => {
    const players = Array.from({ length: 4 }, (_, id) => ({ id, name: 'Fictional Long Player Name ' + id }));
    const americano = generateAmericano(players);
    const draw = { ...data.draws[0], format: 'americano', scoring_rules: { americano } };
    const matches = americano.fixtures.map(({ id }) => ({ id, draw_id: draw.id, americano_fixture_key: id, status: 'pending' }));
    const client = { previewRotationSchedule: async () => ({
        bookings: [{ matchId: matches[0].id, round: 1, wave: 1, court: 'Centre court',
            starts: '2034-10-03T08:00:00Z', finishes: '2034-10-03T08:15:00Z' }],
    }) };
    root.render(<div className="ap-root">
        <HostRotationSchedule data={{ ...data, matches }} draw={draw} client={client} />
        <HostRotationResults data={{ ...data, matches }} draw={draw} client={client} />
    </div>);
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
    await page.setViewport({ width: 1280, height: 800 });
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

test('two courts fit a private eight-pair draw before the separate review and release steps', async t => {
    const page = await openSchedule(t);
    await page.evaluate(() => window.startPrivatePlan());
    await page.waitForSelector('.tm-stage-times');
    assert.equal(await page.$$eval('[role="switch"]', items => items.length), 0);
    assert.match(await page.$eval('.tm-auto-schedule', node => node.textContent), /Confirm extra court time/);
    assert.match(await page.$eval('.tm-stage-times + p', node => node.textContent), /1140 court minutes.*480/);
    const press = label => page.evaluate(name => [...document.querySelectorAll('button,summary')]
        .find(node => node.textContent.trim() === name).click(), label);
    await press('Match times & group courts');
    await press('Use short match estimates');
    await press('Generate private schedule');
    await page.waitForFunction(() => window.plan || document.querySelector('[role="alert"]'));
    const plan = await page.evaluate(() => window.plan || document.querySelector('[role="alert"]').textContent);
    assert.equal(typeof plan, 'object', String(plan));
    assert.equal(Object.keys(plan).length, 19);
    const start = id => plan['draw:future:' + id].scheduled_start.slice(11,16);
    // UTC for the 08:40, 09:00, 09:30 and 10:15 SAST knockout waves.
    assert.deepEqual(['r1-m1','r1-m2','r1-m3','r1-m4','r2-m1','r2-m2','r3-m1'].map(start),
        ['06:40','06:40','07:00','07:00','07:30','07:30','08:15']);
    assert.equal(plan['draw:future:r3-m1'].scheduled_end.slice(11,16), '08:55');
    await page.waitForSelector('[aria-label="Publish draw"]');
    await press('Final review · Publish draws and choose player alerts');
    assert.deepEqual(await page.$$eval('[role="switch"]', items => items.map(item => item.checked)), [false, false]);
    assert.deepEqual(await page.evaluate(() => window.actions), ['save']);
    assert.doesNotMatch(await page.$eval('#root', node => node.textContent), /Publish schedule/);
});

test('one court per group keeps the six fixtures in order and the ten-minute stage breaks', async t => {
    const page = await openSchedule(t);
    await page.evaluate(() => window.startPrivatePlan(true));
    await page.waitForSelector('.tm-stage-times');
    await page.click('details:has(.tm-stage-times) > summary');
    const press = label => page.evaluate(name => [...document.querySelectorAll('button')]
        .find(node => node.textContent.trim() === name).click(), label);
    await press('Use short match estimates');
    await press('Assign one court per group');
    await page.waitForFunction(() => document.body.textContent.includes('Confirm extra court time'));
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    await page.click('section[aria-label="Match time estimates"] input[type=checkbox]');
    await press('Generate private schedule');
    await page.waitForFunction(() => window.plan);
    const plan = await page.evaluate(() => window.plan);
    for (const [group, court] of [[0, 'Court 1'], [4, 'Court 2']]) {
        for (let i = 0; i < 6; i++) {
            const game = plan['game-' + group + '-' + i];
            assert.equal(game.court_name, court);
            assert.equal(Date.parse(game.scheduled_start), Date.parse('2034-10-03T05:00:00Z') + i * 900000);
        }
    }
    // The save resolves before React commits the new schedule board.
    await page.waitForSelector('[aria-label*="QF1 · Group A"]');
    const label = id => page.$eval('[aria-label*="' + id + '"]', node => node.getAttribute('aria-label'));
    assert.match(await label('QF1 · Group A'), /Group A #1 vs Group B #4.*08:40/);
    assert.match(await label('QF2 · Group A'), /Group A #2 vs Group B #3.*08:40/);
    assert.match(await label('SF1 · Winner'), /Winner QF1 vs winner QF3.*09:30/);
    assert.match(await label('SF2 · Winner'), /Winner QF2 vs winner QF4.*09:30/);
    assert.match(await label('Final · Winner'), /10:15–10:55/);
    assert.deepEqual(await page.evaluate(() => window.actions), ['save']);
});

test('extra court hours are calculated automatically and confirmed for the reviewed plan only', async t => {
    const page = await openSchedule(t);
    await page.setViewport({ width: 360, height: 740 });
    await page.evaluate(() => window.startPrivatePlan(true));
    const panel = '.tm-auto-schedule';
    const approve = panel + ' input[type=checkbox]';
    const save = panel + ' .primary';
    await page.waitForSelector(approve);
    assert.equal(await page.$eval(panel, el => el.scrollWidth <= el.clientWidth), true);
    assert.equal(await page.$eval(save, el => el.disabled), true);
    await page.click(approve);
    await page.click('details:has(.tm-stage-times) > summary');
    await page.evaluate(() => {
        for (const name of ['Use short match estimates', 'Assign one court per group']) {
            [...document.querySelectorAll('button')].find(el => el.textContent === name).click();
        }
    });
    await page.waitForFunction(() => document.querySelector('.tm-auto-schedule .primary')?.disabled);
    assert.match(await page.$eval(panel, el => el.innerText), /11:15.*11:00.*15 min/);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    await page.click(approve);
    await page.click(save);
    await page.waitForFunction(() => window.plan);
    assert.deepEqual(await page.evaluate(() => window.extensions), { '2034-10-03': '11:15' });
    assert.equal(await page.evaluate(() => Object.keys(window.plan).length), 19);
    assert.deepEqual(await page.evaluate(() => window.actions), ['save']);
});

test('a schedule operator without settings access can see the shortfall but cannot extend hours', async t => {
    const page = await openSchedule(t);
    await page.evaluate(() => window.startPrivatePlan(false, false));
    await page.waitForSelector('.tm-auto-schedule');
    assert.match(await page.$eval('.tm-auto-schedule', el => el.innerText), /Ask an event manager/);
    assert.equal(await page.$('.tm-auto-schedule button, .tm-auto-schedule input'), null);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
});

test('schedule fills the viewport without losing draft moves, scroll or nested dialog focus', async t => {
    const page = await openSchedule(t);
    const toggle = '.tm-screen-toggle';
    const modal = 'dialog.tm-schedule-screen[open]';
    const board = '.tm-calendar-scroll';
    const offset = () => page.$eval(board, node => [node.scrollLeft, node.scrollTop]);
    for (const [width, height] of [[1280, 800], [768, 1024], [844, 390], [360, 700]]) {
        await page.setViewport({ width, height });
        if (width <= 820) await page.locator('.tm-schedule-view button:last-child').click();
        await page.waitForSelector(board);
        const aligned = await page.$eval(board, node => {
            const times = node.querySelector('.tm-schedule-hours');
            const slots = times.nextElementSibling.querySelectorAll('.tm-slot');
            return [...times.children].every((label, i) =>
                Math.abs(label.getBoundingClientRect().top - slots[i].getBoundingClientRect().top) < 1);
        });
        assert.ok(aligned, width + 'px court slots must line up with every time label');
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

test('phone day list opens the right booking, filters days and keeps selection across grid and full screen', async t => {
    const page = await openSchedule(t);
    await page.setViewport({ width: 320, height: 680 });
    await page.evaluate(() => window.showLongNames());
    const first = '.tm-day-list button';
    await page.waitForFunction(() => document.querySelector('.tm-day-list button')?.innerText.includes('Player 3'));
    assert.match(await page.$eval(first, item => item.innerText), /10:00–11:00[\s\S]*Court 1[\s\S]*Player 0 .* vs .*Player 3/);
    assert.ok(await page.$eval(first, item => item.scrollWidth <= item.clientWidth && item.scrollHeight <= item.clientHeight));
    await page.click('.tm-schedule-filters button:nth-child(2)');
    await page.waitForSelector('.tm-day-list p');
    assert.equal(await page.$(first), null);
    await page.click('.tm-schedule-filters button:first-child');
    await page.click(first);
    await page.waitForSelector('.tm-schedule-booking h3');
    assert.ok(await page.$eval('.tm-schedule-booking', el => el === document.activeElement && el.scrollWidth <= el.clientWidth));
    await page.click('.tm-screen-toggle');
    await page.waitForSelector('dialog[open] .tm-match-card.selected');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.tm-day-list button[aria-pressed=true]');
    await page.click('.tm-schedule-view button:last-child');
    await page.waitForSelector('.tm-match-card.selected');
    await page.click('.tm-schedule-view button:first-child');
    await page.waitForSelector('.tm-day-list button[aria-pressed=true]');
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

test('a late semifinal automatically proposes the revised final and saves the extension with the draft', async t => {
    const page = await openSchedule(t);
    await page.evaluate(() => window.showDelay());
    await page.waitForSelector('.tm-auto-schedule input');
    await page.click('.tm-auto-schedule summary');
    const text = await page.$eval('.tm-auto-schedule', el => el.innerText);
    assert.match(text, /11:08.*11:00.*8 min/);
    assert.match(text, /10:00–11:00/);
    assert.match(text, /10:08–11:08/);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    await page.click('.tm-auto-schedule input');
    await page.click('.tm-auto-schedule .primary');
    const plan = await page.evaluate(() => window.repair);
    assert.equal(plan.assignments.sf.scheduled_end, '2034-10-03T07:50:00Z');
    assert.equal(plan.assignments.final.scheduled_start, '2034-10-03T08:08:00.000Z');
    assert.deepEqual(plan.extensions, { '2034-10-03': '11:08' });
    assert.deepEqual(await page.evaluate(() => window.actions), ['save']);
});

test('the schedule warning follows outstanding matches even before the event is formally finished', async t => {
    const page = await openSchedule(t);
    for (const status of ['scheduled', 'in_progress', 'completed', 'pending']) {
        const previous = await page.$('.tm-screen-toggle');
        await page.evaluate(state => window.showHistory('published', null, true, state), status);
        await page.waitForFunction(button => !button.isConnected, {}, previous);
        const text = await page.$eval('body', body => body.innerText);
        assert.equal(text.includes('availability changed'), status !== 'completed');
        assert.equal(text.includes('Rebuild schedule draft'), ['scheduled', 'pending'].includes(status));
        assert.match(text, /Open results/);
        assert.doesNotMatch(text, /Tournament finished/);
    }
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

    // A resolved draw hides the stale notice without locking the timetable or enabling stale publication.
    await page.evaluate(() => window.showHistory('draft', 'bad timestamp'));
    await waitForText('Publish schedule');
    assert.doesNotMatch(await page.$eval('body', body => body.innerText), /Rebuild schedule draft|availability changed|Tournament finished/);
    assert.equal(await page.$eval('.tm-schedule-heading .primary', button => button.disabled), true);
    await page.evaluate(() => window.showHistory('draft', null, false));
    await waitForText('Shift bookings');
    for (const status of ['published', 'draft']) {
        // Both snapshots say "Tournament finished". Wait for the previous
        // timetable to unmount before interacting with the replacement.
        const previous = await page.$('.tm-screen-toggle');
        await page.evaluate((state, time) => window.showHistory(state, time), status, finished);
        await page.waitForFunction(button => !button.isConnected, {}, previous);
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

test('mobile Americano court times, score entry and standings share labelled, sortable rows', async t => {
    const page = await openSchedule(t);
    await page.setViewport({ width: 320, height: 680 });
    await page.evaluate(() => window.showRotation());
    await page.locator('button::-p-text(Automatically assign courts)').click();
    await page.waitForSelector('table[aria-label="Reviewed rotation court times"]');
    const layout = await page.$$eval('.tm-table-wrap', wrappers => wrappers.map(wrapper => ({
        fits: wrapper.scrollWidth <= wrapper.clientWidth,
        sort: Boolean(wrapper.querySelector('select[aria-label="Sort records"]')),
        labels: [...wrapper.querySelectorAll('tbody tr:first-child td')].map(cell => cell.dataset.columnLabel),
    })));
    assert.deepEqual(layout, [
        { fits: true, sort: true, labels: ['Round', 'Wave', 'Court', 'Starts (SAST)', 'Finishes (SAST)'] },
        { fits: true, sort: true, labels: ['Round', 'Pair 1', 'Pair 2', 'Score', 'Actions'] },
        { fits: true, sort: true, labels: ['Position', 'Player', 'Played', 'Won', 'Points'] },
    ]);
    await page.click('table[aria-label="Rotation match scores"] tbody button');
    await page.waitForSelector('dialog[open] .tm-score-fields');
    assert.ok(await page.$eval('dialog[open]', dialog => dialog.scrollWidth <= dialog.clientWidth));
    await page.keyboard.press('Escape');
    await page.setViewport({ width: 1280, height: 800 });
    await page.waitForSelector('.tm-table-wrap .ap-mobile-sort', { hidden: true });
    assert.equal(await page.$$eval('table th', cells => cells.length), 15);
});
