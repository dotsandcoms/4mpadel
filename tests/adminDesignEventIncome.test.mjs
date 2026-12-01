import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { buildEventFinanceWorkbook } from '../src/utils/eventFinanceExport.js';

const fixtures = `
const {mode,calls}=window.fixture;
const actor={id:'fixture',email:'operator@example.invalid'};
const payout=mode==='payout';
const event={id:73,event_name:'Synthetic tournament',is_manual:true,organisation_id:'fixture-org',club_id:null,
  start_date:'2026-08-01',end_date:'2026-08-01',organiser_name:'Fixture organiser',entry_fee:600,
  organiser_interim_payments:payout?[{id:'interim-1',amount:100,status:'completed'}]:[]};
const entry={id:'reg-1',event_id:73,full_name:'Fixture player',email:'player@example.invalid',division:'Open',division_id:'open',
  status:'registered',payment_status:mode==='missing-refund'?'refunded':'paid',created_at:'2026-07-30T00:00:00Z'};
const payment={id:'pay-1',event_id:73,reference:'MANUAL-ADMIN-reg-1',status:'success',payment_method:'eft',
  payment_type:'event_entry_fee',is_test:false,amount:600,created_at:'2026-07-30T00:00:00Z',
  metadata:{registration_id:entry.id,source:'manual_event_admin',...(payout?{collection_recipient:'4m'}:{})}};
const extraEntry=(id, fields)=>({...entry,id,full_name:id,email:id+'@example.invalid',...fields});
const extraPayment=(id, fields)=>({...payment,id:'pay-'+id,reference:'MANUAL-ADMIN-'+id,
  metadata:{...payment.metadata,registration_id:id,...fields}});
const data={events:[event],registrations:[entry],payments:[payment],divisions:[{id:'open',event_id:73,name:'Open',entry_fee:600}],licenses:[]};
const refunds=[];
if(payout){
  data.registrations.push(extraEntry('pending',{payment_status:'pending'}),extraEntry('complimentary'),
    extraEntry('direct'),extraEntry('withdrawn',{status:'withdrawn'}));
  data.payments.push({...extraPayment('complimentary',{comp_entry:true}),amount:0},
    extraPayment('direct',{collection_recipient:'organiser'}),extraPayment('withdrawn',{collection_recipient:'organiser'}));
  refunds.push({id:'refund-1',event_registration_id:'withdrawn',payment_id:'pay-withdrawn',amount:100,status:'processed',
    metadata:{cover_type:'entry',refund_funded_by:'4m'}});
}
const matches=(row,filters)=>filters.every(([key,values])=>values.includes(row[key]));
export const client={
 auth:{async getUser(){return {data:{user:actor}}}},
 from(name){
   const filters=[];
   return {select(){return this},eq(key,value){filters.push([key,[value]]);return this},in(key,values){filters.push([key,values]);return this},
     order(){return this},abortSignal(){return this},range(){return this},
     async single(){calls.push(['record',name,filters]);return {data:name==='calendar'&&matches(event,filters)?event:null}},
     then(resolve,reject){calls.push(['table',name,filters]);return Promise.resolve({data:name==='payment_refunds'?refunds.filter(row=>matches(row,filters)):[]}).then(resolve,reject)},
   };
 },
 rpc(name,args){
   calls.push([name,args]);
   const mapping={can_manage_event:mode!=='blocked',is_super_admin:mode!=='org'&&mode!=='foreign',is_organisation_admin:mode==='org',
     event_finance_overview_source:data, account_is_active:true};
   const promise=Promise.resolve({data:mapping[name]});
   promise.abortSignal=()=>promise;
   return promise;
 },
 functions:{async invoke(name,args){
   calls.push([name,args.body]);
   if(mode==='gateway-error')return {error:{message:'Gateway unavailable'}};
   return {data:{next_offset:null,unresolved:[]}};
 }}
};
`;
let browser, bundle;
before(async () => {
    const result = await build({
        stdin: { contents: `
            import { createRoot } from 'react-dom/client';
            import EventIncomeStatement from './src/pages/admin-preview/EventIncomeStatement.jsx';
            import { client } from 'statement-fixture';
            const scopeId=window.fixture.mode==='org'?'org:fixture-org':window.fixture.mode==='foreign'?'org:other-org':'all';
            createRoot(document.getElementById('root')).render(<EventIncomeStatement eventId={73} client={client}
              session={{user:{id:'fixture'}}} scopeId={scopeId} onRequestPayout={()=>{ window.fixture.payoutClicks++; }}
              download={async(payload,{isCurrent})=>{if(isCurrent())window.fixture.downloads.push(payload)}}/>);
        `, resolveDir: process.cwd(), loader: 'jsx' },
        write: false, bundle: true, format: 'iife', jsx: 'automatic', logLevel: 'silent',
        plugins: [{ name: 'statement-fixture', setup(build) {
            build.onResolve({ filter: /^statement-fixture$/ }, () => ({ path: 'synthetic', namespace: 'statement' }));
            build.onLoad({ filter: /.*/, namespace: 'statement' }, () => ({ contents: fixtures }));
        } }],
    });
    bundle = result.outputFiles[0].text;
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); });

