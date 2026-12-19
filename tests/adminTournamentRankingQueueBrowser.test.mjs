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
const linkSlot = { entryId: '83000000-0000-4000-8000-000000000657', side: 2,
    playerName: ' Example Player ', teamName: 'Local Fixture Pair' };
const linkCandidate = { id: '5501', name: 'Example Player', displayDetail: '4M player #5501 · e•••@fixture.invalid' };
const linkReviewToken = 'b'.repeat(64);
const linkReason = 'Verified against the signed match sheet';
const linkScope = { eventId, divisionId, drawId };
const linkRequest = { ...awardScope, p_entry: linkSlot.entryId, p_side: 2 };
const missingProfile = { ...proposal, state: 'blocked', reviewToken: null, expiresAt: null,
    issue: 'Link the 4M profiles before awarding points for Example Player.',
    rows: [{ ...proposal.rows[0], entry_id: linkSlot.entryId, entry: { id: linkSlot.entryId, team_name: linkSlot.teamName },
        players: [{ id: null, name: linkSlot.playerName.trim() }], roundCode: null, selectedRoundCode: '',
        requiresManualPlacement: true, pointsRule: null, overrideRules: [pointsRule] }] };
const repairedProposal = { ...proposal, rows: [{ ...missingProfile.rows[0], players: [linkCandidate],
    selectedRoundCode: 'win', pointsRule }] };
const receipt = { ...identity, reviewToken, confirmedAt: finishedAt, awardCount: 1,
    awards: [{ id: 'fictional-ledger-entry', playerId: '5501', points: 650, roundCode: 'win' }] };
const mixedAwards = { ...proposal, existing: [
    { id: 'prior-2', playerId: '5402', name: 'Kai Botha', placement: '2nd', points: 29, rule: null, roundCode: 'finalist' },
    { id: 'prior-1', playerId: '5401', name: 'Ari Isaacs', placement: '1st', points: 48, rule: '1st', roundCode: 'win' },
], rows: [
    { ...proposal.rows[0], entry: { id: 'winning-pair', team_name: 'Ari Isaacs / Example Player' },
        pointsRule: { ...pointsRule, round_label: '1st', points: 48 } },
    { ...proposal.rows[0], entry_id: 'another-pair', entry: { id: 'another-pair', team_name: 'Sam Jacobs / Cleo Smith' },
        players: [{ id: '5502', name: 'Sam Jacobs' }, { id: '5503', name: 'Cleo Smith' }], placement: '5th–8th',
        pointsRule: { ...pointsRule, round_label: '5th–8th', points: 0 } },
] };
const linkedPartner = { id: '5502', name: 'Linked Partner' };
const partialSlot = { ...linkSlot, teamName: linkedPartner.name + ' / ' + linkSlot.playerName.trim() };
const partialRow = { ...proposal.rows[0], entry_id: partialSlot.entryId,
    entry: { id: partialSlot.entryId, team_name: partialSlot.teamName },
    players: [linkedPartner, { id: null, name: partialSlot.playerName.trim() }] };
const partialBlocked = { ...missingProfile, existing: mixedAwards.existing, rows: [partialRow] };
const partialToken = '83000000-0000-4000-8000-000000000568';
const partialReview = { ...proposal, reviewToken: partialToken, existing: mixedAwards.existing,
    skippedProfiles: [{ entryId: partialSlot.entryId, slot: partialSlot.side, name: partialSlot.playerName.trim() }],
    rows: [{ ...partialRow, players: [linkedPartner] }] };
const partialReceipt = { ...receipt, reviewToken: partialToken, skippedProfiles: partialReview.skippedProfiles,
    awards: [{ ...receipt.awards[0], playerId: linkedPartner.id }] };
