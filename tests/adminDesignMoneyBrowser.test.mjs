import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import ExcelJS from 'exceljs';

const platform = { role:'super_admin' };
const owner = { role:'org_owner', orgs:[{ id:'our-org', name:'Our organisation', member_role:'owner' }] };

const dataFixture = `
const fb = window.fixture;
const counters = fb.calls;
const actor = { id:'synthetic-actor', email:'operator@example.invalid' };
const event = { id:14, event_name:'Our fixture event', organisation_id:'our-org', is_manual:true, start_date:'2026-08-01', end_date:'2026-08-02', finance_managed:true, entry_fee:600, organiser_interim_payments:[] };
if (fb.mode==='payout-use-max-future') {
    const future = new Date(Date.now()+30*86400000).toISOString().slice(0,10);
    event.start_date=future;
    event.end_date=future;
}
const other = { ...event, id:15,event_name:'Other organisation event',organisation_id:'other-org' };
const player = { id:5, name:'Fixture player', email:'player@example.invalid' };
const registration = {id:'reg-5',event_id:14,email:player.email,division:'Open',status:'registered',payment_status:'paid'};
const reference = fb.mode === 'gateway-native' ? 'MOBILE-ROCKETS-CUP-17949878596810000000000' : 'EVREG-FIXTURE-14';
const pay = {id:'p1',event_id:14,player_id:5,reference,checkout_source:'manual_event',created_at:'2026-08-01T12:00:00Z',status:'success',is_test:false,payment_type:'event_entry_fee',payment_method:'paystack',amount:600,currency:'ZAR',metadata:{covers:[{type:'entry',email:player.email,division:'Open'}]},players:player,calendar:event};
const season = { year:2026,price:650,renewal_price:500,coverage_starts_on:'2026-01-01',sales_open:true };
const licence = { id:'fixture-licence', player_id:5, name:player.name, email:player.email, season_year:2026, license_type:'full', source:'manual',status:'active', starts_on:'2026-01-01',ends_on:'2026-12-31' };
const licencePaymentHistory = [
    { ...pay, id:'history-parent', reference:'REGEV-SPLIT-14', amount:600, checkout_amount:720,
        bundled:true, split_recorded:true, linked:true, event_name:'Split checkout event' },
    { ...pay, id:'history-child', reference:'LIC-REGEV-SPLIT-14', parent_reference:'REGEV-SPLIT-14', payment_type:'temp_license',
        amount:120, bundled:false, linked:true, event_name:'Split checkout event' },
    { ...pay, id:'history-unknown', reference:'REGEV-OLDER-14', amount:455, checkout_amount:null,
        bundled:true, event_name:'Older event receipt' },
    { ...pay, id:'history-attempt', reference:'LIC-FAILED-14', amount:650, bundled:false, status:'failed', payment_type:'full_license' },
];

const request = {id:'existing-payout',event_id:14,event_name:event.event_name,amount:200,last_four:'0155',status:'pending',created_at:'2026-08-05T10:00:00Z'};
let banking = { saved:true, bank_name:'Fixture Bank', last_four:'0155', version:'account-version' }, requests = fb.mode === 'payout-admin' ? [request] : [];
if (fb.mode==='payout-changed-account') {
    banking={...banking,last_four:'0277',version:'replacement-account'};
    requests=[{...request,account_changed:true},{...request,id:'other-payout',event_name:'Another event',amount:280,last_four:'0277'}];
}
if (fb.mode==='payout-use-max-unbanked') banking={saved:false};
let requestCalls = 0;
let subaccount = {code:'ACCT_fixture1',updated_at:'saved-version',last_four:'0177'};
let routes = [
    {id:14,name:'Upcoming fixture event',startDate:'2035-01-02',status:'off'},
    ...(fb.mode==='paystack-subaccounts-live' ? [{id:16,name:'Already routed fixture event',startDate:'2035-01-03',status:'enabled'}] : []),
];
const platform = fb.permissions.role === 'super_admin';
let sapaPayment;
const ledgerScopeTest = fb.mode.startsWith('finance-ledger-');
const gatewayMissing = fb.mode === 'gateway-missing';
const gatewayBulk = fb.mode === 'gateway-bulk' || gatewayMissing;
const gatewayTypes = fb.mode === 'gateway-types';
const gatewayNames = fb.mode === 'gateway-names';
const gatewayAllocation = fb.mode === 'gateway-allocation';
const allocationReference = 'EVREG-FIXTURE-ALLOCATION';
const payerProfile = {id:8,name:'Named fixture payer',email:'payer+name@example.invalid'};
const gatewayAliases = {'metadata->>client_reference':'client_reference','metadata->>paystack_ref':'paystack_reference',
    'metadata->>parent_reference':'parent_reference','metadata->original_trx->>id':'original_gateway_reference'};
const typedRefs = ['full', 'temporary', ...Array.from({length:9},(_,index)=>'other-'+index),'full-alias','ambiguous','missing'];
const typeRef = label => 'type-fixture-'+label;
const typedGatewayRows = typedRefs.map(label=>({id:typeRef(label),user:player.email,amount:'R 650.00',
    status:label==='full-alias'?'Failed':'Success',rawDate:pay.created_at,is_test:false}));
const retrievalFailures = new Set(gatewayBulk ? ['bulk-12'] : []);
const otherPlayer = {id:6,name:'Outside ledger player',email:'outside@example.invalid'};
const failed = {...pay,id:'failed-own',reference:'assigned-entry-failed',status:'failed',amount:20};
const otherPayment = {...pay,id:'other-pay',event_id:15,player_id:6,reference:'outside-scope-reference',players:otherPlayer,calendar:other};
const tables = { calendar:[event,other], players:[player], payments:[pay], payment_refunds:[], license_seasons:[season],
    commerce_config:[{id:'default',temp_license_price:120,temp_license_enabled:true}], organisations:[{id:'our-org',name:'Our organisation',status:'approved'}] };
if (gatewayAllocation) tables.payments.push({...pay,id:'existing-unallocated',reference:'123456789',event_id:null,calendar:null,
    payment_type:'other',checkout_source:'admin_paystack_backfill',client_reference:allocationReference,verified_gateway_amount_minor:'60000'});
if (ledgerScopeTest) {
    tables.calendar[1] = {...other,finance_managed:false};
    tables.players.push(otherPlayer);
    tables.payments.push(failed,otherPayment,{...otherPayment,id:'other-pay-same-player',player_id:5,reference:'outside-for-same-player'});
}
if (gatewayBulk) tables.payments.push({...pay,id:'linked-bulk',reference:'bulk-linked'});
if (gatewayMissing) tables.payments.push(
    {...pay,id:'bulk-split',reference:'LIC-bulk-linked',parent_reference:'bulk-linked',payment_type:'temp_license'},
    {...pay,id:'bulk-legacy',reference:'legacy-payment-reference',original_gateway_reference:'bulk-legacy'},
    {...pay,id:'bulk-exact-alias',reference:'related-payment-reference',paystack_reference:'bulk-exact-alias'},
    {...pay,id:'bulk-ambiguous-1',reference:'bulk-ambiguous'},
    {...pay,id:'bulk-ambiguous-2',reference:'other-payment-reference',client_reference:'bulk-ambiguous'},
);
if (gatewayNames) {
    tables.admin_sidebar_permissions = [{...fb.permissions,email:actor.email}];
    tables.payments.push(
        {...pay,id:'names-verified',reference:'recorded-payer',player_id:payerProfile.id,players:payerProfile},
        {...pay,id:'names-mismatch',reference:'different-exact-email',player_id:payerProfile.id,players:payerProfile},
        {...pay,id:'names-ambiguous-1',reference:'ambiguous-named-receipt',player_id:payerProfile.id,players:payerProfile},
        {...pay,id:'names-ambiguous-2',reference:'other-names-receipt',client_reference:'ambiguous-named-receipt',player_id:payerProfile.id,players:payerProfile},
    );
}
if (gatewayTypes) tables.payments.push(
    {...pay,id:'full-kind',reference:typeRef('full'),payment_type:'full_license',amount:650},
    {...pay,id:'temp-kind',reference:typeRef('temporary'),payment_type:'temporary_license',amount:650},
    {...pay,id:'full-alias-kind',reference:'600899',client_reference:typeRef('full-alias'),payment_type:'membership',amount:650},
    {...pay,id:'full-ambiguous-kind',reference:typeRef('ambiguous'),payment_type:'full_license',amount:650},
    {...pay,id:'temp-ambiguous-kind',reference:'600900',client_reference:typeRef('ambiguous'),payment_type:'temp_license',amount:650},
    {...pay,id:'known-other-kind',reference:typeRef('other-0'),payment_type:'event_entry_fee',amount:650},
    {...pay,id:'wrong-environment-kind',reference:typeRef('other-1'),payment_type:'full_license',amount:650,is_test:true},
);
function select(table) {
    const predicates = [];
    let remove=false, update, from=0, to=Infinity, fields='';
    const filters = [];
    const rows=()=> (table==='admin_sidebar_permissions' && ledgerScopeTest
        ? [{...fb.liveGrant,email:actor.email}] : tables[table] || []).filter(row => predicates.every(fn=>fn(row)));
    const execute=(mode='all')=>{
        const result=rows().map(row=>table==='calendar'&&row.id===event.id&&fb.interimPaid
            ? {...row,organiser_interim_payments:[{id:'simultaneous-payout',paid_at:event.start_date,amount:fb.interimPaid}]} : row);
        if (gatewayTypes && table==='payments' && !fields.includes('players!') && fields.includes('client_reference:metadata->>client_reference')) {
            counters.push(['type-projection',fields,filters]);
            if (fb.failClassification) return {error:new Error('Fixture type lookup failed')};
        }
        if (gatewayMissing && table==='payments' && fields.includes('checkout_source:') && fb.failLedgerLookup) {
            return {error:new Error('Fixture ledger lookup failed')};
        }
        if (gatewayNames && table==='payments' && fields.includes('players!payments_player_id_fkey(name,email)')) {
            counters.push(['name-projection',fields,filters]);
            if (fb.failPayerLookup) return {error:new Error('Fixture payer lookup failed')};
        }
        if(update && table==='calendar') counters.push(['update',table,result.map(r=>r.id),update]);
        if(remove) tables[table]=tables[table].filter(row=>!result.includes(row));
        if(update) for(const row of result) Object.assign(row,update);
        return {data: structuredClone(mode==='single'?result[0]||null:result.slice(from,to+1))};
    };
    return { select(value){fields=value;return this}, ilike(key,value){predicates.push(row=>String(row[key]||'').toLowerCase()===value.toLowerCase());return this}, eq(key,value){filters.push(['eq',key,value]);predicates.push(row=>(row[key] !== null && typeof row[key] === 'object' ? JSON.stringify(row[key]) : String(row[key]))===String(value));return this}, neq(key,value){predicates.push(row=>row[key]!==value);return this},
        in(key,ids){filters.push(['in',key,ids]);predicates.push(row=>ids.includes(row[gatewayAliases[key] || key]));return this}, is(key,val){predicates.push(row=>row[key]===val);return this},
        order(){return this}, limit(){return this}, abortSignal(){return this},
        update(value){update=value;return this}, delete(){remove=true;return this},
        range(start,end){counters.push(['table',table]);if(ledgerScopeTest)counters.push(['filtered-read',table,filters]);from=start;to=end;return this}, async single(){counters.push(['event',table]);return execute('single')},
        async maybeSingle(){if(remove)counters.push(['delete',table]);return execute('single')}, then(done,fail){return Promise.resolve(execute()).then(done,fail)} };
}
export const supabase = {
    supabaseUrl:'https://synthetic-test.invalid',
    auth:{async getUser(){return {data:{user:fb.signedOut ? null : actor}}},onAuthStateChange(listener){
        fb.signOut = () => { fb.signedOut = true; listener('SIGNED_OUT'); };
        return {data:{subscription:{unsubscribe(){}}}};
    },mfa:{
        async listFactors(){return {data:{totp:[{id:'synthetic-factor',status:'verified'}]}}},
        async challengeAndVerify(data){counters.push(['mfa',data]);return {data:{}}},
    }},
    from:select,
    async rpc(name,args) {
        counters.push([name,args]);
        if(name==='is_super_admin' && gatewayMissing) return {data:platform && !fb.revokeGateway};
        if(name==='is_super_admin' && gatewayNames) return {data:platform && !fb.revokeGateway};
        if(name==='is_super_admin' && ledgerScopeTest) return {data:platform};
        if(name==='account_is_active') return {data:true};
        if(name==='can_manage_licenses' || name==='is_organisation_admin' || name==='is_super_admin') return {data:true};
        if(name==='get_player_licenses') {
            if (fb.mode==='licences-player-wrong-id') return {data:{...player,player_id:6,licenses:[licence],payments:[],history:[]}};
            return {data:{...player,player_id:player.id,licenses:[licence],payments:fb.mode==='licences-player-history'?licencePaymentHistory:[],history:[]}};
        }
        if(name==='sapa_license_reconciliation')return {data:{
            year:2026,through:'2026-12-07',rate_cents:20000,payments:sapaPayment?[sapaPayment]:[],
            months:[{
                month:'2026-11-01',new_full:43,renewals:21,total:64,refunded:0,
                due_cents:1280000,paid_cents:sapaPayment?1280000:0,balance_cents:sapaPayment?0:1280000,
                license_years:[{license_year:2027,new_full:43,renewals:21}],
            }],
        }};
        if(name==='record_sapa_license_payment'){
            sapaPayment={id:args.p_id,paid_on:args.p_paid_on,amount_cents:args.p_amount_cents,
                bank_reference:args.p_reference,allocations:args.p_allocations};
            return {data:args.p_id};
        }
        if(name==='license_sales_overview') return {data:{series:[],total_sold:1,new_full:1,license_years:[{license_year:2026,total_sold:1,new_full:1,ends_on:'2026-12-31',purchase_years:[]}]}};
        if(name==='manage_license'){
            if (args.p_action==='list' && fb.mode==='licences-register-summary') {
                if (!args.p_input.year) return {data:{rows:[],total:0,counts:{active:0,expired:0,revoked:0},reviews:[]}};
                return {data:{rows:[licence],total:1317,counts:{active:513,upcoming:0,expired:698,revoked:106},reviews:[]}};
            }
            if (args.p_action==='list' && fb.mode==='licences-register-pages') {
                const {page,page_size,search} = args.p_input;
                const offset=page*page_size;
                return {data:{rows:[{...licence,id:'page-'+page,name:'Fixture row '+(offset+1)}],total:search?115:235,counts:{},reviews:[]}};
            }
            if (args.p_action==='list' && fb.mode==='licences-register-links') {
                return {data:{rows:[licence],total:1,counts:{},
                    reviews:[{name:player.name,player_id:player.id,reason:'Unmatched fixture payment'}]}};
            }
            if(args.p_action==='list')return {data:{rows:[licence],total:1,counts:{},current_counts:{full:1,total:1},reviews:[]}};
            if(args.p_action==='players')return {data:[player]};
            if(args.p_action==='revoke')licence.status='revoked';
            if(args.p_action==='restore')licence.status='active';
            return {data:{id:licence.id,saved:true}};
        }
        if(name==='event_checkout_state')return {data:{state:'awaiting_payment'}};
        if(name==='event_finance_overview_source')return {data:{events:[event],registrations:[registration],payments:[pay],divisions:[],refunds:[]}};
        if(name==='organisation_banking'){
            if(args.p_org_id!==event.organisation_id)return {error:{message:'Only organisation owners and admins can access banking.'}};
            switch(args.p_action){
                case 'summary': return {data:{...(fb.updatedBanking || banking),can_process:platform && !fb.revokeBanking}};
                case 'list': {
                    const current = fb.appearedRequest ? [...requests,fb.appearedRequest] : requests;
                    return {data:{requests:current.filter(row=>!args.p_data.event_id||row.event_id===args.p_data.event_id),can_process:platform}};
                }
                case 'request': {
                    requestCalls += 1;
                    const lostResponse = {error:{message:'Synthetic transport interrupted',code:''},status:0};
                    if (fb.mode==='payout-retry-definite') return {error:{message:'Banking details changed. Refresh and confirm the new account.',code:'P0001'},status:400};
                    if (fb.mode==='payout-retry-unsaved' && requestCalls===1) return lostResponse;
                    const bank = fb.updatedBanking || banking;
                    requests=[{...request,id:args.p_data.request_id,amount:args.p_data.amount,event_id:args.p_data.event_id,last_four:bank.last_four}];
                    if (fb.mode==='payout-retry-saved' && requestCalls===1) return lostResponse;
                    return {data:{request_id:args.p_data.request_id}};
                }
                case 'remove':banking={saved:false};return {data:banking};
                case 'save':banking={saved:true,bank_name:args.p_data.bank_name,last_four:'0155',version:'new-version'};return {data:banking};
                case 'reveal_saved_account': {
                    if (!platform || fb.revokeBanking) return {error:{message:'Only 4M super admins can view saved banking details.',code:'42501'},status:403};
                    if (!counters.some(([name])=>name==='mfa')) return {error:{message:'MFA_REQUIRED: Verify an authenticator code to continue.',code:'42501'},status:403};
                    if (args.p_data.expected_version !== (fb.updatedBanking || banking).version) {
                        return {error:{message:'Banking details changed. Refresh and try again.',code:'P0001'},status:400};
                    }
                    const response = {data:{bank_name:'Fixture Bank',account_holder:'Saved Fixture Owner',account_number:'1234560155',branch_code:'000000',account_type:'savings'}};
                    if (fb.holdSavedReveal) await new Promise(resolve => { fb.releaseSavedReveal = resolve; });
                    return response;
                }
                case 'reveal':return {data:{bank_name:'Fixture Bank',account_holder:'Fixture Owner',account_number:'0000000155',branch_code:'000000',account_type:'current'}};
                case 'resolve':requests=requests.map(row=>({...row,status:args.p_data.status}));return {data:{status:args.p_data.status}};
            }
        }
        return {data:{}};
    },
    functions:{async invoke(name,args){
        counters.push([name,args?.body]);
        if(name==='paystack-organisation-settlement'){
            const {action,organisationId,expectedVersion,eventId,code} = args.body;
            const mode = fb.mode==='paystack-subaccounts-live' ? 'live' : 'test';
            const canEnable = mode==='test';
            if (!platform || fb.revokeSubaccounts) return {error:{context:new Response('{}',{status:403})}};
            if (action==='list') return {data:{organisations:[{id:'our-org',name:'Our organisation'}],mode,canEnable}};
            if (organisationId!=='our-org') return {error:{context:new Response('{}',{status:403})}};
            if (action==='events') return {data:{account:subaccount,events:routes}};
            if (action==='preview') return {data:{account:{code,domain:mode,accountHolder:'Synthetic Organisation',
                bankName:'Fixture Paystack Bank',lastFour:'0277',verified:true}}};
            if (action==='save') {
                if (fb.staleSubaccount || expectedVersion!==subaccount.updated_at) return {data:{error:'The saved subaccount changed. Refresh and review it again.'}};
                if (code!==subaccount.code && routes.some(event=>event.status==='enabled')) return {data:{error:'Pause all open tournaments before replacing this subaccount.'}};
                subaccount={code,updated_at:'new-version',last_four:'0277'};
                return {data:{account:subaccount}};
            }
            if (action==='enable' && !canEnable) return {data:{error:'Live routing is disabled until Paystack confirms organisation-funded refunds.'}};
            const status=action==='pause'?'paused':'enabled';
            routes=routes.map(event=>event.id===eventId?{...event,status}:event);
            return {data:{status}};
        }
        if(name.startsWith('paystack-transactions?'))return {data:{mode:'live',transactions:[
            {id:pay.reference,user:player.email,amount:'R 600.00',status:'Success',rawDate:pay.created_at,is_test:false},
            {id:'unmatched-reference',user:player.email,amount:'R 45.00',status:'Success',rawDate:pay.created_at,is_test:false},
            ...(gatewayAllocation ? [{id:allocationReference,user:player.email,amount:'R 600.00',status:'Success',rawDate:pay.created_at,is_test:false}] : []),
            ...(gatewayTypes ? typedGatewayRows : []),
            ...(gatewayBulk ? [...Array.from({length:12}, (_,index)=>({id:'bulk-'+String(index+1).padStart(2,'0'),user:player.email,
                amount:'R 45.00',status:'Success',rawDate:pay.created_at,is_test:false})),
                {id:'bulk-linked',user:player.email,amount:'R 600.00',status:'Success',rawDate:pay.created_at,is_test:false},
                {id:'bulk-failed',user:player.email,amount:'R 45.00',status:'Failed',rawDate:pay.created_at,is_test:false},
                {id:'different-customer',user:player.email,amount:'R 45.00',status:'Success',rawDate:pay.created_at,is_test:false},
            ] : []),
            ...(gatewayMissing ? ['bulk-legacy','bulk-exact-alias','bulk-ambiguous'].map(id=>({id,user:player.email,
                amount:'R 600.00',status:'Success',rawDate:pay.created_at,is_test:false})) : []),
            ...(gatewayNames ? [
                ...Array.from({length:10},(_,i)=>({id:'before-payer-'+i,user:player.email})),
                {id:'recorded-payer',user:' PAYER+NAME@example.invalid '},
                {id:'different-exact-email',user:'different+name@example.invalid'},
                {id:'ambiguous-named-receipt',user:payerProfile.email},
                {id:'unmatched-same-payer-email',user:payerProfile.email},
            ].map(row=>({...row,amount:'R 600.00',status:'Success',rawDate:pay.created_at,is_test:false})) : []),
        ]}};
        if(name==='confirm-manual-payment')return {data:{processed:true}};
        if(name==='admin-paystack-backfill') {
            const ordered = /^bulk-[0-9]+$/.test(args.body.reference) ? Number(args.body.reference.slice(5)) : null;
            const token = ordered == null ? 'a'.repeat(64) : ordered.toString(16).padStart(64,'0');
            if(gatewayAllocation && args.body.reference===allocationReference) {
                const receipt = tables.payments.find(row=>row.id==='existing-unallocated');
                if(receipt.payment_type!=='other')return {data:{state:'already_recorded'}};
                if(args.body.action==='review')return {data:{state:'review',token,kind:'entry',reference:allocationReference,
                    amountMinor:60000,payer:player.email,eventId:14,entries:1,licences:0}};
                if(args.body.token!==token || !args.body.reason)return {data:{state:'changed'}};
                Object.assign(receipt,{reference:allocationReference,event_id:14,calendar:event,payment_type:'event_entry_fee'});
                return {data:{state:'recorded',kind:'entry',message:'The existing receipt was allocated in the 4M ledger.'}};
            }
            if(args.body.action==='review') {
                if(retrievalFailures.delete(args.body.reference))return {error:new Error('Fixture verification temporarily unavailable')};
                if(tables.payments.some(row=>row.id==='backfilled-'+args.body.reference))return {data:{state:'already_recorded'}};
                return {data:{state:'review',token,kind:'unallocated',reference:args.body.reference,amountMinor:4500,payer:player.email}};
            }
            if (args.body.token!==token) return {data:{state:'changed',message:'Fixture token did not match the reviewed receipt'}};
            tables.payments.push({...pay, reference:String(700000+tables.payments.length),id:'backfilled-'+args.body.reference,event_id:null,payment_type:'other',amount:45,
                 checkout_source:'admin_paystack_backfill',client_reference:args.body.reference,verified_gateway_amount_minor:'4500'});
            if(gatewayBulk && args.body.reference==='bulk-11')return {error:new Error('Fixture recording response lost')};
            return {data:{state:'recorded',kind:'unallocated'}};
        }
        if(name==='event-cash-receipts')return {data:{next_offset:null,receipts:[{reference:pay.reference,amount:600,status:'success',verified:true}]}};
        if(name==='event-finance-summary')return {data:{summaries:[{id:14,
            stats:{entries:1,billed:600,collected:600,outstanding:0,paidCount:1,compedCount:0,uniquePlayersCount:1,licenses:{full:1,temp:0,none:0}},
            settlement:{basis:'current_registrations_v1',activeEntries:1,grossEntryFees:600,totalAmountBilled:600,pendingAmount:0,paid4M:1,paidClub:0,compedEntries:0,commission:30,interimPaid:0,organiserRetained:0,entryFeesRefunded:0,dueToOrg:570,issues:[]},
        }]}};
        return {data:{messageId:'synthetic-message'}};
    }},
};
`;
let browser, bundle;
before(async()=>{
    const built = await build({
        stdin:{ contents:`
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
            import { supabase } from './src/supabaseClient';
            import Licences from './src/pages/admin-preview/LicensesWorkspace';
            import Finance from './src/pages/admin-preview/FinanceOverview';
            import Payments from './src/pages/admin-preview/PaymentsWorkspace';
            import Payouts from './src/pages/admin-preview/PayoutsWorkspace';
            const {mode,permissions,scopeId} = window.fixture;
            const linked = mode === 'payout-linked' ? {initialEventId:'14',initialOrganisationId:'our-org'}
                : mode === 'payout-link-other' ? {initialEventId:'15',initialOrganisationId:'other-org'} : {};
            const Component = mode.startsWith('licences') ? Licences : mode.startsWith('payout') ? Payouts : mode.startsWith('gateway') ? Payments : Finance;
            const root = createRoot(document.getElementById('root'));
            const path = '/admin-preview/licenses';
            const initialPath = mode==='licences-player-invalid' ? path+'?license_player=5&license_player=6'
                : mode.startsWith('licences-player') ? path+'?license_player=5'
                : mode==='licences-register-links' ? path+'?source=fixture#register'
                : mode.startsWith('licences') ? path : '/';
            function FixtureRoutes({refreshRevision}) {
                const location = useLocation();
                const navigate = useNavigate();
                window.fixture.navigate = navigate;
                return <>
                    <output hidden data-fixture-path>{location.pathname+location.search+location.hash}</output>
                    <Component {...linked} client={supabase} session={{user:{id:'synthetic-actor'}}}
                        permissions={permissions} scopeId={scopeId} refreshRevision={refreshRevision} />
                </>;
            }
            window.fixture.render = refreshRevision => root.render(<MemoryRouter initialEntries={[initialPath]}><FixtureRoutes refreshRevision={refreshRevision} /></MemoryRouter>);
            window.fixture.render(0);
        `, resolveDir:process.cwd(), loader:'jsx',sourcefile:'synthetic-money.jsx'},
        jsx:'automatic', bundle:true, write:false, format:'iife', loader:{'.css':'empty'}, logLevel:'silent',
        plugins:[{name:'synthetic-finance',setup(builder){
            builder.onResolve({filter:/\/supabaseClient(?:\.js)?$/},()=>({path:'data',namespace:'fixture'}));
            builder.onResolve({filter:/^file-saver$/},()=>({path:'export',namespace:'fixture'}));
            builder.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='data'?dataFixture:`
                export const saveAs = (blob, name) => {
                    window.fixture.exportBlob = blob;
                    window.fixture.calls.push(['download', name]);
                };
                export default { saveAs };
            `}));
        }}],
    });
    bundle = built.outputFiles[0].text;
    browser = await puppeteer.launch({headless:true,args:['--no-sandbox']});
});
after(async()=>{await browser?.close()});

