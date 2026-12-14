import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
import { createRoot } from 'react-dom/client';
import { GroupTieReview } from './src/pages/admin-preview/tournament/GroupTieReview.jsx';

const draw = { id:'draw', event_id:11, division_id:'open', format:'group_knockout', draw_kind:'main', status:'published' };
const teams = ['Fictional Pair A','Fictional Pair B','Fictional Pair C'];
const data = {
    draws:[draw], matches:[], finalisations:[],
    standings:teams.map((name,index) => ({ entry_id:String(index), draw_id:'draw', position:index+1, requires_manual_resolution:true })),
    entries:teams.map((name,index) => ({ id:String(index), team_name:name, draw_id:'draw' })),
};
const client = {
    async reviewGroupTies(snapshot, selectedDraw) {
        if (snapshot !== data || selectedDraw !== draw) throw new Error('Wrong draw');
        if (window.fixtureMissingRpc) throw new Error('Group tie review is unavailable on this connection.');
        return [{ groupId:'group', groupName:'Group A', entryIds:['0','1','2'], firstPlace:1, token:'review-token' }];
    },
    async resolveGroupTie(snapshot, selectedDraw, choice, reason) {
        if (snapshot !== data || selectedDraw !== draw) throw new Error('Wrong draw');
        window.tieWrites.push({ group:choice.groupId, token:choice.token, order:choice.order, reason });
    },
};
const act = async operation => { await operation(); return true; };
window.tieWrites = [];
createRoot(document.getElementById('root')).render(<GroupTieReview data={data} draw={draw} client={client} act={act} />);
`;

test('organisers review the exact tie order before saving a reason', async t => {
    const result = await build({ stdin:{ contents:fixture, loader:'jsx', resolveDir:fileURLToPath(new URL('../', import.meta.url)) },
        bundle:true, platform:'browser', jsx:'automatic', format:'iife', write:false,
        define:{ 'process.env.NODE_ENV':'"test"' } });
    const browser = await puppeteer.launch({ headless:true, args:['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width:390, height:844 });
    const render = async missing => {
        await page.setContent('<!doctype html><div id="root"></div>');
        await page.evaluate(value => { window.fixtureMissingRpc = value; }, missing);
        await page.addScriptTag({ content:result.outputFiles[0].text });
    };
    await render(false);
    await page.locator('::-p-text(Review group ties)').click();
    await page.locator('::-p-text(Group A · Review positions)').click();
    assert.equal(await page.$eval('button.tm-button.primary', button => button.disabled), true);
    await page.locator('[aria-label="Move Fictional Pair C up"]').click();
    await page.locator('[aria-label="Move Fictional Pair C up"]').click();
    assert.deepEqual(await page.evaluate(() => window.tieWrites), []);
    await page.locator('textarea').fill('Order from the recorded draw of lots');
    await page.locator('::-p-text(Save group order)').click();
    await page.waitForFunction(() => window.tieWrites.length === 1);
    assert.deepEqual(await page.evaluate(() => window.tieWrites), [{
        group:'group', token:'review-token', order:['2','0','1'], reason:'Order from the recorded draw of lots',
    }]);

    await render(true);
    await page.locator('::-p-text(Review group ties)').click();
    await page.waitForSelector('[role="alert"]');
    assert.match(await page.$eval('[role="alert"]', row => row.textContent), /unavailable on this connection/);
    assert.deepEqual(await page.evaluate(() => window.tieWrites), []);
});
