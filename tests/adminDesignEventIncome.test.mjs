import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { buildEventFinanceWorkbook } from '../src/utils/eventFinanceExport.js';

const fixtures = `
const {mode,calls}=window.fixture;
const actor={id:'60000000-0000-0000-0000-000000000001',email:'operator@example.invalid'};
const payout=mode==='payout';
const legacy=mode.startsWith('legacy');
const unlinked=mode.startsWith('unlinked');
const organisation=['org','legacy-org','checkout-org'].includes(mode);
const savedRequest={id:'request-payout',request_id:'completed-request',amount:10,paid_at:'2026-08-01',note:'Completed 4M payout request'};
const event={id:73,event_name:'Synthetic tournament',is_manual:true,organisation_id:unlinked?null:'fixture-org',club_id:null,
  start_date:'2026-08-01',end_date:'2026-08-01',organiser_name:'Fixture organiser',entry_fee:600,
  organiser_interim_payments:unlinked?[savedRequest]:payout?[{id:'interim-1',amount:100,status:'completed'}]:[]};
const entry={id:'reg-1',event_id:73,full_name:'Fixture player',email:'player@example.invalid',division:'Open',division_id:'open',
  status:'registered',payment_status:mode==='missing-refund'?'refunded':'paid',created_at:'2026-07-30T00:00:00Z'};
const payment={id:'pay-1',event_id:73,reference:'MANUAL-ADMIN-reg-1',status:'success',payment_method:'eft',
  payment_type:'event_entry_fee',is_test:false,amount:600,created_at:'2026-07-30T00:00:00Z',
  metadata:{registration_id:entry.id,source:'manual_event_admin',...(payout||unlinked?{collection_recipient:'4m'}:{})}};
if(legacy){
  entry.id='20000000-0000-0000-0000-000000000001';
  payment.id='40000000-0000-0000-0000-000000000001';
  payment.reference='EFT-OLDER-RECEIPT';
  payment.metadata=JSON.stringify({source:'legacy_eft',note:'Previous note',payer:'fixture-payer',email:entry.email,division:entry.division});
  if(mode==='legacy-gateway')payment.metadata=JSON.stringify({...JSON.parse(payment.metadata),paystack_ref:'T12345678901'});
  if(mode==='legacy-license')payment.metadata=JSON.stringify({...JSON.parse(payment.metadata),covers:[{type:'entry'},{type:'license'}]});
}
const extraEntry=(id, fields)=>({...entry,id,full_name:id,email:id+'@example.invalid',...fields});
const extraPayment=(id, fields)=>({...payment,id:'pay-'+id,reference:'MANUAL-ADMIN-'+id,
  metadata:{...payment.metadata,registration_id:id,...fields}});
const data={events:[event],registrations:[entry],payments:[payment],divisions:[{id:'open',event_id:73,name:'Open',entry_fee:600}],licenses:[]};
const refunds=[];
if (mode.startsWith('checkout')) {
  const checkout=(id,status,amount,ageMs,is_test=false)=>({
    ...payment,id,reference:'CHECKOUT-'+id,status,amount,is_test,payment_method:'paystack',metadata:{},
    created_at:new Date(Date.now()-ageMs).toISOString(),
  });
  data.payments.push(checkout('active','processing',250.5,1000),checkout('older','processing',75,3600001),
    checkout('future','processing',900,-60000),
    checkout('abandoned-first','abandoned',100,90000000),checkout('abandoned-second','abandoned',200,91000000),
    checkout('pending','pending',50,1000),checkout('test','abandoned',2000,91000000,true));
  if (mode==='checkout-wrong-event') data.payments[1].event_id = 74;
}
if (mode==='legacy-refund') refunds.push({id:'refund-legacy',payment_id:payment.id,event_registration_id:entry.id,
  paystack_reference:payment.reference,status:'pending',amount:50,metadata:{cover_type:'entry'}});
if(payout){
  data.registrations.push(extraEntry('pending',{payment_status:'pending'}),extraEntry('complimentary'),
    extraEntry('direct'),extraEntry('withdrawn',{status:'withdrawn'}));
  data.payments.push({...extraPayment('complimentary',{comp_entry:true}),amount:0},
    extraPayment('direct',{collection_recipient:'organiser'}),extraPayment('withdrawn',{collection_recipient:'organiser'}));
  refunds.push({id:'refund-1',event_registration_id:'withdrawn',payment_id:'pay-withdrawn',amount:100,status:'processed',
    metadata:{cover_type:'entry',refund_funded_by:'4m'}});
}
const matches=(row,filters)=>filters.every(([key,values])=>values.includes(row[key])
  || key==='organiser_interim_payments'&&values.includes(JSON.stringify(row[key])));
export const client={
 auth:{async getUser(){return {data:{user:actor}}}},
 from(name){
   const filters=[];
   let update;
   return {select(){return this},eq(key,value){filters.push([key,[value]]);return this},in(key,values){filters.push([key,values]);return this},
     is(key,value){filters.push([key,[value]]);return this},update(values){update=values;return this},
     order(){return this},abortSignal(){return this},range(){return this},
     async single(){calls.push(['record',name,filters]);return {data:name==='calendar'&&matches(event,filters)?event:null}},
     async maybeSingle(){
       const row = { ...event, ...(window.fixture.concurrent ? {
         organiser_interim_payments: [...event.organiser_interim_payments,{ id:'concurrent-payment',amount:20 }],
       } : {}), ...(update&&window.fixture.orgLinked ? { organisation_id:'new-org' } : {}) };
       if (!matches(row,filters)) return {data:null};
       if (update) { calls.push(['update',name,filters,update]); Object.assign(event,update); }
       return {data:update?event:row};
     },
     then(resolve,reject){calls.push(['table',name,filters]);return Promise.resolve({data:name==='payment_refunds'?refunds.filter(row=>matches(row,filters)):[]}).then(resolve,reject)},
   };
 },
 rpc(name,args){
   calls.push([name,args]);
   const mapping={can_manage_event:mode!=='blocked',is_super_admin:!organisation&&mode!=='foreign'&&!window.fixture.revoked,is_organisation_admin:organisation,
     event_finance_overview_source:data, account_is_active:!window.fixture.inactive};
   let result={data:mapping[name]};
   if(name==='admin_correct_event_receipt_recipient'){
     if(mode==='legacy-stale')result={error:{code:'40001',message:'The receipt changed. Reopen it before saving.'}};
     else {
       payment.metadata={...JSON.parse(payment.metadata),collection_recipient:args.p_recipient,note:args.p_note,payment_note:args.p_note};
       result={data:{eventId:73,paymentId:payment.id,recipient:args.p_recipient,note:args.p_note}};
     }
   }
   const promise=Promise.resolve(result);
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
            const scopeId=['org','legacy-org','checkout-org'].includes(window.fixture.mode)?'org:fixture-org':window.fixture.mode==='foreign'?'org:other-org':'all';
            createRoot(document.getElementById('root')).render(<EventIncomeStatement eventId={73} client={client}
              session={{user:{id:'60000000-0000-0000-0000-000000000001'}}} scopeId={scopeId} canManagePayments
              onRequestPayout={()=>{ window.fixture.payoutClicks++; }}
              download={async(payload,{isCurrent})=>{if(isCurrent())window.fixture.downloads.push(payload)}}/>);
        `, resolveDir: process.cwd(), loader: 'jsx' },
        write: false, bundle: true, format: 'iife', jsx: 'automatic', logLevel: 'silent', loader: { '.css': 'empty' },
        plugins: [{ name: 'statement-fixture', setup(build) {
            build.onResolve({ filter: /^statement-fixture$/ }, () => ({ path: 'synthetic', namespace: 'statement' }));
            build.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'supabase', namespace: 'statement' }));
            build.onLoad({ filter: /.*/, namespace: 'statement' }, ({ path }) => ({
                contents: path === 'synthetic' ? fixtures : 'export const supabase={};export const isSupabaseConfigured=()=>false;',
            }));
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
        if (mode.startsWith('unlinked')) {
            await page.setRequestInterception(true);
            page.on('request', request => request.url() === 'http://localhost/event-income'
                ? request.respond({ contentType: 'text/html', body: '<main id="root"></main>' }) : request.abort());
            await page.goto('http://localhost/event-income');
        } else await page.setContent('<main id="root"></main>');
        await page.evaluate(mode => { window.fixture={mode,calls:[],downloads:[],payoutClicks:0}; }, mode);
        await page.addScriptTag({ content:bundle });
        await run(page);
    } catch (error) {
        error.message += '\nSynthetic screen: ' + await page.evaluate(() => document.body.innerText);
        throw error;
    } finally { await page.close(); }
}
const desk = page => page.evaluate(() => window.fixture);
const text = (page, value) => page.waitForFunction(value=>document.body.innerText.includes(value), { polling: 50 }, value);
async function click(page, label) {
    await page.waitForFunction(label=>[...document.querySelectorAll('button')].some(node=>node.textContent.trim() === label && !node.disabled), { polling: 50 }, label);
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
test('event finance shows recent and abandoned live checkouts outside settlement', async () => {
    const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
    for (const mode of ['checkout', 'checkout-org']) {
        await withPage(mode, async page => {
            const activity = 'section[aria-label="Checkout activity"]';
            await page.waitForSelector(activity);
            assert.deepEqual(await page.$$eval(`${activity} dl > div`, rows => rows.map(row =>
                [row.querySelector('dt').textContent, row.querySelector('dd').textContent])), [
                ['1 active checkout started in the past hour', currency.format(250.5)],
                ['2 abandoned checkouts', currency.format(300)],
            ]);
            assert.equal(await page.$eval('dl[aria-label="Payout calculation"] dd', value => value.textContent), currency.format(0));
            assert.deepEqual((await desk(page)).calls.filter(([name]) => name === 'event_finance_overview_source'), [
                ['event_finance_overview_source', { p_event_ids: [73] }],
            ]);
            assert.equal((await desk(page)).calls.some(([name]) => name === 'update'), false);
            await page.evaluate(() => { window.fixture.inactive = true; });
            await click(page, 'Refresh statement');
            await text(page, 'Income statement unavailable');
            assert.equal(await page.$(activity), null);
        });
    }
    await withPage('checkout-wrong-event', async page => {
        await text(page, 'Current event finance records could not be verified.');
        assert.equal(await page.$('section[aria-label="Checkout activity"]'), null);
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

async function startRecipientReview(page) {
    await click(page, 'Correct recipient');
    await text(page, 'Correct receipt recipient');
    await page.select('dialog select', 'organiser');
    await page.$eval('dialog textarea', input => input.select());
    await page.type('dialog textarea', 'Checked the club account');
}

test('a legacy manual receipt can be reviewed and attributed from the payment ledger', async () => {
    await withPage('legacy', async page => {
        await text(page, 'Confirm who received EFT-OLDER-RECEIPT');
        await startRecipientReview(page);
        assert.equal((await desk(page)).calls.some(([name]) => name === 'admin_correct_event_receipt_recipient'), false);
        await click(page, 'Save receipt recipient');
        await text(page, 'Receipt recipient updated to Club / organiser.');
        const { calls } = await desk(page);
        const saves = calls.filter(([name]) => name === 'admin_correct_event_receipt_recipient');
        assert.deepEqual(saves, [['admin_correct_event_receipt_recipient', {
            p_event: 73, p_payment: '40000000-0000-0000-0000-000000000001', p_actor: '60000000-0000-0000-0000-000000000001',
            p_recipient: 'organiser', p_note: 'Checked the club account', p_expected: { amount: 600, method: 'eft', reference: 'EFT-OLDER-RECEIPT',
                is_test: false, metadata: '{"source":"legacy_eft","note":"Previous note","payer":"fixture-payer","email":"player@example.invalid","division":"Open"}' },
        }]]);
        assert.equal(calls.some(([name]) => name === 'event-cash-receipts'), false);
        await click(page, 'Done');
        await page.waitForFunction(() => document.querySelector('td small')?.textContent === 'Club / organiser', { polling: 50 });
        assert.doesNotMatch(await page.$eval('main', el => el.innerText), /Confirm who received EFT-OLDER-RECEIPT/);
    });
});

test('receipt corrections stay hidden in organiser scope and on gateway, licence or refunded receipts', async () => {
    for (const mode of ['legacy-org', 'legacy-gateway', 'legacy-license', 'legacy-refund']) {
        await withPage(mode, async page => {
            await text(page, 'Payment ledger');
            assert.equal(await page.$('button[aria-label^="Correct recipient for"]'), null);
            assert.equal((await desk(page)).calls.some(([name]) => name === 'admin_correct_event_receipt_recipient'), false);
        });
    }
});

test('a changed receipt or revoked role stops the reviewed correction', async () => {
    await withPage('legacy-stale', async page => {
        await startRecipientReview(page);
        await click(page, 'Save receipt recipient');
        await text(page, 'The receipt changed.');
        assert.equal(await page.$eval('dialog button[type="submit"]', button => button.disabled), true);
    });
    await withPage('legacy', async page => {
        await startRecipientReview(page);
        await page.evaluate(() => { window.fixture.revoked = true; });
        await click(page, 'Save receipt recipient');
        await text(page, 'A verified super-admin account is required.');
        assert.equal((await desk(page)).calls.some(([name]) => name === 'admin_correct_event_receipt_recipient'), false);
    });
});

async function reviewInterimPayment(page) {
    await click(page, 'Record interim payment');
    await page.type('dialog input[type=number]', '45.50');
    await page.$eval('dialog input[type=date]', input => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2026-08-02');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.type('dialog textarea', 'Confirmed bank transfer');
    await click(page, 'Review payment');
    await text(page, 'Review interim payment');
}

test('unlinked event interim payments can be recorded and removed after review in the income statement', async () => {
    await withPage('unlinked', async page => {
        await text(page, 'Completed 4M payout request');
        assert.equal(await page.$('button[aria-label^="Remove recorded payment"]'), null);
        assert.match(await page.$eval('[aria-label="Payout calculation"] .is-total dd', node => node.textContent), /560/);
        await reviewInterimPayment(page);
        assert.equal((await desk(page)).calls.some(([name]) => name === 'update'), false);
        assert.match(await page.$eval('dialog', dialog => dialog.innerText), /2026-08-02/);
        await click(page, 'Confirm interim payment');
        await text(page, 'Interim payment recorded.');
        await click(page, 'Done');
        await text(page, 'Confirmed bank transfer');
        assert.match(await page.$eval('[aria-label="Payout calculation"] .is-total dd', node => node.textContent), /514,50/);
        await click(page, 'Remove recorded payment');
        assert.equal((await desk(page)).calls.filter(([name]) => name === 'update').length, 1);
        await click(page, 'Confirm removal');
        await text(page, 'Interim payment removed.');
        await click(page, 'Done');
        await page.waitForFunction(() => document.querySelector('[aria-label="Payout calculation"] .is-total dd')?.textContent.includes('560'), { polling: 50 });
        const { calls } = await desk(page);
        const writes = calls.filter(([name]) => name === 'update');
        assert.equal(writes.length, 2);
        const [first, second] = writes;
        const [request, saved] = first[3].organiser_interim_payments;
        assert.deepEqual(first.slice(1,3), ['calendar', [['organisation_id', [null]], ['is_manual', [true]],
            ['event_name', ['Synthetic tournament']], ['id', [73]], ['organiser_interim_payments', [JSON.stringify([request])]]]]);
        assert.equal(request.request_id, 'completed-request');
        assert.equal(saved.amount, 45.5);
        assert.equal(saved.paid_at, '2026-08-02');
        assert.equal(saved.note, 'Confirmed bank transfer');
        assert.deepEqual(second[3], { organiser_interim_payments: [request] });
        const audit = calls.filter(([name]) => name === 'log_event_activity').map(([, input]) => [input.p_event_id, input.p_action, input.p_details.id]);
        assert.deepEqual(audit, [[73, 'interim_payment_added', saved.id], [73, 'interim_payment_removed', saved.id]]);
        assert.equal(calls.some(([name]) => ['organisation_banking', 'event-cash-receipts'].includes(name)), false);
    });
});

test('unlinked event interim review checks the latest role, event link and payout ledger', async () => {
    for (const [flag, expected] of [['revoked', 'A verified super-admin account is required.'], ['inactive', 'A verified super-admin account is required.'],
        ['concurrent', 'Payout history changed. Review the current statement.'], ['orgLinked', 'Payout history changed. Refresh before retrying.']]) {
        await withPage('unlinked', async page => {
            await reviewInterimPayment(page);
            await page.evaluate(flag => { window.fixture[flag] = true; }, flag);
            await click(page, 'Confirm interim payment');
            await text(page, expected);
            const { calls } = await desk(page);
            assert.equal(calls.some(([name]) => name === 'update' || name === 'log_event_activity'), false);
        });
    }
    for (const mode of ['payout', 'org']) {
        await withPage(mode, async page => {
            await text(page, 'Payout calculation');
            assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Record interim payment')), false);
        });
    }
});
