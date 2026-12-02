import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const ranking = {org:'SAPA ranking',ranking_id:15809,ranking_type:3,age_group:'Men - Main',age_group_id:82,
    ranking_participant_id:201351,points:100,rank:9,details:[{name:'Local fallback detail',points:100}]};
const player = {id:42,name:'Exact Fixture Player',rankedin_id:'R000258011',rankings:[ranking]};
const board = {name:player.name,id:'201351',rankingParticipantId:'201351',rankedinId:'R000258011',rankingType:3,ageGroup:82,rawRank:9,points:100};
const best = {date:'2026-11-01',name:'Verified Counted Major',class:'Open',place:'1',event_type:'tournament',points:300,eventId:'77'};
const all = [best,
    {date:'2026-10-25',name:'Verified Uncounted Silver',class:'Advanced',place:'1',event_type:'tournament',points:200,eventId:'66'},
    {date:'2026-10-12',name:'Verified League Contribution',class:'Open',place:'1',event_type:'team league',points:30},
    {date:'2026-09-01',name:'Verified Early Exit',class:'Open',place:'R16',event_type:'tournament',points:0},
];
const edition = {version:1,coverage:'complete-provider-feed',edition:'2026-11-30',providerId:'R000258011',participantId:'201351',organisationId:'15809',
    ageGroup:82,rankingType:3,rank:4,points:300,bestCount:1,allCount:all.length,best8:[best],allResults:all};

