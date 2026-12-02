import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = await mkdtemp(path.join(tmpdir(), '4m-club-league-admin-'));
const script = path.join(fixture, 'app.js');
let browser, bundle, css;

before(async () => {
    await build({
        stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter } from 'react-router-dom';
            import { LiveEventCommandCentre } from './src/pages/AdminPreview.jsx';
            const session = { user: { id: 'club-organiser', email: 'organiser@example.invalid' } };
            const base = { id: 63, event_name: 'Saturday Box League', organisation_id: 'club-west',
                is_manual: true, is_league: true, is_visible: true, start_date: '2035-02-01', end_date: '2035-02-26' };
            const people = [{ id: 101, name: 'Player Alpha' }, { id: 102, name: 'Player Bravo' },
                { id: 103, name: 'Player Charlie' }, { id: 104, name: 'Player Delta' }];
            const id = '00000000-0000-4000-8000-000000000063';
            const read = value => {
                const result = Promise.resolve(value);
                return Object.assign(result, { abortSignal: () => result });
            };
            const flatten = round => round.pools.flatMap(pool => pool.fixtures);
            const blank = () => ({ source: 'native', eventId: '63', revision: 0, promoteCount: 1, rounds: [] });
            const roster = pools => pools.map(pool => ({ ...pool, standings: [], fixtures: [], entries: pool.entries.map(entry => {
                const players = entry.playerIds.map(id => ({ id, name: people.find(player => String(player.id) === id).name }));
                return { id: entry.id, name: players.map(player => player.name).join(' / '), players };
            }) }));
            let stored, mode, event;
            const emptyTeam = { eventId: 63, revision: 0, state: 'draft', teams: [], fixtures: [],
                rules: { gamesPerFixture: 4, winPoints: 2, drawPoints: 1, lossPoints: 0 } };
            const client = {
                auth: { getUser: async () => ({ data: { user: session.user } }) },
                from(table) {
                    const query = {
                        select: () => query, in: () => query, eq: () => query, order: () => query,
                        abortSignal: () => read({ data: table === 'players_public' ? people : [] }),
                        then: resolve => read({ data: [] }).then(resolve),
                    };
                    return query;
                },
                rpc(name, args) {
                    window.calls.push([name, args]);
                    if (name === 'find_registration_partner') return read({ data: people.filter(p => p.name.toLowerCase().includes(args.p_search.toLowerCase())) });
                    if (name === 'get_native_team_league') return read({ data: mode === 'team' ? { ...emptyTeam, revision: 3 } : emptyTeam });
                    if (name === 'get_native_team_league_registration') return read({ error: { code: 'PGRST202' } });
                    if (name === 'get_native_club_league') {
                        if (mode === 'team') return read({ error: { code: '42501', message: 'Team league owns this event.' } });
                        if (mode === 'missing') return read({ error: { code: 'PGRST202' } });
                        const result = mode === 'foreign' ? { ...stored, eventId: '45' } : stored;
                        return read({ data: structuredClone(result) });
                    }
                    if (name !== 'manage_native_club_league') return read({ data: null });
                    if (args.p_event !== 63 || args.p_expected_revision !== stored.revision) return read({ error: { code: '40001' } });
                    const { p_action: action, p_data: data } = args;
                    if (window.failNext === action) {
                        window.failNext = null;
                        stored.revision++;
                        return read({ error: { code: '40001' } });
                    }
                    const round = stored.rounds.at(-1);
                    switch(action) {
                        case 'save_setup':
                            stored.promoteCount = data.promoteCount;
                            stored.rounds = [{ number: 1, state: 'draft', pools: roster(data.pools) }];
                            break;
                        case 'generate':
                            for (const pool of round.pools) {
                                pool.fixtures = [{ id, homeId: pool.entries[0].id, awayId: pool.entries[1].id, status: 'unplayed' }];
                                pool.standings = pool.entries.map((entry, index) => ({ entryId: entry.id, position: index + 1,
                                    wins: 0, losses: 0, played: 0, setsFor: 0, setsAgainst: 0, gamesFor: 0, gamesAgainst: 0 }));
                            }
                            break;
                        case 'save_schedule':
                            for (const booking of data.fixtures) Object.assign(flatten(round).find(f => f.id === booking.id), booking);
                            break;
                        case 'publish': round.state = 'published'; break;
                        case 'save_result':
                            Object.assign(flatten(round).find(f => f.id === data.fixtureId), { status: 'played', sets: data.sets.map(([home, away]) => ({ home, away })) });
                            Object.assign(round.pools[0].standings[0], { wins: 1, played: 1, setsFor: 2, gamesFor: 12, gamesAgainst: 3 });
                            Object.assign(round.pools[0].standings[1], { losses: 1, played: 1, setsAgainst: 2, gamesFor: 3, gamesAgainst: 12 });
                            break;
                        case 'complete': round.state = 'completed'; break;
                        case 'next_round': stored.rounds.push({ number: 2, state: 'draft',
                            pools: round.pools.map(pool => ({ ...pool, fixtures: [], standings: [] })) }); break;
                        default: throw new Error('Unknown test operation ' + action);
                    }
                    stored.revision++;
                    return read({ data: structuredClone(stored) });
                },
            };
            const root = createRoot(document.getElementById('root'));
            window.renderFixture = (kind, tab) => {
                mode = kind;
                stored = blank();
                event = kind === 'imported' ? { ...base, rankedin_id: '4322' } : base;
                if (kind === 'owned') {
                    stored.revision = 1;
                    stored.rounds = [{ number: 1, state: 'draft', pools: roster([{ id, name: 'West',
                        entries: [{ id: '00000000-0000-4000-8000-000000000101', playerIds: ['101'] },
                            { id: '00000000-0000-4000-8000-000000000102', playerIds: ['102'] }] }]) }];
                }
                window.calls = [];
                root.render(<MemoryRouter><div className="ap-root" style={{ display: 'block' }}><div className="ap-main">
                    <LiveEventCommandCentre client={client} event={event} session={session} scopeId={kind === 'wrong-scope' ? 'org:other' : 'org:club-west'}
                        registrations={[]} divisions={[]} payments={[]} activity={[]} go={()=>{}} initialTab={tab} canManageTeamLeague/>
                </div></div></MemoryRouter>);
            };` },
        bundle: true, jsx: 'automatic', loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.svg': 'dataurl' },
        format: 'iife', outfile: script, define: { 'import.meta.env': '{}' }, logLevel: 'error',
        plugins: [{ name: 'no-live-connector', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'stub', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({
                contents: 'export const supabase={}; export const isSupabaseConfigured=()=>false;',
            }));
        } }],
    });
    [bundle, css] = await Promise.all([readFile(script, 'utf8'), readFile(script.replace(/\.js$/, '.css'), 'utf8')]);
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--unsafely-treat-insecure-origin-as-secure=http://fixture.invalid'] });
});

after(async () => {
    await browser?.close();
    await rm(fixture, { recursive: true, force: true });
});

async function open(kind, tab = 'league') {
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    await page.setViewport({ width: 1280, height: 960 });
    await page.setRequestInterception(true);
    page.on('request', request => request.url() === 'http://fixture.invalid/' ? request.respond({
        contentType: 'text/html', body: '<main id="root"></main>',
    }) : request.abort());
    await page.goto('http://fixture.invalid/');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: bundle });
    await page.evaluate((kind, tab) => window.renderFixture(kind, tab), kind, tab);
    return page;
}

const visibleText = (page, text, selector = 'body') => page.waitForFunction((text, selector) =>
    document.querySelector(selector)?.innerText.includes(text), {}, text, selector);
async function click(page, label, selector = 'button') {
    const handle = await page.waitForFunction((label, selector) =>
        [...document.querySelectorAll(selector)].find(button => (button.textContent.trim() === label || button.querySelector('b')?.textContent.trim() === label)
            && button.getClientRects().length && !button.disabled),
    {}, label, selector);
    await handle.asElement().click();
}
const writes = (page) => page.evaluate(() => window.calls.filter(([rpc]) => rpc === 'manage_native_club_league').map(([, args]) => args));

async function approve(page, label) {
    await click(page, label, 'dialog button');
    await click(page, 'Done', 'dialog button');
}

async function enterScore(page) {
    await click(page, 'Enter score');
    await page.waitForSelector('dialog[open] input', { visible: true });
    const fields = await page.$$('dialog[open] input');
    for (const [index, value] of ['6','1','6','2'].entries()) await fields[index].type(value);
    await click(page, 'Review score', 'dialog button');
}

test('a scoped organiser sets up, books, publishes, scores and rolls over the Club League', async () => {
    const page = await open('new');
    try {
        await click(page, 'Set up Club League');
        await page.waitForSelector('section[aria-label="Pools and players"] select');
        await page.select('section[aria-label="Pools and players"] select', '1');
        await click(page, 'Add pool');
        await page.waitForSelector('.ap-club-work-area input', { visible: true });
        await page.type('.ap-club-work-area input', ' Cape Town');
        await click(page, 'Add player');
        await page.waitForSelector('input[type=search]', { visible: true });
        await page.type('input[type=search]', 'Alpha');
        await click(page, 'Player Alpha', 'ul[aria-label="Matching players"] button');
        await click(page, 'Add player');
        await page.waitForSelector('input[type=search]', { visible: true });
        await page.type('input[type=search]', 'Bravo');
        await click(page, 'Player Bravo', 'ul[aria-label="Matching players"] button');
        await click(page, 'Review pool setup');
        assert.deepEqual(await writes(page), []);
        await approve(page, 'Save pool setup');
        assert.deepEqual(await page.$$eval('[role=tab]', buttons => buttons.map(item => item.textContent.trim()).filter(label => label.includes('league'))),
            ['Club league']);
        await click(page, 'Generate fixtures');
        await approve(page, 'Generate fixtures');
        await page.click('.ap-league-planner summary');
        await page.type('.ap-league-planner input[maxlength="120"]', 'Centre Court');
        // A native datetime field uses the input event, including when edited by a scheduler or autofill.
        await page.$eval('.ap-league-planner input[type=time]', input => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, '11:00'); input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await click(page, 'Fill bookings');
        await click(page, 'Review bookings');
        await visibleText(page, 'Centre Court · 60 min', 'dialog');
        await approve(page, 'Save fixture bookings');
        await click(page, 'Publish round');
        await approve(page, 'Publish round');
        await visibleText(page, 'Round 1 · Published');
        await page.evaluate(() => { window.failNext = 'save_result'; });
        await enterScore(page);
        await click(page, 'Save result', 'dialog button');
        await visibleText(page, 'changed since you opened it', 'dialog');
        const staleWorkspace = await page.$('.ap-club-league');
        await click(page, 'Close and refresh', 'dialog button');
        await page.waitForFunction(workspace => !workspace.isConnected, {}, staleWorkspace);
        await page.waitForSelector('dialog[open]', { hidden: true });
        await enterScore(page);
        await approve(page, 'Save result');
        await visibleText(page, '6–1, 6–2');
        await click(page, 'Finish round');
        await approve(page, 'Finish round');
        await click(page, 'Create next round');
        await approve(page, 'Create next round');
        await visibleText(page, 'Round 2 · Private draft');
        const requests = await writes(page);
        assert.deepEqual(requests.map(row => [row.p_event, row.p_expected_revision, row.p_action]), [
            [63,0,'save_setup'], [63,1,'generate'], [63,2,'save_schedule'], [63,3,'publish'],
            [63,4,'save_result'], [63,5,'save_result'], [63,6,'complete'], [63,7,'next_round'],
        ]);
        assert.deepEqual(requests[0].p_data.pools[0].entries.map(entry => entry.playerIds), [['101'],['102']]);
        assert.deepEqual(requests[2].p_data.fixtures.map(row => [row.startsAt, row.court, row.durationMinutes]), [
            ['2035-02-01T09:00:00.000Z','Centre Court',60],
        ]);
        assert.deepEqual(requests[5].p_data.sets, [[6,1],[6,2]]);
        assert.deepEqual(requests[6].p_data, { allowUnplayed: false });
        await page.select('.ap-club-round-select select', '1');
        await visibleText(page, 'Round 1 · Completed');
        assert.equal(await page.$$('button[aria-label^="Edit score"]').then(list => list.length), 0);
        if (process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS) await page.screenshot({
            path: path.join(process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS, 'club-league-admin-desktop.png'), fullPage: true,
        });
        await page.setViewport({ width: 375, height: 780 });
        const contentFits = await page.$eval('.ap-club-pool-layout', node => node.clientWidth === node.scrollWidth);
        assert.equal(contentFits, true);
        assert.equal(await page.$eval('.ap-club-standings', node => node.clientWidth === node.scrollWidth), true);
        if (process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS) await page.screenshot({
            path: path.join(process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS, 'club-league-admin-narrow.png'), fullPage: true,
        });
    } finally { await page.close(); }
});

test('ownership, unavailable rollout and scopes route to the exact permitted editor', async () => {
    for (const [kind, tab, title, rpcNames] of [
        ['owned', 'team-league', 'Club League', ['get_native_club_league']],
        ['team', 'club-league', 'Team league', ['get_native_club_league','get_native_team_league']],
        ['missing', 'club-league', 'Team league', ['get_native_club_league','get_native_team_league']],
        ['imported', 'club-league', 'Team league', ['get_native_team_league']],
        ['wrong-scope', 'league', 'Choose a team league in your authorised workspace.', []],
        ['foreign', 'club-league', 'The saved Club League could not be verified.', ['get_native_club_league']],
    ]) {
        const page = await open(kind, tab);
        try {
            await visibleText(page, title, ['wrong-scope', 'foreign'].includes(kind) ? '[role=alert]' : '.ap-team-league h2');
            const called = await page.evaluate(() => window.calls.filter(([name]) => ['get_native_club_league','get_native_team_league'].includes(name)));
            assert.deepEqual(called, rpcNames.map(name => [name, { p_event: 63 }]), kind);
            const selected = await page.$$eval('[role=tab][aria-selected=true]', tabs => tabs.map(tab => tab.textContent.trim()));
            assert.deepEqual(selected, [title === 'Club League' ? 'Club league' : title === 'Team league' ? 'Team league' : 'League'], kind);
            assert.deepEqual(await writes(page), []);
        } finally { await page.close(); }
    }
});