async function withPage(mode, permissions, scopeId, run) {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    try {
        if (mode === 'payout-saved-banking' || mode.startsWith('paystack-subaccounts')) {
            await page.setRequestInterception(true);
            page.on('request', request => request.abort());
        }
        await page.setContent('<main id="root"></main>');
        await page.evaluate((mode,permissions,scopeId)=>{
            window.fixture={mode,permissions,scopeId,calls:[],liveGrant:permissions};
            if (mode.startsWith('finance-ledger-')) {
                const pending = new Map();
                URL.createObjectURL = blob => {
                    const url = 'blob:ledger-fixture-' + pending.size;
                    pending.set(url, blob);
                    return url;
                };
                URL.revokeObjectURL = url => pending.delete(url);
                HTMLAnchorElement.prototype.click = function () {
                    if (this.download) pending.get(this.href)?.text().then(csv=>window.fixture.calls.push(['csv',this.download,csv]));
                };
            }
            let nextId=0;
            if (!crypto.randomUUID) Object.defineProperty(crypto,'randomUUID',{value:()=> `11111111-1111-4111-8111-${String(++nextId).padStart(12,'0')}`});
        },mode,permissions,scopeId);
        await page.addScriptTag({content:bundle});
        await run(page);
    } catch (error) {
        error.message += '\nSynthetic screen: ' + await page.evaluate(()=>document.body.innerText);
        throw error;
    } finally { await page.close(); }
}
const calls = page => page.evaluate(()=>window.fixture.calls);
const includesText = (page, text) => page.waitForFunction(value=>document.body.innerText.includes(value),{},text);
const click = async (page, name, selector='button') => {
    const activated = await page.waitForFunction((label, target) => {
        const control = [...document.querySelectorAll(target)].find(node => node.textContent.trim().includes(label)
            && !node.disabled && !node.closest('[inert]') && node.getClientRects().length);
        if (!control) return false;
        control.click();
        return true;
    }, {}, name, selector);
    await activated.dispose();
};
const input = async (page, selector, value) => {
    await page.waitForSelector(selector);
    await page.$eval(selector,(element,value)=>{
        const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element),'value').set;
        setter.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}));element.dispatchEvent(new Event('change',{bubbles:true}));
    },value);
};
const verifyMfa = async page => {
    await input(page,'input[name="messaging-authenticator-code"]','123456');
    await click(page,'Verify code');
};