test('web player ranking views keep points, history and trophy results on the verified edition', async t => {
    const bundle = await build({
        stdin: { loader:'jsx', resolveDir:process.cwd(), contents:`
            import { createRoot } from 'react-dom/client';
            import RankingDetailsModal from './src/components/RankingDetailsModal.jsx';
            import useLivePlayerRankings from './src/hooks/useLivePlayerRankings.js';

            const {mode,player,board,edition} = window.scenario;
            window.archiveReads=[];
            window.providerReads=[];
            window.mockClient={
                async rpc(name,args){
                    window.archiveReads.push([name,args]);
                    if(mode==='empty') return {data:null};
                    if(mode==='denied') return {data:null,error:{code:'42501'}};
                    return {data:edition};
                },
                from(){ const query={select(){return query;},order(){return query;},range(){return query;},
                    then(resolve,reject){return Promise.resolve({data:[{rankedin_id:77,sapa_status:'Major'},{rankedin_id:66,sapa_status:'Silver'}]}).then(resolve,reject);}};
                    return query;
                },
            };
            window.fetch=async url=>{
                window.providerReads.push(String(url));
                return {ok:true,json:async()=>({ParticipantWithPoints:{Participant:{Id:201351},ParticipantPoints:{AgeGroup:82,Points:100,Standing:9},
                    EventPoints:{Payload:[{EventName:'Provider Fallback Detail',EventPoint:{Date:'11/11/2026',Points:100,Standing:1,EventType:4}}]}}})};
            };
            function ProfileBreakdown(){
                const {rankings,error}=useLivePlayerRankings(player,true);
                return <output>{error?'Error':''}{JSON.stringify(rankings)}</output>;
            }
            const record = mode==='standings-only' ? {name:board.name,id:board.id} : player;
            createRoot(document.getElementById('root')).render(mode==='profile' ? <ProfileBreakdown/> :
                <RankingDetailsModal player={board} playerRecord={record} selectedOrgId={15809} ageGroup={82} categoryLabel="Men" onClose={()=>{}}/>);
        `},
        bundle:true, write:false, outfile:'fixture.js', jsx:'automatic',
        plugins:[{name:'verified-player-results',setup(builder){
            builder.onResolve({filter:/(?:\/supabaseClient|framer-motion)$/},({path})=>({path,namespace:'fixture'}));
            builder.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({loader:'jsx',resolveDir:process.cwd(),contents:path==='framer-motion'
                ? 'export const AnimatePresence=({children})=>children; export const motion={div:({initial,animate,exit,transition,layoutId,...props})=><div {...props}/>};'
                : 'export const supabase=new Proxy({}, { get: (_,key)=>window.mockClient[key] });'}));
        }}],
    });
    const browser = await puppeteer.launch({headless:true,args:['--no-sandbox']});
    t.after(() => browser.close());
    async function withPage(mode, assertions){
        const page=await browser.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror',error=>console.error(mode,error.message));
        try{
            await page.setRequestInterception(true);
            page.on('request', request=>request.url()==='http://fixture.invalid/' ? request.respond({contentType:'text/html',body:'<main id="root"></main>'}) : request.abort());
            await page.goto('http://fixture.invalid/');
            await page.evaluate(scenario=>{window.scenario=scenario;},{mode,player,board,edition});
            await page.addScriptTag({content:bundle.outputFiles[0].text});
            await assertions(page);
        }finally{await page.close();}
    }
    const text = (page, selector, value)=>page.waitForFunction((selector,value)=>
        [...document.querySelectorAll(selector)].some(node=>node.textContent.includes(value)),{polling:50},selector,value);
    const click = (page,label)=>page.evaluate(label=>[...document.querySelectorAll('button')].find(node=>node.textContent.trim()===label).click(),label);
    const request = playerId => [['get_public_player_ranking_results',{
        p_provider_id:'R000258011',p_participant_id:'201351',p_organisation_id:'15809',p_age_group:82,p_ranking_type:3,p_player_id:playerId,
    }]];
    const reads = page=>page.evaluate(()=>({archive:window.archiveReads,provider:window.providerReads}));

    await t.test('the public modal uses one linked read for Best 8, all results and trophies',()=>withPage('linked',async page=>{
        await text(page,'main','Verified Counted Major');
        await text(page,'main','Tournament Wins');
        assert.equal(await page.$eval('time[datetime="2026-11-30"]',node=>node.textContent),'30 Nov 2026');
        assert.match(await page.$eval('main',node=>node.textContent),/Major 1.*Silver 1/);
        assert.doesNotMatch(await page.$eval('main',node=>node.textContent),/Verified Uncounted Silver|Verified League Contribution|Other 1/);
        await click(page,'All');
        await text(page,'main','Verified Uncounted Silver');
        await click(page,'Tournament Results');
        await text(page,'tbody tr','Verified Early Exit');
        assert.match(await page.$eval('tbody tr:last-child',node=>node.textContent),/R16/);
        assert.equal((await page.$$('tbody tr')).length,4);
        assert.deepEqual(await reads(page),{archive:request('42'),provider:[]});
    }));

    await t.test('certified standings can read without treating a participant as a local player',()=>withPage('standings-only',async page=>{
        await text(page,'main','Verified Counted Major');
        await text(page,'main','Tournament Wins');
        assert.deepEqual(await reads(page),{archive:request(null),provider:[]});
    }));

    await t.test('profile rankings use verified points while only unavailable coverage falls back',async()=>{
        await withPage('profile',async page=>{
            await text(page,'output','Verified Counted Major');
            const [row]=JSON.parse(await page.$eval('output',node=>node.textContent));
            assert.equal(row.verifiedResultEdition,'2026-11-30');
            assert.equal(row.points,300);
            assert.deepEqual(await reads(page),{archive:request('42'),provider:[]});
        });
        await withPage('empty',async page=>{
            await text(page,'main','Provider Fallback Detail');
            const evidence=await reads(page);
            assert.deepEqual(evidence.archive,request('42'));
            assert.deepEqual(evidence.provider.map(url=>new URL(url).searchParams.get('showAll')).sort(),['false','true']);
            assert.equal(await page.$('time'),null);
        });
        await withPage('denied',async page=>{
            await text(page,'[role=alert]','Could not refresh results');
            assert.deepEqual(await reads(page),{archive:request('42'),provider:[]});
        });
    });
});