async function withPage(mode, run) {
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    try {
        await page.setContent('<main id="root"></main>');
        await page.evaluate(mode => { window.fixture={mode,calls:[],downloads:[],payoutClicks:0}; }, mode);
        await page.addScriptTag({ content:bundle });
        await run(page);
    } catch (error) {
        error.message += '\nSynthetic screen: ' + await page.evaluate(() => document.body.innerText);
        throw error;
    } finally { await page.close(); }
}
const desk = page => page.evaluate(() => window.fixture);
const text = (page, value) => page.waitForFunction(value=>document.body.innerText.includes(value), {}, value);
async function click(page, label) {
    await page.waitForFunction(label=>[...document.querySelectorAll('button')].some(node=>node.textContent.trim() === label && !node.disabled), {}, label);
    await page.evaluate(label=>[...document.querySelectorAll('button')].find(node=>node.textContent.trim() === label && !node.disabled).click(), label);
}

test('platform uses both current Excel variants with receipt verification, issue reporting and workbook sheets', async () => {
    await withPage('platform', async page => {
        await text(page,'Confirm who received MANUAL-ADMIN-reg-1');
        await click(page, 'Open payout requests');
        assert.equal((await desk(page)).payoutClicks, 1);
        await click(page,'Export Excel');
        assert.equal((await desk(page)).calls.some(([name])=>name==='event-cash-receipts'),false);
        await click(page,'Full Event Report');
        await text(page,'Full Event Report downloaded.');
        await click(page,'Export Excel'); await click(page,'Organisers Consolidated Event Report');
        await text(page,'Organisers Consolidated Event Report downloaded.');
        const { calls, downloads } = await desk(page);
        assert.deepEqual(calls.filter(([name])=>name==='event-cash-receipts').map(([, args])=>args),
            Array.from({length:2},()=>({event_id:73,verify_all:true,verify_refunds:true,offset:0})));
        assert.deepEqual(downloads.map(download=>download.reportType),['full','organiser']);
        const fullSheets = buildEventFinanceWorkbook(downloads[0]).worksheets.map(sheet=>sheet.name);
        const orgSheets = buildEventFinanceWorkbook(downloads[1]).worksheets.map(sheet=>sheet.name);
        assert.ok(fullSheets.includes('Payments ledger') && fullSheets.includes('Refunds ledger'));
        assert.ok(orgSheets.includes('4M receipts') && !orgSheets.includes('Payments ledger'));
        assert.ok(downloads[0].summary.some(row=>row.note?.includes('Confirm who received')));
        assert.equal(downloads[1].payments.length,0);
    });
});
test('organisation owners get only their own consolidated event report', async () => {
    await withPage('org', async page => {
        await click(page,'Export Excel'); await text(page,'Organisers Consolidated Event Report');
        assert.equal(await page.evaluate(()=>[...document.querySelectorAll('button')].some(node=>node.textContent.trim()==='Full Event Report')),false);
        await click(page,'Organisers Consolidated Event Report'); await text(page,'Organisers Consolidated Event Report downloaded.');
        const { calls, downloads } = await desk(page);
        assert.ok(calls.some(([name,args])=>name==='is_organisation_admin' && args.p_organisation_id==='fixture-org'));
        assert.deepEqual(downloads.map(download=>download.reportType),['organiser']);
    });
    await withPage('foreign', async page => {
        await text(page,'Income statement unavailable');
        assert.equal((await desk(page)).calls.some(([name])=>name==='event_finance_overview_source'),false);
    });
});
test('the payout calculation excludes outstanding and complimentary entries and agrees with both workbooks', async () => {
    await withPage('payout', async page => {
        await text(page, 'Outstanding entry fees (excluded)');
        const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
        const payoutRows = await page.$$eval('dl[aria-label="Payout calculation"] > div', rows => rows.map(row =>
            [row.querySelector('dt').textContent, row.querySelector('dd').textContent]));
        assert.deepEqual(payoutRows, [
            ['Paid to 4M', currency.format(600)], ['4M fee (5% of payments to 4M)', currency.format(-30)],
            ['Refund funding adjustment', currency.format(-100)], ['Already paid to organiser', currency.format(-100)],
            ['Balance due from 4M', currency.format(370)],
        ]);
        const complimentary = await page.$$eval('dt', rows => rows.find(row => row.textContent === 'Complimentary entries')?.nextElementSibling.textContent);
        assert.equal(complimentary, '1');
        for (const label of ['Full Event Report', 'Organisers Consolidated Event Report']) {
            await click(page, 'Export Excel');
            await click(page, label);
            await text(page, label + ' downloaded.');
        }
        const { downloads } = await desk(page);
        for (const payload of downloads) {
            const rows = new Map();
            buildEventFinanceWorkbook(payload).getWorksheet('Summary').eachRow(row => rows.set(row.getCell(1).value, row));
            assert.equal(rows.get('Outstanding entry fees (excluded)').getCell(3).result, 600);
            assert.equal(rows.get('Complimentary entries').getCell(2).result, 1);
            assert.equal(rows.get('Paid direct to organiser').getCell(3).result, 600);
            assert.equal(rows.get('Amount due to organiser').getCell(3).result, 370);
        }
    });
});
test('missing refunds and incomplete gateway checks cannot produce a workbook', async () => {
    await withPage('missing-refund', async page => {
        await text(page,'Refund records are missing for a refunded entry.');
        assert.equal(await page.evaluate(()=>[...document.querySelectorAll('button')].some(node=>node.textContent.trim()==='Export Excel')),false);
        assert.equal((await desk(page)).downloads.length,0);
    });
    await withPage('gateway-error', async page => {
        await click(page,'Export Excel'); await click(page,'Full Event Report');
        await text(page,'Payment verification is incomplete.');
        assert.equal((await desk(page)).downloads.length,0);
    });
});