test('licence player and settings flows only save after their review confirmation',async()=>{
    await withPage('licences-player',platform,'all',async page=>{
        await click(page,'Add licence');
        await input(page,'textarea','Fixture grant');
        await click(page,'Review licence');
        assert.equal((await calls(page)).some(([name,args])=>name==='manage_license'&&args.p_action==='grant'),false);
        await click(page,'Confirm and save');
        await includesText(page,'Licence changes saved.');
        await click(page,'Revoke — review');await input(page,'textarea','Fixture revoke');await click(page,'Review revoke');await click(page,'Confirm and save');
        await click(page,'Restore — review');await input(page,'textarea','Fixture restore');await click(page,'Review restore');await click(page,'Confirm and save');
        assert.deepEqual((await calls(page)).filter(([name,args])=>name==='manage_license'&&['grant','revoke','restore'].includes(args.p_action)).map(([,args])=>args.p_action),
            ['grant','revoke','restore']);
    });
    await withPage('licences',platform,'all',async page=>{
        await click(page,'Overview');await click(page,'New Full licences');
        await page.waitForFunction(()=>window.fixture.calls.some(([name,args])=>name==='manage_license'&&args.p_input?.type==='new_full'));
        await click(page,'Sales and prices');await input(page,'.lw-root input:not([type])','Fixture settings change');
        await click(page,'Review 2026 settings');await click(page,'Back to editing');await click(page,'Review 2026 settings');await click(page,'Confirm and save');
        await includesText(page,'Licence changes saved.');
        assert.ok((await calls(page)).some(([name,args])=>name==='manage_license'&&args.p_action==='save_season'));
    });
});

test('SAPA reconciliation verifies the live workspace grant before reading or recording a payment', async () => {
    await withPage('licences',platform,'all',async page=>{
        await click(page,'SAPA reconciliation');
        await includesText(page,'November 2026');
        await click(page,'due','.lw-sapa button');
        await input(page,'.lw-sapa input[type="date"]','2026-11-30');
        await input(page,'.lw-sapa input:not([type])','Fixture EFT');
        await click(page,'Save payment');
        await includesText(page,'SAPA payment saved.');
        await includesText(page,'Reconciled');
        await includesText(page,'Fixture EFT');
        const io = await calls(page);
        for (const name of ['sapa_license_reconciliation','record_sapa_license_payment']) {
            const index = io.findIndex(([rpc])=>rpc===name);
            assert.equal(io[index-1][0],'can_manage_licenses');
        }
        assert.deepEqual(io.find(([rpc])=>rpc==='record_sapa_license_payment')[1].p_allocations,
            [{purchase_month:'2026-11-01',amount_cents:1280000}]);
    });
    await withPage('licences',owner,'org:our-org',async page=>{
        await includesText(page,'Platform Licences access is required.');
        assert.deepEqual(await calls(page),[]);
    });
});

test('Paystack records and live gateway actions keep saved-checkout verification explicit',async()=>{
    await withPage('gateway',platform,'all',async page=>{
        await click(page,'Paystack gateway');await includesText(page,'unmatched-reference');
        assert.ok((await calls(page)).some(([name])=>name.startsWith('paystack-transactions?mode=live')));
        await click(page,'Verify checkout');await click(page,'Cancel');assert.equal((await calls(page)).some(([name])=>name==='confirm-manual-payment'),false);
        await click(page,'Review page reconciliation');await click(page,'Confirm reconciliation');await includesText(page,'Checkout reconciled.');
        assert.deepEqual((await calls(page)).filter(([name])=>name==='confirm-manual-payment'),[['confirm-manual-payment',{reference:'EVREG-FIXTURE-14'}]]);
        await click(page,'Export page to Excel');await includesText(page,'Excel prepared');
        await click(page,'Gateway settings');await click(page,'Load Paystack in this workspace','label');await click(page,'Paystack gateway');await includesText(page,'Gateway loading is paused.');
    });
    await withPage('gateway',owner,'org:our-org',async page=>{
        await includesText(page,'Recorded payments require platform super-admin access.');
        assert.equal((await calls(page)).length,0);
    });
});

test('payout owner only sees own events and requests after gateway and MFA verification',async()=>{
    await withPage('payout-owner',owner,'org:our-org',async page=>{
        await click(page,'Select a manual event');
        await includesText(page,'Our fixture event');
        assert.equal((await page.evaluate(()=>document.body.innerText)).includes('Other organisation event'),false);
        await click(page,'Our fixture event','[role="option"]');
        await input(page,'input[type="number"]','100');
        await click(page,'Use Fixture Bank','label');await click(page,'Review payout request');
        assert.equal((await calls(page)).some(([name,args])=>name==='organisation_banking'&&args.p_action==='request'),false);
        await verifyMfa(page);await includesText(page,'Payout request saved');
        const audit = await calls(page);
        assert.ok(audit.some(([name,args])=>name==='organisation_banking'&&args.p_org_id==='our-org'&&args.p_action==='request'&&args.p_data.amount===100));
        assert.ok(audit.some(([name])=>name==='send-email'));
    });
    await withPage('payout-owner',owner,'org:other-org',async page=>{
        await includesText(page,'Select an organisation you own or administer.');
        assert.deepEqual(await calls(page),[]);
    });
});

