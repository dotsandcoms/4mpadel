import test from 'node:test';
import assert from 'node:assert/strict';
import { findFinancePayment, buildFinanceAllocations, loadEventRefunds } from '../src/utils/eventFinanceReconciliation.js';
import { calculateEventSettlement } from '../src/utils/eventSettlement.js';
import { paymentHasEntryCoverForRegistration, paymentMatchesRegistration } from '../src/utils/paymentRegistrationMatch.js';
const reg = (id, division='Open', status='registered', payment_status='paid') => ({id,email:'player@example.test',full_name:'Player',division,status,payment_status});
const pay = (id, amount, metadata, payment_method='paystack') => ({id,amount,metadata,payment_method,status:'success',payment_type:'event_entry_fee'});
test('replacement EFT wins over the older same-division Paystack checkout',()=>{
 const old=pay('old',650,{covers:[{type:'entry',email:'player@example.test',division:'Open'}]});
 const current=pay('new',600,{registration_id:'new-reg'},'eft');
 assert.equal(findFinancePayment([old,current],reg('new-reg')).id,'new');
});
test('an imported receipt keeps its original class label and reads back through the exact 4M registration', () => {
 const booked = { ...reg('native-open', '4M Open'), event_id: 86, division_id: 'open' };
 const other = { ...reg('native-mixed', '4M Mixed'), event_id: 86, division_id: 'mixed' };
 const registrations = [booked, other];
 const original = { ...pay('rankedin-open-receipt', 410, {
     participant_id: 'rankedin-participant',
     covers: [{ type: 'entry', email: booked.email, division: 'RankedIn Open' }],
 }, 'manual'), event_id: 86 };
 assert.equal(findFinancePayment([original], booked, [], registrations), null);
 const reconciled = { ...original, metadata: { ...original.metadata, registration_id: booked.id } };
 assert.equal(findFinancePayment([reconciled], booked, [], registrations), reconciled);
 assert.equal(findFinancePayment([reconciled], other, [], registrations), null);
 assert.deepEqual(buildFinanceAllocations(registrations, [reconciled]).map(row => [row.registration?.id, row.amount]),
     [['native-open', 410]]);
 assert.equal(reconciled.metadata.covers[0].division, 'RankedIn Open');
});
test('native Club League fees never match, credit or replace an ordinary booking', () => {
 const booking = { ...reg('a'), event_id: 70 };
 const ordinary = { ...pay('ordinary', 600, { registration_id: booking.id }), event_id: booking.event_id };
 const metadata = { source: 'native_club_league_fee', registrant_email: booking.email, registration_id: booking.id,
     covers: [{ type: 'entry', email: booking.email, division: booking.division }] };
 const clubFee = { ...pay('club', 250, metadata), event_id: booking.event_id, reference: 'CLUB-test', payment_type: 'club_league_entry_fee' };
 const clubRefund = { id: 'club-refund', payment_id: clubFee.id, event_registration_id: booking.id, amount: 250, status: 'processed' };
 for (const payment of [clubFee, { ...clubFee, payment_type: 'event_entry_fee' },
     { ...clubFee, payment_type: 'event_entry_fee', metadata: { ...metadata, source: 'native_club_league' } }]) {
     assert.equal(paymentMatchesRegistration(payment, booking), false);
     assert.equal(paymentHasEntryCoverForRegistration(payment, booking), false);
     assert.equal(findFinancePayment([payment], booking, [clubRefund]), null);
     assert.deepEqual(buildFinanceAllocations([booking], [payment, ordinary], [clubRefund]).map(row => row.payment.id), ['ordinary']);
     const settlement = calculateEventSettlement({ event: { id: booking.event_id, entry_fee: 600 }, registrations: [booking],
         payments: [payment, ordinary], refunds: [clubRefund] });
     assert.equal(settlement.grossEntryFees, 600);
     assert.equal(settlement.entryFeesRefunded, 0);
     assert.equal(settlement.dueToOrg, 570);
     assert.deepEqual(settlement.issues, []);
 }
});
test('explicit payment IDs do not match archived registrations by email',()=>{
 assert.equal(findFinancePayment([pay('p',600,{registration_id:'current'})],reg('archived','__archived__/old','withdrawn','pending')),null);
});
test('withdrawn pending divisions cannot borrow the active division payment',()=>{
 const p=pay('p',550,{covers:[{type:'entry',email:'player@example.test',division:'Open'}]});
 assert.equal(findFinancePayment([p],reg('old','Advanced','withdrawn','pending')),null);
 assert.equal(findFinancePayment([p],reg('active')).id,'p');
});
test('historical refunds and replacement collections are both allocated once',()=>{
 const old=pay('old',650,{covers:[{type:'entry',email:'player@example.test',division:'Open'}]});
 const current=pay('new',600,{registration_id:'current'},'eft');
 const refunds=[{id:'r',payment_id:'old',event_registration_id:'archived',status:'processed',amount:650,metadata:{cover_type:'entry'}}];
 const rows=buildFinanceAllocations([reg('current'),reg('archived','__archived__/old','withdrawn','refunded')],[old,current],refunds);
 assert.equal(rows.length,2);assert.equal(rows.reduce((s,r)=>s+r.amount,0),1250);
 assert.equal(findFinancePayment([old,current],reg('archived','__archived__/old','withdrawn','refunded'),refunds).id,'old');
});
test('partly refunded multi-division checkout retains both original entry portions',()=>{
 const p=pay('p',1200,{covers:['Open','Advanced'].map(division=>({type:'entry',email:'player@example.test',division})),division_entry_fees:{Open:600,Advanced:600}});
 const rows=buildFinanceAllocations([reg('one'),reg('two','Advanced','withdrawn','refunded')],[p],[{payment_id:'p',event_registration_id:'two',status:'processed',metadata:{cover_type:'entry'}}]);
 assert.deepEqual(rows.map(r=>r.amount),[600,600]);
});
test('a refunded checkout stays with the archived entry when the player re-enters unpaid',()=>{
 const original=reg('archived','__archived__/archived','withdrawn','refunded');
 const replacement=reg('replacement','Open','registered','pending');
 const p=pay('old',550,{covers:[{type:'entry',email:replacement.email,division:'Open'}],line_items:[{label:'Player — Open',amount:550}],division_entry_fees:{Open:550}});
 const refunds=[{payment_id:p.id,event_registration_id:original.id,status:'processed',amount:550,metadata:{cover_type:'entry'}}];
 assert.equal(findFinancePayment([p],replacement,refunds),null);
 assert.equal(findFinancePayment([p],original,refunds),p);
 const rows=buildFinanceAllocations([replacement,original],[p],refunds);
 assert.deepEqual(rows.map(row=>[row.registration?.id,row.payment.id,row.amount]),[['archived','old',550]]);
 assert.equal(replacement.payment_status,'pending');
});
test('a fresh same-division checkout funds the replacement without reusing the refunded receipt',()=>{
 const original=reg('archived','__archived__/archived','withdrawn','refunded');
 const replacement=reg('replacement');
 const covers=[{type:'entry',email:replacement.email,division:'Open'}];
 const old=pay('old',550,{covers});
 const current=pay('current',600,{covers});
 const refunds=[{payment_id:old.id,event_registration_id:original.id,status:'processed',amount:550,metadata:{cover_type:'entry'}}];
 assert.equal(findFinancePayment([old,current],replacement,refunds),current);
 const rows=buildFinanceAllocations([replacement,original],[old,current],refunds);
 assert.deepEqual(rows.map(row=>[row.registration?.id,row.payment.id,row.amount]),[['archived','old',550],['replacement','current',600]]);
});
test('several entry refunds reserve the full receipt, but failed and license refunds do not',()=>{
 const p=pay('p',550,{covers:[{type:'entry',email:'player@example.test',division:'Open'}]});
 const replacement=reg('replacement');
 const refund=(amount,status='processed',cover_type='entry')=>({payment_id:p.id,event_registration_id:'old',amount,status,metadata:{cover_type}});
 assert.equal(findFinancePayment([p],replacement,[refund(300),refund(250)]),null);
 assert.equal(findFinancePayment([p],replacement,[refund(550,'pending')]),null);
 assert.equal(findFinancePayment([p],replacement,[refund(550,'failed')]),p);
 assert.equal(findFinancePayment([p],replacement,[refund(550,'processed','license')]),p);
});
test('a partially refunded team checkout still allocates the other player entry',()=>{
 const first=reg('first','Open','withdrawn','refunded');
 const second={...reg('second'),email:'partner@example.test',full_name:'Partner'};
 const p=pay('team',1100,{covers:[first,second].map(r=>({type:'entry',email:r.email,division:r.division})),division_entry_fees:{Open:550}});
 const refunds=[{payment_id:p.id,event_registration_id:first.id,status:'processed',amount:550,metadata:{cover_type:'entry'}}];
 assert.equal(findFinancePayment([p],second,refunds),p);
 assert.deepEqual(buildFinanceAllocations([first,second],[p],refunds).map(row=>[row.registration?.id,row.amount]),[['first',550],['second',550]]);
});
test('verified division transfer reads the original checkout share alongside a new same-player entry', () => {
 const event = { id: 301, is_manual: true, entry_fee: 625 };
 const original = { ...reg('new', 'Intermediate'), event_id: 301, division_id: 'intermediate' };
 const moved = { ...original, id: 'moved', division: 'Advanced', division_id: 'advanced' };
 const partner = { ...original, id: 'partner', email: 'partner@example.test', full_name: 'Partner' };
 const originalCovers = [original, partner].map(row => ({ type: 'entry', email: row.email, division: row.division, division_id: row.division_id }));
 const team = { ...pay('team', 1100, {
     covers: originalCovers,
     original_trx: { metadata: { covers: originalCovers } },
     line_items: [{ label: 'Player — Intermediate', amount: 575 }, { label: 'Partner — Intermediate', amount: 525 }],
     verified_entry_transfers: [{
         cover_position: 1, registration_id: moved.id, event_id: event.id,
         email: moved.email.toUpperCase(), division_id: moved.division_id, division: moved.division,
     }],
 }), event_id: event.id, created_at: '2035-01-01T09:00:00Z' };
 const newReceipt = { ...pay('new-intermediate', 625, { covers: [originalCovers[0]] }), event_id: event.id, created_at: '2035-01-02T09:00:00Z' };
 const registrations = [moved, original, partner];
 const metadata = structuredClone(team.metadata);
 assert.equal(paymentMatchesRegistration(team, moved), true);
 for (const unrelated of [original, { ...moved, id: 'other' }, { ...moved, event_id: 302 }, { ...moved, division_id: 'other' }]) {
     assert.equal(paymentHasEntryCoverForRegistration(team, unrelated, { requireDivision: false }), false);
 }
 const wrongEmail = structuredClone(team);
 wrongEmail.metadata.verified_entry_transfers[0].email = 'different@example.test';
 assert.equal(paymentMatchesRegistration(wrongEmail, { ...moved, email: 'different@example.test' }), false);
 const payments = [team, newReceipt];
 assert.deepEqual(buildFinanceAllocations(registrations, payments).map(row => [row.registration?.id, row.payment.id, row.amount]),
     [[moved.id, team.id, 575], [partner.id, team.id, 525], [original.id, newReceipt.id, 625]]);
 const settlement = calculateEventSettlement({ event, registrations, payments });
 assert.deepEqual(settlement.issues, []);
 assert.equal(settlement.dueToOrg, 1638.75);
 assert.deepEqual(team.metadata, metadata);
});

