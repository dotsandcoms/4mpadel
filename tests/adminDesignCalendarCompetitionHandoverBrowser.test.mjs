import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixtureUrl = 'http://calendar-handover.fixture.invalid/';
const providerId = '9007199254741001';
const providerUrl = 'https://www.rankedin.com/en/tournament/' + providerId;
const reviewToken = 'd'.repeat(64);
const initialRosterToken = 'a'.repeat(64);
const refreshedRosterToken = 'b'.repeat(64);
const exportDigest = 'e'.repeat(64);
const transferToken = 'c'.repeat(64);
const divisionSetupToken = 'f'.repeat(64);
const setupDivisionName = 'LadiesChallengersAdvancedIndicativeWithAnUnbrokenSourceClassNameForThePhoneWidthFixture';
const linkedSetupDivision = '10000000-0000-4000-8000-000000000181';
const createdSetupDivision = '10000000-0000-4000-8000-000000000182';
const differentlyNamedDivision = '10000000-0000-4000-8000-000000000185';
const differentlyNamedDivisionLabel = 'Coastal Doubles';
const rosterExport = { classes: [{ name: 'Open Doubles', players: ['R000000001', 'F000000002'] }] };
const exportCsv = 'Id,SPIN,Name,Class,TeamId,TeamName,EntryDate,EntryInfo,PaymentDate,PaymentInfo\n'
  + 'R000000001,,Fixture Name,Open Doubles,1,Fixture team,2099-09-01,,,Private ledger\n'
  + 'F000000002,,Other Fixture Name,Open Doubles,1,Fixture team,2099-09-01,,,Private ledger\n';
const transferRosterExport = { classes: [{ name: 'Open Doubles', players: ['R000000001', 'R000000002'] }] };
const transferExportCsv = exportCsv.replace('F000000002', 'R000000002');
const receiptReviewToken = '8'.repeat(64);
const fixtureReceipts = [
  { receiptId: '10000000-0000-4000-8000-000000000191', receiptReference: 'MANUAL-RANKEDIN-ORIGINAL-REFERENCE-WIDTH-FIXTURE',
    playerName: 'Fixture Paid Player', divisionName: 'Coastal Doubles', amount: 410.5, currency: 'ZAR' },
  { receiptId: '10000000-0000-4000-8000-000000000192', receiptReference: 'MANUAL-RANKEDIN-SECOND',
    playerName: 'Fixture Paid Partner', divisionName: 'Coastal Doubles', amount: 330, currency: 'ZAR' },
];
const paidPairToken = '6'.repeat(64);
const fixturePaidPair = { classId: '8001', entryId: '6101', divisionName: 'Coastal Doubles',
  players: ['Fixture Paid Player', 'Fixture Pending Partner'], payments: [
    { status: 'paid', receiptReference: fixtureReceipts[0].receiptReference, amount: 410.5, currency: 'ZAR' },
    { status: 'pending' },
  ] };
const anotherPaidPair = { ...fixturePaidPair, entryId: '6102', players: ['Another Paid Player', 'Another Pending Partner'] };
const guestLinkToken = '10000000-0000-4000-8000-000000000152';
const guestRevokeToken = '10000000-0000-4000-8000-000000000153';