test('platform payout reveal and resolution stay behind fresh authenticator actions',async()=>{
    await withPage('payout-admin',platform,'org:our-org',async page=>{
        await click(page,'Reveal');await verifyMfa(page);await includesText(page,'0000000155');
        await click(page,'Hide account details');assert.equal((await page.evaluate(()=>document.body.innerText)).includes('0000000155'),false);
        await click(page,'Mark paid');await verifyMfa(page);await includesText(page,'Payout status updated.');
        assert.ok((await calls(page)).some(([name,args])=>name==='organisation_banking'&&args.p_action==='resolve'&&args.p_data.status==='paid'));
        await click(page,'Remove saved account');await verifyMfa(page);await includesText(page,'No payout account saved');
    });
});

test('a platform admin can reveal the current saved bank with no pending requests and each disclosure expires',async()=>{
    const details = '[aria-label="Confidential saved banking details"]';
    await withPage('payout-saved-banking',platform,'org:our-org',async page=>{
        await includesText(page,'No payout requests yet.');
        await page.evaluate(()=>{
            const schedule = window.setTimeout;
            window.setTimeout = (callback, delay, ...args) => {
                if (delay !== 60000) return schedule(callback, delay, ...args);
                window.fixture.expireReveal = callback;
                return schedule(callback, delay, ...args);
            };
        });
        await click(page,'View saved banking details');
        await includesText(page,'Six-digit authenticator code');
        assert.ok((await calls(page)).every(([name,args])=>name!=='organisation_banking' || !args.p_action.startsWith('reveal')));
        await verifyMfa(page);
        await includesText(page,'1234560155');
        assert.equal(await page.$eval(details, panel=>panel === document.activeElement),true);
        assert.deepEqual((await calls(page)).filter(([name,args])=>name==='organisation_banking'&&args.p_action.startsWith('reveal')),
            [['organisation_banking',{p_action:'reveal_saved_account',p_org_id:'our-org',p_data:{expected_version:'account-version'}}]]);
        await click(page,'Hide account details',details+' button');
        await page.waitForFunction(()=>document.activeElement?.textContent==='View saved banking details');
        assert.equal(await page.$(details),null);
        await page.evaluate(()=>{ window.fixture.expireReveal=null; });
        await click(page,'View saved banking details');
        await verifyMfa(page);
        await includesText(page,'1234560155');
        await page.waitForFunction(()=>typeof window.fixture.expireReveal==='function');
        await page.evaluate(()=>window.fixture.expireReveal());
        await page.waitForSelector(details,{hidden:true});
        await click(page,'View saved banking details');
        await verifyMfa(page);
        await includesText(page,'1234560155');
        await page.evaluate(()=>window.fixture.signOut());
        await page.waitForSelector(details,{hidden:true});
    });
    await withPage('payout-saved-banking',owner,'org:our-org',async page=>{
        await includesText(page,'Account ending 0155');
        assert.equal((await page.evaluate(()=>document.body.innerText)).includes('View saved banking details'),false);
    });
});

test('saved bank review rejects revoked authority, changed versions and an in-flight result after tab hiding',async()=>{
    const details = '[aria-label="Confidential saved banking details"]';
    for (const failure of ['permission','version','visibility']) {
        await withPage('payout-saved-banking',platform,'org:our-org',async page=>{
            await click(page,'View saved banking details');
            await page.evaluate(failure=>{
                if (failure==='permission') window.fixture.revokeBanking=true;
                if (failure==='version') window.fixture.updatedBanking={saved:true,last_four:'0277',version:'different-account'};
                if (failure==='visibility') window.fixture.holdSavedReveal=true;
            },failure);
            await verifyMfa(page);
            if (failure==='visibility') {
                await page.waitForFunction(()=>window.fixture.releaseSavedReveal);
                await page.evaluate(()=>{
                    Object.defineProperty(document,'hidden',{configurable:true,value:true});
                    document.dispatchEvent(new Event('visibilitychange'));
                    Object.defineProperty(document,'hidden',{configurable:true,value:false});
                    window.fixture.releaseSavedReveal();
                });
                await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(button=>button.textContent==='View saved banking details'&&!button.disabled));
            } else await includesText(page,failure==='permission' ? 'Only 4M super admins can view saved banking details.' : 'Banking details changed.');
            assert.equal(await page.$(details),null);
            assert.equal((await page.evaluate(()=>document.body.innerText)).includes('1234560155'),false);
        });
    }
});

test('a changed payout account retains the selected request destination and shows the ledger effect before payment is marked',async()=>{
    await withPage('payout-changed-account',platform,'org:our-org',async page=>{
        const selected = 'table[aria-label="Organiser payout requests"] tbody tr:first-child';
        await includesText(page,'This request still uses its original banking details.');
        assert.match(await page.$eval(selected,node=>node.innerText),/Ending 0155.*Confirm the account with the organisation before paying/s);
        await click(page,'Reveal',selected+' button');
        await verifyMfa(page);
        await includesText(page,'Confidential payout destination');
        const destination = await page.$eval('div[data-private="true"]',node=>node.innerText);
        assert.match(destination,/Our fixture event.*Account ending 0155/s);
        assert.match(destination,/0000000155/);
        assert.doesNotMatch(destination,/Another event|0277/);
        await click(page,'Mark paid',selected+' button');
        await includesText(page,'in the payout ledger for Our fixture event');
        await includesText(page,'Use this request as the payout record for the transfer.');
        assert.equal(await page.$('div[data-private="true"]'),null);
        assert.equal((await calls(page)).some(([name,args])=>name==='organisation_banking'&&args.p_action==='resolve'),false);
        await verifyMfa(page);
        await includesText(page,'Payout status updated.');
        const actions = (await calls(page)).filter(([name,args])=>name==='organisation_banking'&&['reveal','resolve'].includes(args.p_action));
        assert.deepEqual(actions.map(([,args])=>[args.p_action,args.p_data.request_id]),[['reveal','existing-payout'],['resolve','existing-payout']]);
    });
});

test('Paystack subaccounts reviews the exact code and saved version, then enables or pauses the reviewed tournament',async()=>{
    const updates = async page => (await calls(page)).filter(([name,args])=>name==='paystack-organisation-settlement'
        && ['save','enable','pause'].includes(args.action)).map(([,args])=>args);
    await withPage('paystack-subaccounts',platform,'all',async page=>{
        await click(page,'Paystack subaccounts');
        await click(page,'Choose an organisation');
        await click(page,'Our organisation','[role="option"]');
        await includesText(page,'Test Paystack');
        await input(page,'input[placeholder="ACCT_…"]','ACCT_fixture2');
        await click(page,'Verify code');
        await includesText(page,'Fixture Paystack Bank');
        assert.deepEqual(await updates(page),[]);
        await click(page,'Replace subaccount');
        await includesText(page,'Paystack subaccount saved.');
        await click(page,'Enable routing');
        assert.equal((await updates(page)).length,1);
        await click(page,'Confirm routing change');
        await includesText(page,'Paystack routing enabled for this tournament.');
        await page.$eval('button[aria-label="Pause checkout for Upcoming fixture event"]',button=>button.click());
        await click(page,'Confirm routing change');
        await includesText(page,'Online checkout paused for this tournament.');
        assert.deepEqual(await updates(page),[
            {action:'save',organisationId:'our-org',code:'ACCT_fixture2',accountHolder:'Synthetic Organisation',lastFour:'0277',expectedVersion:'saved-version'},
            {action:'enable',organisationId:'our-org',eventId:14},
            {action:'pause',organisationId:'our-org',eventId:14},
        ]);
    });
});

test('Paystack subaccount settings honour live routing, scoped access and stale review checks',async()=>{
    await withPage('paystack-subaccounts-live',platform,'all',async page=>{
        await click(page,'Paystack subaccounts');
        await click(page,'Choose an organisation');
        await click(page,'Our organisation','[role="option"]');
        await includesText(page,'Live routing requires Paystack confirmation');
        assert.equal(await page.$eval('button[aria-label="Enable routing for Upcoming fixture event"]',button=>button.disabled),true);
        assert.equal(await page.$eval('button[aria-label="Pause checkout for Already routed fixture event"]',button=>button.disabled),false);
        await input(page,'input[placeholder="ACCT_…"]','ACCT_fixture2');
        await click(page,'Verify code');
        await includesText(page,'Fixture Paystack Bank');
        await page.evaluate(()=>{window.fixture.staleSubaccount=true;});
        await click(page,'Replace subaccount');
        await includesText(page,'The saved subaccount changed.');
        assert.equal(await page.$('[aria-label="Review Paystack subaccount"]'),null);
    });
    await withPage('paystack-subaccounts',owner,'org:our-org',async page=>{
        await includesText(page,'Our fixture event');
        assert.equal((await page.evaluate(()=>document.body.innerText)).includes('Paystack subaccounts'),false);
        assert.equal((await calls(page)).some(([name])=>name==='paystack-organisation-settlement'),false);
    });
});

test('Finance reports show scoped settlements and review ledger deletion before applying',async()=>{
    await withPage('finance',platform,'all',async page=>{
        await click(page,'Event settlements');await includesText(page,'Our fixture event');
        assert.match(await page.$eval('a.fo-type-link',node=>node.getAttribute('href')),/admin-preview\/event\?event=14/);
        await click(page,'User ledger');await click(page,'View ledger');await click(page,'Delete record');
        assert.equal((await calls(page)).some(([name])=>name==='delete'),false);
        await click(page,'Confirm delete');await includesText(page,'Ledger record deleted.');
    });
    await withPage('finance',owner,'org:our-org',async page=>{
        await includesText(page,'Our fixture event');assert.equal((await page.evaluate(()=>document.body.innerText)).includes('Other organisation event'),false);
        const actions = await calls(page);
        assert.deepEqual(actions.find(([name])=>name==='is_organisation_admin'),['is_organisation_admin',{p_organisation_id:'our-org'}]);
        assert.deepEqual(actions.find(([name])=>name==='event-finance-summary'),['event-finance-summary',{event_ids:[14]}]);
    });
});

test('direct payout links preselect only an accessible organisation and its own manual event',async()=>{
    await withPage('payout-linked',platform,'all',async page=>{
        await includesText(page,'Balance due');
        assert.equal(await page.$eval('button[aria-pressed="true"]', node=>node.textContent),'Payout requests');
        assert.deepEqual((await calls(page)).find(([name])=>name==='event-cash-receipts'),['event-cash-receipts',{event_id:14,verify_all:true,verify_refunds:true,offset:0}]);
    });
    await withPage('payout-link-other',owner,'org:our-org',async page=>{
        await includesText(page,'Select a manual event');
        assert.equal((await calls(page)).some(([name])=>name==='event-cash-receipts'),false);
    });
});

test('an exact recorded native Paystack checkout is reconciled through the existing server verification',async()=>{
    await withPage('gateway-native',platform,'all',async page=>{
        await click(page,'Paystack gateway');
        await includesText(page,'MOBILE-ROCKETS-CUP-17949878596810000000000');
        await click(page,'Verify checkout'); await click(page,'Confirm reconciliation');
        await includesText(page,'Checkout reconciled.');
        const references='MOBILE-ROCKETS-CUP-17949878596810000000000';
        const actions=(await calls(page)).filter(([name])=>['event_checkout_state','confirm-manual-payment'].includes(name));
        assert.deepEqual(actions,[['event_checkout_state',{p_reference:references}],['confirm-manual-payment',{reference:references}]]);
    });
});