test('an unverified old checkout share remains available for reconciliation without borrowing a new entry receipt', () => {
 const original = reg('new', 'Intermediate');
 const moved = reg('moved', 'Advanced');
 const partner = { ...original, id: 'partner', email: 'partner@example.test' };
 const cover = row => ({ type: 'entry', email: row.email, division: row.division });
 const older = { ...pay('team', 1200, { covers: [original, partner].map(cover), division_entry_fees: { Intermediate: 600 } }), created_at: '2035-01-01' };
 const newer = { ...pay('new-intermediate', 625, { covers: [cover(original)] }), created_at: '2035-01-02' };
 const payments = [older, newer];
 assert.equal(findFinancePayment(payments, moved, [], [moved, { ...original, status: 'withdrawn' }]), newer);
 assert.deepEqual(buildFinanceAllocations([moved, original, partner], payments).map(row => [row.registration?.id, row.payment.id, row.amount]),
     [[partner.id, older.id, 600], [undefined, older.id, 600], [original.id, newer.id, 625]]);
});

test('a moved entry cannot borrow the receipt for a new entry in its original division', () => {
 const moved = reg('moved', 'Advanced');
 const current = { ...reg('current', 'Intermediate'), email: 'PLAYER@example.test ' };
 const partner = { ...reg('partner', 'Intermediate'), email: 'partner@example.test', full_name: 'Partner' };
 const older = {
     ...pay('older-team', 1200, {
         covers: [current, partner].map(row => ({ type: 'entry', email: row.email, division: row.division })),
         division_entry_fees: { Intermediate: 600 },
     }),
     created_at: '2026-11-29T05:27:53Z',
 };
 const recent = {
     ...pay('new-intermediate', 600, {
         covers: [{ type: 'entry', email: moved.email, division: current.division }],
     }),
     created_at: '2026-11-29T13:32:54Z',
 };

 assert.deepEqual(
     buildFinanceAllocations([moved, current, partner], [older, recent])
         .map(row => [row.registration?.id ?? null, row.payment.id, row.amount]),
     [['partner', older.id, 600], [null, older.id, 600], ['current', recent.id, 600]],
 );
});