const fixture = `
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter, useLocation } from 'react-router-dom';
  import CalendarWorkspace from './src/pages/admin-preview/CalendarWorkspace.jsx';
  import './src/pages/AdminPreview.css';

  const user = { id: 'fixture-operator', email: 'admin@fixture.invalid' };
  const match = { id: 101, event_name: 'Upcoming Open for handover', start_date: '2099-11-12', end_date: '2099-11-13',
    slug: 'upcoming-open', is_manual: true, is_visible: true, organisation_id: 'fixture-org',
    rankedin_id: '${providerId}', rankedin_url: '${providerUrl}' };
  const rows = [match];
  const tenant = window.mode.startsWith('tenant');
  if(window.mode==='weekly')Object.assign(match,{is_weekly:true,series_id:'new-synthetic-series'});
  if(window.mode==='quick')match.is_quick_event=true;
  if(window.mode==='league')match.is_league=true;
  const paidPairExport=window.mode==='paid-pair-export';
  const receiptExport=window.mode==='receipt-export'||paidPairExport;
  const externalSignup=['imported','imported-unassigned','reopened'].includes(window.mode)||receiptExport;
  if(externalSignup)match.is_manual=false;
  if(window.mode==='imported-unassigned')match.organisation_id=null;
  if(['unlinked','reopened'].includes(window.mode)||window.mode.startsWith('tenant-native'))Object.assign(match,{rankedin_id:null,rankedin_url:null,is_manual:true});
  if(window.mode==='tenant-native-club')match.club_id='fixture-club';
  if(window.mode==='tenant-native-cancelled')match.cancelled_at='2026-12-03T07:00:00Z';
  let committed = null;
  let paidPairReceipt = null;
  const offersDivisionChoices = window.mode==='division-choices';
  const candidateDivisions = [
    {divisionId:'${linkedSetupDivision}',divisionName:'Open Doubles'},
    {divisionId:'${differentlyNamedDivision}',divisionName:'${differentlyNamedDivisionLabel}'},
  ];
  const savedDivisions = offersDivisionChoices ? candidateDivisions.map(choice=>({id:choice.divisionId,event_id:101,
    name:choice.divisionName,classId:null})) : [];
  const divisionPlan = [
    {classId:'8001',name:'Open Doubles',status:'link',divisionId:'${linkedSetupDivision}',divisionName:'Open Doubles',reason:null},
    {classId:'8002',name:'${setupDivisionName}',status:'create',divisionId:null,divisionName:null,reason:null},
    {classId:'8003',name:'Masters Doubles',status:'mapped',divisionId:'10000000-0000-4000-8000-000000000183',divisionName:'4M Masters Doubles',reason:null},
    {classId:'8004',name:'Mixed Doubles',status:'blocked',divisionId:null,divisionName:null,reason:'Multiple 4M divisions have this name.'},
  ];
  let guestLinked = window.mode==='saved-guest';
  const guestReview = () => ({eventId:'101',providerId:'${providerId}',classId:'7001',entryId:'151',state:guestLinked?'linked':'ready',reason:null,
    decisionId:guestLinked?'10000000-0000-4000-8000-000000000154':null,
    reviewToken:guestLinked?'${guestRevokeToken}':'${guestLinkToken}',allowedAction:guestLinked?'revoke':'link',expiresAt:'2099-12-03T06:00:00Z',
    evidenceKind:guestLinked?'registration_record':null,registrationId:'10000000-0000-4000-8000-000000000155',divisionName:'4M Doubles',
    knownPlayer:{playerId:'93',name:'Fixture Solo'},guestPlayer:{playerId:'94',name:'Fixture Guest'}});
  const receipt = fields => ({ eventId: '101', eventName: match.event_name,
    startDate: match.start_date, state: 'ready', providerId: '${providerId}', reason: null,
    reviewToken: '${reviewToken}', handedOverAt: null, sourceCheck: null,
    ...(externalSignup ? {registrationSource:'rankedin'} : {}), ...fields });
  if(window.mode==='reopened') {
    match.registration_closes_at='2099-11-11T18:00:00+02:00';
    committed=receipt({state:'complete',reviewToken:null,handedOverAt:'2026-12-03T06:00:00Z'});
  }
  const source = (state, reason = null) => ({ state, reason, providerId: '${providerId}', checkedAt: '2026-12-03T06:00:00Z' });
  const currentRosterToken = () => window.mirrorChanged ? '${refreshedRosterToken}' : '${initialRosterToken}';
  const expectedExport = window.mode==='transfer-export'||receiptExport ? ${JSON.stringify(transferRosterExport)} : ${JSON.stringify(rosterExport)};
  let receiptLinks = ${JSON.stringify(fixtureReceipts)};
  const transferEntries = [
    {classId:'7001',entryId:'160',divisionName:'4M Open Doubles',players:['Fixture Transfer Alpha','Fixture Transfer Beta']},
    ...(window.mode==='transfer-export' ? [] : [{classId:'7003',entryId:'161',divisionName:'4M Doubles Reserve Division',
      players:['Fixture Transfer Charlie','Fixture Transfer Delta']}]),
  ];
  const reconciliation = () => ({eventId:'101',providerId:'${providerId}',checkedAt:'2026-12-03T06:00:00Z',
    ...(offersDivisionChoices ? {
      sourceCoverage:{state:'verified',knownPeople:0,reportedPeople:0,recoveredPeople:0},
      summary:{providerTeams:0,matched:0,needsReview:0,localOnly:0},
      classes:divisionPlan.map(row=>{
        const saved=savedDivisions.find(item=>item.classId===row.classId);
        const mapped=Boolean(saved)||row.status==='mapped';
        return {classId:row.classId,name:row.name,divisionId:saved?.id||(mapped?row.divisionId:null),
          divisionName:saved?.name||(mapped?row.divisionName:null),status:mapped?'mapped':'missing_division',teams:[]};
      }),
    } : {
    sourceCoverage:{state:'limited',knownPeople:4,reportedPeople:5,recoveredPeople:1},summary:{providerTeams:3,matched:1,needsReview:2,localOnly:null},classes:[
      {classId:'7001',name:'Open Doubles',divisionId:'10000000-0000-4000-8000-000000000001',divisionName:'4M Doubles',status:'mapped',teams:[
        {entryId:'150',status:'matched',sourceIssue:null,identityEvidence:'profile',players:[{providerId:'R000000001',name:'Fixture One',playerId:'91'},
          {providerId:'R000000002',name:'Fixture Two',playerId:'92'}]},
        {entryId:'151',status:'partial_team',sourceIssue:'missing_player',guestReviewAvailable:true,players:[{providerId:'R000000003',name:'Fixture Solo',playerId:'93'},
          {providerId:null,name:null,playerId:null}]},
      ]},
      {classId:'7002',name:'Unlinked division',divisionId:null,divisionName:null,status:'missing_division',teams:[
        {entryId:'152',status:'invalid_class_link',sourceIssue:null,players:[{providerId:'R000000004',name:null,playerId:null},
          {providerId:'R000000005',name:null,playerId:null}]},
      ]},
    ]})});
  const client = {
    auth: { getUser:async()=>({data:{user}}) },
    from(table) {
      let selected=table==='calendar'?rows:table==='tournament_divisions'?savedDivisions:[];
      let range;
      if (window.mode.includes('approval-route')) window.calls.push(['table', table]);
      const query={select(){return query;},order(){return query;},not(){return query;},or(){return query;},is(){return query;},
        eq(key,value){selected=selected.filter(row=>row[key]===value);return query;},
        in(key,values){selected=selected.filter(row=>values.includes(row[key]));return query;},range(a,b){range=[a,b];return query;},abortSignal(){return query;},
        then(resolve,reject){return Promise.resolve({data:structuredClone(range?selected.slice(range[0],range[1]+1):selected),count:selected.length}).then(resolve,reject);}};
      return query;
    },
    async rpc(name,args={}) {
      window.calls.push([name,args]);
      if(window.mode==='player-history'&&name==='admin_preview_rankedin_player_history'){
        return {data:{page:1,pageSize:25,total:1,
          summary:{total:1,verified:0,unavailable:1,sharedLink:0,invalidLink:0,missingLink:0},
          rows:[{playerId:'9007199254740995',displayName:'Fictional archive player',rankedinId:'R000000042',
            status:'unavailable',verifiedMatches:null,verifiedAt:null,captureStatus:'gap',captureStage:'matches',
            unavailableReason:'archive_missing',captureAt:null,captureIssue:'player_match_feed_placeholder',reviewToken:null}]}};
      }
      if(window.mode==='player-history'&&name==='get_public_player_archived_tournament_results'){
        return {data:{source:'archive',coverage:'published-tournament-results',
          playerId:window.foreignArchive?'9007199254740996':'9007199254740995',rankedinId:'R000000042',
          revision:'f'.repeat(32),total:7,matches:[{MatchId:'9007199254741995',
            Info:{EventName:'Fictional Archived Open',ArchivedCalendarEventId:'101'},
            Score:{IsSummary:true,Score:[{Score1:6,Score2:3}]}}]}};
      }
      if(window.mode==='player-history' && ['review_admin_player_participation_capture','get_public_player_rankedin_participation'].includes(name)){
        return {error:{code:'PGRST202'}};
      }
      if(name==='account_is_active')return {data:!window.revoked};
      if(name==='is_super_admin')return {data:!tenant};
      if(name==='review_admin_event_competition_handover'){
        if(args.p_event!=='101')throw Error('History read used the wrong event');
        if(committed)return {data:committed};
        return {data:receipt({state:'unlinked',providerId:null,reviewToken:null})};
      }
      throw Error('Unexpected RPC '+name);
    },
    functions: { async invoke(name,{body}) {
      if(name!=='event-competition-handover'||body.eventId!=='101')throw Error('A different event escaped its exact review');
      window.calls.push(['edge-'+body.action,body]);
      if(body.action.startsWith('paid_pair_')){
        if(!paidPairExport||JSON.stringify(body.rosterExport)!==JSON.stringify(expectedExport))throw Error('Paid pair review escaped its exact roster');
        const base={eventId:'101',providerId:'${providerId}',checkedAt:'2026-12-03T06:00:00Z'};
        if(body.action==='paid_pair_review'){
          const entries=paidPairReceipt ? [] : [${JSON.stringify(fixturePaidPair)}];
          if(window.losePaidPairResponse)entries.push(${JSON.stringify(anotherPaidPair)});
          return {data:{...base,state:'ready',reviewToken:'${paidPairToken}',entries,moreAvailable:false}};
        }
        if(body.reviewToken!=='${paidPairToken}' || JSON.stringify(body.pairs)!==JSON.stringify([{classId:'8001',entryId:'6101'}]))
          throw Error('Paid pair confirmation escaped its exact selection');
        if(window.paidPairStale)return {error:{context:{status:409}}};
        if(paidPairReceipt)return {data:paidPairReceipt};
        paidPairReceipt={...base,state:'complete',transferred:1,remaining:window.losePaidPairResponse?1:0};
        window.calls.push(['fixture-paid-pair-applied',body]);
        if(window.losePaidPairResponse){
          await new Promise(resolve=>{window.losePaidPairResponseNow=resolve;});
          return {error:{name:'FunctionsFetchError'}};
        }
        return {data:paidPairReceipt};
      }
      if(body.action.startsWith('paid_receipt_')){
        if(!externalSignup|| (receiptExport
          ? JSON.stringify(body.rosterExport)!==JSON.stringify(expectedExport)
          : body.rosterExport!==undefined))throw Error('The receipt step escaped its reviewed roster');
        const base={eventId:'101',providerId:window.foreignReceiptSource?'7620':'${providerId}'};
        if(body.action==='paid_receipt_review')return {data:{...base,state:'ready',checkedAt:'2026-12-03T06:00:00Z',
          reviewToken:'${receiptReviewToken}',links:receiptLinks}};
        if(body.action!=='paid_receipt_confirm'||body.reviewToken!=='${receiptReviewToken}'
          ||body.receiptIds.some(id=>!receiptLinks.some(receipt=>receipt.receiptId===id)))throw Error('Receipt links escaped their review');
        if(window.receiptLinksStale)return {error:{context:{status:409}}};
        const selected=receiptLinks.filter(receipt=>body.receiptIds.includes(receipt.receiptId));
        if(window.changedLinkedReceipt)return {data:{...base,state:'complete',linked:selected.map(link=>({...link,amount:1}))}};
        await new Promise(resolve=>{window.finishReceiptLinks=resolve;});
        receiptLinks=receiptLinks.filter(receipt=>!body.receiptIds.includes(receipt.receiptId));
        return {data:{...base,state:'complete',linked:selected}};
      }
      if(body.action==='roster'){
        if(window.rosterUnavailable||window.mode==='saved-guest')return {error:{context:{status:502}}};
        const report=reconciliation();
        if(window.foreignRoster)report.providerId='7620';
        return {data:report};
      }
      if(body.action==='guest_list')return {data:{eventId:'101',providerId:'${providerId}',links:guestLinked?[{
        decisionId:'10000000-0000-4000-8000-000000000154',classId:'7001',entryId:'151',knownName:'Fixture Solo',guestName:'Fixture Guest',divisionName:'4M Doubles',
      }]:[]}};
      if(body.action.startsWith('guest_')){
        if(body.entryId!=='151'||body.classId!=='7001')throw Error('Guest request used the wrong roster entry');
        if(body.action.startsWith('guest_saved_')&&body.decisionId!=='10000000-0000-4000-8000-000000000154')throw Error('Saved guest request targeted the wrong decision');
        if(body.action==='guest_saved_review')return {data:guestReview()};
        if(body.action==='guest_saved_revoke'){
          if(body.reviewToken!=='${guestRevokeToken}'||!body.evidenceKind||!body.evidenceReference)throw Error('Saved removal escaped its evidence review');
          guestLinked=false;
          return {data:{...guestReview(),state:'blocked',reason:'assignment_removed',allowedAction:null,reviewToken:null,expiresAt:null}};
        }
        if(body.action==='guest_review')return {data:guestReview()};
        if(window.guestStale)return {error:{context:{status:409}}};
        if(body.reviewToken!==guestReview().reviewToken)throw Error('Guest action escaped its exact review');
        if(!body.evidenceKind||!body.evidenceReference)throw Error('Guest action omitted its evidence');
        if(body.action==='guest_link'){
          await new Promise(resolve=>{window.finishGuestLink=resolve;});
          guestLinked=true;
        }else if(body.action==='guest_revoke')guestLinked=false;
        else throw Error('Unexpected guest action '+body.action);
        return {data:guestReview()};
      }
      if(body.action==='division_setup_review'||body.action==='division_setup_confirm'){
        const base={eventId:'101',providerId:window.foreignDivisionSetup?'7620':'${providerId}',checkedAt:'2026-12-03T06:00:00Z'};
        if(window.divisionSetupBlocked)return {data:{...base,state:'blocked',reason:window.divisionSetupBlocked}};
        const availableDivisions=candidateDivisions.filter(choice=>!savedDivisions.some(saved=>saved.id===choice.divisionId&&saved.classId));
        const classes=divisionPlan.map(row=>{
          const saved=savedDivisions.find(saved=>saved.classId===row.classId);
          const current=saved?{...row,status:'mapped',divisionId:saved.id,divisionName:saved.name,reason:null}:row;
          return offersDivisionChoices?{...current,canLinkExisting:current.status!=='mapped'}:current;
        });
        if(body.action==='division_setup_review')return {data:{...base,state:'ready',reviewToken:'${divisionSetupToken}',classes,
          ...(offersDivisionChoices && {availableDivisions,availableDivisionsTruncated:false})}};
        if(body.reviewToken!=='${divisionSetupToken}')throw Error('Division setup lost its exact review');
        if(window.divisionSetupStale)return {error:{context:{status:409}}};
        const choices=new Map((body.divisionSelections||[]).map(selection=>[selection.classId,selection.divisionId]));
        const saved=classes.filter(row=>body.classIds.includes(row.classId)).map(row=>{
          if(!choices.has(row.classId))return {classId:row.classId,action:row.status,
            divisionId:row.divisionId||'${createdSetupDivision}',divisionName:row.divisionName||row.name};
          const candidate=availableDivisions.find(choice=>choice.divisionId===choices.get(row.classId));
          if(!row.canLinkExisting||!candidate)throw Error('Division setup used an unavailable choice');
          return {classId:row.classId,action:'link',...candidate};
        });
        if(new Set(saved.map(row=>row.divisionId)).size!==saved.length)throw Error('Division setup requested one division twice');
        if(window.foreignDivisionReceipt)saved[0].divisionId='10000000-0000-4000-8000-000000000184';
        else {
          await new Promise(resolve=>{window.finishDivisionSetup=resolve;});
          saved.forEach(row=>{
            const existing=savedDivisions.find(division=>division.id===row.divisionId);
            if(existing)existing.classId=row.classId;
            else savedDivisions.push({id:row.divisionId,event_id:101,name:row.divisionName,classId:row.classId});
          });
        }
        return {data:{...base,state:'complete',saved,remaining:classes.filter(row=>['create','link'].includes(row.status)&&!body.classIds.includes(row.classId)).length}};
      }
      if(body.action==='transfer_review'||body.action==='transfer_confirm'){
        if(window.mode==='transfer-export' && JSON.stringify(body.rosterExport)!==JSON.stringify(expectedExport))throw Error('Pair transfer lost its reviewed export');
        if(window.mode!=='transfer-export' && body.rosterExport)throw Error('Unexpected export on the live pair transfer');
        const base={eventId:'101',providerId:'${providerId}',checkedAt:'2026-12-03T06:00:00Z'};
        if(body.action==='transfer_review'){
          if(window.transferBlocked)return {data:{...base,state:'blocked',reason:'draw_published'}};
          return {data:{...base,providerId:window.foreignTransfer?'7620':base.providerId,state:'ready',transferToken:'${transferToken}',
            existing:4,blocked:2,entries:window.noTransferablePairs?[]:transferEntries}};
        }
        if(body.transferToken!=='${transferToken}')throw Error('Pair transfer used the wrong review token');
        if(window.transferStale)return {error:{context:{status:409}}};
        if(window.mismatchedTransferReceipt)return {data:{...base,state:'complete',transferred:transferEntries.length,remaining:1}};
        await new Promise(resolve=>{window.finishRosterTransfer=resolve;});
        return {data:{...base,state:'complete',transferred:transferEntries.length,remaining:2}};
      }
      if(body.action==='review'){
        if(window.mode==='missing')return {error:{context:{status:404}}};
        if(window.foreignEvent)return {data:receipt({eventId:'102',sourceCheck:source('clear')})};
        if(committed)return {data:committed};
        if(window.mode==='blocked')return {data:receipt({state:'blocked',reason:'A RankedIn result is already recorded.',reviewToken:null})};
        if(externalSignup){
          if(!window.signupClosed)return {data:receipt({sourceCheck:source('blocked','registration_open')})};
          const check={...source('clear'),...(window.unprovenClosure ? {} : {registrationClosed:true})};
          if(receiptExport){
            if(!body.rosterExport)return {data:receipt({sourceCheck:source('blocked','external_entries')})};
            if(JSON.stringify(body.rosterExport)!==JSON.stringify(expectedExport))throw Error('Receipt export retained unrelated CSV fields');
            if(paidPairExport&&!paidPairReceipt)return {data:receipt({sourceCheck:{...source('blocked','roster_mismatch'),registrationClosed:true}})};
            check.roster={pairs:1,reviewedGuests:0,rosterToken:'${initialRosterToken}',exportDigest:'${exportDigest}'};
          }
          if(window.legacyPaymentPending)return {data:receipt({sourceCheck:{...source('blocked','registration_payment_review'),registrationClosed:true}})};
          return {data:receipt({sourceCheck:check})};
        }
        if(window.providerDown)return {data:receipt({sourceCheck:source('unavailable','source_unavailable')})};
        if(window.foreignSource)return {data:receipt({sourceCheck:{...source('clear'),providerId:'7620'}})};
        if(window.mode==='mirrored')return {data:receipt({sourceCheck:window.mirrorReady
          ? {...source('clear'),roster:{pairs:16,reviewedGuests:7,rosterToken:currentRosterToken()}}
          : source('blocked','roster_mismatch')})};
        if(window.mode==='export'||window.mode==='transfer-export'){
          if(!body.rosterExport)return {data:receipt({sourceCheck:source('blocked','external_entries')})};
          if(JSON.stringify(body.rosterExport)!==JSON.stringify(expectedExport))throw Error('Export retained unrelated CSV fields');
          if(window.holdExport)await new Promise(resolve=>{window.releaseExportCheck=resolve;});
          return {data:receipt({sourceCheck:window.exportMatches
            ? {...source('clear'),roster:{pairs:1,reviewedGuests:1,rosterToken:'${initialRosterToken}',
              ...(window.omitExportDigest ? {} : {exportDigest:'${exportDigest}'})}}
            : source('blocked',window.exportRosterMismatch?'roster_mismatch':'export_mismatch')})};
        }
        return {data:receipt({sourceCheck:source('clear')})};
      }
      if(body.action==='confirm'){
        if(body.reviewToken!=='${reviewToken}')throw Error('The request escaped its exact review');
        if(window.mode==='mirrored'&&body.rosterToken!==currentRosterToken())return {error:{context:{status:409}}};
        if(window.mode==='export'&&(body.rosterToken!=='${initialRosterToken}'
          ||JSON.stringify(body.rosterExport)!==JSON.stringify(${JSON.stringify(rosterExport)})))throw Error('Export confirmation lost its exact review');
        if(receiptExport&&(body.rosterToken!=='${initialRosterToken}'
          ||JSON.stringify(body.rosterExport)!==JSON.stringify(expectedExport)))throw Error('Receipt confirmation lost its exact reviewed roster');
        if(!['mirrored','export','receipt-export'].includes(window.mode)&&body.rosterToken!==undefined)throw Error('An empty roster handover sent an unexpected proof');
        if(window.stale)return {error:{context:{status:409}}};
        if(window.enteredSinceReview)return {data:receipt({sourceCheck:source('blocked','external_entries')})};
        if(externalSignup && window.signupReopened)return {data:receipt({sourceCheck:source('blocked','registration_open')})};
        if(externalSignup && window.legacyPaymentPending)return {data:receipt({sourceCheck:source('blocked','registration_payment_review')})};
        if(window.foreignReceipt)return {data:receipt({state:'complete',providerId:'102',reviewToken:null,handedOverAt:'2026-12-03T06:00:00Z'})};
        await new Promise(resolve=>{window.finishHandover=resolve;});
        committed=receipt({state:'complete',reviewToken:null,handedOverAt:'2026-12-03T06:00:00Z'});
        Object.assign(match,{rankedin_id:null,rankedin_url:null,is_manual:true});
        if(externalSignup)match.registration_closes_at='2026-12-03T06:00:00Z';
        return {data:committed};
      }
      throw Error('Unexpected handover action '+body.action);
    } },
  };
  const clubScope = window.mode==='tenant-native-club';
  const scopeId = clubScope ? 'club:fixture-club' : tenant ? 'org:fixture-org' : 'all';
  const permissions = tenant ? {
    role:'org_owner',
    orgs:[{id:clubScope ? 'other-org' : 'fixture-org',member_role:window.mode==='tenant-native-admin' ? 'admin' : 'owner',status:window.mode==='tenant-native-pending' ? 'pending' : 'approved'}],
    ...(clubScope && {clubs:[{id:'fixture-club',member_role:'owner',status:'approved'}]}),
  } : {role:'super_admin'};
  function CurrentRoute() {
    const {pathname,search}=useLocation();
    return <output id="fixture-route" hidden>{pathname+search}</output>;
  }
  const initialRoute = window.mode === 'tenant-approval-route'
    ? '/admin-preview/calendar?calView=approvals&reviewEvent=101'
    : ['admin-approval-route','player-history'].includes(window.mode) ? '/admin-preview/calendar' : '/admin-preview/calendar?calView=list&calendarEvent=101';
  createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[initialRoute]}>
    <CurrentRoute />
    <main className="ap-root"><div className="ap-app"><div className="ap-main">
      <CalendarWorkspace client={client} session={{user}} scopeId={scopeId} scope={{id:scopeId}} permissions={permissions} canManageEvents />
    </div></div></main>
  </MemoryRouter>);
`;

