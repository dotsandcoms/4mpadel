import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const profiles = {
    organisations: {
        id: 'fixture-organisation', name: 'Fixture Padel Centre', short_name: 'FPC', status: 'approved',
        slug: 'fixture-padel-centre', coverage: 'Regional', org_type: 'Club',
        contact_email: 'tournament-coordination-and-operations@fixture-padel.example.invalid',
        contact_phone: '+27 21 555 0182', website_url: 'https://fixture-padel.example.invalid',
        about: 'Coaching and community tournaments at the fixture venue.',
    },
    federations: {
        id: 'fixture-federation', name: 'Fixture Regional Federation', short_name: 'FRF', status: 'published',
        slug: 'fixture-regional-federation', verified: true, is_national_governing_body: true,
        contact_email: 'competition-office@fixture-federation.example.invalid', contact_phone: '+27 21 555 0196',
        website_url: 'https://fixture-federation.example.invalid', about: 'Regional tournament and club support.',
    },
};

const mock = `
const {kind, role, writes}=window.fixture;
const profiles=${JSON.stringify(profiles)};
const actor={id:'profile-actor',email:'profile-actor@example.invalid'};
const data={
    organisations:[profiles.organisations], federations:[profiles.federations],
    organisation_members:kind==='organisations'&&role!=='platform'?[{user_email:actor.email,role,organisation_id:profiles.organisations.id}]:[],
    federation_members:kind==='federations'&&role!=='platform'?[{user_email:actor.email,role,federation_id:profiles.federations.id}]:[],
    calendar:[], admin_sidebar_permissions:[], players:[], albums:[],
};

export const client={
    auth:{async getUser(){return {data:{user:actor}}}},
    async rpc(name,args){
        if(name==='is_super_admin')return {data:role==='platform'};
        if(name==='account_is_active')return {data:true};
        if(name==='is_organisation_admin')return {data:role==='owner'||role==='platform'};
        if(name==='admin_organisation_records'&&args?.p_action==='capability')return {data:{can_manage:role==='platform'}};
        return {data:null};
    },
    from(table){
        const filters=[];
        let start=0,end=Infinity;
        function selectRows(){return (data[table]||[]).filter(row=>filters.every(filter=>filter(row))).slice(start,end);}
        return {
            select(){return this},order(){return this},abortSignal(){return this},ilike(){return this},
            eq(key,value){filters.push(row=>row[key]===value);return this},
            in(key,values){filters.push(row=>values.includes(row[key]));return this},
            is(key,value){filters.push(row=>(row[key]??null)===value);return this},
            range(from,to){start=from;end=to+1;return this},
            async single(){return {data:structuredClone(selectRows()[0]??null)}},
            async maybeSingle(){return this.single()},
            then(onFulfilled,onRejected){return Promise.resolve({data:structuredClone(selectRows())}).then(onFulfilled,onRejected)},
            update(fields){writes.push(['update',table,fields]);return this},
            insert(fields){writes.push(['insert',table,fields]);return this},
            upsert(fields){writes.push(['upsert',table,fields]);return this},
            delete(){writes.push(['delete',table]);return this},
        };
    },
};
`;

let browser;
let javascript;
let stylesheet;
const openDialog = 'dialog[open]';
const pictureDir = process.env.FOURM_ENTITY_PROFILE_SCREENSHOTS;

before(async () => {
    const result = await build({
        stdin: { contents: `
            import { createRoot } from 'react-dom/client';
            import Workspace from './src/pages/admin-preview/OrganisationFederationWorkspace.jsx';
            import { client } from 'profile-fixture';
            import './src/pages/AdminPreview.css';
            const {kind, role}=window.fixture;
            const scopeId=kind==='organisations'&&role!=='platform'?'org:fixture-organisation':'all';
            const onOpenPayouts=kind==='organisations'&&role!=='staff'
                ? record=>window.fixture.writes.push(['open-payouts',record.id])
                : undefined;
            createRoot(document.getElementById('root')).render(<div className="ap-root">
                <div className="ap-app"><main className="ap-main"><div className="ap-screen">
                    <Workspace {...{kind,client,scopeId,onOpenPayouts}} session={{user:{id:'profile-actor'}}}/>
                </div></main></div>
            </div>);
        `, resolveDir: process.cwd(), loader: 'jsx' },
        outdir: 'synthetic-entity-profile', write: false, bundle: true, format: 'iife', jsx: 'automatic',
        logLevel: 'silent', define: { 'import.meta.env': '{}' },
        plugins: [{ name: 'profile-fixture', setup(build) {
            build.onResolve({ filter: /^profile-fixture$/ }, () => ({ path: 'fixture', namespace: 'entity-profile' }));
            build.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'supabase', namespace: 'entity-profile' }));
            build.onLoad({ filter: /.*/, namespace: 'entity-profile' }, ({ path }) => ({
                contents: path === 'fixture' ? mock : 'export const supabase = {}; export const isSupabaseConfigured = () => false;',
            }));
        } }],
    });
    javascript = result.outputFiles.find(file => file.path.endsWith('.js')).text;
    stylesheet = result.outputFiles.find(file => file.path.endsWith('.css')).text;
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
});