const awaitingRow = { ...identity, eventName: 'Fixture Nationals', divisionName: 'Mixed Open',
    state: 'awaiting_review', finishedAt, format: 'group_only' };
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
    let linked = false;
    const linking = window.scenario.startsWith('profile-');
    const partial = window.scenario === 'profile-partial';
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
                    rows: [{ ...${JSON.stringify(awaitingRow)}, state: awarded ? 'recorded' : partial ? 'needs_review' : 'awaiting_review' }],
                    nextCursor: ${JSON.stringify(cursor)},
                });
            }
            if (name === 'is_super_admin') return authorised(!window.roleRemoved);
            if (['account_is_active', 'can_manage_event'].includes(name)) return authorised(true);
            if (name === 'review_admin_native_ranking_awards') {
                if (window.scenario === 'mixed') return authorised(${JSON.stringify(mixedAwards)});
                if (partial) {
                    return authorised(args.p_skip_unlinked ? ${JSON.stringify(partialReview)} : ${JSON.stringify(partialBlocked)});
                }
                if (!linking) return authorised(${JSON.stringify(proposal)});
                return authorised(linked ? ${JSON.stringify(repairedProposal)} : ${JSON.stringify(missingProfile)});
            }
            if (name === 'list_admin_native_award_profile_slots') {
                return window.scenario === 'profile-unavailable' ? reply({ error: { code: 'PGRST202' } })
                    : authorised({ ...${JSON.stringify(linkScope)}, slots: [partial ? ${JSON.stringify(partialSlot)} : ${JSON.stringify(linkSlot)}] });
            }
            if (name === 'search_admin_native_award_profile_players') {
                return authorised({ ...${JSON.stringify(linkScope)}, entryId: '${linkSlot.entryId}', side: 2,
                    ...(window.scenario === 'profile-mismatch' ? { drawId: 'another-draw' } : {}),
                    players: [{ ...${JSON.stringify(linkCandidate)}, email: 'hidden@fixture.invalid' }] });
            }
            if (name === 'review_admin_native_award_profile_link') {
                return authorised({ ...${JSON.stringify(linkScope)}, ...${JSON.stringify(linkSlot)},
                    player: ${JSON.stringify(linkCandidate)}, reason: ${JSON.stringify(linkReason)}, reviewToken: '${linkReviewToken}' });
            }
            if (name === 'confirm_admin_native_award_profile_link') {
                if (linked) throw new Error('Duplicate profile link attempt');
                linked = true;
                return authorised({ ...${JSON.stringify(linkScope)}, entryId: '${linkSlot.entryId}', side: 2,
                    playerId: '${linkCandidate.id}', linked: true });
            }
            if (name === 'confirm_admin_native_ranking_awards') {
                if (awarded) throw new Error('Duplicate award attempt');
                awarded = true;
                return authorised(partial ? ${JSON.stringify(partialReceipt)} : ${JSON.stringify(receipt)});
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
    [...document.querySelectorAll(selector)].some(node => node.innerText.includes(phrase)), { polling: 50 }, selector, phrase);
const button = label => `button[aria-label="${label}"]`;
const reviewButton = button('Review points for Mixed Open at Fixture Nationals');
const readLog = page => page.evaluate(() => window.reads);
const queueRequest = (before = null) => ({
    p_limit: 20, p_before_at: before?.finishedAt ?? null, p_before_division: before?.divisionId ?? null,
});
const awardLog = page => page.evaluate(() => window.calls.filter(([method]) => /native_ranking_awards/.test(method)));
const linkLog = page => page.evaluate(() => window.calls.filter(([method]) => /native_award_profile/.test(method)));

async function activate(page, label, container = '') {
    await page.waitForFunction((label, container) => [...document.querySelectorAll(`${container} button`)]
        .some(control => control.innerText.trim() === label && !control.disabled), { polling: 50 }, label, container);
    await page.evaluate((label, container) => [...document.querySelectorAll(`${container} button`)]
        .find(control => control.innerText.trim() === label && !control.disabled).click(), label, container);
}

