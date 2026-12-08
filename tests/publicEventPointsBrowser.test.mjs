import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const panel = '.pt-awarded-points';

test('public Results show exact-event published awards alongside recorded results and the configured scale', async t => {
    const bundle = await build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter } from 'react-router-dom';
            import NativeTournamentDraw from './src/pages/NativeTournamentDraw.jsx';

            const { fields, status = 'completed', preview = false } = window.scenario;
            const event = { id: 805, title: 'Public Points Fixture', is_manual: true, is_visible: true,
                sapa_status: 'Major', end_date: '2020-06-05', rankedin_id: 999999, ...fields };
            const draw = { id: 'native-main', division_id: 'open', format: 'knockout', draw_kind: 'main', status,
                scoring_rules: { ranking_points: { placements: { '1st': 650 }, basis: 'Historical scale',
                    source_url: 'https://example.invalid/historical' } }, tournament_divisions: { name: 'Open' } };
            const entries = [{ id: 'first', draw_id: draw.id, player_one_name: 'Sam Fixture' },
                { id: 'second', draw_id: draw.id, player_one_name: 'Lebo Fixture' }];
            const matches = [{ id: 'final', draw_id: draw.id, stage: 'knockout', round_number: 1, round_label: 'Final',
                bracket_position: 1, status: 'completed', entry_one_id: 'first', entry_two_id: 'second',
                winner_entry_id: 'first', loser_entry_id: 'second', result_summary: [2, 0] }];
            window.awardCalls = [];
            window.entryColumns = [];
            window.publicFixtureClient = {
                from(table) {
                    const rows = { draws: [draw], draw_entries: entries, draw_matches: matches }[table] ?? [];
                    const query = {
                        select(columns) {
                            if (table === 'draw_entries') window.entryColumns.push(columns);
                            return query;
                        },
                        eq: () => query, in: () => query, order: () => query, range: () => query,
                        then: (resolve, reject) => Promise.resolve({ data: rows }).then(resolve, reject),
                    };
                    return query;
                },
                async rpc(name, args) {
                    window.awardCalls.push([name, args]);
                    return window.awardResponse ?? { data: null };
                },
            };
            createRoot(document.getElementById('root')).render(
                <MemoryRouter initialEntries={['/native-draws/805?tab=results']}>
                    <NativeTournamentDraw event={event} preview={preview} />
                </MemoryRouter>
            );
        ` },
        bundle: true, write: false, outdir: 'unused', jsx: 'automatic', define: { 'import.meta.env.DEV': 'false' },
        plugins: [{ name: 'public-results-fixture', setup(builder) {
            builder.onResolve({ filter: /\/(?:supabaseClient|PlayerModal)(?:\.(?:jsx|js))?$/ }, args =>
                ({ path: args.path, namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args =>
                ({ contents: args.path.endsWith('supabaseClient')
                    ? 'export const supabase = new Proxy({}, { get: (_, key) => window.publicFixtureClient[key] });'
                    : 'export default function PlayerModal() { return null; }' }));
        } }],
    });
    const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    async function withResults(scenario, response, assertions) {
        const page = await browser.newPage();
        try {
            await page.setContent('<div id="root"></div>');
            await page.evaluate((fixture, points) => {
                window.scenario = fixture;
                window.awardResponse = points;
            }, scenario, response);
            await page.addScriptTag({ content: script });
            await page.waitForSelector('.pt-result-matches');
            await assertions(page);
        } finally {
            await page.close();
        }
    }
    const calls = page => page.evaluate(() => window.awardCalls);
    const expand = page => page.click(panel + ' summary');
    const waitForMessage = (page, copy) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), {}, panel, copy);

    await t.test('fetches when opened and keeps distinct awards with identical names', () => withResults({}, {
        data: { divisions: [
            { name: 'Open', rows: [{ position: 'Winner', players: ['Sam Fixture'], points: 730 }] },
            { name: 'Mixed Open', rows: [{ position: 'Finalist', players: ['Sam Fixture'], points: 0 }] },
        ] },
    }, async page => {
        assert.deepEqual(await calls(page), []);
        assert.deepEqual(await page.evaluate(() => window.entryColumns), [
            'id,draw_id,player_one_id,player_two_id,player_one_name,player_two_name,team_name,seed_number',
        ]);
        assert.match(await page.$eval('.pt-final-table', node => node.textContent), /configured scale per player.*650/);
        assert.equal(await page.$eval('.pt-standings a', link => link.href), 'https://example.invalid/historical');
        await expand(page);
        await page.waitForSelector(panel + ' table');
        assert.deepEqual(await calls(page), [['get_event_points_sheet', { p_event: 805 }]]);
        assert.deepEqual(await page.$$eval(panel + ' tbody tr', rows => rows.map(row => [...row.cells].map(cell => cell.textContent))), [
            ['Open'], ['Winner', 'Sam Fixture', '730'],
            ['Mixed Open'], ['Finalist', 'Sam Fixture', '0'],
        ]);
        assert.match(await page.$eval('.pt-result-matches:not(' + panel + ') summary', node => node.textContent), /Match results/);
    }));

    await t.test('restores the award panel after a failed request and reports pending publication', () => withResults({}, {
        error: { message: 'Private backend telemetry' },
    }, async page => {
        await expand(page);
        await waitForMessage(page, 'Couldn’t load awarded ranking points.');
        const panelText = await page.$eval(panel, node => node.textContent);
        assert.doesNotMatch(panelText, /Private backend telemetry/);
        assert.ok(await page.$('.pt-final-table'));
        await page.evaluate(() => { window.awardResponse = { data: null }; });
        await page.click(panel + ' button');
        await waitForMessage(page, 'No ranking points have been published');
        assert.deepEqual(await calls(page), [
            ['get_event_points_sheet', { p_event: 805 }], ['get_event_points_sheet', { p_event: 805 }],
        ]);
    }));

    await t.test('shows empty awards when the published sheet has no rows', () => withResults({}, {
        data: { divisions: [{ name: 'Open', rows: [] }] },
    }, async page => {
        await expand(page);
        await waitForMessage(page, 'No ranking points have been published');
        assert.equal(await page.$(panel + ' table'), null);
    }));

    await t.test('a malformed awards response keeps the recorded match results available', () => withResults({}, {
        data: { divisions: [{ name: 'Open', rows: [{ position: 'Winner', players: ['Sam Fixture'], points: null }] }] },
    }, async page => {
        await expand(page);
        await waitForMessage(page, 'Couldn’t load awarded ranking points.');
        assert.ok(await page.$('.pt-final-table'));
    }));

    await t.test('skips the RPC while either the draw or event is still in progress', async () => {
        for (const scenario of [{ status: 'in_progress' }, { fields: { end_date: '2999-06-05' } }]) {
            await withResults(scenario, null, async page => {
                await expand(page);
                await waitForMessage(page, 'Awards will appear after results are finalised');
                assert.deepEqual(await calls(page), []);
            });
        }
    });

    await t.test('hides the disclosure for drafts, hidden or restricted events and imports', async () => {
        for (const scenario of [
            { preview: true, status: 'draft' }, { fields: { is_visible: false } }, { fields: { registration_access: 'code' } },
            { fields: { sanction_status: 'pending' } }, { fields: { event_status: 'cancelled' } },
            { fields: { sapa_status: 'None' } }, { fields: { is_manual: false } },
        ]) {
            await withResults(scenario, null, async page => {
                assert.equal(await page.$(panel), null);
                assert.deepEqual(await calls(page), []);
            });
        }
    });
});
