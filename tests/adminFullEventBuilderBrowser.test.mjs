import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import AdvancedEventDetailsDialog from './src/pages/admin-preview/AdvancedEventDetailsDialog.jsx';
import OrganisationHostEventEditor from './src/pages/admin-preview/OrganisationHostEventEditor.jsx';
import { event, actor, organisation, supabase } from './src/supabaseClient';
const session = { user: actor };
const close = result => window.calls.push({ operation: 'close', result });
createRoot(document.getElementById('root')).render(['host', 'cancel-host'].includes(window.testMode)
    ? <OrganisationHostEventEditor client={supabase} session={session} scopeId={'org:' + organisation.id}
        organisationId={organisation.id} event={event} fromEventManager initialSection="Registration" onClose={close} />
    : <AdvancedEventDetailsDialog client={supabase} session={session} event={event}
        initialSection="Divisions" initialDivisionId="fixture-ladies" onClose={close} />);
`;

const client = `
export const actor = { id: 'fixture-admin', email: 'operator@example.invalid' };
export const organisation = { id: 'fixture-organisation', name: 'Fixture Organisation', status: 'approved' };
export const event = {
    id: 612, organiser_name: organisation.name, organisation_id: organisation.id, club_id: null,
    event_name: 'Fixture Ranking Open', event_status: 'active', is_manual: true, sanction_status: 'approved',
    slug: 'original-ranking-open', is_visible: false, sapa_status: 'Gold', registration_access: 'public',
    start_date: '2035-12-11', end_date: '2035-12-12', city: 'Cape Town', venue: 'Fixture Courts',
    payment_method: 'free', registration_opens_at: '2035-11-10T12:00:00Z', registration_closes_at: '2035-12-10T12:00:00Z',
};
let savedEvent = { ...event };
let divisions = [
    { id: 'fixture-men', event_id: event.id, name: 'Men Open', gender: 'Men', format: 'Knockout', entry_fee: 0, sort_order: 0 },
    { id: 'fixture-ladies', event_id: event.id, name: 'Ladies Open', gender: 'Ladies', format: 'Knockout', entry_fee: 0, sort_order: 1 },
];
export const supabase = {
    auth: { getUser: async () => ({ data: { user: actor }, error: null }) },
    rpc: async (name, input) => {
        if (name === 'admin_organisation_host_builder') {
            if (savedEvent.event_status === 'cancelled') return { error: { message: 'Event is already cancelled' } };
            return { data: { organisation, event_id: input.p_event_id, clubs: [] }, error: null };
        }
        window.calls.push({ operation: 'rpc', name, input });
        return { data: null, error: null };
    },
    functions: { async invoke(name, { body }) {
        window.calls.push({ operation: 'function', name, body });
        if (window.testMode !== 'cancel-host' || name !== 'paystack-refund') throw new Error('Unexpected function request');
        savedEvent = { ...savedEvent, event_status: 'cancelled' };
        return { data: { registrations_processed: 2, refund_status: 'complete' }, error: null };
    } },
    from(table) {
        let operation, payload, filters = [], selection;
        const result = async () => {
            if (operation) {
                window.calls.push({ operation, table, payload, filters, selection });
                if (table === 'calendar') {
                    savedEvent = { ...savedEvent, ...payload, slug: 'confirmed-ranking-open' };
                    return { data: { id: event.id, slug: savedEvent.slug }, error: null };
                }
                const id = filters.find(([column]) => column === 'id')?.[1];
                if (window.testMode === 'missing-division') return { data: null, error: null };
                divisions = divisions.map(tuple => tuple.id === id ? { ...tuple, ...payload } : tuple);
                return { data: { id }, error: null };
            }
            if (table === 'calendar') return { data: window.staleEvent ? { ...savedEvent, venue: 'Changed elsewhere' } : savedEvent, error: null };
            if (table === 'tournament_divisions') return { data: divisions, error: null };
            if (table === 'admin_sidebar_permissions') return { data: { role: 'super_admin' }, error: null };
            if (table === 'ranking_tiers') return { data: [{ id: 'rank-gold', name: 'Gold', max_points: 1000 }], error: null };
            return { data: [], error: null };
        };
        const query = {
            select: columns => { selection = columns; return query; },
            eq: (column, value) => { filters.push([column, value]); return query; },
            is: (column, value) => { filters.push([column, value]); return query; },
            order: () => query, limit: () => query, range: () => query, ilike: () => query,
            update: data => { operation = 'update'; payload = data; return query; },
            insert: data => { operation = 'insert'; payload = data; return query; },
            single: result, maybeSingle: result, then: (resolve, reject) => result().then(resolve, reject),
        };
        return query;
    },
};
`;

const modules = {
    client,
    permissions: 'const permissions = { role: "super_admin" }; export const useAdminPermissions = () => ({ permissions });',
    clubs: 'export const useClubs = () => ({ clubs: [], loadingClubs: false });',
    maps: 'export const loadGoogleMaps = async () => null; export const attachPlacesAutocomplete = async () => null;',
};

test('full event editor opens the correct division and verifies review before writing', async t => {
    const { outputFiles } = await build({
        stdin: { contents: entry, loader: 'jsx', sourcefile: 'full-event-fixture.jsx', resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
        bundle: true, write: false, platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' },
        define: { 'import.meta.env': JSON.stringify({ VITE_ADMIN_REHEARSAL: true, VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN: 'https://rehearsal.fixture.invalid' }) },
        plugins: [{ name: 'full-event-fixtures', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'client', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/useAdminPermissions(?:\.js)?$/ }, () => ({ path: 'permissions', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/useClubs(?:\.js)?$/ }, () => ({ path: 'clubs', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/googleMaps(?:\.js)?$/ }, () => ({ path: 'maps', namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: modules[path] }));
        } }],
    });

    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const waitForText = (page, text) => page.waitForFunction(target => document.body.innerText.includes(target), {}, text);
    const withEditor = async (mode, verify) => {
        const page = await browser.newPage();
        try {
            page.setDefaultTimeout(5000);
            await page.setRequestInterception(true);
            page.on('request', request => request.abort().catch(() => {}));
            await page.setContent('<div id="root"></div>');
            await page.evaluate(value => { window.testMode = value; window.calls = []; }, mode);
            await page.addScriptTag({ content: outputFiles[0].text });
            await page.waitForSelector('.ap-live-event-editor');
            await verify(page);
        } finally { await page.close(); }
    };
    const click = (page, label) => page.evaluate(label => {
        const control = [...document.querySelectorAll('.ap-live-event-editor button')].find(button => button.textContent.trim() === label);
        if (!control) throw new Error('Missing button: ' + label);
        control.click();
    }, label);
    const calls = page => page.evaluate(() => window.calls);
    const waitForDivision = page => page.waitForSelector('#ranking-tier-fixture-ladies');

    await t.test('the Divisions link opens only the selected division, ready to edit ranking settings', () => withEditor('ranking', async page => {
        await waitForText(page, 'Step 4 of 6');
        await waitForDivision(page);
        assert.equal(await page.$('#ranking-tier-fixture-men'), null);
        assert(await page.$('#ranking-category-fixture-ladies'));
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Ranking tier');
        assert.deepEqual(await calls(page), []);
    }));

    await t.test('the scoped native tournament opens Registration and excludes external links from view and save', () => withEditor('host', async page => {
        await waitForText(page, 'Step 2 of 6');
        await page.waitForFunction(() => !document.body.innerText.includes('Loading event settings'));
        await click(page, 'Basics');
        assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /RankedIn \(Draws & Results\)/);
        await click(page, 'Federation');
        await click(page, 'Event tag');
        assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /RankedIn|Federation Sanctioning/);
        await click(page, 'Save draft');
        await page.waitForFunction(() => window.calls.filter(call => call.operation === 'update').length === 3);
        const [{ payload, filters }] = await calls(page);
        assert.deepEqual(filters, [['id', 612], ['organisation_id', 'fixture-organisation'], ['is_manual', true], ['club_id', null]]);
        assert.equal(payload.is_visible, false);
        assert(!Object.hasOwn(payload, 'rankedin_id') && !Object.hasOwn(payload, 'rankedin_url'));
        assert(!Object.hasOwn(payload, 'sapa_status') && !Object.hasOwn(payload, 'sanction_status'));
    }));

    await t.test('a completed host cancellation can close even though the event is no longer editable', () => withEditor('cancel-host', async page => {
        await page.waitForFunction(() => !document.body.innerText.includes('Loading event settings'));
        await click(page, 'Review & Publish');
        await click(page, 'Cancel event');
        await page.waitForSelector('[aria-labelledby="cancel-event-title"]');
        await click(page, 'Cancel event and refund players');
        await page.waitForFunction(() => !document.querySelector('[aria-labelledby="cancel-event-title"]'));
        assert.deepEqual(await calls(page), [{
            operation: 'function', name: 'paystack-refund', body: { action: 'cancel_event', event_id: 612 },
        }]);
    }));

    await t.test('a newer calendar edit is detected by the real pre-save guard before any writes', () => withEditor('stale', async page => {
        await waitForDivision(page);
        await page.evaluate(() => { window.staleEvent = true; });
        await click(page, 'Save draft');
        await waitForText(page, 'Event details changed since opening.');
        assert.deepEqual(await calls(page), []);
    }));

    await t.test('saved ranking setup keeps an unpublished event hidden and uses its confirmed public link', () => withEditor('ranking', async page => {
        await waitForDivision(page);
        await page.select('#ranking-tier-fixture-ladies', 'rank-gold');
        await page.select('#ranking-category-fixture-ladies', '2');
        await click(page, 'Save draft');
        await page.waitForFunction(() => window.calls.filter(call => call.operation === 'update').length === 3);
        await page.waitForFunction(() => !document.body.innerText.includes('Saving...'));
        const [calendarWrite, , divisionWrite] = await calls(page);
        assert.equal(calendarWrite.payload.is_visible, false);
        assert.equal(calendarWrite.selection, 'id,slug');
        assert.deepEqual(divisionWrite.filters, [['id', 'fixture-ladies'], ['event_id', 612]]);
        assert.equal(divisionWrite.payload.ranking_tier_id, 'rank-gold');
        assert.equal(divisionWrite.payload.ranking_category, 2);
        await click(page, 'Review & Publish');
        await waitForText(page, 'https://rehearsal.fixture.invalid/calendar/confirmed-ranking-open');
    }));

    await t.test('a zero-row division update stops the save without touching sibling divisions or retrying', () => withEditor('missing-division', async page => {
        await waitForDivision(page);
        await click(page, 'Save draft');
        await waitForText(page, 'Could not verify the division update.');
        let writes = await calls(page);
        assert.deepEqual(writes.map(call => call.table), ['calendar', 'tournament_divisions']);
        assert.deepEqual(writes[1].filters, [['id', 'fixture-men'], ['event_id', 612]]);
        await click(page, 'Save draft');
        writes = await calls(page);
        assert.equal(writes.length, 2);
    }));
});
