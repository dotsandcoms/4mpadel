import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const actor = { id: 'fixture-organiser', email: 'fixture@example.test' };
const recentEvent = { id: 43, title: 'Fictional Open', date: '2032-06-14', organisation: 'Fixture Club',
    venue: 'Fictional South Hall', postingOpen: true, announcementOpen: true, past: false };
const pastEvent = { ...recentEvent, id: 74, date: '2019-02-14', venue: 'Fictional Riverside Hall',
    postingOpen: false, past: true };
const otherPastEvent = { ...pastEvent, id: 75, date: '2021-02-14' };
const foreignEvent = { ...pastEvent, id: 82, title: 'Foreign Event', organisation: 'Another Organisation' };

const imports = [
    "import { createRoot } from 'react-dom/client';",
    "import { MemoryRouter } from 'react-router-dom';",
    "import MessagingWorkspace from './src/pages/admin-preview/MessagingWorkspace.jsx';",
    'createRoot(document.getElementById("root")).render(<MemoryRouter initialEntries={[window.fixtureRoute]}>'
    + '<MessagingWorkspace session={{user: window.fixture.actor}} canOpenPushBroadcasts={window.fixture.platform} />'
    + '</MemoryRouter>);',
].join('\n');

const mockedBackend = String.raw`
const { actor, recentEvent, pastEvent, otherPastEvent, foreignEvent, platform } = window.fixture;
const allowedEvents = [recentEvent, pastEvent, otherPastEvent, ...(platform ? [foreignEvent] : [])];
const ok = data => ({ data, error: null });
let matched = 0;
export const supabase = {
    async rpc(name, args) {
        const action = name === 'messaging_api' ? args.p_action : name;
        const payload = name === 'messaging_api' ? args.p_data : args;
        window.requests.push([action, payload]);
        if (action === 'status') return ok({ enabled: true, rulesAccepted: true, supportAllowed: false });
        if (action === 'messaging_event_directory') {
            const term = args.p_query.trim().toLowerCase();
            if (term === 'south hall' && window.delaySouthHall) await new Promise(resolve => { window.finishSouthHall = resolve; });
            if (!term) return ok([recentEvent, ...Array.from({ length: 99 }, (_, index) => ({
                ...recentEvent, title: 'Fictional fixture ' + index, id: 3000 + index,
            }))]);
            return ok(allowedEvents.filter(row => [row.title, row.venue, row.organisation].join(' ').toLowerCase().includes(term)));
        }
        if (action === 'messaging_event_analytics') {
            const event = allowedEvents.find(row => row.id === args.p_event);
            return event ? ok({ event, summary: { audience: 24 }, announcements: [], generatedAt: String(++matched) })
                : { data: null, error: { code: '42501', message: 'Event messaging access denied.' } };
        }
        if (action === 'open_event') {
            const event = allowedEvents.find(row => row.id === payload.eventId);
            if (!event) throw new Error('Attempted to open a foreign event');
            return ok([
                { id: event.id + '-announcements', kind: 'event_announcements', manager: true, canSend: event.announcementOpen },
                { id: event.id + '-discussion', kind: 'event_discussion', manager: true, canSend: event.postingOpen },
            ]);
        }
        if (action === 'read') return ok({ messages: [] });
        if (action === 'audience') {
            if (!payload.conversationId.endsWith('-announcements')) throw Error('Wrong channel for announcement audience');
            return ok({ allCount: 24, selectedCount: 24, divisions: [] });
        }
        if (action === 'send') return ok({ id: 'fictional-inbox-message' });
        throw new Error('Unexpected fixture action ' + action);
    },
    auth: {
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        getSession: async () => ok({ session: { user: actor, access_token: 'fictional-token' } }),
    },
    realtime: { setAuth: async () => {} },
    channel() {
        const channel = { on: () => channel, subscribe: update => { update('SUBSCRIBED'); return channel; } };
        return channel;
    },
    removeChannel: async () => {},
};
`;

const text = (page, selector, value) => page.waitForFunction((selector, expected) =>
    document.querySelector(selector)?.textContent.includes(expected), { polling: 50 }, selector, value);
const runAction = async (page, label, selector = 'button') => {
    await page.waitForFunction((selector, label) => [...document.querySelectorAll(selector)]
        .some(button => button.textContent.trim() === label && !button.disabled), { polling: 50 }, selector, label);
    await page.$$eval(selector, (buttons, label) => buttons.find(button => button.textContent.trim() === label && !button.disabled).click(), label);
};
const trigger = '[aria-label="Event selection"] .ap-select-trigger';
const searchBox = '.ap-select-popover.is-open [role="combobox"]';
const searchOptions = '.ap-select-popover.is-open [role="option"]';
const requests = page => page.evaluate(() => window.requests);

async function enterSearch(page, value) {
    await page.focus(searchBox);
    await page.$eval(searchBox, input => input.select());
    await page.type(searchBox, value);
}

