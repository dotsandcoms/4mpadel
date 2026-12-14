import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const root = fileURLToPath(new URL('../', import.meta.url));
const editor = 'dialog[open] form.pp-full-profile';
const teamTrigger = `${editor} button[aria-label="Player team"]`;

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import PlayersWorkspace from './src/pages/admin-preview/PlayersWorkspace.jsx';

const actor = { id:'staff-fixture',email:'staff@example.test' };
const role = window.fixtureRole;
const row = { id:42,name:'Fictional Player',email:'player@example.test',player_team:'nox' };
const result = data => ({ data, error:null });
window.profileWrites = [];
window.teamRoleChecks = [];
const client = {
  auth:{ async getUser() { return result({user:actor}); } },
  async rpc(name,args) {
    window.teamRoleChecks.push({name,args});
    if (name === 'account_is_active') return result(true);
    if (name === 'is_super_admin' && args.user_email === actor.email) return result(window.fixtureSuperAdmin);
    throw new Error('Unexpected player editor RPC: ' + name);
  },
  from(table) {
    let patch, selection = '', offset = 0;
    const selectedPlayer = () => Object.fromEntries(selection.split(',').filter(field => Object.hasOwn(row,field)).map(field => [field,row[field]]));
    return {
      select(fields) { selection=fields; return this; }, order() { return this; }, not() { return this; },
      in() { return this; }, eq() { return this; }, is() { return this; }, ilike() { return this; }, abortSignal() { return this; },
      range(from) { offset=from; return this; },
      then(resolve,reject) { return Promise.resolve(result(table === 'players' && offset === 0 ? [selectedPlayer()] : [])).then(resolve,reject); },
      async maybeSingle() { return result({ role,allowed_tabs:['players'] }); },
      update(values) { patch=values; return this; },
      async single() {
        if (table !== 'players') throw new Error('Unexpected editor table: ' + table);
        if (patch) { window.profileWrites.push(patch); Object.assign(row,patch); }
        return result(selectedPlayer());
      },
    };
  },
};
createRoot(document.getElementById('root')).render(
  <MemoryRouter initialEntries={['/admin-preview/players?view=directory&player=42']}>
    <PlayersWorkspace session={{user:actor}} client={client} scopeId="all" permissions={{role,allowed_tabs:['players']}} />
  </MemoryRouter>,
);
`;

const submit = page => page.click(`${editor} button.ap-primary`);
const review = page => page.waitForSelector(`${editor} .pp-facts`);
const writes = page => page.evaluate(() => window.profileWrites);

async function withEditor(browser, output, role, run) {
    const page = await browser.newPage();
    const errors = [];
    try {
        page.setDefaultTimeout(7_000);
        page.on('pageerror', error => errors.push(error.message));
        await page.setViewport({ width:1024, height:900 });
        await page.setContent('<!doctype html><div id="root"></div>');
        await page.evaluate(role => {
            window.fixtureRole = role;
            window.fixtureSuperAdmin = role === 'super_admin';
        }, role);
        await page.addScriptTag({ path:output });
        await page.waitForSelector('.pp-drawer-footer button.ap-primary');
        await page.click('.pp-drawer-footer button.ap-primary');
        await page.waitForSelector(teamTrigger);
        await run(page);
        assert.deepEqual(errors, []);
    } catch (error) {
        const visible = await page.evaluate(() => document.body.innerText.slice(0, 1800));
        throw new Error([error.message, ...errors, visible].join('\n'), { cause:error });
    } finally {
        await page.close();
    }
}

async function selectTeam(page, name) {
    await page.click(teamTrigger);
    const selector = `${editor} [role="option"]`;
    await page.waitForFunction((selector, name) => [...document.querySelectorAll(selector)]
        .some(option => option.textContent.trim() === name), {}, selector, name);
    await page.$$eval(selector, (options, name) => options.find(option => option.textContent.trim() === name).click(), name);
}

test('Admin Preview presents and saves player teams with the current super-admin policy', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'fourm-preview-team-editor-'));
    t.after(() => rm(directory, { recursive:true, force:true }));
    const output = join(directory, 'fixture.js');
    await build({ stdin:{ contents:fixture, resolveDir:root, loader:'jsx' }, outfile:output,
        bundle:true, platform:'browser', jsx:'automatic', format:'iife', loader:{ '.css':'empty', '.png':'dataurl', '.svg':'dataurl' },
        define:{ 'process.env.NODE_ENV':'"test"' }, plugins:[{ name:'offline-player-editor', setup(builder) {
            builder.onResolve({ filter:/supabaseClient(?:\.js)?$/ }, () => ({ path:'supabase', namespace:'fixture' }));
            builder.onLoad({ filter:/.*/, namespace:'fixture' }, () => ({ contents:'export const supabase=null;' }));
        } }] });
    const browser = await puppeteer.launch({ headless:true, args:['--no-sandbox'] });
    t.after(() => browser.close());

    await t.test('a Players operator sees a read-only team and can save a name change', () =>
        withEditor(browser, output, 'custom', async page => {
            assert.deepEqual(await page.$eval(teamTrigger, control => [control.disabled, control.innerText.trim()]), [true, 'NOX']);
            assert.match(await page.$eval(editor, form => form.textContent), /Only super admins can change the team/);
            await page.$eval(`${editor} [name="name"]`, input => {
                input.focus(); input.select();
            });
            await page.keyboard.type('Fictional Edited Player');
            await submit(page);
            await review(page);
            assert.deepEqual(await writes(page), []);
            await submit(page);
            await page.waitForSelector(editor, { hidden:true });
            assert.deepEqual(await writes(page), [{ name:'Fictional Edited Player' }]);
            assert.deepEqual(await page.evaluate(() => window.teamRoleChecks), []);
        }));

    await t.test('a confirmed super admin can review and assign a different team', () =>
        withEditor(browser, output, 'super_admin', async page => {
            assert.equal(await page.$eval(teamTrigger, control => control.disabled), false);
            await selectTeam(page, 'Varlion');
            await submit(page);
            await review(page);
            assert.match(await page.$eval(`${editor} .pp-facts`, details => details.textContent), /NOX\s*→\s*Varlion/);
            assert.deepEqual(await writes(page), []);
            await submit(page);
            await page.waitForSelector(editor, { hidden:true });
            assert.deepEqual(await writes(page), [{ player_team:'varlion' }]);
            const checks = await page.evaluate(() => window.teamRoleChecks.map(check => check.name));
            assert.deepEqual(checks, ['account_is_active','is_super_admin']);
        }));

    await t.test('a cached super-admin role cannot save after revocation', () =>
        withEditor(browser, output, 'super_admin', async page => {
            await selectTeam(page, 'Babolat');
            await submit(page);
            await review(page);
            await page.evaluate(() => { window.fixtureSuperAdmin = false; });
            await submit(page);
            await page.waitForFunction(editor => document.querySelector(`${editor} [role="alert"]`)?.textContent.includes('super admin'), {}, editor);
            assert.deepEqual(await writes(page), []);
        }));
});
