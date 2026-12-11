import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const entry = `
    import { createRoot } from 'react-dom/client';
    import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
    import PlayerProfile from './src/pages/PlayerProfile.jsx';

    if (location.search.includes('impersonate=1')) {
        sessionStorage.setItem('admin_test_login_email', 'other@example.invalid');
    }
    function Claim() {
        const { search } = useLocation();
        return <output>{new URLSearchParams(search).get('token')}</output>;
    }
    createRoot(document.getElementById('root')).render(<BrowserRouter><Routes>
        <Route path="/profile" element={<PlayerProfile />} />
        <Route path="/claim-club" element={<Claim />} />
    </Routes></BrowserRouter>);
`;

const database = `
    const user = { id:'invited-user', email:'organiser@example.invalid', user_metadata:{} };
    const profile = { id:42, player_id_text:'42', name:'Fixture Organiser', email:user.email };
    let player = location.hash.includes('type=recovery') || location.search.includes('impersonate=1') ? profile : null;
    export const supabase = {
        auth: {
            async getSession() {
                if (location.hash) history.replaceState(null, '', location.pathname + location.search);
                return {data:{session:{user}}};
            },
            getUser: async () => ({data:{user}}),
            async updateUser(values) {
                window.activationCalls.push(['password', Boolean(values.password?.length)]);
                return {};
            },
        },
        from(table) {
            const query = {};
            for (const key of ['select', 'eq', 'neq', 'or', 'order', 'limit', 'ilike', 'gt', 'in', 'is', 'abortSignal', 'update']) {
                query[key] = () => query;
            }
            query.maybeSingle = async () => ({data: table === 'players' ? player : null});
            query.then = (resolve, reject) => Promise.resolve({data:[]}).then(resolve, reject);
            return query;
        },
        async rpc(name, args) {
            if (name === 'create_player_profile_with_details_v3') {
                window.activationCalls.push(['create', args.p_profile.p_email, args.p_details.playtomic_no_profile]);
                player = {...profile};
                return {data:42};
            }
            return {data:{date_of_birth:'1985-01-15', playtomic_no_profile:true}};
        },
    };
`;

const fixtures = {
    supabaseClient: database,
    useRankedin: 'const value = {}; export const useRankedin = () => value;',
    useLivePlayerRankings: 'const value = {rankings:[]}; export default () => value;',
    useCommerceConfig: 'export const useCommerceConfig = () => ({full:{enabled:false},temp:{enabled:false}});',
    usePendingPayments: 'export const usePendingPayments = () => ({pendingPayments:[]});',
    useClubs: 'const clubs=[]; export const useClubs = () => ({clubs});',
    profileTournamentSources: `
        export const buildProfileTournaments = () => {};
        export const profileEventDestination = () => {};
        export const readProfileSavedParticipation = () => {};
        export const showPlayerTournaments = async ({show}) => { show({upcoming:[],past:[]}); };
    `,
    publicProfileHistory: 'export const readPublicProfileHistory = async () => [];',
    'player-upcoming-fixtures': 'export const readPlayerUpcomingFixtures = async () => null; export const mergePlayerUpcomingFixtures = () => [];',
};
for (const module of ['Navbar', 'LicensePaymentModal', 'PlayerLicenseCard', 'CoachProfileModal', 'OrgHostBanner', 'SearchableSelect']) {
    fixtures[module] = 'export default () => null;';
}

