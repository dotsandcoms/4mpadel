import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
    import { createRoot } from 'react-dom/client';
    import { MemoryRouter } from 'react-router-dom';
    import TournamentWorkspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';

    const actor = { id: 'fixture-host' };
    const hostEvent = { id: 77, organisationId: 'fixture-organisation' };
    const event = { id: 77, event_name: 'Fictional venue tournament', is_manual: true, is_visible: true,
        start_date: '2035-05-17', end_date: '2035-05-18' };
    const playDays = [{ event_id: 77, play_date: '2035-05-17', start_time: '08:00:00', end_time: '18:00:00',
        courts_count: 4, is_active: true, match_duration_minutes: 75, minimum_break_minutes: 15 }];
    const initial = { event, organisationId: hostEvent.organisationId, action: 'snapshot', hostDrawPreparation: true, hostSchedule: true,
        settingsRevision: 9, sourceFingerprint: 'availability-source-9', settings: {}, playDays, schedule: null,
        capabilities: ['draws', 'schedule', 'host_schedule_settings'], divisions: [], draws: [], matches: [], confirmations: [] };
    let saved = initial;
    const client = { auth: { getUser: async () => ({ data: { user: actor } }) }, async rpc(name, payload) {
        window.calls.push([name, payload]);
        if (name !== 'tm_host_schedule' || payload.p_event !== 77 || payload.p_organisation !== hostEvent.organisationId) {
            throw new Error('Unexpected organisation operation');
        }
        if (payload.p_action === 'snapshot') return { data: saved };
        if (payload.p_action !== 'save_availability') throw new Error('Unexpected timetable write');
        if (window.outdated) return { error: { message: 'The tournament changed. Reload and review the schedule' } };
        const revision = saved.settingsRevision + 1;
        const daysByDate = new Map(saved.playDays.map(day => [day.play_date, day]));
        const { duration, rest } = payload.p_payload.p_settings;
        for (const day of payload.p_payload.p_days) daysByDate.set(day.play_date, {
            ...day, match_duration_minutes: duration, minimum_break_minutes: rest,
        });
        saved = { ...saved, sourceFingerprint: 'availability-source-' + revision,
            settingsRevision: revision, playDays: [...daysByDate.values()] };
        window.savedDayTimings = saved.playDays.map(day => [day.play_date, day.match_duration_minutes, day.minimum_break_minutes]);
        return { data: { organisationId: hostEvent.organisationId, eventId: 77, action: 'save_availability', status: 'saved', revision } };
    } };
    createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={['/?event=77&workspace=details']}>
        <TournamentWorkspace client={client} session={{ user: actor }} hostEvent={hostEvent} returnHref="/event"
            scopeId={window.foreign ? 'org:foreign-scope' : 'org:fixture-organisation'} />
    </MemoryRouter>);
`;

async function button(page, label) {
    await page.waitForFunction(label => [...document.querySelectorAll('button')]
        .some(node => !node.disabled && (node.textContent.trim() === label || node.getAttribute('aria-label') === label)), { polling: 50 }, label);
    await page.evaluate(label => [...document.querySelectorAll('button')]
        .find(node => !node.disabled && (node.textContent.trim() === label || node.getAttribute('aria-label') === label)).click(), label);
}

const changeField = (page, selector, value) => page.$eval(selector, (node, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
}, value);
const addDate = async (page, value) => {
    await changeField(page, 'input[type=date]', value);
    await button(page, 'Add play day');
};
const writes = page => page.evaluate(() => window.calls.filter(([, input]) => input.p_action !== 'snapshot'));

test('authorised hosts can add and save an extra play day within their event', async t => {
    const code = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() },
        bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
        define: { 'import.meta.env': '{}' }, plugins: [{ name: 'local-only', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'unused', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;' }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const withPage = async (foreign, run) => {
        const page = await browser.newPage();
        page.setDefaultTimeout(6000);
        try {
            await page.setContent('<div id="root"></div>');
            await page.evaluate(foreign => { window.foreign = foreign; window.calls = []; }, foreign);
            await page.addScriptTag({ content: code.outputFiles[0].text });
            await run(page);
        } finally { await page.close(); }
    };

    await t.test('adds a make-up date beyond the event dates with reviewed venue hours', () => withPage(false, async page => {
        await page.waitForSelector('input[type=date]');
        await addDate(page, '2035-05-17');
        await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('already included'), { polling: 50 });
        await addDate(page, '2035-05-21');
        await button(page, 'Discard 2035-05-21 from draft');
        assert.equal(await page.$('button[aria-label="Discard 2035-05-21 from draft"]'), null);
        await addDate(page, '2035-05-20');
        assert.equal(await page.$eval('button[aria-label="Discard 2035-05-20 from draft"]', node =>
            node.closest('.tm-field-row').querySelector('input[type=number]').value), '4');
        await changeField(page, '.tm-field-row:has(button[aria-label="Discard 2035-05-20 from draft"]) input[type=number]', '2');
        await changeField(page, '.tm-field-row:has(button[aria-label="Discard 2035-05-20 from draft"]) input[type=time]', '09:00');
        assert.deepEqual(await writes(page), []);
        assert.equal(await page.$$eval('button', buttons => buttons.find(button => button.textContent === 'Open court schedule')?.disabled), true);
        await button(page, 'Save availability');
        await page.waitForFunction(() => document.querySelector('[role=status]')?.textContent.includes('Playing days and court availability saved'), { polling: 50 });
        const [[name, payload]] = await writes(page);
        assert.deepEqual([name, payload.p_event, payload.p_organisation, payload.p_action],
            ['tm_host_schedule', 77, 'fixture-organisation', 'save_availability']);
        assert.equal(payload.p_payload.p_expected, 9);
        assert.equal(payload.p_payload.p_source, 'availability-source-9');
        assert.deepEqual(payload.p_payload.p_days.map(({ play_date, start_time, courts_count, is_active }) => [play_date, start_time, courts_count, is_active]),
            [['2035-05-20', '09:00', 2, true]]);
        assert.deepEqual(await page.evaluate(() => window.savedDayTimings), [['2035-05-17', 75, 15], ['2035-05-20', 60, 10]]);
        assert.equal(await page.$('button[aria-label="Discard 2035-05-20 from draft"]'), null);
        await button(page, 'Open court schedule');
        await page.waitForFunction(() => document.querySelector('h2')?.textContent.includes('Waiting for division draws'), { polling: 50 });
    }));

    await t.test('preserves the venue rules when the exact tournament source changed after review', () => withPage(false, async page => {
        await page.waitForSelector('input[type=date]');
        await addDate(page, '2035-05-20');
        await page.evaluate(() => { window.outdated = true; });
        await button(page, 'Save availability');
        await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('The tournament changed'), { polling: 50 });
        assert.equal((await writes(page)).length, 1);
        assert.notEqual(await page.$('button[aria-label="Discard 2035-05-20 from draft"]'), null);
    }));

    await t.test('an unrelated organisation workspace cannot open the venue controls', () => withPage(true, async page => {
        await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('authorised organisation workspace'), { polling: 50 });
        assert.equal(await page.$('input[type=date]'), null);
        assert.deepEqual(await page.evaluate(() => window.calls), []);
    }));
});