test('payout banking replacement and cancellation require separate reviewed MFA actions',async()=>{
    await withPage('payout-admin',platform,'org:our-org',async page=>{
        await click(page,'Replace banking details');
        await input(page,'input[name="bank_name"]','Replacement Bank');
        await input(page,'input[name="account_holder"]','Fixture Account');
        await input(page,'input[name="account_number"]','0000000123');
        await input(page,'input[name="confirmation"]','0000000123');
        await input(page,'input[name="branch_code"]','001234');
        await click(page,'Select account type');await click(page,'Savings','[role="option"]');
        await click(page,'I confirm these are the organisation','label');
        await click(page,'Review banking details');
        assert.equal((await calls(page)).some(([name,args])=>name==='organisation_banking'&&args.p_action==='save'),false);
        await verifyMfa(page);await includesText(page,'Replacement Bank');
        await click(page,'Cancel request');await verifyMfa(page);await includesText(page,'Payout status updated.');
        const writes=(await calls(page)).filter(([name,args])=>name==='organisation_banking'&&['save','resolve'].includes(args.p_action));
        assert.equal(writes[0][1].p_org_id,'our-org');
        assert.equal(writes[0][1].p_data.expected_version,'account-version');
        assert.equal(writes[0][1].p_data.account_type,'savings');
        assert.equal(writes[1][1].p_data.status,'cancelled');
        assert.equal(writes[1][1].p_data.request_id,'existing-payout');
    });
});
test('recording and removing an interim payout changes only the selected event after review',async()=>{
    await withPage('payout-admin',platform,'org:our-org',async page=>{
        await click(page,'Select a manual event');await click(page,'Our fixture event','[role="option"]');
        await click(page,'Recorded interim payments','summary');
        await input(page,'input[type="number"][step="0.01"]','45');
        await input(page,'input[type="date"]','2026-08-02');
        await click(page,'Review recorded payment');
        assert.equal((await calls(page)).some(([name])=>name==='update'),false);
        await click(page,'Confirm recorded payout change');await includesText(page,'Interim payment recorded.');
        await click(page,'Recorded interim payments','summary');
        await click(page,'Remove recorded payment');await click(page,'Confirm recorded payout change');
        await includesText(page,'Interim payment removed.');
        const updates=(await calls(page)).filter(([name])=>name==='update');
        assert.deepEqual(updates.map(([,table,ids])=>[table,ids]),[['calendar',[14]],['calendar',[14]]]);
        assert.equal(updates[0][3].organiser_interim_payments[0].amount,45);
        assert.deepEqual(updates[1][3].organiser_interim_payments,[]);
    });
});

test('the original gateway confirms reviewed unmatched funds and links the recorded alias after refresh',async()=>{
    await withPage('gateway',platform,'all',async page=>{
        await click(page,'Paystack gateway');await includesText(page,'unmatched-reference');
        await click(page,'Review missing receipt');
        await includesText(page,'Record as unallocated funds.');
        const first=(await calls(page)).filter(([name])=>name==='admin-paystack-backfill');
        assert.deepEqual(first,[['admin-paystack-backfill',{action:'review',scopeId:'all',reference:'unmatched-reference'}]]);
        assert.equal(await page.evaluate(()=>[...document.querySelectorAll('button')].find(node=>node.textContent==='Confirm receipt recording').disabled),true);
        await input(page,'section[aria-label="Review missing Paystack receipts"] textarea','Reviewed source receipt');
        await click(page,'Confirm receipt recording');await includesText(page,'Receipt recorded in the 4M ledger.');
        const after=(await calls(page)).filter(([name])=>name==='admin-paystack-backfill');
        assert.deepEqual(after[1],['admin-paystack-backfill',{action:'record',token:'a'.repeat(64),reason:'Reviewed source receipt',scopeId:'all',reference:'unmatched-reference'}]);
        await click(page,'Close and refresh gateway');
        await includesText(page,'Recorded as unallocated');
        assert.equal(await page.evaluate(()=>[...document.querySelectorAll('button')].some(node=>node.textContent==='Review missing receipt')),false);
    });
});

test('Paystack allocation reviews the existing receipt and leaves it out of missing-receipt batches',async()=>{
    await withPage('gateway-allocation',platform,'all',async page=>{
        const panel = 'section[aria-label="Review Paystack receipt allocation"]';
        const receiptCalls = async () => (await calls(page)).filter(([name])=>name==='admin-paystack-backfill').map(([,args])=>args);
        await click(page,'Paystack gateway');
        await includesText(page,'Recorded as unallocated');
        await input(page,'input[aria-label="Search gateway transactions"]','EVREG-FIXTURE-ALLOCATION');
        await click(page,'Review all missing receipts');
        await includesText(page,'There are no unmatched successful receipts in these results.');
        assert.deepEqual(await receiptCalls(),[]);
        await click(page,'Review allocation');
        await includesText(page,'1 existing entry will be marked paid');
        await click(page,'Cancel receipt review');
        assert.deepEqual((await receiptCalls()).map(row=>row.action),['review']);
        await click(page,'Review allocation');
        await includesText(page,'1 existing entry will be marked paid');
        assert.equal(await page.$$eval(`${panel} button`,buttons=>buttons.find(button=>button.textContent==='Confirm receipt allocation').disabled),true);
        await input(page,`${panel} textarea`,'Verified the original saved registration');
        await click(page,'Confirm receipt allocation');
        await includesText(page,'The existing receipt was allocated in the 4M ledger.');
        assert.deepEqual((await receiptCalls()).slice(2),[{action:'record',token:'a'.repeat(64),reason:'Verified the original saved registration',
            scopeId:'all',reference:'EVREG-FIXTURE-ALLOCATION'}]);
        await click(page,'Close and refresh gateway');
        await includesText(page,'Our fixture event');
        assert.equal(await page.evaluate(()=>[...document.querySelectorAll('button')].some(button=>button.textContent==='Review allocation')),false);
    });
});

test('gateway bulk reviews every matching page in bounded confirmed batches and retries using fresh evidence',async()=>{
    await withPage('gateway-bulk',platform,'all',async page=>{
        const reviewed = async () => (await calls(page)).filter(([name,args])=>name==='admin-paystack-backfill'&&args.action==='review').map(([,args])=>args.reference);
        const recorded = async () => (await calls(page)).filter(([name,args])=>name==='admin-paystack-backfill'&&args.action==='record').map(([,args])=>args.reference);
        const expected = Array.from({length:12},(_,index)=>'bulk-'+String(index+1).padStart(2,'0'));
        await click(page,'Paystack gateway');
        await input(page,'input[aria-label="Search gateway transactions"]','bulk-');
        await includesText(page,'Page 1 of 2');
        assert.equal((await page.$eval('table[aria-label], .fo-detail-table',table=>table.innerText)).includes('bulk-12'),false);
        await click(page,'Review all missing receipts');
        await includesText(page,'12 missing receipts in the filtered results. Batch 1 of 2.');
        await includesText(page,'Record as unallocated funds.');
        assert.deepEqual(await reviewed(),expected.slice(0,10));
        assert.deepEqual(await recorded(),[]);
        await click(page,'Select all ready receipts');
        await input(page,'section[aria-label="Review missing Paystack receipts"] textarea','Reviewed first batch');
        await click(page,'Confirm receipt recording');
        await includesText(page,'Receipt recording results');
        assert.deepEqual(await recorded(),expected.slice(0,10));
        await click(page,'Review next batch');
        await includesText(page,'Batch 2 of 2.');
        await includesText(page,'The receipt operation could not be confirmed.');
        assert.deepEqual(await reviewed(),expected);
        assert.deepEqual(await recorded(),expected.slice(0,10));
        await click(page,'Retry batch verification');
        await page.waitForFunction(()=>document.querySelectorAll('section[aria-label="Review missing Paystack receipts"] li').length>=2
            && [...document.querySelectorAll('section[aria-label="Review missing Paystack receipts"] li')].filter(row=>row.innerText.includes('Record as unallocated funds.')).length===2);
        await click(page,'Select all ready receipts');
        await input(page,'section[aria-label="Review missing Paystack receipts"] textarea','Verified remaining receipts');
        await click(page,'Confirm receipt recording');
        await includesText(page,'Receipt recording results');
        assert.deepEqual(await recorded(),expected);
        assert.deepEqual(await reviewed(),[...expected,'bulk-11','bulk-12']);
        await click(page,'Recheck receipt results');
        await includesText(page,'An existing ledger entry already uses this receipt.');
        assert.deepEqual(await reviewed(),[...expected,'bulk-11','bulk-12','bulk-11','bulk-12']);
        assert.deepEqual(await recorded(),expected);
        await click(page,'Close and refresh gateway');
        await click(page,'Review all missing receipts');
        await includesText(page,'There are no unmatched successful receipts in these results.');
        assert.deepEqual(await recorded(),expected);
    });
});

test('bulk recovery writes only checked receipt evidence and can review later batches while earlier receipts stay unmatched',async()=>{
    await withPage('gateway-bulk',platform,'all',async page=>{
        await page.setOfflineMode(true);
        const panel = 'section[aria-label="Review missing Paystack receipts"]';
        const recordCalls = async () => (await calls(page)).filter(([name,args])=>name==='admin-paystack-backfill'&&args.action==='record').map(([,args])=>args);
        const choose = reference => page.click(`${panel} input[aria-label="Select receipt ${reference}"]`);
        const isConfirmDisabled = () => page.$eval(panel,section=>[...section.querySelectorAll('button')].find(button=>button.textContent==='Confirm receipt recording').disabled);
        const expected = (reference, number, reason) => ({ action:'record', reference, scopeId:'all', token:number.toString(16).padStart(64,'0'), reason });

        await click(page,'Paystack gateway');
        await input(page,'input[aria-label="Search gateway transactions"]','bulk-');
        await includesText(page,'Page 1 of 2');
        await click(page,'Review all missing receipts');
        await includesText(page,'0 of 10 ready receipts selected.');
        await input(page,`${panel} textarea`,'Reason without a selection');
        assert.equal(await isConfirmDisabled(),true);
        assert.equal(await page.$$eval(`${panel} button`,buttons=>buttons.some(button=>button.textContent==='Review next batch'&&!button.disabled)),true);
        await choose('bulk-02');
        await click(page,'Clear selection');
        await includesText(page,'0 of 10 ready receipts selected.');
        assert.deepEqual(await recordCalls(),[]);

        await choose('bulk-02');
        await input(page,`${panel} textarea`,'Reviewed exact second receipt');
        await click(page,'Confirm receipt recording');
        await includesText(page,'0 of 9 ready receipts selected.');
        assert.deepEqual(await recordCalls(),[expected('bulk-02',2,'Reviewed exact second receipt')]);

        await choose('bulk-05');
        await input(page,`${panel} textarea`,'Reviewed exact fifth receipt');
        await click(page,'Confirm receipt recording');
        await includesText(page,'0 of 8 ready receipts selected.');
        const recordedFirstBatch = [expected('bulk-02',2,'Reviewed exact second receipt'),expected('bulk-05',5,'Reviewed exact fifth receipt')];
        assert.deepEqual(await recordCalls(),recordedFirstBatch);

        await choose('bulk-03');
        await input(page,`${panel} textarea`,'Deferred despite a selection');
        await click(page,'Review next batch');
        await includesText(page,'Batch 2 of 2.');
        await includesText(page,'0 of 1 ready receipts selected.');
        assert.equal(await page.$(`${panel} input[aria-label="Select receipt bulk-12"]`),null);
        await click(page,'Earlier batch results','summary');
        await includesText(page,'bulk-03 · Left for later review.');
        assert.deepEqual(await recordCalls(),recordedFirstBatch);

        await choose('bulk-11');
        await input(page,`${panel} textarea`,'Reviewed later receipt');
        await click(page,'Confirm receipt recording');
        await page.waitForFunction(selector=>document.querySelector(selector)?.querySelector('h2')?.textContent==='Receipt recording results',{},panel);
        const recorded = [...recordedFirstBatch,expected('bulk-11',11,'Reviewed later receipt')];
        assert.deepEqual(await recordCalls(),recorded);

        await click(page,'Close and refresh gateway');
        await click(page,'Review all missing receipts');
        await includesText(page,'9 missing receipts in the filtered results. Batch 1 of 1.');
        assert.deepEqual(await recordCalls(),recorded);
    });
});