test('verified profile invitation opens password setup after completing a new profile', async t => {
    const { outputFiles } = await build({
        stdin: { contents: entry, loader: 'jsx', resolveDir: process.cwd() },
        bundle: true,
        write: false,
        jsx: 'automatic',
        format: 'iife',
        loader: { '.png':'dataurl', '.jpeg':'dataurl', '.svg':'dataurl' },
        define: { 'import.meta.env': JSON.stringify({ VITE_PUBLIC_RANKEDIN_EVENTS:'false', VITE_PUBLIC_RANKEDIN_RANKINGS:'false' }) },
        plugins: [{
            name: 'profile-activation-fixtures',
            setup(builder) {
                builder.onResolve({ filter:/^\.\.?\// }, ({ path }) => {
                    const name = path.split('/').at(-1).replace(/\.(jsx?|ts)$/, '');
                    return Object.hasOwn(fixtures, name) ? { path:name, namespace:'activation-fixture' } : null;
                });
                builder.onLoad({ filter:/.*/, namespace:'activation-fixture' }, ({ path }) => ({ contents:fixtures[path] }));
            },
        }],
    });
    const server = createServer((request, response) => {
        if (request.url === '/fixture.js') {
            response.writeHead(200, { 'Content-Type':'text/javascript' }).end(outputFiles[0].text);
            return;
        }
        response.writeHead(200, {
            'Content-Type': 'text/html',
            'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:",
        }).end('<div id="root"></div><script>window.activationCalls = [];</script><script src="/fixture.js"></script>');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const site = 'http://127.0.0.1:' + server.address().port;
    const browser = await puppeteer.launch({ headless:true, protocolTimeout:10000, args:['--no-sandbox'] });
    t.after(() => browser.close());
    const open = async route => {
        const page = await browser.newPage();
        const errors = [];
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(site + route, { waitUntil:'domcontentloaded' });
        return { page, errors };
    };
    const completeProfile = async page => {
        await page.waitForSelector('input[autocomplete="name"]');
        assert.equal(await page.$('input[type="password"]'), null);
        await page.type('input[autocomplete="name"]', 'Fixture Organiser');
        await page.type('input[autocomplete="tel"]', '+27000000000');
        await page.$eval('input[name="date_of_birth"]', input => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '1985-01-15');
            input.dispatchEvent(new Event('change', { bubbles:true }));
        });
        await page.evaluate(() => document.querySelector('input[name="playtomic_no_profile"]').click());
        await page.waitForFunction(() => !document.querySelector('input[name="playtomic_level"]'), { polling:25 });
        await page.$eval('input[autocomplete="name"]', input => input.form.requestSubmit());
    };

    await t.test('saved profile continues to password and the club claim route', async t => {
        const { page, errors } = await open('/profile?new_invite=true&claim_token=fixture%2Fclaim');
        t.after(() => page.close());
        await completeProfile(page);
        await page.waitForSelector('input[type="password"]');
        assert.deepEqual(await page.evaluate(() => window.activationCalls), [['create','organiser@example.invalid',true]]);
        await page.type('input[type="password"]', 'pretend-password');
        await page.$eval('input[type="password"]', input => input.form.requestSubmit());
        await page.waitForSelector('output');
        assert.equal(await page.$eval('output', node => node.textContent), 'fixture/claim');
        assert.deepEqual(await page.evaluate(() => window.activationCalls), [['create','organiser@example.invalid',true],['password',true]]);
        assert.deepEqual(errors, []);
    });

    await t.test('ordinary profile creation skips password activation', async t => {
        const { page, errors } = await open('/profile');
        t.after(() => page.close());
        await completeProfile(page);
        await page.waitForFunction(() => window.activationCalls.some(([action]) => action === 'create')
            && !document.body.textContent.includes('Complete your player profile'), { polling:25 });
        assert.deepEqual(await page.evaluate(() => window.activationCalls), [['create','organiser@example.invalid',true]]);
        assert.equal(await page.$('input[type="password"]'), null);
        assert.deepEqual(errors, []);
    });

    await t.test('recovery keeps password activation and impersonation skips it', async t => {
        const recovery = await open('/profile#type=recovery');
        const impersonation = await open('/profile?new_invite=true&impersonate=1');
        t.after(async () => { await recovery.page.close(); await impersonation.page.close(); });
        await recovery.page.waitForSelector('input[type="password"]');
        await impersonation.page.waitForFunction(() => document.body.textContent.includes('Fixture Organiser'), { polling:25 });
        assert.equal(await impersonation.page.$('input[type="password"]'), null);
        assert.deepEqual([...recovery.errors, ...impersonation.errors], []);
    });
});
