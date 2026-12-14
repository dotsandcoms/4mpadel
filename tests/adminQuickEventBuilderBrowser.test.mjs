import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const component = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import QuickEventBuilder from './src/components/admin/QuickEventBuilder.jsx';

const organisation = { id: 'fictional-organisation', name: 'Fixture Organisation' };
const event = {
    id: 707, slug: 'prior-quick-event', event_name: 'Fixture Quick Event',
    organisation_id: organisation.id, organiser_name: organisation.name,
    start_date: '2035-12-11', end_date: '2035-12-11', start_time: '08:00', end_time: '12:00',
    registration_closes_at: '2035-12-10T12:00:00Z', venue: 'Fixture Courts',
    registration_access: 'code', payment_method: 'free', is_visible: false,
    _quickDivision: { id: 'fictional-division', entry_fee: 0, name: 'Open', format: 'Americano' },
};
const mode = window.testMode;
if (mode === 'ranked') {
    Object.assign(event, { sapa_status: 'Bronze', points: 120 });
    Object.assign(event._quickDivision, { ranking_category: 2, ranking_tier_id: 'bronze-id' });
}
const beforeSave = async context => {
    window.calls.push({ operation: context.operation, asset: context.asset, eventId: context.event?.id });
    if (mode === 'deny') throw new Error('This event changed. Reopen before saving.');
    let checkpoint = 0;
    return { verifyContinuing: async () => {
        window.calls.push({ operation: 'checkpoint' });
        if (mode === 'partial' && ++checkpoint === 2) throw new Error('The signed-in account changed.');
    } };
};
const edit = !['calendar-date', 'owner-create'].includes(mode);
const preview = mode !== 'legacy';
const scoped = ['owner', 'owner-create'].includes(mode);
createRoot(document.getElementById('root')).render(<QuickEventBuilder isOpen
    initialDate="2035-12-12" editingEvent={edit ? event : null} theme={preview ? 'preview' : undefined}
    organisation={scoped ? organisation : null} organisationClubs={scoped ? [] : undefined}
    beforeSave={['legacy', 'missing-guard'].includes(mode) ? undefined : beforeSave}
    onSaved={receipt => window.calls.push({ operation: 'saved', receipt })}
    onClose={() => window.calls.push({ operation: 'close' })} />);
