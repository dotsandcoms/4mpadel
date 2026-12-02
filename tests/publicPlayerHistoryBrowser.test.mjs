import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('the public player modal shows archived scores and keeps an exact compatibility fallback', async t => {
    const fixture = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import PlayerModal from './src/components/PlayerModal.jsx';
        createRoot(document.getElementById('root')).render(<PlayerModal
            player={{id:34,name:'Fixture Profile',rankedin_id:'R000000034'}} userEmail="viewer@example.invalid" onClose={()=>{}} />);
    ` }, bundle: true, write: false, jsx: 'automatic', plugins: [{ name: 'offline-player-history', setup(builder) {
        const mocks = {
            '../supabaseClient': `export const supabase={rpc:async(name,args)=>{
                window.archiveCalls.push([name,args]);
                if (name === 'get_public_player_upcoming_fixtures') {
                    return window.historyReceipt.playerId === 34
                        ? {data:{playerId:'34',fixtures:[]}}
                        : {data:null,error:{code:'PGRST202'}};
                }
                return {data:window.historyReceipt};
            }};`,
            '../hooks/useRankedin': `const getPlayerMatches=async(id,past)=>{
                window.providerCalls.push([id,past]);return past?[{ChallengeId:93,Info:{EventName:'Legacy History Fixture',Challenger:{Name:'Legacy Player'}}}]:[];
            }; const getPlayerEventsAsync=async()=>[]; export const useRankedin=()=>({getPlayerMatches,getPlayerEventsAsync});`,
            '../hooks/useLivePlayerRankings': 'export default ()=>({rankings:[]});',
            'framer-motion': `import {createElement} from 'react';
                export const AnimatePresence=({children})=>children;
                export const motion=new Proxy({}, {get:(_,tag)=>({initial,animate,exit,transition,layoutId,whileHover,whileTap,...props})=>createElement(tag,props)});`,
        };
        builder.onResolve({ filter: /(?:supabaseClient|useRankedin|useLivePlayerRankings|^framer-motion)$/ }, args => ({ path: args.path, namespace: 'profile-fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'profile-fixture' }, args => ({ contents: mocks[args.path], resolveDir: process.cwd() }));
    } }] });

    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const bundle = fixture.outputFiles[0].text;
    const mockMatch = { ChallengeId: '50', Info: { EventName: 'Archived History Fixture', Date: '01/11/2026 16:00',
        Challenger: { Name: 'Fixture Profile', IsWinner: true }, Challenged: { Name: 'Archive Opponent', IsWinner: false }, IsWinner: true },
        Score: { Score: [{ Score1: 6, Score2: 4 }] } };
    for (const testCase of [{ receiptId: 34, expected: 'Archived History Fixture', pastFetched: false },
        { receiptId: 35, expected: 'Legacy History Fixture', pastFetched: true }]) {
        await t.test(testCase.expected, async () => {
            const page = await browser.newPage();
            try {
                await page.setContent('<main id="root"></main>');
                await page.evaluate((match, playerId) => {
                    window.archiveCalls = [];
                    window.providerCalls = [];
                    window.historyReceipt = { source: 'archive', coverage: 'complete-provider-feed', playerId,
                        rankedinId: 'R000000034', snapshotId: '00000000-0000-4000-8000-000000000001', updatedAt: '2026-11-30T20:00:00Z', total: 1, matches: [match] };
                }, mockMatch, testCase.receiptId);
                await page.addScriptTag({ content: bundle });
                await page.waitForFunction(() => [...document.querySelectorAll('button')].some(node => node.textContent.trim() === 'Matches'), { polling: 50 });
                await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.textContent.trim() === 'Matches').click());
                await page.waitForFunction(() => [...document.querySelectorAll('button')].some(node => node.textContent.trim() === 'Past (1)'), { polling: 50 });
                await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.textContent.trim() === 'Past (1)').click());
                await page.waitForFunction(name => document.body.textContent.includes(name), { polling: 50 }, testCase.expected);
                assert.deepEqual(await page.evaluate(() => window.archiveCalls), [
                    ['get_public_player_upcoming_fixtures', { p_player_id: '34' }],
                    ['get_public_player_rankedin_match_history', { p_player_id: 34, p_rankedin_id: 'R000000034', p_offset: 0, p_limit: 100 }],
                ]);
                assert.equal(await page.evaluate(() => window.providerCalls.some(([, past]) => past)), testCase.pastFetched);
            } finally { await page.close(); }
        });
    }
});
