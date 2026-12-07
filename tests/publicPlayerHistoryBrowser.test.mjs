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
            player={{id:34,name:'Fixture Profile',gender:'men',rankedin_id:'R000000034',rankings:window.storedRankings}} userEmail="viewer@example.invalid" onClose={()=>{}} />);
    ` }, bundle: true, write: false, jsx: 'automatic', plugins: [{ name: 'offline-player-history', setup(builder) {
        const mocks = {
            '../supabaseClient': `export const supabase={rpc:async(name,args)=>{
                window.archiveCalls.push([name,args]);
                if (name === 'get_public_native_sapa_main_ranking_player') {
                    return window.nativeStandings ? {data:window.nativeStandings} : {data:null,error:{code:'PGRST202'}};
                }
                if (name === 'get_public_native_circuit_ranking_player') {
                    return window.circuitStandings ? {data:window.circuitStandings} : {data:null,error:{code:'PGRST202'}};
                }
                if (name === 'get_public_player_upcoming_fixtures') {
                    return window.historyReceipt.playerId === 34
                        ? {data:{playerId:'34',fixtures:[]}}
                        : {data:null,error:{code:'PGRST202'}};
                }
                if (['get_public_player_competition_results', 'get_public_player_completed_matches'].includes(name)) return {data:null,error:{code:'PGRST202'}};
                return {data:window.historyReceipt};
            }};`,
            '../hooks/useRankedin': `const getPlayerMatches=async(id,past)=>{
                window.providerCalls.push([id,past]);return past?[{ChallengeId:93,Info:{EventName:'Legacy History Fixture',Challenger:{Name:'Legacy Player'}}}]:[];
            }; const getPlayerEventsAsync=async()=>[]; export const useRankedin=()=>({getPlayerMatches,getPlayerEventsAsync});`,
            '../hooks/useLivePlayerRankings': `export default (player, enabled) => {
                if (enabled) window.refreshedRankings = player.rankings;
                return {rankings:player.rankings};
            };`,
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
                    ['get_public_native_sapa_main_ranking_player', { p_player_id: '34' }],
                    ['get_public_native_circuit_ranking_player', { p_player_id: '34' }],
                    ['get_public_player_upcoming_fixtures', { p_player_id: '34' }],
                    ['get_public_player_competition_results', { p_player_id: '34' }],
                    ['get_public_player_rankedin_match_history', { p_player_id: 34, p_rankedin_id: 'R000000034', p_offset: 0, p_limit: 100 }],
                    ['get_public_player_completed_matches', { p_player_id: '34' }],
                ]);
                assert.equal(await page.evaluate(() => window.providerCalls.some(([, past]) => past)), testCase.pastFetched);
            } finally { await page.close(); }
        });
    }

    await t.test('current published standings stay separate from saved historical results', async () => {
        const page = await browser.newPage();
        try {
            await page.setContent('<main id="root"></main>');
            await page.evaluate(() => {
                window.archiveCalls = [];
                window.providerCalls = [];
                window.nativeStandings = { men: { edition:'2026-12-01', row:{playerId:'34',name:'Fixture Profile',rank:7,points:280,change:0} }, women:null };
                window.circuitStandings = {
                    'broll-men': { edition:'2026-12-02', row:{playerId:'34',name:'Fixture Profile',rank:3,points:455,change:1} },
                    'broll-women': null, 'grand-tour-men-35': null, 'grand-tour-men-40': { edition:'2026-12-02', row:null },
                    'grand-tour-men-45': null, 'grand-tour-men-50': null, 'grand-tour-men-55': null,
                };
                window.storedRankings = [{ org:'SAPA', ranking_id:15809, age_group:'Men-Main', age_group_id:82, ranking_type:3,
                    match_type:'Doubles', rank:19, points:120, details:[{name:'Saved tournament', date:'2026-11-12', points:120, place:'1'}] },
                { org:'Broll Pro Tour', age_group:'Men-Main', match_type:'Men-Doubles', rank:18, points:121 },
                { org:'SA Grand Tour', ranking_id:16482, age_group:'Men Over 40', age_group_id:3, ranking_type:3,
                    match_type:'Men-Doubles', rank:9, points:315 }];
            });
            await page.addScriptTag({ content: bundle });
            const published = '[aria-label="Published SAPA Main standings"]';
            await page.waitForSelector(published);
            assert.match(await page.$eval(published, node => node.textContent), /Published by 4M.*#7.*280/);
            const circuit = '[aria-label="Published circuit standings"]';
            assert.match(await page.$eval(circuit, node => node.textContent), /Broll Pro Tour.*Published by 4M.*#3.*455/);
            assert.match(await page.$eval(circuit, node => node.textContent), /SA Grand Tour · Men Over 40.*No standing in this edition/);
            await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.textContent.trim() === 'Rankings').click());
            await page.waitForFunction(() => document.body.textContent.includes('Previous ranking and event results'), { polling: 50 });
            assert.deepEqual(await page.evaluate(() => window.refreshedRankings), []);
            assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
            assert.deepEqual(await page.evaluate(() => window.archiveCalls), [
                ['get_public_native_sapa_main_ranking_player', { p_player_id: '34' }],
                ['get_public_native_circuit_ranking_player', { p_player_id: '34' }],
            ]);
        } finally { await page.close(); }
    });
});
