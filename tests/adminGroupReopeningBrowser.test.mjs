import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
import { createRoot } from 'react-dom/client';
import { GroupReopening } from './src/pages/admin-preview/tournament/GroupReopening.jsx';
import { createTournamentClient } from './src/pages/admin-preview/tournament/rpcClient.js';

const draw = { id:'draw', event_id:11, division_id:'open', format:'group_knockout', draw_kind:'main',
    status:'in_progress', updated_at:'reviewed-draw-version' };
const host = ['organiser','outside'].includes(window.scenario);
const hostEvent = host ? { id:11, organisationId:'club' } : null;
const scopeId = window.scenario === 'outside' ? 'org:another-club' : host ? 'org:club' : 'all';
const data = {
    event:{ id:11, is_visible:true }, draws:[draw], hostDrawPreparation:host, organisationId:host ? 'club' : null,
    capabilities:window.scenario === 'scorer' ? ['results'] : ['corrections'],
    schedule:{ revision:7 }, finalisations:[],
    matches:[
        { id:'semifinal', draw_id:'draw', stage:'knockout', status:window.scenario === 'started' ? 'in_progress' : 'scheduled' },
        { id:'final', draw_id:'draw', stage:'knockout', status:'pending' },
        { id:'automatic-bye', draw_id:'draw', stage:'knockout', status:'walkover', result_type:'walkover',
            entry_one_id:'team', entry_two_id:window.scenario === 'real-walkover' ? 'opponent' : null, winner_entry_id:'team' },
        { id:'empty-place', draw_id:'draw', stage:'placement', status:'cancelled', result_type:'cancelled' },
    ],
};
window.rpcCalls = [];
window.savedMessages = [];
const supabase = {
    auth:{
        async getUser() { return { data:{ user:{ id:'user' } } }; },
        async getClaims() { return { data:{ claims:{ sub:'user', session_id:'session', role:'authenticated' } } }; },
    },
    async rpc(name, args) {
        window.rpcCalls.push([name,args]);
        if (name === 'tm_review_group_reopening') {
            if (window.scenario === 'old-backend') return { error:{ code:'PGRST202' } };
            const drawId = window.scenario === 'wrong-review' ? 'other-draw' : 'draw';
            return { data:{ eventId:'11', drawId, matchCount:4, publishedBookingCount:1, reviewToken:'current-review' } };
        }
        if (name === 'tm_reopen_group_qualification') return { data:{ eventId:'11', drawId:'draw', reopened:true, matchCount:4 } };
        throw new Error('Unexpected RPC ' + name);
    },
};
const client = createTournamentClient(supabase, { userId:'user',sessionId:'session',scopeId,hostEvent });
const act = async (operation, message) => { await operation(); window.savedMessages.push(message); return true; };
const root = createRoot(document.getElementById('root'));
const show = snapshot => root.render(<GroupReopening data={snapshot} draw={draw} client={client} act={act} />);
window.changeBookingVersion = () => show({ ...data, schedule:{ revision:8 } });
show(data);
`;

test('group reopening checks scope and play, reviews exact impact and requires a reason', async t => {
    const result = await build({
        stdin:{ contents:fixture, loader:'jsx', resolveDir:fileURLToPath(new URL('../', import.meta.url)) },
        bundle:true, platform:'browser', jsx:'automatic', format:'iife', write:false, logLevel:'error',
        define:{ 'process.env.NODE_ENV':'"test"', 'import.meta.env':'{}' },
    });
    const browser = await puppeteer.launch({ headless:true, args:['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width:390, height:844 });
    const render = async scenario => {
        await page.setContent('<!doctype html><div id="root"></div>');
        await page.evaluate(value => { window.scenario = value; }, scenario);
        await page.addScriptTag({ content:result.outputFiles[0].text });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const read = () => page.evaluate(() => window.rpcCalls);
    const reviewButton = page.locator('::-p-text(Review reopening)');
    const reviewRpc = ['tm_review_group_reopening', { p_event:11, p_draw:'draw', p_organisation:'club' }];

    await render('organiser');
    assert.deepEqual(await read(), []);
    await reviewButton.click();
    await page.waitForSelector('form h4');
    assert.match(await page.$eval('form', element => element.textContent), /Elimination matches to remove · 4/);
    assert.match(await page.$eval('form', element => element.textContent), /Published court bookings to retain · 1/);
    assert.equal(await page.$eval('form button[type="submit"]', button => button.disabled), true);
    await page.waitForFunction(() => document.activeElement?.matches('form h4'));
    assert.deepEqual(await read(), [reviewRpc]);

    await page.locator('::-p-text(Cancel)').click();
    await page.waitForFunction(() => document.activeElement?.textContent.includes('Review reopening'));
    assert.deepEqual(await read(), [reviewRpc]);
    await reviewButton.click();
    await page.waitForSelector('textarea');
    await page.locator('textarea').fill('Recorded scorecard correction');
    await page.evaluate(() => window.changeBookingVersion());
    await page.waitForFunction(() => !document.querySelector('form'));

    await reviewButton.click();
    await page.locator('textarea').fill('  Recorded scorecard correction  ');
    await page.locator('form button[type="submit"]').click();
    await page.waitForFunction(() => window.savedMessages.length === 1);
    assert.deepEqual(await read(), [reviewRpc, reviewRpc, reviewRpc,
        ['tm_reopen_group_qualification', { p_event:11, p_draw:'draw', p_organisation:'club',
            p_token:'current-review', p_reason:'Recorded scorecard correction' }],
    ]);

    await render('corrections');
    await reviewButton.click();
    assert.deepEqual(await read(), [['tm_review_group_reopening', { p_event:11, p_draw:'draw', p_organisation:null }]]);
    for (const scenario of ['started','real-walkover','scorer','outside']) {
        await render(scenario);
        assert.equal(await page.$('section'), null, scenario);
        assert.deepEqual(await read(), [], scenario);
    }
    for (const scenario of ['old-backend','wrong-review']) {
        await render(scenario);
        await reviewButton.click();
        await page.waitForSelector('[role="alert"]');
        assert.equal(await page.$('form'), null, scenario);
        assert.equal((await read()).length, 1, scenario);
    }
});