after(async () => { await browser?.close(); });

async function button(page, name, scope = openDialog) {
    const handle = await page.waitForFunction((name, scope) => [...document.querySelectorAll(scope ? `${scope} button` : 'button')]
        .find(element => !element.disabled && element.getClientRects().length && element.textContent.trim() === name) || null, {}, name, scope);
    return handle.asElement();
}

async function click(page, name, scope) {
    await (await button(page, name, scope)).click();
}

async function withProfile(kind, role, width, check) {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    try {
        await page.setViewport({ width, height: 844 });
        await page.setRequestInterception(true);
        page.on('request', request => /^https?:/.test(request.url()) ? request.abort() : request.continue());
        await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>');
        await page.evaluate((kind, role) => { window.fixture = { kind, role, writes: [] }; }, kind, role);
        await page.addStyleTag({ content: stylesheet });
        await page.addScriptTag({ content: javascript });
        const trigger = await button(page, 'View profile', '');
        await trigger.focus();
        await page.keyboard.press('Enter');
        await page.waitForSelector(openDialog);
        await check(page, profiles[kind]);
    } catch (error) {
        error.message += '\nSynthetic profile: ' + await page.evaluate(() => document.querySelector('dialog[open]')?.innerText ?? document.body.innerText);
        throw error;
    } finally {
        await page.close();
    }
}

async function assertOverview(page, profile, details) {
    const overview = await page.$eval(openDialog, (dialog, status) => {
        const headings = [...dialog.querySelectorAll('h1,h2,h3,h4')].map(heading => heading.textContent.trim());
        const filters = '[type=hidden], [hidden] *';
        const fields = [...dialog.querySelectorAll('input,textarea,select')]
            .filter(element => !element.matches(filters) && element.getClientRects().length).length;
        const contact = dialog.querySelector('[aria-label="Contact"]');
        const statusElements = [...dialog.querySelectorAll('*')].filter(element => !element.children.length && element.textContent.trim().toLowerCase() === status);
        const dialogRect = dialog.getBoundingClientRect();
        const statusRects = statusElements.map(element => element.getBoundingClientRect())
            .filter(rect => rect.width && rect.height).map(rect => rect.top - dialogRect.top);
        return { headings, fields, text: dialog.innerText, contact: contact?.innerText ?? null,
            contactLinks: [...(contact?.querySelectorAll('a[href]') || [])].map(link => link.getAttribute('href')),
            name: document.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent.trim(),
            scrollTop: dialog.scrollTop, statusRects,
        };
    }, profile.status);
    assert.equal(overview.name, profile.name);
    assert.equal(overview.fields, 0);
    assert.ok(overview.headings.includes('Overview'));
    assert.ok(overview.headings.includes('Contact'));
    assert.ok(overview.headings.includes(details));
    assert.ok(overview.statusRects.some(top => top >= 0 && top <= 240),
        `Shows the status near the top of the profile. Status offset ${overview.statusRects} px and scroll position ${overview.scrollTop} px.`);
    assert.ok(overview.text.includes(profile.short_name));
    assert.ok(overview.text.includes(profile.about));
    assert.ok(overview.contact?.includes(profile.contact_email));
    assert.ok(overview.contact?.includes(profile.contact_phone));
    assert.ok(overview.contactLinks.some(href => href.startsWith('mailto:') && decodeURIComponent(href.slice(7)) === profile.contact_email));
    assert.ok(overview.contactLinks.includes('tel:' + profile.contact_phone.replace(/\s/g, '')));
}

async function assertFitsPhone(page) {
    const dimensions = await page.$eval(openDialog, dialog => {
        const rect = dialog.getBoundingClientRect();
        const overflow = [...dialog.querySelectorAll('form, section, article')].filter(element => element.clientWidth > 0)
            .filter(element => element.scrollWidth > element.clientWidth + 2)
            .map(element => element.getAttribute('aria-label') || element.className || element.tagName);
        return { left: rect.left, right: rect.right, viewport: window.innerWidth,
            horizontalScroll: dialog.scrollWidth - dialog.clientWidth, overflow };
    });
    assert.equal(dimensions.viewport, 390);
    assert.ok(dimensions.left >= 0 && dimensions.right <= dimensions.viewport);
    assert.ok(dimensions.horizontalScroll <= 2, `The profile scrolls horizontally by ${dimensions.horizontalScroll}px`);
    assert.deepEqual(dimensions.overflow, []);
}