test('gateway Missing in 4M matches the full search, jumps to exact pages and stops when ledger evidence or authority is unavailable',async()=>{
    const table = '[aria-label="Paystack gateway transactions"]';
    const check = 'input[type="checkbox"]';
    const search = 'input[aria-label="Search gateway transactions"]';
    const pages = 'nav[aria-label="Gateway pages"]';
    await withPage('gateway-missing',platform,'all',async page=>{
        await click(page,'Paystack gateway');
        await input(page,search,'bulk-');
        await includesText(page,'17 matching live transactions');
        await click(page,'Missing in 4M','label:has('+check+')');
        await includesText(page,'12 matching live transactions');
        assert.equal(await page.$eval(pages+' [aria-current="page"]',button=>button.textContent),'1');
        await page.focus(pages+' button[aria-label="Page 2"]');
        await page.keyboard.press('Enter');
        await includesText(page,'Page 2 of 2');
        const last = await page.$eval(table+' tbody',tbody=>tbody.innerText);
        assert.match(last,/bulk-11.*bulk-12/s);
        assert.doesNotMatch(last,/bulk-(01|linked|failed|legacy|exact-alias|ambiguous)/);
        await input(page,search,'bulk-12');
        await includesText(page,'1 matching live transactions');
        assert.match(await page.$eval(table+' tbody',tbody=>tbody.innerText),/bulk-12/);
        await page.evaluate(()=>{window.fixture.failLedgerLookup=true});
        await click(page,'Refresh gateway');
        await includesText(page,'4M ledger matches could not be checked for every result.');
        assert.equal(await page.$(table),null);
        await page.evaluate(()=>{window.fixture.failLedgerLookup=false;window.fixture.revokeGateway=true});
        await click(page,'Try again');
        await includesText(page,'Platform Finance access could not be verified.');
        assert.equal(await page.$(table),null);
        assert.equal((await calls(page)).some(([name])=>name==='admin-paystack-backfill'),false);
    });
    await withPage('gateway-missing',{role:'custom',allowed_tabs:['finance'],module_permissions:{finance:{allowedTabs:['transactions']}}},'all',async page=>{
        await includesText(page,'unmatched-reference');
        assert.equal(await page.$(check),null);
        assert.equal((await calls(page)).some(([name])=>name==='admin-paystack-backfill'),false);
    });
});

test('gateway payer name matches only an exact authorised payer profile across pages and fails closed on a new name lookup',async()=>{
    const table = '[aria-label="Paystack gateway transactions"]';
    const name = 'input[aria-label="Search payer name"]';
    const search = 'input[aria-label="Search gateway transactions"]';
    await withPage('gateway-names',platform,'all',async page=>{
        await click(page,'Paystack gateway');
        await includesText(page,'16 matching live transactions');
        assert.doesNotMatch(await page.$eval(table+' tbody',body=>body.innerText),/recorded-payer/);
        assert.equal((await calls(page)).some(([operation])=>operation==='name-projection'),false);

        await input(page,name,'Fixture Payer');
        await includesText(page,'1 matching live transactions');
        const result = await page.$eval(table+' tbody',body=>body.innerText);
        assert.match(result,/recorded-payer.*Named fixture payer/s);
        assert.doesNotMatch(result,/different-exact-email|ambiguous-named-receipt|unmatched-same-payer-email/);
        assert.equal((await calls(page)).some(([operation])=>operation==='name-projection'),true);

        await page.evaluate(()=>{window.fixture.failPayerLookup=true});
        await click(page,'Refresh gateway');
        await includesText(page,'Payer names could not be verified.');
        assert.equal(await page.$(table),null);
        await input(page,name,'');
        await input(page,search,'payer+name@example.invalid');
        await includesText(page,'3 matching live transactions');
        assert.match(await page.$eval(table+' tbody',body=>body.innerText),/unmatched-same-payer-email/);
        await input(page,search,'different-exact-email');
        await includesText(page,'1 matching live transactions');
        assert.match(await page.$eval(table+' tbody',body=>body.innerText),/different-exact-email/);
        assert.equal((await calls(page)).some(([operation])=>operation==='admin-paystack-backfill'),false);
    });
    await withPage('gateway-names',{role:'custom',allowed_tabs:['finance'],module_permissions:{finance:{allowedTabs:['transactions']}}},'all',async page=>{
        await input(page,name,'Fixture Payer');
        await includesText(page,'1 matching live transactions');
        assert.match(await page.$eval(table+' tbody',body=>body.innerText),/recorded-payer/);
    });
    await withPage('gateway-names',owner,'org:our-org',async page=>{
        await includesText(page,'Recorded payments require platform super-admin access.');
        assert.equal(await page.$(name),null);
        assert.equal((await calls(page)).some(([operation])=>operation==='name-projection'),false);
    });
});

const financeLedgerGrant = (events = [14]) => ({
    role:'custom', allowed_tabs:['finance'], module_permissions:{finance:{allowedTabs:['users'],allowedEvents:events}},
});

test('standalone Finance Users can inspect and export only exact assigned ledger payments',async()=>{
    await withPage('finance-ledger-assigned',financeLedgerGrant(),'all',async page=>{
        await click(page,'User ledger');
        await includesText(page,'Assigned finance events');
        await click(page,'View ledger');
        await includesText(page,'assigned-entry-failed');
        const ledgerText = await page.$eval('table[aria-label="Selected player payment records"]',table=>table.innerText);
        assert.match(ledgerText,/EVREG-FIXTURE-14/);
        assert.doesNotMatch(ledgerText,/outside|Delete record/);
        assert.equal(await page.evaluate(()=>document.body.innerText.includes('Delete record')),false);
        await click(page,'Export detailed ledger CSV');
        await page.waitForFunction(()=>window.fixture.calls.some(([name])=>name==='csv'));
        await click(page,'Export player summary CSV');
        await page.waitForFunction(()=>window.fixture.calls.filter(([name])=>name==='csv').length===2);
        const scopes = (await calls(page)).filter(([type,table])=>type==='filtered-read'&&['payments','players'].includes(table));
        assert.ok(scopes.some(([,table])=>table==='payments'));
        assert.ok(scopes.some(([,table])=>table==='players'));
        for (const [,table,filters] of scopes) assert.deepEqual(filters,[table==='payments'?['in','event_id',[14]]:['in','id',[5]]]);
        const exports = (await calls(page)).filter(([name])=>name==='csv');
        assert.match(exports[0][2],/assigned-entry-failed/);
        assert.match(exports[1][2],/Fixture player/);
        assert.doesNotMatch(exports.map(row=>row[2]).join(' '),/outside|Outside/);
        await page.evaluate(()=>{window.fixture.liveGrant.module_permissions.finance.allowedEvents=[15]});
        await click(page,'Export detailed ledger CSV');
        await includesText(page,'Your User Ledger access or assigned events changed.');
        assert.equal((await calls(page)).filter(([name])=>name==='csv').length,2);
    });
});

test('standalone Users with no assignments only query IDs of current finance-managed events',async()=>{
    await withPage('finance-ledger-managed',financeLedgerGrant([]),'all',async page=>{
        await includesText(page,'Finance-managed events');
        await click(page,'View ledger');
        await includesText(page,'assigned-entry-failed');
        const actions = (await calls(page)).filter(([type])=>type==='filtered-read');
        assert.deepEqual(actions.find(([,table])=>table==='calendar'),['filtered-read','calendar',[['eq','finance_managed',true]]]);
        assert.deepEqual(actions.find(([,table])=>table==='payments'),['filtered-read','payments',[['in','event_id',[14]]]]);
        assert.equal(await page.evaluate(()=>document.body.innerText.includes('Delete record')),false);
    });
});

test('organisation owners receive no scoped or platform User Ledger from a direct-looking Users grant',async()=>{
    await withPage('finance-ledger-owner',{...financeLedgerGrant(),...owner},'org:our-org',async page=>{
        await includesText(page,'Our fixture event');
        assert.equal(await page.evaluate(()=>document.body.innerText.includes('User ledger')),false);
        assert.equal((await calls(page)).some(([type,table])=>type==='filtered-read'&&['payments','players'].includes(table)),false);
    });
});

async function gatewayDropdown(page, label, option) {
    const selector = 'button[aria-label="'+label+'"]';
    await page.waitForSelector(selector);
    await page.$eval(selector,node=>node.click());
    await page.waitForFunction(option=>[...document.querySelectorAll('[role="option"] span:first-child')].some(node=>node.textContent===option),{},option);
    await page.evaluate(option=>[...document.querySelectorAll('[role="option"] span:first-child')].find(node=>node.textContent===option).click(),option);
}

test('gateway receipt type filters exact stored licence types across pages and keeps unknown or ambiguous receipts unclassified',async()=>{
    await withPage('gateway-types',platform,'all',async page=>{
        const checkTable = async () => page.$eval('[aria-label="Paystack gateway transactions"] tbody',tbody=>tbody.innerText);
        await click(page,'Paystack gateway');
        await input(page,'input[aria-label="Search gateway transactions"]','type-fixture-');
        await includesText(page,'14 matching live transactions');
        assert.equal((await checkTable()).includes('type-fixture-full-alias'),false);
        assert.equal((await calls(page)).some(([name])=>name==='type-projection'),false);
        await gatewayDropdown(page,'Receipt type','Full licence');
        await includesText(page,'2 matching live transactions');
        assert.match(await checkTable(),/type-fixture-full-alias/);
        assert.doesNotMatch(await checkTable(),/type-fixture-temporary|type-fixture-ambiguous|type-fixture-missing/);
        await click(page,'Export page to Excel');
        await includesText(page,'Excel prepared with 2 transactions from this page.');
        const bytes = await page.evaluate(async()=>[...new Uint8Array(await window.fixture.exportBlob.arrayBuffer())]);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(Buffer.from(bytes));
        assert.equal(workbook.getWorksheet('Gateway page').rowCount,3);
        assert.ok(workbook.getWorksheet('Export details').getRows(1,20).some(row=>
            row.getCell(1).value==='Stored 4M receipt type'&&row.getCell(2).value==='Full licence'));
        await gatewayDropdown(page,'Gateway status','Failed');
        await includesText(page,'1 matching live transactions');
        assert.match(await checkTable(),/type-fixture-full-alias/);
        assert.doesNotMatch(await checkTable(),/type-fixture-full\s/);
        await gatewayDropdown(page,'Gateway status','All statuses');
        await gatewayDropdown(page,'Receipt type','Temporary licence');
        await includesText(page,'1 matching live transactions');
        assert.match(await checkTable(),/type-fixture-temporary/);
        assert.doesNotMatch(await checkTable(),/type-fixture-full/);
        await gatewayDropdown(page,'Receipt type','Unclassified / other');
        await includesText(page,'11 matching live transactions');
        await click(page,'Next');
        await includesText(page,'type-fixture-missing');
        await click(page,'Previous');
        await includesText(page,'type-fixture-ambiguous');
        assert.match(await checkTable(),/Multiple 4M records/);
        assert.doesNotMatch(await checkTable(),/type-fixture-full|type-fixture-temporary/);
        const selections = (await calls(page)).filter(([name])=>name==='type-projection');
        assert.ok(selections.length);
        for (const [,fields,filters] of selections) {
            assert.equal(fields,'id,is_test,payment_method,payment_type,reference,client_reference:metadata->>client_reference,paystack_reference:metadata->>paystack_ref,parent_reference:metadata->>parent_reference,original_gateway_reference:metadata->original_trx->>id');
            assert.ok(filters.some(([operator,key,ids])=>operator==='in'&&['reference','metadata->>client_reference','metadata->>paystack_ref',
                'metadata->>parent_reference','metadata->original_trx->>id'].includes(key)
                &&ids.every(id=>id.startsWith('type-fixture-'))));
        }
        assert.equal((await calls(page)).some(([name])=>name==='admin-paystack-backfill'),false);
    });
});