test('a single active entry can still match a receipt from before a division move', () => {
 const moved = reg('moved', 'Advanced');
 const withdrawn = reg('withdrawn', 'Intermediate', 'withdrawn', 'pending');
 const payment = pay('older', 600, {
     covers: [{ type: 'entry', email: moved.email, division: withdrawn.division }],
 });

 assert.equal(findFinancePayment([payment], moved, [], [moved, withdrawn]), payment);
});

test('unallocated receipts stay visible and allocations cannot exceed cash',()=>{
 const p=pay('p',600,{covers:[{type:'entry',email:'player@example.test',division:'Open'}]});
 assert.equal(buildFinanceAllocations([], [p])[0].amount,600);
 assert.throws(()=>buildFinanceAllocations([reg('one'),reg('two')],[p]),/allocated more than once/);
});
test('refund queries are batched and duplicates deduplicated',async()=>{
 const calls=[];const db={from:()=>({select:()=>({in:(column,ids)=>{calls.push(ids);return {order:()=>({range:async()=>({data:[{id:'r',event_registration_id:'refunded',status:'processed'}]})})};}})})};
 const rows=await loadEventRefunds(db,Array.from({length:65},(_,i)=>({id:`r${i}`})),[{id:'p'}]);
 assert.deepEqual(calls.map(c=>c.length),[30,30,5,1]);assert.equal(rows.length,1);
});
test('refund errors and hidden records cannot produce a zero-refund export',async()=>{
 const db={from:()=>({select:()=>({in:()=>({order:()=>({range:async()=>({error:{message:'request failed'}})})})})})};
 await assert.rejects(loadEventRefunds(db,[{id:'r'}],[]),/request failed/);
 const hidden={from:()=>({select:()=>({in:()=>({order:()=>({range:async()=>({data:[]})})})})})};
 await assert.rejects(loadEventRefunds(hidden,[{id:'r',payment_status:'refunded'}],[]),/missing/);
});

test('refunds linked only by original reference are loaded and retained across all pages', async () => {
 const rows=Array.from({length:1001},(_,i)=>({id:`f${i}`,paystack_reference:'REGEV-original',status:'processed',amount:1}));
 const columns=[];const db={from:()=>({select:()=>({in:(column,ids)=>{columns.push(column);return {order:()=>({range:async(from,to)=>({data:column==='paystack_reference'&&ids.includes('REGEV-original')?rows.slice(from,to+1):[]})})};}})})};
 const result=await loadEventRefunds(db,[],[{id:'new-ledger-id',reference:'REGEV-original'}]);
 assert.equal(result.length,1001);assert.ok(columns.includes('paystack_reference'));
});