test('platform ranking queue uses the existing exact award review', async t => {
    const { outputFiles } = await build({
        stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false,
        outdir: 'fixture', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
        plugins: [{ name: 'ranking-queue-fixture', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'blocked', namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
                contents: 'export const supabase = new Proxy({}, { get() { throw new Error("Use the isolated ranking queue client"); } });',
            }));
        } }],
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
            try {
                await page.waitForFunction(() => !!document.querySelector('main'), { polling: 50, timeout: 8000 });
                await verify(page);
                assert.deepEqual(errors, []);
            } catch (error) {
                throw new Error(error.message + ' ' + JSON.stringify(errors), { cause: error });
            }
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
        assert.deepEqual(await linkLog(page), []);
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog[open]', { hidden: true });
        await page.waitForFunction(selector => document.activeElement.matches(selector), {}, reviewButton);
        assert.equal((await awardLog(page)).length, 1);

        await page.keyboard.press('Enter');
        await activate(page, 'Review points to award', 'dialog[open]');
        await contains(page, 'dialog[open] th', 'Points');
        await contains(page, 'dialog[open] tbody td:last-child', '650');
        assert.deepEqual(await awardLog(page), Array(2).fill(['review_admin_native_ranking_awards', { ...awardScope, p_overrides: {} }]));
        await activate(page, 'Award ranking points', 'dialog[open]');
        await contains(page, 'dialog[open] [role="status"]', '1 player award recorded');
        await contains(page, 'table[aria-label="Recorded awards"] td:last-child', '650');
        await activate(page, 'Done', 'dialog[open]');
        await contains(page, '.tm-status', 'Points recorded');
        await page.waitForFunction(() => document.activeElement.textContent === 'Tournament ranking points');
        assert.deepEqual((await awardLog(page)).at(-1), ['confirm_admin_native_ranking_awards', { ...awardScope, p_review_token: reviewToken }]);
        assert.equal((await awardLog(page)).length, 3);
        assert.deepEqual(await readLog(page), [queueRequest(), queueRequest()]);
        assert.equal(await page.$(reviewButton), null);
        assert.equal(await page.$eval('a', node => node.getAttribute('href')), '/admin/tournaments?event=' + eventId);

        await activate(page, 'Next');
        await contains(page, '.tm-status', 'Needs finalisation');
        assert.deepEqual(await readLog(page), [queueRequest(), queueRequest(), queueRequest(cursor)]);
        assert.equal(await page.$eval('a', node => node.getAttribute('href')),
            '/admin/tournaments?event=940052&workspace=results&division=' + repairDivisionId);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
        assert.equal(await page.$eval('a', link => link.getBoundingClientRect().right <= window.innerWidth), true);
        await activate(page, 'Previous');
        await contains(page, '.tm-status', 'Points recorded');
        await activate(page, 'Back to tournaments');
        assert.equal(await page.evaluate(() => window.back), true);
    }));

    await t.test('recorded awards and pending recipients stay distinct at phone width', () => withPage('mixed', async page => {
        await page.waitForSelector(reviewButton);
        await page.click(reviewButton);
        const proposed = 'table[aria-label="Proposed awards"]';
        await contains(page, proposed + ' th', 'Points per player');
        await contains(page, 'dialog', '2 teams · 3 players');
        assert.deepEqual(await page.$$eval('table[aria-label="Recorded awards"] tbody tr', rows =>
            rows.map(row => [...row.cells].map(cell => cell.innerText))), [
            ['1st', 'Ari Isaacs', '48'], ['2nd', 'Kai Botha\nRule · finalist', '29'],
        ]);
        assert.deepEqual(await page.$$eval(proposed + ' tbody tr', rows => rows.map(row => [
            row.cells[0].innerText, row.querySelector('strong').innerText, row.cells[2].innerText,
        ])), [['1st', 'Example Player', '48'], ['5th–8th', 'Sam Jacobs\nCleo Smith', '0']]);
        assert.equal(await page.$$eval(proposed + ' tbody tr', rows => rows[1].innerText.match(/Sam Jacobs/g).length), 1);
        assert.ok(await page.$eval('dialog', dialog => [dialog, dialog.querySelector('section')].every(el => el.scrollWidth <= el.clientWidth)));
        await page.setViewport({ width: 320, height: 400 });
        assert.ok(await page.$eval('dialog', dialog => {
            const list = dialog.querySelector('section');
            const footer = dialog.querySelector('footer');
            const footerTop = footer.getBoundingClientRect().top;
            list.scrollTop = 80;
            return list.scrollTop === 80 && Math.abs(list.querySelector('th').getBoundingClientRect().top - list.getBoundingClientRect().top) < 1
                && footer.getBoundingClientRect().top === footerTop && footer.getBoundingClientRect().bottom <= window.innerHeight;
        }));
        await activate(page, 'Review points to award', 'dialog');
        await contains(page, 'dialog', '3 players will receive points.');
        assert.deepEqual(await page.$$eval(proposed + ' tbody strong', nodes => nodes.map(el => el.innerText)),
            ['Example Player', 'Sam Jacobs', 'Cleo Smith']);
        assert.equal((await awardLog(page)).length, 1);
    }));

    const searchForProfile = page => page.$eval('dialog[open] .ap-event-player-search input', input => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '5501');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    async function openProfileRepair(page) {
        await page.waitForSelector(reviewButton);
        await page.focus(reviewButton);
        await page.keyboard.press('Enter');
        await contains(page, 'dialog[open]', 'Profiles needed for points');
        await activate(page, 'Link profile', 'dialog[open]');
        await page.waitForSelector('dialog[open] .ap-event-player-search input[type="search"]');
    }

    await t.test('a platform admin can review and award only linked players', () => withPage('profile-partial', async page => {
        await page.waitForSelector(reviewButton);
        await page.click(reviewButton);
        const dialog = 'dialog[open]';
        const linkButton = button('Link profile for ' + partialSlot.playerName + ', ' + partialSlot.teamName + ', player 2');
        const strictRequest = ['review_admin_native_ranking_awards', { ...awardScope, p_overrides: {} }];
        const partialRequest = ['review_admin_native_ranking_awards', { ...awardScope, p_overrides: {}, p_skip_unlinked: true }];
        await page.waitForSelector(linkButton);
        await contains(page, 'table[aria-label="Proposed awards"]', partialSlot.playerName.trim());
        assert.deepEqual(await awardLog(page), [strictRequest]);

        await activate(page, 'Award points to linked players', dialog);
        await contains(page, dialog, '1 player will receive points.');
        await contains(page, dialog, '1 player will be skipped');
        assert.deepEqual(await page.$$eval('table[aria-label="Proposed awards"] tbody strong',
            names => names.map(name => name.innerText)), [linkedPartner.name]);
        assert.deepEqual(await awardLog(page), [strictRequest, partialRequest]);

        await activate(page, 'Award ranking points', dialog);
        await contains(page, dialog + ' [role="status"]', '1 player award recorded');
        assert.deepEqual(await page.$$eval('table[aria-label="Recorded awards"] tbody strong',
            names => names.map(name => name.innerText)), [linkedPartner.name]);
        const confirmation = ['confirm_admin_native_ranking_awards', { ...awardScope, p_review_token: partialToken }];
        assert.deepEqual(await awardLog(page), [strictRequest, partialRequest, confirmation]);
        assert.deepEqual(await linkLog(page), [['list_admin_native_award_profile_slots', awardScope]]);

        await activate(page, 'Done', dialog);
        await page.waitForSelector(dialog, { hidden: true });
        await contains(page, '.tm-status', 'Points recorded');
        assert.equal(await page.$(reviewButton), null);
        assert.deepEqual(await awardLog(page), [strictRequest, partialRequest, confirmation]);
    }));

    await t.test('a platform admin links the exact missing slot and returns to points with the selected rule', () => withPage('profile-link', async page => {
        await openProfileRepair(page);
        assert.equal(await page.$$eval('dialog[open] form', forms => forms.length), 1);
        await page.select('dialog[open] select', 'win');
        await searchForProfile(page);
        await contains(page, 'dialog[open] .ap-event-player-search li', '4M player #5501');
        assert.doesNotMatch(await page.$eval('dialog[open]', dialog => dialog.innerText), /hidden@fixture/);
        const candidate = button('Select Example Player, ' + linkCandidate.displayDetail);
        await page.focus(candidate);
        await page.keyboard.press('Enter');
        await page.type('dialog[open] textarea', linkReason);
        await activate(page, 'Review profile link', 'dialog[open]');
        await contains(page, 'dialog[open]', linkReason);
        await contains(page, 'dialog[open]', 'You’ll review the points afterwards.');
        assert.deepEqual(await linkLog(page), [
            ['list_admin_native_award_profile_slots', awardScope],
            ['search_admin_native_award_profile_players', { ...linkRequest, p_query: '5501' }],
            ['review_admin_native_award_profile_link', { ...linkRequest, p_player: linkCandidate.id, p_reason: linkReason }],
        ]);
        const before = await awardLog(page);
        assert.equal(before.length, 1);
        await activate(page, 'Confirm profile link', 'dialog[open]');
        await contains(page, 'dialog[open] [role="status"]', 'Profile linked.');
        await contains(page, 'dialog[open]', 'Review points to award');
        assert.deepEqual((await linkLog(page)).at(-1), ['confirm_admin_native_award_profile_link',
            { ...linkRequest, p_player: linkCandidate.id, p_reason: linkReason, p_token: linkReviewToken }]);
        assert.deepEqual(await awardLog(page), [...before, ['review_admin_native_ranking_awards',
            { ...awardScope, p_overrides: { [linkSlot.entryId]: 'win' } }]]);
        assert.equal(await page.$('dialog[open] .ap-event-player-search'), null);
        const fits = await page.$eval('dialog[open]', dialog => dialog.scrollWidth <= dialog.clientWidth);
        assert.equal(fits, true);
        await activate(page, 'Review points to award', 'dialog[open]');
        await contains(page, 'dialog[open] tbody td:last-child', '650');
        assert.equal((await awardLog(page)).some(([method]) => method.startsWith('confirm_')), false);
    }));

    await t.test('a missing link service, foreign response or lost super-admin role prevents a profile link', async () => {
        await withPage('profile-unavailable', async page => {
            await page.waitForSelector(reviewButton);
            await page.focus(reviewButton);
            await page.keyboard.press('Enter');
            await contains(page, 'dialog[open] [role="alert"]', 'Profile linking is unavailable');
            assert.deepEqual(await linkLog(page), [['list_admin_native_award_profile_slots', awardScope]]);
        });
        for (const mode of ['profile-mismatch', 'profile-revoked']) await withPage(mode, async page => {
            await openProfileRepair(page);
            if (mode === 'profile-revoked') await page.evaluate(() => { window.roleRemoved = true; });
            await searchForProfile(page);
            await contains(page, 'dialog[open] .ap-event-player-search [role="status"]',
                mode === 'profile-revoked' ? 'verified super-admin' : 'different draw');
            assert.equal(await page.$('dialog[open] .ap-event-player-search li'), null);
            assert.equal((await linkLog(page)).length, mode === 'profile-revoked' ? 1 : 2);
            assert.equal((await awardLog(page)).some(([method]) => method.startsWith('confirm_')), false);
        });
    });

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