`;

const fixtureClient = `
export const supabase = {
    from(table) {
        let operation, payload, filters = [];
        const result = async () => {
            if (table === 'player_ranking_points' && window.testMode === 'awarded') return {data:[{id:1}]};
            if (table === 'ranking_points_table') return { data: [300, 120].map((points, i) => ({
                category: i + 1, points, round_code: 'winner', round_label:'Winner', tier_id: 'bronze-id', ranking_tiers: { name: 'Bronze', display_order: 1, is_active: true },
            })).concat([{category:2,points:72,round_code:'finalist',round_label:'Runner-up',tier_id:'bronze-id',ranking_tiers:{name:'Bronze',display_order:1,is_active:true}}]) };
            if (!operation) return { data: [], error: null };
            window.calls.push({ operation, table, payload, filters });
            const id = table === 'tournament_divisions'
                ? filters.find(([column]) => column === 'id')?.[1] : 707;
            return { data: table === 'tournament_divisions' && window.testMode === 'missing-division'
                ? null : { id, slug: 'confirmed-quick-event' }, error: null };
        };
        const query = {
            select: () => query, order: () => query, limit: () => query,
            eq: (column, value) => { filters.push([column, value]); return query; },
            is: (column, value) => { filters.push([column, value]); return query; },
            update: values => { operation = 'update'; payload = values; return query; },
            insert: values => { operation = 'insert'; payload = values; return query; },
            single: result, then: (resolve, reject) => result().then(resolve, reject),
        };
        return query;
    },
    rpc: async name => { window.calls.push({ operation: name }); return { error: null }; },
    storage: { from: bucket => ({
        upload: async () => { window.calls.push({ operation: 'upload-object', bucket }); return { error: null }; },
        getPublicUrl: () => ({ data: { publicUrl: 'https://assets.fixture.invalid/image.png' } }),
    }) },
};
`;

const fixtureModules = {
    client: fixtureClient,
    clubs: 'export const useClubs = () => ({ clubs: [], loadingClubs: false });',
    maps: 'export const attachPlacesAutocomplete = async () => null;',
};

test('Quick Event editor preserves the selected date and guards saves and uploads', async t => {
    const { outputFiles } = await build({
        stdin: { contents: component, sourcefile: 'quick-event-fixture.jsx', loader: 'jsx', resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
        bundle: true, write: false, platform: 'browser', loader: { '.css': 'empty' },
        define: { 'import.meta.env': JSON.stringify({ VITE_ADMIN_REHEARSAL: true, VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN: 'https://rehearsal.fixture.invalid' }) },
        plugins: [{ name: 'quick-event-fixtures', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'client', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/useClubs(?:\.js)?$/ }, () => ({ path: 'clubs', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/googleMaps(?:\.js)?$/ }, () => ({ path: 'maps', namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: fixtureModules[path] }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    const button = (page, text, where = '') => page.evaluate(({ text, where }) => {
        const match = [...document.querySelectorAll(where ? where + ' button' : 'button')]
            .find(item => item.textContent.trim() === text);
        if (!match) throw new Error('Missing button: ' + text);
        match.click();
    }, { text, where });
    const calls = page => page.evaluate(() => window.calls);
    const waitForText = (page, text) => page.waitForFunction(target => document.body.innerText.includes(target), {}, text);
    const withQuickEditor = async (mode, verify) => {
        const page = await browser.newPage();
        try {
            page.setDefaultTimeout(5000);
            await page.setRequestInterception(true);
            page.on('request', request => request.abort().catch(() => {}));
            await page.setContent('<div id="root"></div>');
            await page.evaluate(value => { window.testMode = value; window.calls = []; }, mode);
            await page.addScriptTag({ content: outputFiles[0].text });
            await page.waitForSelector('#quick-event-event-name');
            await verify(page);
        } finally {
            await page.close();
        }
    };
    const saveFromReview = async page => {
        await button(page, 'Review & save', 'nav');
        await button(page, 'Save quick event', 'footer');
    };

    await t.test('calendar launch prefills the chosen day in the light editor', () => withQuickEditor('calendar-date', async page => {
        assert(await page.$('.ap-live-event-editor.ap-quick-event-editor'));
        assert.equal(await page.$eval('#quick-event-start-date', input => input.value), '2035-12-12');
        assert.equal(await page.$eval('#quick-event-end-date', input => input.value), '2035-12-12');
        assert.deepEqual(await calls(page), []);
    }));

    await t.test('platform setup saves the rule for this category without issuing points', () => withQuickEditor('rank', async page => {
        await button(page, 'Event setup', 'nav');
        await page.waitForSelector('#quick-event-sapa:not(:disabled)');
        await page.select('#quick-event-sapa', 'Bronze');
        assert.deepEqual(await page.$$eval('#quick-event-category option', opts => opts.map(o => o.value)), ['', '1', '2']);
        await button(page, 'Review & save', 'nav');
        await button(page, 'Save quick event', 'footer');
        await waitForText(page, 'Choose the SAPA ranking category.');
        assert.deepEqual(await calls(page), []);
        await page.select('#quick-event-category', '2');
        await waitForText(page, '120 points');
        await waitForText(page, '72 points');
        await saveFromReview(page);
        await waitForText(page, 'Quick event updated');
        const changes = (await calls(page)).filter(item => item.operation === 'update');
        assert.equal(changes[0].payload.sapa_status, 'Bronze');
        assert.equal(changes[0].payload.points, 120);
        assert.equal(changes[1].payload.ranking_category, 2);
        assert.equal(changes[1].payload.ranking_tier_id, 'bronze-id');
        assert.equal(changes.length, 2);
    }));

    await t.test('existing awards prevent a ranking edit before either write', () => withQuickEditor('awarded', async page => {
        await button(page, 'Event setup', 'nav');
        await page.waitForSelector('#quick-event-sapa:not(:disabled)');
        await page.select('#quick-event-sapa','Bronze');
        await page.select('#quick-event-category','1');
        await saveFromReview(page);
        await waitForText(page, 'already awarded points');
        assert.equal((await calls(page)).some(call => call.operation === 'update'), false);
    }));

    for (const clear of [false, true]) await t.test('existing SAPA status ' + (clear ? 'can be cleared' : 'survives edits'), () => withQuickEditor('ranked', async page => {
        await button(page, 'Event setup', 'nav');
        await page.waitForSelector('#quick-event-sapa:not(:disabled)');
        assert.equal(await page.$eval('#quick-event-category', el => el.value), '2');
        if (clear) await page.select('#quick-event-sapa', 'None');
        await saveFromReview(page);
        await waitForText(page, 'Quick event updated');
        const updates = (await calls(page)).filter(item => item.operation === 'update');
        assert.equal(updates[0].payload.sapa_status, clear ? 'None' : undefined);
        assert.equal(updates[0].payload.points, clear ? null : undefined);
        assert.equal(updates[1].payload.ranking_tier_id, clear ? null : undefined);
        assert.equal(updates[1].payload.ranking_category, clear ? null : undefined);
    }));

    await t.test('expired save and media access stop before writes', () => withQuickEditor('deny', async page => {
        await button(page, 'Media & prizes', 'nav');
        await page.$eval('input[type=file]', input => {
            const data = new DataTransfer();
            data.items.add(new File(['picture'], 'poster.png', { type: 'image/png' }));
            input.files = data.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await page.waitForFunction(() => window.calls.some(call => call.operation === 'upload'));
        await saveFromReview(page);
        await waitForText(page, 'This event changed. Reopen before saving.');
        assert.deepEqual(await calls(page), [
            { operation: 'upload', asset: 'poster', eventId: 707 },
            { operation: 'save', eventId: 707 },
        ]);
    }));

    await t.test('preview fails closed when there is no save guard', () => withQuickEditor('missing-guard', async page => {
        await saveFromReview(page);
        await waitForText(page, 'Event editor access could not be verified.');
        assert.deepEqual(await calls(page), []);
    }));

    await t.test('an account switch after a write stops subsequent writes and retries', () => withQuickEditor('partial', async page => {
        await saveFromReview(page);
        await waitForText(page, 'The signed-in account changed.');
        assert.deepEqual((await calls(page)).map(call => call.operation), ['save', 'checkpoint', 'update', 'checkpoint']);
        assert.match(await page.$eval('[role=alert]', node => node.textContent), /Close and review Calendar/);
        assert.equal(await page.$eval('footer button:last-child', item => item.disabled), true);
    }));

    await t.test('organisation save stays scoped and uses the confirmed public slug', () => withQuickEditor('owner', async page => {
        await saveFromReview(page);
        await waitForText(page, 'Quick event updated');
        const records = await calls(page);
        assert.deepEqual(records.map(call => call.operation), ['save', 'checkpoint', 'update', 'checkpoint', 'update', 'saved']);
        assert.deepEqual(records[2].filters, [['id', 707], ['organisation_id', 'fictional-organisation'], ['is_manual', true], ['club_id', null]]);
        assert.deepEqual(records[4].filters, [['id', 'fictional-division'], ['event_id', 707]]);
        assert.equal(records[2].payload.registration_access, 'code');
        assert.equal(records[2].payload.is_visible, false);
        assert.equal(await page.$eval('input[readonly]', input => input.value), 'https://rehearsal.fixture.invalid/calendar/confirmed-quick-event');
    }));

    await t.test('a missing division receipt stops the editor reporting a completed save', () => withQuickEditor('missing-division', async page => {
        await saveFromReview(page);
        await waitForText(page, 'Could not verify the division update.');
        assert(!(await calls(page)).some(call => call.operation === 'saved'));
    }));

    await t.test('organisation creation keeps the new event hidden and pending approval', () => withQuickEditor('owner-create', async page => {
        await page.evaluate(() => {
            const fields = {
                'event-name': 'Fixture Quick Creation', venue: 'Fixture Courts', 'start-time': '08:00',
                'end-time': '12:00', 'registration-closes': '2035-12-11T09:00',
            };
            const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            for (const [key, value] of Object.entries(fields)) {
                const field = document.getElementById('quick-event-' + key);
                setValue.call(field, value);
                field.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });
        await button(page, 'Event setup', 'nav');
        assert.equal(await page.$('#quick-event-sapa'), null);
        await page.$eval('input[name="quick-payment"][value="free"]', input => input.click());
        await button(page, 'Review & create', 'nav');
        await button(page, 'Create quick event', 'footer');
        await waitForText(page, 'Quick event created');
        const records = await calls(page);
        assert.deepEqual(records.map(call => call.operation), ['save', 'checkpoint', 'insert', 'checkpoint', 'insert', 'saved']);
        assert.equal(records[2].payload[0].sanction_status, 'pending');
        assert.equal(records[2].payload[0].organisation_id, 'fictional-organisation');
        assert.equal(records[2].payload[0].is_visible, false);
    }));

    await t.test('a new platform Quick Event saves the placement category on the event and division', () => withQuickEditor('calendar-date', async page => {
        await page.evaluate(() => {
            const fields = {
                organiser: 'Fictional Organisation', 'event-name': 'Fixture Quick Creation', venue: 'Fixture Courts', 'start-time': '08:00',
                'end-time': '12:00', 'registration-closes': '2035-12-11T09:00',
            };
            const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            for (const [key, value] of Object.entries(fields)) {
                const field = document.getElementById('quick-event-' + key);
                setValue.call(field, value);
                field.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });
        await button(page, 'Event setup', 'nav');
        await page.waitForSelector('#quick-event-sapa:not(:disabled)');
        await page.select('#quick-event-format','Round Robin');
        await page.select('#quick-event-sapa','Bronze');
        await page.select('#quick-event-category','2');
        await page.$eval('input[name="quick-payment"][value="free"]', input => input.click());
        await button(page, 'Review & create', 'nav');
        await button(page, 'Create quick event', 'footer');
        await waitForText(page, 'Quick event created');
        const records = await calls(page);
        const inserts = records.filter(row => row.operation === 'insert');
        assert.equal(inserts[0].payload[0].sapa_status, 'Bronze');
        assert.equal(inserts[0].payload[0].points, 120);
        assert.equal(inserts[1].payload[0].ranking_tier_id, 'bronze-id');
        assert.equal(inserts[1].payload[0].ranking_category, 2);
    }));

    await t.test('the original admin keeps its existing Quick Event save flow', () => withQuickEditor('legacy', async page => {
        assert.equal(await page.$('.ap-live-event-editor'), null);
        await saveFromReview(page);
        await waitForText(page, 'Quick event updated');
        assert.deepEqual((await calls(page)).map(call => call.operation), ['update', 'update', 'saved']);
        assert.match(await page.$eval('input[readonly]', input => input.value), /\/calendar\/confirmed-quick-event$/);
    }));
});