test('gateway errors do not silently assign stored receipt types',async()=>{
    await withPage('gateway-types',platform,'all',async page=>{
        await click(page,'Paystack gateway');
        await input(page,'input[aria-label="Search gateway transactions"]','type-fixture-');
        await includesText(page,'14 matching live transactions');
        await page.evaluate(()=>{window.fixture.failClassification=true});
        await gatewayDropdown(page,'Receipt type','Unclassified / other');
        await includesText(page,'Stored receipt types could not be verified.');
        assert.equal(await page.$('[aria-label="Paystack gateway transactions"]'),null);
        await page.evaluate(()=>{window.fixture.failClassification=false});
        await click(page,'Try again');
        await includesText(page,'11 matching live transactions');
    });
});

test('licence history distinguishes the bundled checkout total, entry portion, and other recorded amounts',async()=>{
    await withPage('licences-player-history',platform,'all',async page=>{
        const table = 'table[aria-label="Licence payments"]';
        await page.waitForSelector(table+' tbody tr');
        const rows = await page.$$eval(table+' tbody tr', rows=>rows.map(row=>Array.from(row.cells,cell=>cell.innerText)));
        assert.equal(rows.length,3);
        assert.match(rows[0][3],/^R\s*720[.,]00/);
        assert.match(rows[0][3],/Checkout total/);
        assert.match(rows[0][3],/Event entry portion R\s*600[.,]00/);
        assert.match(rows[1][3],/^R\s*455[.,]00/);
        assert.match(rows[1][3],/Recorded event amount/);
        assert.doesNotMatch(rows[1][3],/Checkout total/);
        assert.match(rows[2][4],/failed/);
        await click(page,'Licence allocations',table+' tbody tr:first-child summary');
        const allocated = await page.$eval(table+' tbody tr:first-child td:nth-child(4) details',details=>details.innerText);
        assert.match(allocated,/Temporary licence.*R\s*120[.,]00.*success/s);
        await click(page,'Payment references',table+' tbody tr:first-child summary');
        const references = await page.$$eval(table+' tbody tr:first-child details[open] code',items=>items.map(item=>item.textContent));
        assert.deepEqual(references,['REGEV-SPLIT-14','LIC-REGEV-SPLIT-14']);
        const requests = await calls(page);
        assert.deepEqual(requests.filter(([name])=>name==='get_player_licenses'),[['get_player_licenses',{p_player_id:5}]]);
        assert.equal(requests.some(([name,args])=>name==='manage_license'&&!['list','players'].includes(args.p_action)),false);
    });
    await withPage('licences-player-history',owner,'org:our-org',async page=>{
        await includesText(page,'Platform Licences access is required.');
        assert.equal(await page.$('table[aria-label="Licence payments"]'),null);
        assert.equal((await calls(page)).some(([name])=>name==='get_player_licenses'),false);
    });
});

const payoutAmountInput = 'label.lw-field:has(> input[type="number"]) > input[max]';
const payoutConfirmation = 'label.lw-check input[type="checkbox"]';
const payoutRequests = async page => (await calls(page)).filter(([name,args])=>name==='organisation_banking'&&args.p_action==='request');
async function selectPayoutEvent(page) {
    await click(page,'Select a manual event');
    await click(page,'Our fixture event','[role="option"]');
}
async function isPayoutReviewDisabled(page) {
    return page.$$eval('button',buttons=>buttons.find(button=>button.textContent==='Review payout request').disabled);
}
async function hasUseMax(page) {
    return page.$$eval('button',buttons=>buttons.some(button=>button.textContent==='Use max'));
}

test('payout Use max fills the verified first cap and preserves a manual draft across destination refresh',async()=>{
    await withPage('payout-use-max-future',owner,'org:our-org',async page=>{
        await includesText(page,'Request event payout');
        assert.equal(await hasUseMax(page),false);
        await selectPayoutEvent(page);
        await input(page,payoutAmountInput,'169.25');
        assert.equal(await page.$eval(payoutAmountInput,input=>input.max),'285');
        await click(page,'Use Fixture Bank','label');
        assert.equal(await isPayoutReviewDisabled(page),false);

        await page.evaluate(()=>{
            window.fixture.updatedBanking={saved:true,bank_name:'Replacement Bank',last_four:'0229',version:'replacement-version'};
        });
        await click(page,'Refresh requests');
        await includesText(page,'Replacement Bank');
        await page.waitForSelector(payoutAmountInput);
        assert.equal(await page.$eval(payoutAmountInput,input=>input.value),'169.25');
        assert.equal(await page.$eval(payoutConfirmation,input=>input.checked),false);

        await click(page,'Use max');
        assert.equal(await page.$eval(payoutAmountInput,input=>input.value),'285');
        assert.equal(await isPayoutReviewDisabled(page),true);
        assert.deepEqual(await payoutRequests(page),[]);
        await click(page,'Use Replacement Bank','label');
        await click(page,'Review payout request');
        await includesText(page,'Replacement Bank · Account ending 0229 for manual processing.');
        assert.deepEqual(await payoutRequests(page),[]);
        await verifyMfa(page);
        await includesText(page,'Payout request saved');
        const request = (await payoutRequests(page))[0][1];
        assert.equal(request.p_org_id,'our-org');
        assert.equal(request.p_data.event_id,14);
        assert.equal(request.p_data.amount,285);
        assert.equal(request.p_data.expected_version,'replacement-version');
    });
});

test('payout Use max reloads a reduced final cap after a fresh settlement rejects the earlier amount',async()=>{
    await withPage('payout-use-max-final',owner,'org:our-org',async page=>{
        await selectPayoutEvent(page);
        await click(page,'Use max');
        assert.equal(await page.$eval(payoutAmountInput,input=>input.value),'570');
        await click(page,'Use Fixture Bank','label');
        await click(page,'Review payout request');
        await page.evaluate(()=>{window.fixture.interimPaid=100});
        await verifyMfa(page);
        await includesText(page,'The available payout changed.');
        await page.waitForSelector(payoutAmountInput);
        assert.equal(await page.$eval(payoutAmountInput,input=>input.max),'470');
        assert.equal(await page.$eval(payoutAmountInput,input=>input.value),'570');
        assert.equal(await isPayoutReviewDisabled(page),true);
        assert.deepEqual(await payoutRequests(page),[]);
        await click(page,'Use max');
        assert.equal(await page.$eval(payoutAmountInput,input=>input.value),'470');
        assert.equal(await isPayoutReviewDisabled(page),true);
    });
});

test('payout Use max is unavailable with a pending request, missing destination or foreign scope',async()=>{
    await withPage('payout-admin',platform,'org:our-org',async page=>{
        await selectPayoutEvent(page);
        await includesText(page,'This event already has a pending payout request.');
        assert.equal(await hasUseMax(page),false);
    });
    await withPage('payout-use-max-unbanked',owner,'org:our-org',async page=>{
        await selectPayoutEvent(page);
        await includesText(page,'Add banking details before requesting a payout.');
        assert.equal(await hasUseMax(page),false);
    });
    await withPage('payout-use-max-final',owner,'org:other-org',async page=>{
        await includesText(page,'Select an organisation you own or administer.');
        assert.equal(await hasUseMax(page),false);
        assert.deepEqual(await payoutRequests(page),[]);
    });
});

async function startUnconfirmedPayout(page) {
    await selectPayoutEvent(page);
    await input(page,payoutAmountInput,'140.50');
    await click(page,'Use Fixture Bank','label');
    await click(page,'Review payout request');
    await verifyMfa(page);
    await includesText(page,'The payout request result could not be confirmed.');
    return (await payoutRequests(page))[0][1];
}
const countMfa = async page => (await calls(page)).filter(([name])=>name==='mfa').length;
const retryDisabled = page => page.$$eval('button',buttons=>buttons.find(button=>button.textContent==='Retry same payout request').disabled);

test('read-only payout status recovers a saved request after an ambiguous response',async()=>{
    await withPage('payout-retry-saved',owner,'org:our-org',async page=>{
        const original = await startUnconfirmedPayout(page);
        await page.evaluate(()=>{window.fixture.updatedBanking={saved:true,bank_name:'New Fixture Bank',last_four:'0123',version:'new-version'}});
        await click(page,'Check request status');
        await includesText(page,'The original payout request was found in payout history.');
        await includesText(page,'Ending 0155');
        assert.equal((await payoutRequests(page)).length,1);
        assert.equal(await countMfa(page),1);
        assert.equal((await calls(page)).some(([name])=>name==='send-email'),false);
        assert.deepEqual((await calls(page)).find(([name,args])=>name==='organisation_banking'&&args.p_action==='list'&&args.p_data.event_id),
            ['organisation_banking',{p_action:'list',p_org_id:'our-org',p_data:{event_id:original.p_data.event_id}}]);
    });
});

test('payout retries reuse one UUID after an explicit recheck and fresh MFA for the original draft',async()=>{
    await withPage('payout-retry-unsaved',owner,'org:our-org',async page=>{
        const original = await startUnconfirmedPayout(page);
        await input(page,payoutAmountInput,'141.50');
        await click(page,'Use Fixture Bank','label');
        assert.equal(await isPayoutReviewDisabled(page),true);
        assert.equal(await retryDisabled(page),true);
        assert.equal(await countMfa(page),1);
        assert.equal((await payoutRequests(page)).length,1);

        await input(page,payoutAmountInput,'140.50');
        await click(page,'Check request status');
        await includesText(page,'The original request has not appeared in payout history.');
        await click(page,'Retry same payout request');
        await includesText(page,'Verify to send this payout request');
        const checks = (await calls(page)).filter(([name,args])=>name==='organisation_banking'&&args.p_action==='list'&&args.p_data.event_id===14);
        assert.equal(checks.length,2);
        assert.equal(await countMfa(page),1);
        assert.equal((await payoutRequests(page)).length,1);
        await verifyMfa(page);
        await includesText(page,'Payout request saved');
        const requests = await payoutRequests(page);
        assert.equal(requests.length,2);
        assert.deepEqual(requests[1][1],original);
        assert.equal((await calls(page)).filter(([name,args])=>name==='organisation_banking'&&args.p_action==='list'&&args.p_data.event_id===14).length,3);
        assert.equal((await calls(page)).filter(([name])=>name==='send-email').length,1);
    });
});

