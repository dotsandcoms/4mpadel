import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const eventId = '940051';
const divisionId = '83000000-0000-4000-8000-000000000251';
const drawId = '83000000-0000-4000-8000-000000000347';
const repairDivisionId = '83000000-0000-4000-8000-000000000252';
const reviewToken = '83000000-0000-4000-8000-000000000567';
const finishedAt = '2026-12-01T22:15:00.000000Z';
const awardScope = { p_event: eventId, p_division: divisionId, p_draw: drawId };
const identity = { version: 1, eventId, divisionId, drawId };
const pointsRule = { round_code: 'win', round_label: 'Winner', points: 650 };
const proposal = { ...identity, state: 'ready', issue: null, existing: [], reviewToken, expiresAt: '2036-01-01T12:00:00Z', rows: [{
    entry_id: 'winning-pair', entry: { id: 'winning-pair', team_name: 'Local Fixture Pair' },
    players: [{ id: '5501', name: 'Example Player' }], placement: '1st', roundCode: 'win', selectedRoundCode: 'win',
    requiresManualPlacement: false, pointsRule, overrideRules: [],
}] };
const receipt = { ...identity, reviewToken, confirmedAt: finishedAt, awardCount: 1,
    awards: [{ id: 'fictional-ledger-entry', playerId: '5501', points: 650, roundCode: 'win' }] };
const awaitingRow = { ...identity, eventName: 'Fixture Nationals', divisionName: 'Mixed Open',
    state: 'awaiting_review', finishedAt, format: 'group_knockout' };
const repairRow = { eventId: '940052', divisionId: repairDivisionId, drawId,
    eventName: 'Fixture Tournament With a Long Event Name', divisionName: 'Ladies Challenger Doubles Draw',
    state: 'needs_finalisation', finishedAt, format: 'knockout' };
const cursor = { finishedAt, divisionId };

const fixture = `
    import { createRoot } from 'react-dom/client';
    import { MemoryRouter } from 'react-router-dom';
    import TournamentRankingQueue from './src/pages/admin-preview/tournament/TournamentRankingQueue.jsx';
    import { readRankingHandoffPage } from './src/pages/admin-preview/tournament/rankingHandoff.js';
    import './src/pages/admin-preview/tournament/TournamentWorkspace.css';

    const actor = { id: 'platform-fixture-user', email: 'operator@example.invalid' };
    const calls = window.calls = [];
    const reads = window.reads = [];
    let awarded = false;
    let failed = false;
    const expectedEvent = ${JSON.stringify(eventId)};
    const reply = envelope => Object.assign(Promise.resolve(envelope), { abortSignal: signal => {
        if (!(signal instanceof AbortSignal)) throw new Error('Missing cancellation signal');
        return reply(envelope);
    } });
    const authorised = value => reply({ data: value });
    const client = {
        auth: { getUser: async () => ({ data: { user: actor } }) },
        from(table) {
            if (table !== 'calendar') throw new Error('Unexpected relation');
            const request = {
                select: () => request,
                eq(field, value) {
                    if (field !== 'id' || value !== expectedEvent) throw new Error('Unexpected award event');
                    return request;
                },
                abortSignal: () => request,
                single: () => authorised({ id: Number(expectedEvent), is_manual: true, event_status: 'active' }),
            };
            return request;
        },
        rpc(name, args) {
            calls.push([name, args]);
            if (name === 'list_admin_rankings_handoffs') {
                reads.push(args);
                if (window.scenario === 'error' && !failed) {
                    failed = true;
                    return reply({ error: { code: 'PGRST202' } });
                }
                return authorised(args.p_before_division ? { rows: [${JSON.stringify(repairRow)}], nextCursor: null } : {
                    rows: [{ ...${JSON.stringify(awaitingRow)}, state: awarded ? 'recorded' : 'awaiting_review' }],
                    nextCursor: ${JSON.stringify(cursor)},
                });
            }
            if (['is_super_admin', 'account_is_active', 'can_manage_event'].includes(name)) return authorised(true);
            if (name === 'review_admin_native_ranking_awards') return authorised(${JSON.stringify(proposal)});
            if (name === 'confirm_admin_native_ranking_awards') {
                if (awarded) throw new Error('Duplicate award attempt');
                awarded = true;
                return authorised(${JSON.stringify(receipt)});
            }
            throw new Error('Unexpected RPC ' + name);
        },
    };
    const loadPage = (cursor, signal) => readRankingHandoffPage(client, cursor, signal);
    const rankingAccess = { client, session: { user: actor }, scopeId: window.scenario === 'tenant' ? 'org:another-organisation' : 'all' };
    createRoot(document.getElementById('root')).render(<MemoryRouter><div className="ap-tournament"><main className="tm-body">
        <TournamentRankingQueue rankingAccess={rankingAccess} loadPage={loadPage} onBack={() => { window.back = true; }} />
    </main></div></MemoryRouter>);
`;

