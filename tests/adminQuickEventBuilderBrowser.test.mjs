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

    await t.test('the original admin keeps its existing Quick Event save flow', () => withQuickEditor('legacy', async page => {
        assert.equal(await page.$('.ap-live-event-editor'), null);
        await saveFromReview(page);
        await waitForText(page, 'Quick event updated');
        assert.deepEqual((await calls(page)).map(call => call.operation), ['update', 'update', 'saved']);
        assert.match(await page.$eval('input[readonly]', input => input.value), /\/calendar\/confirmed-quick-event$/);
    }));
});