const wait = (page, selector, expected) => page.waitForFunction((selector, text) =>
  [...document.querySelectorAll(selector)].some(node => node.textContent.includes(text)), { polling: 50 }, selector, expected);
async function click(page, label, scope = 'body') {
  const button = await page.waitForFunction((label, scope) => [...document.querySelectorAll(`${scope} button`)].find(node =>
    !node.disabled && node.textContent.trim() === label), { polling: 50 }, label, scope);
  await button.asElement().focus();
  await page.keyboard.press('Enter');
}
const calls = (page, method) => page.evaluate(method => window.calls.filter(([name]) => name === method).map(([,args]) => args), method);
const actionHref = (page, container, label) => page.$eval(container, (element, label) =>
  [...element.querySelectorAll('a')].find(anchor => anchor.textContent.trim() === label)?.getAttribute('href') ?? null, label);
const reviewCall = 'edge-review';
const confirmCall = 'edge-confirm';
const transferReviewCall = 'edge-transfer_review';
const transferConfirmCall = 'edge-transfer_confirm';
const divisionReviewCall = 'edge-division_setup_review';
const divisionConfirmCall = 'edge-division_setup_confirm';
const historyCall = 'review_admin_event_competition_handover';
const uploadSelector = '.cw-roster-export input[type=file]';
const attestationSelector = '.cw-roster-export input[type=checkbox]';

async function chooseRosterCsv(page, csv) {
  await page.$eval(uploadSelector, (input, content) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], 'fixture-players.csv', { type: 'text/csv' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, csv);
  await wait(page, '.cw-roster-export [role=status]', '2 player entries in 1 class');
}