const contains = (page, selector, phrase) => page.waitForFunction((selector, phrase) =>
    [...document.querySelectorAll(selector)].some(node => node.innerText.includes(phrase)), {}, selector, phrase);
const button = label => `button[aria-label="${label}"]`;
const reviewButton = button('Review points for Mixed Open at Fixture Nationals');
const readLog = page => page.evaluate(() => window.reads);
const queueRequest = (before = null) => ({
    p_limit: 20, p_before_at: before?.finishedAt ?? null, p_before_division: before?.divisionId ?? null,
});
const awardLog = page => page.evaluate(() => window.calls.filter(([method]) => /native_ranking_awards/.test(method)));

async function activate(page, label, container = '') {
    await page.waitForFunction((label, container) => [...document.querySelectorAll(`${container} button`)]
        .some(control => control.innerText.trim() === label && !control.disabled), {}, label, container);
    await page.evaluate((label, container) => [...document.querySelectorAll(`${container} button`)]
        .find(control => control.innerText.trim() === label && !control.disabled).click(), label, container);
}

test('platform ranking queue uses the existing exact award review', async t => {
    const { outputFiles } = await build({
        stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false,
        outdir: 'fixture', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    async function withPage(scenario, verify) {
        const page = await browser.newPage();
        try {
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.setRequestInterception(true);
            page.on('request', request => { void request.abort(); });
            await page.setViewport({ width: 320, height: 768 });
            await page.setContent('<style>body{margin:0}</style><div id="root"></div>');
            await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
            await page.evaluate(scenario => { window.scenario = scenario; }, scenario);
            await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
            await page.waitForSelector('main');
            await verify(page);
            assert.deepEqual(errors, []);
        } finally { await page.close(); }
    }

    await t.test('the exact queued award refreshes to recorded and restores focus', () => withPage('platform', async page => {
        await page.waitForSelector(reviewButton);
        await contains(page, '.tm-status', 'Awaiting ranking review');
        assert.equal(await page.$eval('time', node => node.getAttribute('datetime')), finishedAt);
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Tournament ranking points');
        assert.deepEqual(await readLog(page), [queueRequest()]);
        await page.focus(reviewButton);
        await page.keyboard.press('Enter');
        await contains(page, 'dialog[open]', 'Local Fixture Pair');
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog[open]', { hidden: true });
        await page.waitForFunction(selector => document.activeElement.matches(selector), {}, reviewButton);
        assert.equal((await awardLog(page)).length, 1);

        await page.keyboard.press('Enter');
        await activate(page, 'Review points to award', 'dialog[open]');
        await contains(page, 'dialog[open]', '650 points');
        assert.deepEqual(await awardLog(page), Array(2).fill(['review_admin_native_ranking_awards', { ...awardScope, p_overrides: {} }]));
        await activate(page, 'Award ranking points', 'dialog[open]');
        await contains(page, 'dialog[open] [role="status"]', '1 player award recorded');
        await activate(page, 'Done', 'dialog[open]');
        await contains(page, '.tm-status', 'Points recorded');
        await page.waitForFunction(() => document.activeElement.textContent === 'Tournament ranking points');
        assert.deepEqual((await awardLog(page)).at(-1), ['confirm_admin_native_ranking_awards', { ...awardScope, p_review_token: reviewToken }]);
        assert.equal((await awardLog(page)).length, 3);
        assert.deepEqual(await readLog(page), [queueRequest(), queueRequest()]);
        assert.equal(await page.$(reviewButton), null);
        assert.equal(await page.$eval('a', node => node.getAttribute('href')), '/admin-preview/tournaments?event=' + eventId);

        await activate(page, 'Next');
        await contains(page, '.tm-status', 'Needs finalisation');
        assert.deepEqual(await readLog(page), [queueRequest(), queueRequest(), queueRequest(cursor)]);
        assert.equal(await page.$eval('a', node => node.getAttribute('href')),
            '/admin-preview/tournaments?event=940052&workspace=results&division=' + repairDivisionId);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
        assert.equal(await page.$eval('a', link => link.getBoundingClientRect().right <= window.innerWidth), true);
        await activate(page, 'Previous');
        await contains(page, '.tm-status', 'Points recorded');
        await activate(page, 'Back to tournaments');
        assert.equal(await page.evaluate(() => window.back), true);
    }));

    await t.test('a failed queue read can retry and a tenant scope does not load it', async () => {
        await withPage('error', async page => {
            await contains(page, '[role="alert"]', 'The ranking points worklist is unavailable');
            await activate(page, 'Retry queue');
            await page.waitForSelector(reviewButton);
            assert.deepEqual(await readLog(page), [queueRequest(), queueRequest()]);
            assert.deepEqual(await awardLog(page), []);
        });
        await withPage('tenant', async page => {
            assert.equal(await page.$('main section'), null);
            assert.deepEqual(await readLog(page), []);
            assert.deepEqual(await awardLog(page), []);
        });
    });
});