test('payout retry blocks a changed destination before MFA and detects a delayed original save after MFA',async()=>{
    await withPage('payout-retry-unsaved',owner,'org:our-org',async page=>{
        const original = await startUnconfirmedPayout(page);
        await page.evaluate(()=>{window.fixture.updatedBanking={saved:true,bank_name:'New Fixture Bank',last_four:'0123',version:'new-version'}});
        await click(page,'Retry same payout request');
        await includesText(page,'The original payout destination changed.');
        const previous = await page.$eval('[aria-label="Previous payout request"]',panel=>panel.innerText);
        assert.match(previous,/Fixture Bank · Account ending 0155/);
        assert.doesNotMatch(previous,/0123/);
        assert.equal(await countMfa(page),1);
        assert.deepEqual((await payoutRequests(page)).map(([,args])=>args),[original]);
    });
    await withPage('payout-retry-unsaved',owner,'org:our-org',async page=>{
        const original = await startUnconfirmedPayout(page);
        await click(page,'Retry same payout request');
        await includesText(page,'Verify to send this payout request');
        await page.evaluate(()=>{window.fixture.updatedBanking={saved:true,bank_name:'New Fixture Bank',last_four:'0123',version:'new-version'}});
        await verifyMfa(page);
        await includesText(page,'The original payout destination changed.');
        assert.deepEqual((await payoutRequests(page)).map(([,args])=>args),[original]);
    });
    await withPage('payout-retry-unsaved',owner,'org:our-org',async page=>{
        const original = await startUnconfirmedPayout(page);
        await click(page,'Retry same payout request');
        await includesText(page,'Verify to send this payout request');
        await page.evaluate(input=>{
            window.fixture.appearedRequest={id:input.request_id,event_id:input.event_id,amount:input.amount,
                event_name:'Our fixture event',status:'pending',last_four:'0155'};
        },original.p_data);
        await verifyMfa(page);
        await includesText(page,'The original payout request was found in payout history.');
        assert.deepEqual((await payoutRequests(page)).map(([,args])=>args),[original]);
    });
});

test('a deterministic banking rejection does not offer an ambiguous retry',async()=>{
    await withPage('payout-retry-definite',owner,'org:our-org',async page=>{
        await selectPayoutEvent(page);
        await input(page,payoutAmountInput,'100.00');
        await click(page,'Use Fixture Bank','label');
        await click(page,'Review payout request');
        await verifyMfa(page);
        await includesText(page,'Banking details changed. Refresh and confirm the new account.');
        assert.equal(await page.$('[aria-label="Previous payout request"]'),null);
        assert.equal((await payoutRequests(page)).length,1);
    });
});

test('a platform organisation-picker refresh preserves the selected event and payout draft',async()=>{
    await withPage('payout-use-max-final',platform,'all',async page=>{
        await click(page,'Payout requests');
        await click(page,'Choose an organisation');
        await click(page,'Our organisation','[role="option"]');
        await selectPayoutEvent(page);
        await input(page,payoutAmountInput,'105.75');
        await click(page,'Use Fixture Bank','label');
        await page.evaluate(()=>window.fixture.render(1));
        await page.waitForFunction(()=>window.fixture.calls.filter(([name,args])=>name==='organisation_banking'&&args.p_action==='summary').length>=2);
        await page.waitForSelector(payoutAmountInput);
        assert.equal(await page.$eval(payoutAmountInput,input=>input.value),'105.75');
        assert.equal(await page.$eval(payoutConfirmation,input=>input.checked),false);
    });
});

test('licence register summary keeps all five figures readable at desktop and phone widths', async () => {
    const summary = '[aria-label="Licence register summary"]';
    await withPage('licences-register-summary', platform, 'all', async page => {
        await page.addStyleTag({ path:'src/pages/AdminPreview.css' });
        await page.addStyleTag({ path:'src/pages/admin-preview/LicensesWorkspace.css' });
        await page.setViewport({ width:1280, height:900 });
        await page.waitForFunction(selector => document.querySelector(selector+' dd')?.textContent === '1317', {}, summary);
        const layout = () => page.$$eval(summary+' dl > div', cards => cards.map(card => {
            const { width, top, left, right } = card.getBoundingClientRect();
            return { width, top, left, right, label:card.querySelector('dt').textContent,
                value:card.querySelector('dd').textContent, surface:getComputedStyle(card).backgroundColor,
                fits:card.scrollWidth === card.clientWidth, interactive:Boolean(card.querySelector('button,a')) };
        }));
        const desktop = await layout();
        assert.deepEqual(desktop.map(({label}) => label), [desktop[0].label,'Active','Upcoming','Expired','Revoked']);
        assert.match(desktop[0].label, /^\d{4} licences$/);
        assert.deepEqual(desktop.map(({value}) => value), ['1317','513','0','698','106']);
        assert.equal(new Set(desktop.map(({top}) => top)).size, 1);
        assert.equal(new Set(desktop.map(({surface}) => surface)).size, 5);
        assert.ok(desktop[0].width > desktop[1].width && desktop.every(card => card.fits && !card.interactive));

        await page.setViewport({ width:390, height:844 });
        const phone = await layout();
        assert.ok(phone[0].width > 2 * phone[1].width);
        assert.equal(new Set(phone.map(({top}) => top)).size, 3);
        assert.ok(phone.every(card => card.fits && card.left >= 0 && card.right <= 390));

        await gatewayDropdown(page, 'Year', 'All years');
        await page.waitForFunction(selector => document.querySelector(selector+' dd')?.textContent === '0', {}, summary);
        const filtered = await layout();
        assert.equal(filtered[0].label, 'All years licences');
        assert.deepEqual(filtered.map(({value}) => value), ['0','0','—','0','0']);
    });
});

test('licence register jumps to exact numbered pages using the current page size, filters and permissions',async()=>{
    const pages = 'nav[aria-label="Licence register pages"]';
    const standalone = {role:'custom',allowed_tabs:['licenses']};
    const latestList = async page => (await calls(page)).filter(([name,args])=>name==='manage_license'&&args.p_action==='list').at(-1)[1].p_input;
    const fixtureRow = (page,number) => page.waitForFunction(number=>
        document.querySelector('[aria-label="Licence register"] tbody a')?.textContent===`Fixture row ${number}`,{},number);
    const currentPage = page => page.$eval(pages+' [aria-current="page"]',button=>button.getAttribute('aria-label'));
    await withPage('licences-register-pages',standalone,'all',async page=>{
        await fixtureRow(page,1);
        assert.equal(await currentPage(page),'Page 1');
        assert.equal((await latestList(page)).page_size,50);
        await page.focus(pages+' button[aria-label="Page 5"]');
        await page.keyboard.press('Enter');
        await fixtureRow(page,201);
        assert.equal(await currentPage(page),'Page 5');
        assert.equal((await latestList(page)).page,4);
        assert.equal(await page.$eval(pages+' button[aria-label="Next page"]',button=>button.disabled),true);

        await gatewayDropdown(page,'Rows per page','25');
        await fixtureRow(page,1);
        assert.deepEqual([(await latestList(page)).page,(await latestList(page)).page_size],[0,25]);
        await page.click(pages+' button[aria-label="Page 10"]');
        await fixtureRow(page,226);
        await input(page,'input[placeholder="Name, email or licence number…"]','Fixture filter');
        await fixtureRow(page,1);
        const first=await latestList(page);
        assert.deepEqual([first.page,first.page_size,first.search],[0,25,'Fixture filter']);
        assert.equal(await page.$(pages+' button[aria-label="Page 10"]'),null);

        await page.click(pages+' button[aria-label="Page 5"]');
        await fixtureRow(page,101);
        assert.deepEqual(await latestList(page),{...first,page:4});
        await page.click(pages+' button[aria-label="Page 1"]');
        await fixtureRow(page,1);
        assert.deepEqual(await latestList(page),first);
    });
    await withPage('licences-register-pages',{...owner,allowed_tabs:['licenses']},'org:our-org',async page=>{
        await includesText(page,'Platform Licences access is required.');
        assert.equal(await page.$(pages),null);
        assert.equal((await calls(page)).some(([name])=>name==='manage_license'),false);
    });
});

test('licence register links open exact player URLs and browser Back restores the filters and page', async () => {
    const base = '/admin-preview/licenses';
    const register = '[aria-label="Licence register"]';
    const pages = 'nav[aria-label="Licence register pages"]';
    const search = 'input[placeholder="Name, email or licence number…"]';
    const currentRoute = page => page.$eval('[data-fixture-path]', node => node.textContent);
    const selectPage = (page, selector) => page.click(pages + ' ' + selector);
    await withPage('licences-register-pages', platform, 'all', async page => {
        await page.waitForSelector(register + ' tbody a');
        await input(page, search, 'Fixture filter');
        await page.waitForFunction(() => window.fixture.calls.some(([name, args]) =>
            name === 'manage_license' && args.p_action === 'list' && args.p_input.search === 'Fixture filter'));
        await selectPage(page, '[aria-label="Page 2"]');
        await includesText(page, 'Fixture row 51');
        const link = register + ' tbody a';
        assert.equal(await page.$eval(link, node => node.getAttribute('href')), base + '?license_player=5');
        await page.focus(link);
        await page.keyboard.press('Enter');
        await page.waitForSelector('[aria-label="Player licence coverage"]');
        assert.equal(await currentRoute(page), base + '?license_player=5');
        assert.deepEqual((await calls(page)).filter(([name]) => name === 'get_player_licenses'), [
            ['get_player_licenses', { p_player_id: 5 }],
        ]);
        await page.evaluate(() => window.fixture.navigate(-1));
        await page.waitForSelector(register);
        assert.equal(await currentRoute(page), base);
        assert.equal(await page.$eval(search, node => node.value), 'Fixture filter');
        assert.equal(await page.$eval(pages + ' [aria-current="page"]', node => node.getAttribute('aria-label')), 'Page 2');
        await page.evaluate(() => window.fixture.navigate(1));
        await page.waitForSelector('[aria-label="Player licence coverage"]');
        assert.equal(await currentRoute(page), base + '?license_player=5');
    });
});

test('licence lookup and payment review link to the same player and keep other route context', async () => {
    await withPage('licences-register-links', platform, 'all', async page => {
        const register = '/admin-preview/licenses?source=fixture#register';
        const record = '/admin-preview/licenses?source=fixture&license_player=5#register';
        await page.waitForSelector('details .lw-result');
        await click(page, 'Payments needing review (1)', 'summary');
        assert.equal(await page.$eval('details .lw-result', node => node.getAttribute('href')), record);
        await page.click('details .lw-result');
        await page.waitForSelector('[aria-label="Player licence coverage"]');
        assert.equal(await page.$eval('[data-fixture-path]', node => node.textContent), record);
        await click(page, 'All licences');
        assert.equal(await page.$eval('[data-fixture-path]', node => node.textContent), register);
        await input(page, 'input[placeholder="Type at least 2 characters…"]', 'Fixture');
        const found = 'section > a.lw-result';
        await page.waitForSelector(found);
        assert.equal(await page.$eval(found, node => node.getAttribute('href')), record);
    });
});

test('licence links reject ambiguous IDs and mismatched player records', async () => {
    await withPage('licences-player-invalid', platform, 'all', async page => {
        await includesText(page, 'This licence link does not identify one player.');
        assert.equal((await calls(page)).some(([name]) => name === 'get_player_licenses'), false);
        assert.equal(await page.$('[aria-label="Player licence coverage"]'), null);
        await click(page, 'All licences');
        await page.waitForSelector('[aria-label="Licence register"]');
    });
    await withPage('licences-player-wrong-id', platform, 'all', async page => {
        await includesText(page, 'The selected player’s licence records could not be verified.');
        assert.equal(await page.$('[aria-label="Player licence coverage"]'), null);
        assert.equal(await page.$('.lw-root h2'), null);
    });
});
