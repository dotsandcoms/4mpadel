import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import puppeteer from 'puppeteer';

// Mount the actual Admin -> EventManagement -> rehearsal entry chain. The
// authenticated actor deliberately differs from the impersonated UI identity.
const bundle = await build({
    stdin: {
        contents: `import React from 'react';import {createRoot} from 'react-dom/client';import Admin from './src/pages/Admin.jsx';
            if(new URLSearchParams(location.search).get('mode')==='impersonated') sessionStorage.setItem('admin_test_login_email','greggogoski@gmail.com');
            else sessionStorage.removeItem('admin_test_login_email');
            createRoot(document.getElementById('root')).render(<Admin/>);`,
        resolveDir: process.cwd(), loader: 'jsx',
    },
    bundle: true, write: false, format: 'iife', loader: { '.png': 'dataurl' }, define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'rehearsal-access-fixture', setup(builder) {
        builder.onResolve({ filter: /supabaseClient(?:\.js)?$/ }, () => ({ path: 'client', namespace: 'fixture' }));
        builder.onResolve({ filter: /useAdminFeedNotifications$/ }, () => ({ path: 'notifications', namespace: 'fixture' }));
        builder.onResolve({ filter: /\/components\/admin\// }, args => {
            if (!args.importer.endsWith('/src/pages/Admin.jsx') || /\/(AdminSidebar|EventManagement)$/.test(args.path)) return null;
            return { path: args.path.endsWith('/OrganisationManager') ? 'organisation' : 'component', namespace: 'fixture' };
        });
        builder.onResolve({ filter: /^\.\/(?:EventFinance|EventMessaging)$/ }, args => args.importer.endsWith('/EventManagement.jsx') ? { path: args.path.endsWith('/EventFinance') ? 'finance' : 'component', namespace: 'fixture' } : null);
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', resolveDir: process.cwd(), contents: path === 'client' ? `
            const mode=new URLSearchParams(location.search).get('mode');
            const email=mode==='impersonated'?'markstillerman@gmail.com':mode==='outsider'?'other@example.test':'greggogoski@gmail.com';
            const actor={id:'authenticated-actor',email};
            const liveAssignment = !['rehearsal-only', 'org-only'].includes(mode);
            const hasOrganisation = !['outsider', 'rehearsal-only'].includes(mode);
            const organisation = { id: '10by20', name: '10by20 Events', status: 'approved' };
            window.__rehearsalCalls=[];
            export const supabase={
                auth:{getSession:async()=>({data:{session:{user:actor}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
                rpc:async(name,args)=>{window.__rehearsalCalls.push({name,args,actor:actor.email});
                    if(name==='help_api')return {data:{unread:0,topics:[]},error:null};
                    if(name==='can_start_private_draw_rehearsal'){
                        if(mode==='unavailable')throw new Error('Rehearsal unavailable');
                        return {data:mode!=='outsider',error:null};
                    }
                    if(name==='list_private_draw_rehearsal_events')return {data:[{id:523,event_name:'Miks weekend fixture',start_date:'2026-11-06'}],error:null};
                    if(name==='private_draw_rehearsal_snapshot')return {data:{version:1,owner_id:actor.id,event:{id:523,event_name:'Miks weekend fixture'}},error:null};
                    throw new Error('Unexpected RPC '+name);
                },
                from:table=>{const query={then(resolve,reject){
                        const data = table === 'organisation_members' && hasOrganisation
                            ? [{ role: 'owner', organisation_id: organisation.id, organisations: organisation }]
                            : [];
                        return Promise.resolve({data,error:null}).then(resolve,reject);
                    },
                    single:async()=>liveAssignment
                        ? {data:{role:'custom',allowed_tabs:['event-mgmt'],module_permissions:{'event-mgmt':{allowedEvents:[523]}}},error:null}
                        : {data:null,error:{code:'PGRST116'}},
                    maybeSingle:async()=>({data:null,error:null})};
                    for(const method of ['select','ilike','eq','in','order','limit'])query[method]=()=>query;return query;}
            };` : path === 'notifications' ? 'export const useAdminFeedNotifications=()=>({notifications:[]});' : path === 'finance' ? 'import React from "react";export default function Finance({allowedEvents,onStartRehearsal}){return React.createElement("div",null,"Live event manager fixture: "+allowedEvents.join(","),onStartRehearsal&&React.createElement("button",{onClick:()=>onStartRehearsal(523)},"Start private rehearsal"));}' : path === 'organisation' ? 'import React from "react";export default function Organisation({permissions,initialView}){return React.createElement("div",null,permissions.org?.name+" / "+permissions.orgRole+" / "+initialView);}' : 'export default function Component(){return null;}' }));
    } }],
});

for (const mode of ['impersonated', 'direct', 'outsider', 'rehearsal-only', 'org-only', 'unavailable']) test(`private rehearsal access: ${mode}`, async () => {
    const html = `<!doctype html><html><body><div id="root"></div><script>${bundle.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script></body></html>`;
    const server = createServer((request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end(request.url.startsWith('/private-draw-rehearsal/') ? '<!doctype html><html><body>Isolated frame fixture</body></html>' : html);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        // Hosted Linux runners restrict Chrome's user namespaces; this browser
        // only opens the local mocked fixture above.
        browser = await puppeteer.launch({ headless: true, args: process.env.CI ? ['--no-sandbox'] : [] });
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const enterThroughOrg = ['direct', 'org-only', 'unavailable'].includes(mode);
        const hasLiveAssignment = !['rehearsal-only', 'org-only'].includes(mode);
        const canRehearse = !['outsider', 'unavailable'].includes(mode);
        const route = enterThroughOrg ? 'tab=organisations&view=host' : 'tab=event-mgmt';
        await page.goto(`http://127.0.0.1:${server.address().port}/legacy-admin?${route}&mode=${mode}`);
        if (enterThroughOrg) {
            await page.waitForFunction(() => document.body.innerText.includes('10by20 Events / owner / host'));
            const eventManager = await page.waitForFunction(() =>
                [...document.querySelectorAll('aside button')].find(button => button.textContent.trim() === 'Event Manager'));
            await eventManager.asElement().click();
        }

        if (hasLiveAssignment) {
            await page.waitForFunction(() => document.body.innerText.includes('Live event manager fixture: 523'));
        } else {
            await page.waitForSelector('input[type=search]');
            assert.equal(await page.evaluate(() => document.body.innerText.includes('Live event manager fixture')), false);
        }

        if (!canRehearse) {
            const rehearsalControls = await page.evaluate(() =>
                [...document.querySelectorAll('button')].filter(button => /private rehearsal/i.test(button.textContent)).length);
            assert.equal(rehearsalControls, 0);
            const rehearsalCalls = await page.evaluate(() => window.__rehearsalCalls.filter(call => call.name !== 'help_api'));
            assert.deepEqual(rehearsalCalls.map(call => call.name), mode === 'outsider' ? [] : ['can_start_private_draw_rehearsal']);
        } else {
            if (mode === 'direct') {
                const rehearsalTab = await page.waitForFunction(() =>
                    [...document.querySelectorAll('nav[aria-label="Event management sections"] button')]
                        .find(button => button.textContent === 'Private rehearsal'));
                await rehearsalTab.asElement().click();
                await page.waitForSelector('input[type=search]');
            }
            const start = await page.waitForFunction(() => [...document.querySelectorAll('button')].find(button => button.textContent.includes('Start private rehearsal')));
            await start.asElement().click();
            await page.waitForSelector('dialog[open]', { timeout: 3000 });
            await page.waitForSelector('iframe[title="Private event draw workspace"]');
            const calls = await page.evaluate(() => window.__rehearsalCalls);
            assert.equal(calls.filter(call => call.name === 'private_draw_rehearsal_snapshot').length, 1);
            assert.equal(calls.find(call => call.name === 'private_draw_rehearsal_snapshot').actor, mode === 'impersonated' ? 'markstillerman@gmail.com' : 'greggogoski@gmail.com');
            assert.deepEqual(calls.find(call => call.name === 'private_draw_rehearsal_snapshot').args, { p_event_id: 523 });
            assert.ok(calls.every(call => ['can_start_private_draw_rehearsal', 'list_private_draw_rehearsal_events', 'private_draw_rehearsal_snapshot', 'help_api'].includes(call.name)));
        }
        // The real Event Manager also polls the read-only Help unread count.
        const helpCalls = await page.evaluate(() => window.__rehearsalCalls.filter(call => call.name === 'help_api'));
        for (const call of helpCalls) assert.deepEqual(call.args, { p_action: 'inbox', p_data: { countsOnly: true } });
        assert.deepEqual(errors, []);
    } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
});