test('Admin Messaging searches all authorised events and reviews the exact past-event inbox audience', async t => {
    const { outputFiles } = await build({
        stdin: { contents: imports, resolveDir: process.cwd(), loader: 'jsx' },
        bundle: true, format: 'iife', write: false, jsx: 'automatic', define: { 'import.meta.env': '{}' }, loader: { '.css': 'empty' },
        plugins: [{ name: 'fictional-messaging-backend', setup(builder) {
            builder.onResolve({ filter: /supabaseClient(?:\.js)?$/ }, () => ({ path: 'backend', namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: mockedBackend }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    async function withFixture(route, verify) {
        const page = await browser.newPage();
        const network = [], errors = [];
        try {
            await page.setViewport({ width: 390, height: 844 });
            page.setDefaultTimeout(7000);
            page.on('pageerror', issue => errors.push(issue.message));
            await page.setRequestInterception(true);
            page.on('request', req => {
                if (req.url() === 'http://localhost/admin/messaging') return req.respond({
                    contentType: 'text/html', body: '<div id="root"></div>',
                });
                if (/^https?:/.test(req.url()) && !req.url().endsWith('/favicon.ico')) network.push(req.url());
                return req.abort();
            });
            await page.goto('http://localhost/admin/messaging');
            await page.evaluate((fixture, route) => Object.assign(window, { fixture, fixtureRoute: route, requests: [] }),
                { actor, recentEvent, pastEvent, otherPastEvent, foreignEvent, platform: false }, route);
            await page.addScriptTag({ content: outputFiles[0].text });
            await verify(page);
            assert.deepEqual(network, []);
            assert.deepEqual(errors, []);
        } finally { await page.close(); }
    }

    await t.test('keyboard search discards delayed results and displays duplicate events with dates', () =>
        withFixture('/admin-preview/messaging', async page => {
            await text(page, trigger, 'Choose an event');
            await page.focus(trigger);
            await page.keyboard.press('ArrowDown');
            await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'combobox', { polling: 50 });
            assert.equal(await page.$$eval(searchBox, inputs => inputs.length), 1);
            assert.equal(await page.$$eval('[aria-label="Event selection"] input[type="search"]', inputs => inputs.length), 1);
            await page.evaluate(() => { window.delaySouthHall = true; });
            await enterSearch(page, 'South Hall');
            await page.waitForFunction(() => window.finishSouthHall, { polling: 50 });
            assert.equal(await page.$$eval(searchOptions, options => options.length), 0);
            await enterSearch(page, 'Riverside Hall');
            await page.waitForFunction(selector => document.querySelectorAll(selector).length === 2, { polling: 50 }, searchOptions);
            assert.deepEqual(await page.$$eval(searchOptions, rows => rows.map(row => [row.textContent.includes('Fictional Open'),
                row.textContent.match(/20(?:19|21)/)?.[0]])), [[true, '2019'], [true, '2021']]);
            await page.evaluate(async () => {
                window.finishSouthHall();
                await new Promise(resolve => setTimeout(resolve, 50));
            });
            assert.equal(await page.$$eval(searchOptions, rows => rows.length), 2);
            await page.keyboard.press('Enter');
            await text(page, '[aria-label="Event selection"]', 'Past event');
            assert.match(await page.$eval(trigger, element => element.textContent), /2019/);
            await text(page, '[aria-label="Compose event message"]', '24 eligible app accounts');
            await text(page, '[aria-label="Compose event message"]', '4M app Messages inbox');
            await page.type('#em-message', 'Fixture announcement for all eligible players.');
            await runAction(page, 'Review message');
            await text(page, '.ap-comms-review', 'All registered players · 24 eligible app accounts');
            assert(!(await requests(page)).some(([action]) => action === 'send'));
            await runAction(page, 'Publish announcement');
            await text(page, 'body', 'Announcement published.');
            const sent = (await requests(page)).filter(([action]) => action === 'send').map(([, payload]) => payload);
            assert.equal(sent.length, 1);
            assert.equal(sent[0].conversationId, '74-announcements');
            assert.equal(sent[0].divisionIds, null);
            assert.equal(sent[0].body, 'Fixture announcement for all eligible players.');
            assert(!(await requests(page)).some(([action]) => action === 'send_push_broadcast'));

            await runAction(page, 'Discussions 0');
            await text(page, '[aria-label="Event message activity"]', 'Event discussions are read only after the final event day.');
            assert.equal(await page.$eval('#em-message', textarea => textarea.disabled), true);
            assert.equal(await page.$$eval('[aria-label="Compose event message"] button', buttons =>
                buttons.find(button => button.textContent.trim() === 'Review message').disabled), true);
        }));

    await t.test('a permitted past-event deep link opens exactly that recipient audience', () =>
        withFixture('/admin-preview/messaging?event=75', async page => {
            await text(page, '[aria-label="Event selection"]', 'Announcements available');
            await text(page, '[aria-label="Compose event message"]', '24 eligible app accounts');
            assert.match(await page.$eval(trigger, element => element.textContent), /2021/);
            const actions = await requests(page);
            assert(actions.some(([action, args]) => action === 'messaging_event_analytics' && args.p_event === 75));
            assert(actions.some(([action, args]) => action === 'audience' && args.conversationId === '75-announcements'));
            assert.equal(await page.$('a[href*="/admin-preview/push"]'), null);
        }));

    await t.test('an organiser cannot open a foreign past event by direct link or search', () =>
        withFixture('/admin-preview/messaging?event=82', async page => {
            await text(page, '[role="alert"]', 'Event messaging access denied.');
            await page.click(trigger);
            await page.waitForSelector(searchBox);
            await enterSearch(page, 'Foreign Event');
            await text(page, '.ap-select-popover.is-open [role="status"]', 'No matching events');
            assert.equal(await page.$('[aria-label="Compose event message"]'), null);
            assert(!(await requests(page)).some(([action]) => ['open_event', 'audience', 'send'].includes(action)));
        }));
});