test('Calendar competition handover uses an exact reviewed source', async t => {
  const bundle = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife',
    platform: 'browser', jsx: 'automatic', outfile: 'fixture.js', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'local-calendar-fixture', setup(builder) {
      builder.onResolve({ filter: /\/(?:supabaseClient|AdvancedEventDetailsDialog|QuickEventDetailsDialog|EventBuilder|QuickEventBuilder)(?:\.jsx?)?$/ }, args =>
        ({ path: args.path.split('/').pop(), namespace: 'test' }));
      builder.onLoad({ filter: /./, namespace: 'test' }, args => ({ contents: args.path.startsWith('supabaseClient')
        ? 'export const supabase={};export const isSupabaseConfigured=()=>false;' : 'export default ()=>null;' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());

  async function withPage(mode, width, assertions, { openSource = true } = {}) {
    const page = await browser.newPage();
    const errors = [];
    const requests = [];
    page.setDefaultTimeout(6500);
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.setViewport({ width, height: 850 });
      await page.setRequestInterception(true);
      page.on('request', request => {
        requests.push(request.url());
        if (request.url() === fixtureUrl) request.respond({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>' });
        else request.abort();
      });
      await page.goto(fixtureUrl);
      await page.evaluate(mode => { window.mode = mode; window.calls = []; }, mode);
      await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text });
      if (openSource) {
        await wait(page, 'dialog h3', 'Upcoming Open for handover');
        await click(page, 'Source');
      }
      await assertions(page);
      assert.deepEqual(errors, []);
      assert.equal(requests.some(url => /rankedin/i.test(url)), false);
    } finally { await page.close(); }
  }

  await t.test('routes platform Calendar to event approvals and denies a tenant direct link without reads', async () => {
    await withPage('admin-approval-route', 390, async page => {
      await click(page, 'Event approvals', 'nav[aria-label="Calendar views"]');
      await wait(page, 'h1', 'Event approvals');
      await wait(page, 'h2', '0 events waiting for approval');
      assert.equal(await page.$eval('#fixture-route', node => node.textContent),
        '/admin-preview/calendar?calView=approvals');
      await click(page, 'Back to Calendar');
      await wait(page, 'nav[aria-label="Calendar views"]', 'All events');
    }, { openSource: false });
    await withPage('tenant-approval-route', 390, async page => {
      await wait(page, 'h2', 'Event approvals');
      await wait(page, '.ap-section', 'Switch to All 4M Padel');
      assert.deepEqual(await page.evaluate(() => window.calls), []);
      assert.equal(await page.$eval('.ap-section a', anchor => anchor.getAttribute('href')),
        '/admin-preview/calendar');
    }, { openSource: false });
  });

  await t.test('shows verified tournament coverage without claiming complete career history', () =>
    withPage('player-history', 390, async page => {
      const coverage = 'dialog [aria-label="Saved tournament results"]';
      await click(page,'Player history review');
      await wait(page,'dialog .emr-row-toggle','Fictional archive player');
      assert.deepEqual(await calls(page,'get_public_player_archived_tournament_results'),[]);
      await page.click('dialog .emr-row-toggle');
      await wait(page,coverage,'7 verified matches from published tournaments');
      await wait(page,coverage,'Fictional Archived Open');
      await wait(page,'dialog .emr-detail','Its complete match history still needs to be captured');
      assert.deepEqual(await calls(page,'get_public_player_archived_tournament_results'),[
        {p_player_id:'9007199254740995',p_rankedin_id:'R000000042',p_offset:0,p_limit:1},
      ]);
      await page.evaluate(() => { window.foreignArchive = true; });
      await click(page,'Refresh history status','dialog');
      await wait(page,coverage,'The saved tournament results could not be verified');
      assert(!(await page.$eval(coverage,node=>node.textContent.includes('7 verified matches'))));
    }, {openSource:false}));

  await t.test('reviews without writing, confirms once and displays only a historical link on the refreshed Source tab', () => withPage('admin', 390, async page => {
    await wait(page, '.cw-record-body', 'RankedIn linked');
    assert.deepEqual(await calls(page, reviewCall), []);
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog', 'using its existing entries and payments');
    await wait(page, '.ap-payment-dialog [role=status]', 'Clear for handover');
    assert.equal(await page.$eval('.ap-payment-dialog a', node => node.href), providerUrl);
    assert.equal(await page.$eval('.ap-payment-dialog', node => node.scrollWidth <= node.clientWidth), true);
    await click(page, 'Back to source');
    await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Review move to 4M');
    assert.deepEqual(await calls(page, confirmCall), []);
    await click(page, 'Review move to 4M');
    await click(page, 'Confirm move to 4M');
    await page.waitForFunction(() => typeof window.finishHandover === 'function');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.ap-payment-dialog button')]
      .find(button => button.textContent.trim() === 'Moving to 4M…')?.disabled), true);
    assert.equal(await page.$('.ap-payment-dialog [aria-label="Historical competition source"]'), null);
    await page.evaluate(() => window.finishHandover());
    await wait(page, '.ap-payment-dialog [role=status]', 'results now run from 4M');
    assert.equal(await actionHref(page, '.ap-payment-dialog footer', 'Open 4M draws'), '/admin-preview/event?event=101&tab=draws');
    assert.deepEqual(await calls(page, confirmCall), [{ action: 'confirm', eventId: '101', reviewToken }]);
    await click(page, 'Done');
    await wait(page, '.cw-record-body [aria-label="Historical competition source"]', 'Historical RankedIn event');
    assert.equal(await page.$eval('.cw-record-body [aria-label="Historical competition source"] a', node => node.href), providerUrl);
    assert.equal(await page.$eval('.cw-record-body .pp-facts dd', node => node.textContent), '4M');
    assert.equal(await actionHref(page, '.cw-record-body', 'Open 4M draws'), '/admin-preview/event?event=101&tab=draws');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cw-record-body button')].some(button =>
      ['Review move to 4M', 'Refresh RankedIn cache'].includes(button.textContent.trim()))), false);
    assert.deepEqual(await calls(page, reviewCall), Array(2).fill({ action: 'review', eventId: '101' }));
    assert.deepEqual(await calls(page, historyCall), [{ p_event: '101' }]);
  }));

  await t.test('blocked or mismatched reviews do not enable confirmation, and writes recheck authority', async () => {
    await withPage('blocked', 1280, async page => {
      await click(page, 'Review move to 4M');
      await wait(page, '.ap-payment-dialog [role=status]', 'A RankedIn result is already recorded');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      assert.deepEqual(await calls(page, confirmCall), []);
    });
    await withPage('admin', 1280, async page => {
      await page.evaluate(() => { window.foreignEvent = true; });
      await click(page, 'Review move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'did not confirm this exact event handover');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      await page.evaluate(() => { window.foreignEvent = false; });
      await click(page, 'Review again');
      await wait(page, '.ap-payment-dialog', 'Confirm move to 4M');
      await page.evaluate(() => { window.revoked = true; });
      await click(page, 'Confirm move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'verified super-admin');
      assert.deepEqual(await calls(page, confirmCall), []);

      await click(page, 'Back to source');
      await page.evaluate(() => { window.revoked = false; window.stale = true; });
      await click(page, 'Review move to 4M');
      await click(page, 'Confirm move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'changed after review');
      assert.equal(await page.$eval('.ap-payment-dialog button[type=submit]', button => button.disabled), true);
      await click(page, 'Back to source');
      await wait(page, '.cw-record-body', 'RankedIn linked');
      assert.equal((await calls(page, confirmCall)).length, 1);
      await page.evaluate(() => { window.stale = false; window.foreignReceipt = true; });
      await click(page, 'Review move to 4M');
      await click(page, 'Confirm move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'did not confirm this exact event handover');
      assert.equal(await page.$('.ap-payment-dialog [aria-label="Historical competition source"]'), null);
    });
    await withPage('missing', 1280, async page => {
      await click(page, 'Review move to 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'Competition handover is unavailable');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      assert.deepEqual(await calls(page, confirmCall), []);
    });
  });

  await t.test('unavailable, foreign, and newly registered RankedIn data stop the move', () => withPage('admin', 390, async page => {
    await page.evaluate(() => { window.providerDown = true; });
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog [role=status]', 'Check unavailable');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    await page.evaluate(() => { window.providerDown = false; window.foreignSource = true; });
    await click(page, 'Review again');
    await wait(page, '.ap-payment-dialog [role=alert]', 'did not confirm this exact event handover');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    await page.evaluate(() => { window.foreignSource = false; window.enteredSinceReview = true; });
    await click(page, 'Review again');
    await wait(page, '.ap-payment-dialog [role=status]', 'Clear for handover');
    await click(page, 'Confirm move to 4M');
    await wait(page, '.ap-payment-dialog [role=status]', 'Handover blocked');
    await wait(page, '.ap-payment-dialog', 'RankedIn has registrations that need to be reconciled');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    assert.equal(await page.$('.ap-payment-dialog [aria-label="Historical competition source"]'), null);
    await click(page, 'Compare rosters');
    await wait(page, '.rr-dialog', 'Limited source coverage');
    assert.equal(await page.$('dialog.ap-payment-dialog'), null);
    assert.deepEqual(await calls(page, 'edge-roster'), [{ action: 'roster', eventId: '101' }]);
    assert.deepEqual(await calls(page, confirmCall), [{ action: 'confirm', eventId: '101', reviewToken }]);
  }));

  await t.test('checks an attested players export at phone width and confirms only its reviewed class memberships', () => withPage('export', 320, async page => {
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog', 'Check a RankedIn players export');
    await chooseRosterCsv(page, exportCsv);
    assert.equal(await page.$eval(uploadSelector, input => input.files.length), 1);
    assert.equal(await page.$eval('.cw-roster-export button', button => button.disabled), true);
    await page.click(attestationSelector);
    await click(page, 'Check export');
    await wait(page, '.ap-payment-dialog', 'The export does not match the current RankedIn players in each class.');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    await chooseRosterCsv(page, exportCsv);
    assert.equal(await page.$eval(attestationSelector, input => input.checked), false);
    await page.evaluate(() => { window.exportRosterMismatch = true; });
    await page.click(attestationSelector);
    await click(page, 'Check export');
    await wait(page, '.ap-payment-dialog', 'matching 4M pair or a reviewed guest link');
    assert.ok(await page.$(uploadSelector));
    await page.evaluate(() => { window.exportMatches = true; });
    await click(page, 'Check export');
    await wait(page, '.ap-payment-dialog', '1 RankedIn pair verified in 4M');
    await wait(page, '.ap-payment-dialog', '4M verified the players list export against RankedIn’s current roster in every class.');
    assert.equal(await page.$eval('.ap-payment-dialog', node => node.scrollWidth <= node.clientWidth), true);
    assert.equal(await page.$(uploadSelector), null);
    await click(page, 'Confirm move to 4M');
    await page.waitForFunction(() => typeof window.finishHandover === 'function');
    await page.evaluate(() => window.finishHandover());
    await wait(page, '.ap-payment-dialog [role=status]', 'results now run from 4M');
    assert.deepEqual(await calls(page, reviewCall), [{ action: 'review', eventId: '101' },
      ...Array.from({ length: 3 }, () => ({ action: 'review', eventId: '101', rosterExport }))]);
    assert.deepEqual(await calls(page, confirmCall), [{ action: 'confirm', eventId: '101', reviewToken,
      rosterToken: initialRosterToken, rosterExport }]);
  }));

  await t.test('ignores an old export review after closing and requires the server’s exact export receipt', () => withPage('export', 430, async page => {
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog', 'Check a RankedIn players export');
    await chooseRosterCsv(page, exportCsv);
    await page.evaluate(() => { window.exportMatches = true; window.holdExport = true; });
    await page.click(attestationSelector);
    await click(page, 'Check export');
    await page.waitForFunction(() => typeof window.releaseExportCheck === 'function');
    await click(page, 'Back to source');
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog', 'Check a RankedIn players export');
    await page.evaluate(() => { window.releaseExportCheck(); window.holdExport = false; window.omitExportDigest = true; });
    assert.equal(await page.$(attestationSelector), null);
    await chooseRosterCsv(page, exportCsv);
    await page.click(attestationSelector);
    await click(page, 'Check export');
    await wait(page, '.ap-payment-dialog [role=alert]', 'did not confirm this exact event handover');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    assert.deepEqual(await calls(page, confirmCall), []);
  }));

  await t.test('reviews pending pairs at phone width, sends only the exact transfer evidence and rechecks the handover separately', () =>
    withPage('transfer-export', 320, async page => {
      await page.evaluate(() => { window.exportRosterMismatch = true; });
      await click(page, 'Review move to 4M');
      await wait(page, '.ap-payment-dialog', 'Check a RankedIn players export');
      await chooseRosterCsv(page, transferExportCsv);
      await page.click(attestationSelector);
      await click(page, 'Check export');
      await click(page, 'Review pair transfer');
      await wait(page, '.cw-transfer-division', 'Fixture Transfer Alpha / Fixture Transfer Beta');
      await wait(page, '.cw-transfer-division summary', '4M Open Doubles');
      await wait(page, '.ap-payment-dialog', 'pending payment entries in 4M');
      assert.deepEqual(await page.$$eval('.cw-transfer-summary dd', nodes => nodes.map(node => node.textContent)), ['1', '4', '2']);
      assert.equal(await page.$eval('.ap-payment-dialog', node => node.scrollWidth <= node.clientWidth), true);
      assert.deepEqual(await calls(page, transferConfirmCall), []);
      await click(page, 'Back to handover');
      await click(page, 'Review pair transfer');
      await click(page, 'Bring 1 pair into 4M');
      await page.waitForFunction(() => typeof window.finishRosterTransfer === 'function');
      assert.equal(await page.$eval('.ap-payment-dialog button[aria-label="Close pair transfer"]', button => button.disabled), true);
      assert.equal(await page.$eval('.ap-payment-dialog button[type=submit]', button => button.disabled), true);
      await page.evaluate(() => window.finishRosterTransfer());
      await wait(page, '.ap-payment-dialog [role=status]', '1 pair added to 4M.');
      await wait(page, '.ap-payment-dialog [role=status]', '2 pairs still need review before handover.');
      assert.equal(await page.$eval('.ap-payment-dialog footer a', link => link.getAttribute('href')),
        '/admin-preview/event?event=101&tab=statement');
      await click(page, 'Recheck handover');
      await wait(page, '.ap-payment-dialog', 'matching 4M pair or a reviewed guest link');
      assert.deepEqual(await calls(page, transferReviewCall), Array(2).fill({ action: 'transfer_review', eventId: '101',
        rosterExport: transferRosterExport }));
      assert.deepEqual(await calls(page, transferConfirmCall), [{ action: 'transfer_confirm', eventId: '101',
        transferToken, rosterExport: transferRosterExport }]);
      assert.deepEqual((await calls(page, reviewCall)).slice(1), Array(3).fill({ action: 'review', eventId: '101',
        rosterExport: transferRosterExport }));
      assert.deepEqual(await calls(page, confirmCall), []);
    }));

  await t.test('transfer rejects blocked, empty and stale plans and reloads the review before another write', () =>
    withPage('mirrored', 320, async page => {
      await page.evaluate(() => { window.transferBlocked = true; });
      await click(page, 'Review move to 4M');
      await click(page, 'Review pair transfer');
      await wait(page, '.ap-payment-dialog [role=status]', 'already has a published draw');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      await page.evaluate(() => { window.transferBlocked = false; window.noTransferablePairs = true; });
      await click(page, 'Review again');
      await wait(page, '.ap-payment-dialog [role=status]', 'There are no verified new pairs');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      await page.evaluate(() => { window.noTransferablePairs = false; window.foreignTransfer = true; });
      await click(page, 'Back to handover');
      await click(page, 'Review pair transfer');
      await wait(page, '.ap-payment-dialog [role=alert]', 'server did not verify this exact pair transfer');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      await page.evaluate(() => { window.foreignTransfer = false; window.transferStale = true; });
      await click(page, 'Review again');
      await click(page, 'Bring 2 pairs into 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'roster or 4M entries changed');
      assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
      await page.evaluate(() => { window.transferStale = false; window.mismatchedTransferReceipt = true; });
      await click(page, 'Review again');
      await page.click('.cw-transfer-division:nth-child(2) summary');
      await wait(page, '.cw-transfer-division[open] li', 'Fixture Transfer Charlie');
      await click(page, 'Bring 2 pairs into 4M');
      await wait(page, '.ap-payment-dialog [role=alert]', 'Close and refresh before trying again');
      assert.equal(await page.$eval('.ap-payment-dialog button[type=submit]', button => button.disabled), true);
      assert.deepEqual(await calls(page, transferConfirmCall), Array(2).fill({ action: 'transfer_confirm', eventId: '101', transferToken }));
      assert.deepEqual(await calls(page, confirmCall), []);
    }));

  await t.test('checks a populated roster with reviewed guests and requires its exact review again after a change', () => withPage('mirrored', 320, async page => {
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog', 'matching 4M pair or a reviewed guest link');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    await click(page, 'Compare rosters');
    await wait(page, '.rr-dialog', 'Limited source coverage');
    await page.evaluate(() => { window.mirrorReady = true; });
    await click(page, 'Check handover');
    await wait(page, '.ap-payment-dialog', '16 RankedIn pairs verified in 4M');
    await wait(page, '.ap-payment-dialog', '7 reviewed guest links');
    assert.equal(await page.$eval('.ap-payment-dialog', node => node.scrollWidth <= node.clientWidth), true);
    await page.evaluate(() => { window.mirrorChanged = true; });
    await click(page, 'Confirm move to 4M');
    await wait(page, '.ap-payment-dialog [role=alert]', 'roster changed after review');
    assert.equal(await page.$('.ap-payment-dialog [aria-label="Historical competition source"]'), null);
    await click(page, 'Back to source');
    await click(page, 'Review move to 4M');
    await click(page, 'Confirm move to 4M');
    await page.waitForFunction(() => typeof window.finishHandover === 'function');
    await page.evaluate(() => window.finishHandover());
    await wait(page, '.ap-payment-dialog [role=status]', 'results now run from 4M');
    assert.deepEqual(await calls(page, confirmCall), [initialRosterToken, refreshedRosterToken].map(rosterToken =>
      ({ action: 'confirm', eventId: '101', reviewToken, rosterToken })));
  }));

  await t.test('compares published or imported rosters, separates issues from matched pairs, and retries read-only', async () => {
    await withPage('blocked', 320, async page => {
      await page.evaluate(() => { window.rosterUnavailable = true; });
      await click(page, 'Compare RankedIn roster');
      await wait(page, '.rr-dialog [role=alert]', 'RankedIn roster evidence is unavailable');
      await page.evaluate(() => { window.rosterUnavailable = false; window.foreignRoster = true; });
      await click(page, 'Compare again');
      await wait(page, '.rr-dialog [role=alert]', 'could not verify this exact roster comparison');
      await page.evaluate(() => { window.foreignRoster = false; });
      await click(page, 'Compare again');
      await wait(page, '.rr-dialog .rr-team', 'RankedIn player identity missing');
      await wait(page, '.rr-dialog .rr-coverage-note', 'Verified 1 additional identity from RankedIn profiles.');
      await wait(page, '.rr-dialog summary', 'Division link needed');
      assert.equal(await page.$eval('.rr-dialog .rr-body', el => el.scrollWidth <= el.clientWidth), true);
      assert.deepEqual(await page.$$eval('.rr-dialog .rr-metrics dd', nodes => nodes.map(node => node.textContent)), ['3', '1', '2', 'Unverified']);
      assert.equal(await page.$$eval('.rr-dialog .rr-team strong', nodes => nodes.some(node => node.textContent.includes('Fixture One'))), false);
      await click(page, 'All entries');
      await wait(page, '.rr-dialog .rr-team', 'Fixture One / Fixture Two');
      await wait(page, '.rr-dialog .rr-team', 'Pair matched');
      await wait(page, '.rr-dialog .rr-team small', 'RankedIn profiles checked');
      assert.equal(await page.$eval('.rr-dialog a[href$="&tab=statement"]', link => link.textContent), 'Check payments');
      assert.equal(await page.$eval('.rr-dialog a[href$="&tab=teams"]', link => link.textContent), 'Open 4M teams');
      assert.deepEqual(await calls(page, reviewCall), []);
      assert.deepEqual(await calls(page, confirmCall), []);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.rr-dialog', { hidden: true });
      await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Compare RankedIn roster');
    });
    await withPage('imported', 1280, async page => {
      await click(page, 'Compare RankedIn roster');
      await wait(page, '.rr-dialog', 'Matched pairs');
      assert.deepEqual(await calls(page, 'edge-roster'), [{ action: 'roster', eventId: '101' }]);
      assert.deepEqual(await calls(page, confirmCall), []);
    });
  });

  await t.test('only confirms and removes an exact guest link after an evidence review on a phone', () => withPage('admin', 320, async page => {
    await click(page, 'Compare RankedIn roster');
    await click(page, 'Review RankedIn guest');
    await wait(page, '.rr-guest-pair', 'Fixture Guest');
    assert.equal(await page.$eval('.rr-guest-body', body => body.scrollWidth <= body.clientWidth), true);
    assert.equal(await page.$eval('.rr-guest-body a', link => new URL(link.href).searchParams.get('registration')), '10000000-0000-4000-8000-000000000155');
    assert.equal(await page.$eval('.rr-guest-form button[type=submit]', button => button.disabled), true);
    assert.deepEqual(await calls(page, 'edge-guest_link'), []);
    await page.select('.rr-guest-form select', 'registration_record');
    await page.type('.rr-guest-form input', 'person@fixture.invalid');
    assert.equal(await page.$eval('.rr-guest-form button[type=submit]', button => button.disabled), true);
    await page.$eval('.rr-guest-form input', input => { input.focus(); input.select(); });
    await page.type('.rr-guest-form input', 'Entry register 1042');
    await page.evaluate(() => { window.guestStale = true; });
    await click(page, 'Confirm guest link');
    await wait(page, '.rr-guest-body [role=alert]', 'review changed');
    await page.evaluate(() => { window.guestStale = false; });
    await click(page, 'Review again');
    await click(page, 'Confirm guest link');
    await page.waitForFunction(() => typeof window.finishGuestLink === 'function');
    assert.equal(await page.$eval('.rr-dialog button[aria-label="Close Review RankedIn guest"]', button => button.disabled), true);
    await page.evaluate(() => window.finishGuestLink());
    await wait(page, '.rr-guest-body [role=status]', 'Guest link recorded for this tournament');
    assert.deepEqual(await calls(page, 'edge-guest_link'), Array(2).fill({action:'guest_link',eventId:'101',classId:'7001',entryId:'151',
      reviewToken:guestLinkToken,evidenceKind:'registration_record',evidenceReference:'Entry register 1042'}));
    await click(page, 'Back to comparison');
    await wait(page, '.rr-team-actions', 'Guest link recorded');
    await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Review RankedIn guest');
    await click(page, 'Review RankedIn guest');
    await click(page, 'Review link removal');
    await page.select('.rr-guest-form select', 'organiser_confirmation');
    await page.type('.rr-guest-form input', 'Correction 1043');
    await click(page, 'Confirm link removal');
    await wait(page, '.rr-guest-body [role=status]', 'Guest link removed from this tournament');
    assert.deepEqual(await calls(page, 'edge-guest_revoke'), [{action:'guest_revoke',eventId:'101',classId:'7001',entryId:'151',
      reviewToken:guestRevokeToken,evidenceKind:'organiser_confirmation',evidenceReference:'Correction 1043'}]);
    assert.deepEqual(await calls(page, confirmCall), []);
  }));

  await t.test('saved guest removal is reachable when RankedIn no longer returns the roster', () => withPage('saved-guest', 320, async page => {
    await click(page, 'Compare RankedIn roster');
    await wait(page, '.rr-dialog [role=alert]', 'RankedIn roster evidence is unavailable');
    await click(page, 'Recorded guest links');
    await wait(page, '.rr-saved-links', 'Fixture Solo / Fixture Guest');
    await click(page, 'Review saved link');
    await wait(page, '.rr-guest-pair', 'Recorded guest teammate');
    await click(page, 'Review link removal');
    await page.select('.rr-guest-form select', 'original_event_record');
    await page.type('.rr-guest-form input', 'Roster correction 1090');
    await click(page, 'Confirm link removal');
    await wait(page, '.rr-guest-body [role=status]', 'Guest link removed from this tournament');
    await click(page, 'Back to recorded links');
    await wait(page, '.rr-body [role=status]', 'no active saved guest links');
    assert.deepEqual(await calls(page, 'edge-guest_saved_revoke'), [{action:'guest_saved_revoke',eventId:'101',classId:'7001',entryId:'151',
      decisionId:'10000000-0000-4000-8000-000000000154',reviewToken:guestRevokeToken,evidenceKind:'original_event_record',evidenceReference:'Roster correction 1090'}]);
    assert.deepEqual(await calls(page, 'edge-guest_review'), []);
    assert.deepEqual(await calls(page, 'edge-guest_link'), []);
  }));

  await t.test('independently checks external signup and starts 4M registration closed after confirmation', () => withPage('imported', 320, async page => {
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog', 'Sign-in is still open in RankedIn.');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    assert.equal(await page.$eval('.ap-payment-dialog a[href*="956648"]', anchor => anchor.href),
      'https://rankedin.ladesk.com/956648-210-Close-sign-in');
    await page.evaluate(() => { window.signupClosed = true; window.unprovenClosure = true; });
    await click(page, 'Review again');
    await wait(page, '.ap-payment-dialog [role=alert]', 'server did not confirm this exact event handover');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    await page.evaluate(() => { window.unprovenClosure = false; window.legacyPaymentPending = true; });
    await click(page, 'Review again');
    await wait(page, '.ap-payment-dialog', 'Checkout or entry payments need review in 4M');
    assert.equal(await page.$eval('.ap-payment-dialog', node => node.scrollWidth <= node.clientWidth), true);
    assert.equal(await actionHref(page, '.ap-payment-dialog footer', 'Review imported participants'), '/admin-preview/event?event=101');
    assert.equal(await actionHref(page, '.ap-payment-dialog footer', 'Open finance summary'), '/admin-preview/event?event=101&tab=statement');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    assert.deepEqual(await calls(page, confirmCall), []);
    await page.evaluate(() => { window.legacyPaymentPending = false; });
    await click(page, 'Review again');
    await wait(page, '.ap-payment-dialog', 'Registration and online checkout will start closed');
    await page.evaluate(() => { window.legacyPaymentPending = true; });
    await click(page, 'Confirm move to 4M');
    await wait(page, '.ap-payment-dialog', 'Checkout or entry payments need review in 4M');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    await page.evaluate(() => { window.legacyPaymentPending = false; });
    await click(page, 'Review again');
    await wait(page, '.ap-payment-dialog [role=status]', 'Clear for handover');
    await page.evaluate(() => { window.signupReopened = true; });
    await click(page, 'Confirm move to 4M');
    await wait(page, '.ap-payment-dialog', 'Sign-in is still open in RankedIn.');
    assert.equal(await page.$('.ap-payment-dialog button[type=submit]'), null);
    await click(page, 'Back to source');
    await page.evaluate(() => { window.signupReopened = false; });
    await click(page, 'Review move to 4M');
    await click(page, 'Confirm move to 4M');
    await page.waitForFunction(() => typeof window.finishHandover === 'function');
    await page.evaluate(() => window.finishHandover());
    await wait(page, '.ap-payment-dialog [role=status]', 'Registration, draws, schedule and results now run from 4M.');
    await wait(page, '.ap-payment-dialog [role=status]', 'Registration is closed until you reopen it');
    const settingsHref = '/admin-preview/event?event=101&action=registration-settings';
    const drawsHref = '/admin-preview/event?event=101&tab=draws';
    assert.equal(await actionHref(page, '.ap-payment-dialog footer', 'Open 4M draws'), drawsHref);
    assert.equal(await actionHref(page, '.ap-payment-dialog footer', 'Review 4M registration settings'), settingsHref);
    assert.equal(await page.$eval('.ap-payment-dialog', node => node.scrollWidth <= node.clientWidth), true);
    await page.focus('.ap-payment-dialog footer button');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Open 4M draws');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Review 4M registration settings');
    await click(page, 'Done');
    await wait(page, '.cw-record-body', 'Review 4M registration settings');
    assert.equal(await actionHref(page, '.cw-record-body', 'Open 4M draws'), drawsHref);
    assert.equal(await actionHref(page, '.cw-record-body', 'Review 4M registration settings'), settingsHref);
    assert.deepEqual(await calls(page, confirmCall), Array(3).fill({ action: 'confirm', eventId: '101', reviewToken }));
  }));

  await t.test('keeps native draws first after registration has reopened', () => withPage('reopened', 390, async page => {
    await wait(page, '.cw-record-body', 'Open 4M draws');
    const drawsHref = '/admin-preview/event?event=101&tab=draws';
    assert.equal(await actionHref(page, '.cw-record-body', 'Review 4M registration settings'), null);
    assert.deepEqual(await calls(page, historyCall), [{ p_event: '101' }]);
    assert.deepEqual(await calls(page, reviewCall), []);
    await page.focus(`.cw-record-body a[href="${drawsHref}"]`);
    await page.keyboard.press('Enter');
    await wait(page, '#fixture-route', drawsHref);
  }));

  await t.test('shows how to link an organisation before moving an unassigned imported event', () => withPage('imported-unassigned', 390, async page => {
    await wait(page, '.cw-record-body', 'link it under More actions → Edit event details before the move');
    await click(page, 'More actions');
    await wait(page, '.cw-action-menu', 'Edit event details');
    assert.deepEqual(await calls(page, reviewCall), []);
  }));

  await t.test('opens the exact all-4M host workflow by keyboard for the selected approved organisation', async () => {
    for (const [mode, width] of [['tenant-native', 320], ['tenant-native-admin', 390]]) await withPage(mode, width, async page => {
      const section = '[aria-label="Tournament operations"]';
      const href = '/admin-preview/event?event=101&action=host-draw&tab=draws&workspace=draws';
      await wait(page, section, 'Prepare draws, schedule courts and record scores.');
      assert.equal(await actionHref(page, section, 'Open Tournament Manager'), href);
      assert.equal(await page.$eval('.cw-record-body', node => node.scrollWidth <= node.clientWidth), true);
      assert.deepEqual(await calls(page, historyCall), []);
      assert.deepEqual(await calls(page, reviewCall), []);
      assert.equal(await actionHref(page, '.cw-record-body', 'Review 4M registration settings'), null);
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Open Tournament Manager');
      await page.keyboard.press('Enter');
      await wait(page, '#fixture-route', href);
    });
  });

  await t.test('preserves Event Manager access without granting the handover or host shortcut', async () => {
    for (const mode of ['tenant', 'tenant-native-club', 'tenant-native-pending', 'tenant-native-cancelled']) await withPage(mode, 390, async page => {
      assert.equal(await page.$('.cw-record-body [aria-label="Tournament operations"]'), null);
      assert.equal(await page.$('.cw-record-footer a[href="/admin-preview/event?event=101"]') !== null, true);
      assert.deepEqual(await calls(page, historyCall), []);
      assert.deepEqual(await calls(page, reviewCall), []);
      assert.deepEqual(await calls(page, confirmCall), []);
    });
  });

  await t.test('brings a mixed-payment paid pair into 4M using the reviewed player export', () =>
    withPage('paid-pair-export', 320, async page => {
      const dialog = '.cw-receipt-links';
      const read = { action: 'paid_pair_review', eventId: '101', rosterExport: transferRosterExport };
      const confirm = { action: 'paid_pair_confirm', eventId: '101', rosterExport: transferRosterExport, reviewToken: paidPairToken,
        pairs: [{ classId: fixturePaidPair.classId, entryId: fixturePaidPair.entryId }] };
      await page.evaluate(() => { window.signupClosed = true; window.paidPairStale = true; });
      await click(page, 'Review move to 4M');
      await wait(page, '.ap-payment-dialog', 'Check a RankedIn players export');
      await chooseRosterCsv(page, transferExportCsv);
      await page.click(attestationSelector);
      await click(page, 'Check export');
      await click(page, 'Review paid pairs');
      await wait(page, `${dialog} .cw-receipt-list`, fixturePaidPair.payments[0].receiptReference);
      await wait(page, `${dialog} .cw-receipt-list`, 'Payment pending');
      assert.equal(await page.$eval(dialog, node => node.scrollWidth <= node.clientWidth), true);
      assert.equal(await page.$eval(`${dialog} button[type=submit]`, button => button.disabled), true);
      await page.focus(`${dialog} input[type=checkbox]`);
      await page.keyboard.press('Space');
      await click(page, 'Bring 1 pair into 4M');
      await wait(page, `${dialog} [role=alert]`, 'roster or receipts changed');
      assert.equal(await page.evaluate(selector => [...document.querySelectorAll(`${selector} footer button`)]
        .some(button => button.textContent === 'Retry selected pairs'), dialog), false);
      await page.evaluate(() => { window.paidPairStale = false; });
      await click(page, 'Review again');
      await wait(page, `${dialog} .cw-receipt-list`, 'Payment pending');
      assert.equal(await page.$eval(`${dialog} input[type=checkbox]`, input => input.checked), false);
      await page.click(`${dialog} input[type=checkbox]`);
      await click(page, 'Bring 1 pair into 4M');
      await wait(page, `${dialog} [role=status]`, '1 pair added to 4M.');
      await click(page, 'Recheck handover');
      await wait(page, '.ap-payment-dialog', '4M verified the players list export against RankedIn’s current roster');
      assert.deepEqual(await calls(page, 'edge-paid_pair_review'), [read, read]);
      assert.deepEqual(await calls(page, 'edge-paid_pair_confirm'), [confirm, confirm]);
      assert.deepEqual((await calls(page, reviewCall)).at(-1), { action: 'review', eventId: '101', rosterExport: transferRosterExport });
      assert.deepEqual(await calls(page, confirmCall), []);
    }));

  async function losePaidPairConfirmation(page) {
    await page.evaluate(() => { window.signupClosed = true; window.losePaidPairResponse = true; });
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog', 'Check a RankedIn players export');
    await chooseRosterCsv(page, transferExportCsv);
    await page.click(attestationSelector);
    await click(page, 'Check export');
    await click(page, 'Review paid pairs');
    await wait(page, '.cw-receipt-links .cw-receipt-list', anotherPaidPair.players[0]);
    await page.click('.cw-receipt-links input[type=checkbox]');
    await click(page, 'Bring 1 pair into 4M');
    await page.waitForFunction(() => typeof window.losePaidPairResponseNow === 'function');
    assert.equal(await page.$eval('.cw-receipt-links button[type=submit]', button => button.disabled), true);
    assert.equal((await calls(page, 'fixture-paid-pair-applied')).length, 1);
    await page.evaluate(() => window.losePaidPairResponseNow());
    await wait(page, '.cw-receipt-links [role=alert]', '4M could not confirm whether the selected pairs were added.');
  }

  await t.test('recovers a committed paid-pair transfer with the original subset and roster', () =>
    withPage('paid-pair-export', 320, async page => {
      await losePaidPairConfirmation(page);
      const read = { action: 'paid_pair_review', eventId: '101', rosterExport: transferRosterExport };
      const confirm = { action: 'paid_pair_confirm', eventId: '101', rosterExport: transferRosterExport,
        reviewToken: paidPairToken, pairs: [{ classId: fixturePaidPair.classId, entryId: fixturePaidPair.entryId }] };
      assert.deepEqual(await page.$$eval('.cw-receipt-links input[type=checkbox]',
        boxes => boxes.map(box => [box.checked, box.disabled])), [[true, true], [false, true]]);
      assert.equal(await page.$eval('.cw-receipt-links', node => node.scrollWidth <= node.clientWidth), true);
      const authChecks = (await calls(page, 'account_is_active')).length;
      await click(page, 'Retry selected pairs');
      await wait(page, '.cw-receipt-links [role=status]', '1 pair added to 4M. 1 pair still ready to review.');
      assert.equal((await calls(page, 'account_is_active')).length, authChecks + 1);
      assert.deepEqual(await calls(page, 'edge-paid_pair_review'), [read]);
      assert.deepEqual(await calls(page, 'edge-paid_pair_confirm'), [confirm, confirm]);
      assert.deepEqual(await calls(page, 'fixture-paid-pair-applied'), [confirm]);
    }));

  await t.test('requires current administrator authority before recovering a lost paid-pair confirmation', () =>
    withPage('paid-pair-export', 390, async page => {
      await losePaidPairConfirmation(page);
      await page.evaluate(() => { window.revoked = true; });
      await click(page, 'Retry selected pairs');
      await wait(page, '.cw-receipt-links [role=alert]', 'A verified super-admin account is required.');
      assert.equal((await calls(page, 'edge-paid_pair_confirm')).length, 1);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cw-receipt-links footer button')]
        .some(button => button.textContent === 'Retry selected pairs')), false);
    }));

  await t.test('links only selected existing receipts and rechecks handover with the same export', () =>
    withPage('receipt-export', 320, async page => {
      const dialog = '.cw-receipt-links';
      const read = { action: 'paid_receipt_review', eventId: '101', rosterExport: transferRosterExport };
      const confirm = {
        action: 'paid_receipt_confirm', eventId: '101', rosterExport: transferRosterExport,
        reviewToken: receiptReviewToken, receiptIds: [fixtureReceipts[0].receiptId],
      };
      await page.evaluate(() => {
        window.signupClosed = true;
        window.legacyPaymentPending = true;
        window.receiptLinksStale = true;
      });
      await click(page, 'Review move to 4M');
      await wait(page, '.ap-payment-dialog', 'Check a RankedIn players export');
      await chooseRosterCsv(page, transferExportCsv);
      await page.click(attestationSelector);
      await click(page, 'Check export');
      await wait(page, '.ap-payment-dialog footer button', 'Review receipt links');
      await wait(page, '.ap-payment-dialog', 'Checkout or entry payments need review in 4M');
      await click(page, 'Review again');
      await wait(page, '.ap-payment-dialog', 'Checkout or entry payments need review in 4M');
      assert.deepEqual((await calls(page, reviewCall)).at(-1), { action: 'review', eventId: '101', rosterExport: transferRosterExport });
      assert.deepEqual(await calls(page, 'edge-paid_receipt_review'), []);
      await click(page, 'Review receipt links');
      await wait(page, dialog, fixtureReceipts[0].receiptReference);
      assert.equal(await page.$eval(dialog, node => node.scrollWidth <= node.clientWidth), true);
      await wait(page, `${dialog} .cw-receipt-list`, fixtureReceipts[0].divisionName);
      await wait(page, `${dialog} .cw-receipt-list`, new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(410.5));
      assert.equal(await page.$eval(`${dialog} button[type=submit]`, button => button.disabled), true);
      assert.deepEqual(await calls(page, 'edge-paid_receipt_confirm'), []);
      await page.focus(`${dialog} input[type=checkbox]`);
      await page.keyboard.press('Space');
      await click(page, 'Link 1 receipt');
      await wait(page, `${dialog} [role=alert]`, 'receipts changed');
      assert.deepEqual(await calls(page, 'edge-paid_receipt_review'), [read]);
      assert.deepEqual(await calls(page, 'edge-paid_receipt_confirm'), [confirm]);
      await page.evaluate(() => { window.receiptLinksStale = false; });
      await click(page, 'Review again');
      await wait(page, dialog, fixtureReceipts[0].receiptReference);
      assert.equal(await page.$eval(`${dialog} input[type=checkbox]`, input => input.checked), false);
      await page.click(`${dialog} input[type=checkbox]`);
      await click(page, 'Link 1 receipt');
      await page.waitForFunction(() => typeof window.finishReceiptLinks === 'function');
      assert.equal(await page.$eval(`${dialog} button[aria-label="Close receipt review"]`, button => button.disabled), true);
      await page.evaluate(() => window.finishReceiptLinks());
      await wait(page, `${dialog} [role=status]`, '1 receipt linked to paid 4M entries.');
      assert.equal(await page.$eval(`${dialog} .cw-receipt-list`, list => list.textContent.includes('Fixture Paid Partner')), false);
      assert.deepEqual(await calls(page, 'edge-paid_receipt_review'), [read, read]);
      assert.deepEqual(await calls(page, 'edge-paid_receipt_confirm'), [confirm, confirm]);
      await click(page, 'Recheck handover');
      await wait(page, '.ap-payment-dialog', 'Checkout or entry payments need review in 4M');
      await page.evaluate(() => { window.legacyPaymentPending = false; });
      await click(page, 'Review again');
      await wait(page, '.ap-payment-dialog', '4M verified the players list export against RankedIn’s current roster');
      assert.deepEqual((await calls(page, reviewCall)).at(-1), { action: 'review', eventId: '101', rosterExport: transferRosterExport });
      assert.deepEqual(await calls(page, confirmCall), []);
    }));

  await t.test('rejects foreign receipt reviews and mismatched successful link details', () =>
    withPage('imported', 320, async page => {
      const dialog = '.cw-receipt-links';
      await page.evaluate(() => {
        window.signupClosed = true;
        window.legacyPaymentPending = true;
        window.foreignReceiptSource = true;
      });
      await click(page, 'Review move to 4M');
      await click(page, 'Review receipt links');
      await wait(page, `${dialog} [role=alert]`, 'did not verify these exact receipt links');
      assert.equal(await page.$(`${dialog} button[type=submit]`), null);
      assert.deepEqual(await calls(page, 'edge-paid_receipt_confirm'), []);
      await page.evaluate(() => { window.foreignReceiptSource = false; window.changedLinkedReceipt = true; });
      await click(page, 'Review again');
      await wait(page, dialog, fixtureReceipts[0].receiptReference);
      await click(page, 'Select all');
      await click(page, 'Link 2 receipts');
      await wait(page, `${dialog} [role=alert]`, 'did not verify these exact receipt links');
      assert.equal(await page.$(`${dialog} .cw-receipt-linked`), null);
      assert.deepEqual(await calls(page, 'edge-paid_receipt_confirm'), [{
        action: 'paid_receipt_confirm', eventId: '101', reviewToken: receiptReviewToken, receiptIds: fixtureReceipts.map(row => row.receiptId),
      }]);
    }));

  await t.test('prepares selected exact divisions on a phone before external signup closes', () => withPage('imported', 320, async page => {
    await click(page, 'Prepare 4M divisions');
    await wait(page, '.cw-division-setup-row', setupDivisionName);
    const form = '.cw-division-setup';
    const submit = `${form} button[type=submit]`;
    const confirmSelection = '.cw-division-setup-attestation input';
    assert.equal(await page.$eval(`${form} .cw-division-setup-source a`, anchor => anchor.href), providerUrl);
    assert.equal(await page.$eval(form, node => node.scrollWidth <= node.clientWidth), true);
    assert.deepEqual(await page.$$eval(`${form} .ap-status`, nodes => nodes.map(node => node.textContent)),
      ['Link division', 'Create division', 'Linked', 'Needs review']);
    await wait(page, '.cw-division-setup-row', 'Multiple 4M divisions have this name.');
    assert.equal(await page.$eval(submit, button => button.disabled), true);
    assert.deepEqual(await calls(page, divisionConfirmCall), []);
    await page.click(confirmSelection);
    await page.click('.cw-division-setup-row:nth-child(2) input');
    assert.equal(await page.$eval(confirmSelection, checkbox => checkbox.checked), false);
    assert.equal(await page.$eval(submit, button => button.disabled), true);
    await page.click('.cw-division-setup-row:nth-child(2) input');
    await page.click(confirmSelection);
    await click(page, 'Prepare 2 divisions');
    await page.waitForFunction(() => typeof window.finishDivisionSetup === 'function');
    assert.equal(await page.$eval(`${form} button[aria-label="Close division setup"]`, button => button.disabled), true);
    assert.equal(await page.$eval(submit, button => button.disabled), true);
    await page.evaluate(() => window.finishDivisionSetup());
    await wait(page, `${form} [role=status]`, '2 divisions prepared.');
    await wait(page, `${form} [role=status]`, '1 class still needs review.');
    await click(page, 'Done');
    await click(page, 'Divisions');
    await wait(page, '.cw-record-body summary', setupDivisionName);
    await click(page, 'Source');
    await click(page, 'Review move to 4M');
    await wait(page, '.ap-payment-dialog', 'Sign-in is still open in RankedIn.');
    assert.deepEqual(await calls(page, divisionReviewCall), [{ action: 'division_setup_review', eventId: '101' }]);
    assert.deepEqual(await calls(page, divisionConfirmCall), [{ action: 'division_setup_confirm', eventId: '101',
      reviewToken: divisionSetupToken, classIds: ['8001', '8002'] }]);
    assert.deepEqual(await calls(page, confirmCall), []);
  }));

  await t.test('division setup blocks activity, foreign data, stale plans and mismatched saved links', () => withPage('admin', 390, async page => {
    const form = '.cw-division-setup';
    const submit = `${form} button[type=submit]`;
    await page.evaluate(() => { window.divisionSetupBlocked = 'schedule_exists'; });
    await click(page, 'Prepare 4M divisions');
    await wait(page, `${form} [role=status]`, 'already has matches or court times');
    assert.equal(await page.$(submit), null);
    await page.evaluate(() => { window.divisionSetupBlocked = false; window.foreignDivisionSetup = true; });
    await click(page, 'Review again');
    await wait(page, `${form} [role=alert]`, 'could not verify the division setup for this exact tournament');
    assert.equal(await page.$(submit), null);
    await page.evaluate(() => { window.foreignDivisionSetup = false; window.divisionSetupStale = true; });
    await click(page, 'Review again');
    await page.waitForSelector(`${form} .cw-division-setup-row`);
    await page.click('.cw-division-setup-attestation input');
    await click(page, 'Prepare 2 divisions');
    await wait(page, `${form} [role=alert]`, 'The RankedIn classes or 4M divisions changed after review.');
    assert.equal(await page.$eval(submit, button => button.disabled), true);
    await click(page, 'Back to source');
    await page.evaluate(() => { window.divisionSetupStale = false; window.foreignDivisionReceipt = true; });
    await click(page, 'Prepare 4M divisions');
    await page.waitForSelector(`${form} .cw-division-setup-row`);
    await page.click('.cw-division-setup-row:nth-child(2) input');
    await page.click('.cw-division-setup-attestation input');
    await click(page, 'Prepare 1 division');
    await wait(page, `${form} [role=alert]`, 'could not verify the division setup for this exact tournament');
    assert.deepEqual(await calls(page, divisionConfirmCall), [
      { action: 'division_setup_confirm', eventId: '101', reviewToken: divisionSetupToken, classIds: ['8001', '8002'] },
      { action: 'division_setup_confirm', eventId: '101', reviewToken: divisionSetupToken, classIds: ['8001'] },
    ]);
  }));

  await t.test('links a differently named division without duplicating the default destination', () => withPage('division-choices', 320, async page => {
    await click(page, 'Compare RankedIn roster');
    await wait(page, '.rr-dialog summary', 'Division link needed');
    await click(page, 'Prepare 4M divisions', '.rr-dialog');
    const form = '.cw-division-setup';
    const ladies = `${form} .cw-division-setup-row:nth-child(2)`;
    const mixed = `${form} .cw-division-setup-row:nth-child(4)`;
    const attestation = `${form} .cw-division-setup-attestation input`;
    await page.waitForSelector(`${mixed} select`);
    assert.equal(await page.$eval(form, node => node.scrollWidth <= node.clientWidth), true);
    assert.equal(await page.$(`${form} .cw-division-setup-row:nth-child(3) select`), null);
    await page.click(attestation);
    await page.select(`${ladies} select`, linkedSetupDivision);
    await wait(page, `${form} [role=status]`, 'Choose a different 4M division');
    assert.equal(await page.$eval(`${ladies} select`, input => input.getAttribute('aria-invalid')), 'true');
    assert.equal(await page.$eval(attestation, checkbox => !checkbox.checked && checkbox.disabled), true);
    assert.equal(await page.$eval(`${form} button[type=submit]`, button => button.disabled), true);
    assert.deepEqual(await calls(page, divisionConfirmCall), []);

    await page.select(`${ladies} select`, '');
    await page.click(`${ladies} input[type=checkbox]`);
    await page.select(`${mixed} select`, differentlyNamedDivision);
    await wait(page, mixed, 'Link to Coastal Doubles in 4M and keep its settings.');
    assert.equal(await page.$eval(`${mixed} input[type=checkbox]`, checkbox => checkbox.checked), true);
    await page.click(attestation);
    await click(page, 'Prepare 2 divisions');
    await page.waitForFunction(() => typeof window.finishDivisionSetup === 'function');
    await page.evaluate(() => window.finishDivisionSetup());
    await wait(page, `${form} [role=status]`, '2 divisions prepared.');
    await wait(page, `${form} [role=status]`, '1 more class is ready to prepare.');
    assert.deepEqual(await page.$$eval(`${form} .ap-status`, nodes => nodes.map(node => node.textContent)), ['Linked', 'Linked']);
    assert.deepEqual(await calls(page, divisionConfirmCall), [{ action: 'division_setup_confirm', eventId: '101',
      reviewToken: divisionSetupToken, classIds: ['8001', '8004'], divisionSelections: [{ classId: '8004', divisionId: differentlyNamedDivision }] }]);
    await click(page, 'Compare RankedIn roster', form);
    await wait(page, '.rr-dialog .rr-source', 'Source coverage verified');
    await click(page, 'All entries', '.rr-dialog');
    await wait(page, '.rr-dialog summary', '4M Coastal Doubles');
    assert.deepEqual(await calls(page, 'edge-roster'), Array(2).fill({ action: 'roster', eventId: '101' }));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.rr-dialog', { hidden: true });
    await click(page, 'Divisions');
    await wait(page, '.cw-record-body summary', differentlyNamedDivisionLabel);
    assert.equal(await page.$$eval('.cw-record-body summary', (nodes, label) => nodes.filter(node => node.textContent.includes(label)).length,
      differentlyNamedDivisionLabel), 1);
  }));

  await t.test('calendar-only shapes and restricted workspaces expose no handover action', async () => {
    for (const mode of ['tenant', 'weekly', 'quick', 'league']) await withPage(mode, 1280, async page => {
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cw-record-body button')]
        .some(button => button.textContent.trim() === 'Review move to 4M')), false);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cw-record-body button')]
        .some(button => button.textContent.trim() === 'Compare RankedIn roster')), false);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cw-record-body button')]
        .some(button => button.textContent.trim() === 'Prepare 4M divisions')), false);
      assert.deepEqual(await calls(page, reviewCall), []);
      assert.deepEqual(await calls(page, divisionReviewCall), []);
    });
    await withPage('unlinked', 1280, async page => {
      await page.waitForFunction(method => window.calls.some(([name]) => name === method), {}, historyCall);
      assert.equal(await page.$('.cw-record-body [aria-label="Historical competition source"]'), null);
      assert.deepEqual(await calls(page, reviewCall), []);
      assert.deepEqual(await calls(page, confirmCall), []);
    });
  });
});