async function editProfile(page, profile) {
    await click(page, 'Edit profile');
    const name = `${openDialog} input[name="name"]`;
    await page.waitForSelector(name, { visible: true });
    assert.equal(await page.$eval(name, input => input.value), profile.name);
    const groups = await page.$$eval(`${openDialog} legend, ${openDialog} summary, ${openDialog} h3`, elements =>
        elements.map(element => element.textContent.trim()));
    assert.ok(groups.includes('Identity'));
    assert.ok(groups.some(group => group.includes('Contact')));
}

async function capture(page, name) {
    if (pictureDir) await page.screenshot({ path: join(pictureDir, `${name}.png`) });
}

test('organisation owners open the profile overview and explicitly review or discard a draft', async () => {
    await withProfile('organisations', 'owner', 390, async (page, profile) => {
        await assertOverview(page, profile, 'Organisation details');
        await assertFitsPhone(page);
        await button(page, 'Open host events');
        await button(page, 'Banking and payouts');
        assert.equal(await page.$$eval(`${openDialog} button`, buttons => buttons.some(button => button.textContent.trim() === 'Manage members')), false);
        await capture(page, 'organisation-profile-phone');

        await editProfile(page, profile);
        await assertFitsPhone(page);
        await capture(page, 'organisation-profile-edit-phone');
        await page.type(`${openDialog} input[name="name"]`, ' changed');
        await click(page, 'Review changes');
        await page.waitForFunction(() => document.querySelector('dialog[open]')?.innerText.includes('Fixture Padel Centre changed'));
        assert.deepEqual(await page.evaluate(() => window.fixture.writes), []);
        await click(page, 'Back to editing');
        await page.waitForSelector(`${openDialog} input[name="name"]`, { visible: true });
        await click(page, 'Back to overview');
        await click(page, 'Discard changes');
        await assertOverview(page, profile, 'Organisation details');
        assert.deepEqual(await page.evaluate(() => window.fixture.writes), []);
        if (pictureDir) {
            await page.setViewport({ width: 1366, height: 950 });
            await capture(page, 'organisation-profile-desktop');
        }
    });
});

test('federation platform tools stay in the overview while the profile form opens separately', async () => {
    await withProfile('federations', 'platform', 390, async (page, profile) => {
        await assertOverview(page, profile, 'Federation details');
        await button(page, 'Manage members');
        await assertFitsPhone(page);
        await capture(page, 'federation-profile-phone');
        await editProfile(page, profile);
        await assertFitsPhone(page);
        await capture(page, 'federation-profile-edit-phone');
        await click(page, 'Back to overview');
        await assertOverview(page, profile, 'Federation details');
        assert.deepEqual(await page.evaluate(() => window.fixture.writes), []);
        await page.keyboard.press('Escape');
        await page.waitForSelector(openDialog, { hidden: true });
        assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), 'View profile');
    });
});

test('organisation staff get the same overview with capability-gated actions', async () => {
    await withProfile('organisations', 'staff', 1100, async (page, profile) => {
        await assertOverview(page, profile, 'Organisation details');
        const actions = await page.$$eval(`${openDialog} button`, buttons => buttons.map(button => button.textContent.trim()));
        for (const restricted of ['Edit profile', 'Manage members', 'Open host events', 'Banking and payouts']) assert.ok(!actions.includes(restricted));
        assert.deepEqual(await page.evaluate(() => window.fixture.writes), []);
    });
});

test('review opens the collapsed contact group and focuses a required field', async () => {
    await withProfile('organisations', 'owner', 390, async (page, profile) => {
        await editProfile(page, profile);
        const contact = `${openDialog} input[name="contact_email"]`;
        const summary = (await page.waitForFunction(selector => document.querySelector(selector)
            ?.closest('details')?.querySelector('summary'), {}, contact)).asElement();
        const contactIsOpen = () => page.$eval(contact, field => field.closest('details').open);
        assert.equal(await contactIsOpen(), false);
        await summary.focus();
        await page.keyboard.press('Enter');
        assert.equal(await contactIsOpen(), true);
        await page.$eval(contact, field => { field.focus(); field.select(); });
        await page.keyboard.press('Backspace');
        assert.equal(await page.$eval(contact, field => field.value), '');
        await summary.focus();
        await page.keyboard.press('Enter');
        assert.equal(await contactIsOpen(), false);
        await click(page, 'Review changes');
        await page.waitForFunction(selector => {
            const field = document.querySelector(selector);
            return field?.closest('details').open && field === document.activeElement && field.validity.valueMissing;
        }, {}, contact);
        await assertFitsPhone(page);
        assert.deepEqual(await page.evaluate(() => window.fixture.writes), []);
    });
});
