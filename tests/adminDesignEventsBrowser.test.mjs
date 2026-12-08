import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const root = process.cwd();
const fixtureDir = await mkdtemp(path.join(tmpdir(), '4m-design-events-'));
const output = path.join(fixtureDir, 'fixture.js');
const fixtureOrigin = 'http://localhost';
const awardReviewRpc = 'review_admin_native_ranking_awards';
const awardConfirmRpc = 'confirm_admin_native_ranking_awards';
const awardScope = { p_event:'11', p_division:'51', p_draw:'draw-a' };
const firstAwardToken = '90000000-aaaa-4aaa-8aaa-000000000001';
const divisionFinalisationFingerprint = '1234567890abcdeffedcba0987654321';
const matchTimingRpc = 'native_save_reviewed_match_schedule';
const moveFixtureId = '00000000-0000-4000-8000-000000000073';
const scoreReportsRpc = 'get_native_team_league_score_submissions';
const scoreReportDecisionRpc = 'review_native_team_league_score_submission';
const scoreReportIds = ['00000000-0000-4000-8000-000000000701', '00000000-0000-4000-8000-000000000702'];
let browser;

before(async () => {
    await build({
        stdin: { contents: `
            import React, { useState } from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
            import EventDrawWorkspace from './src/pages/admin-preview/EventDrawWorkspace.jsx';
            import EventManagerDashboard from './src/pages/admin-preview/EventManagerDashboard.jsx';
            import EventEntryForm, { EventEntryPaymentLinks } from './src/pages/admin-preview/EventEntryForm.jsx';
            import EventReplacementDialog from './src/pages/admin-preview/EventReplacementDialog.jsx';
            import EventPaymentDialog from './src/pages/admin-preview/EventPaymentDialog.jsx';
            import EventRehearsal from './src/pages/admin-preview/EventRehearsal.jsx';
            import NativeDrawOperationsDialog from './src/pages/admin-preview/NativeDrawOperationsDialog.jsx';
            import AdminPreview, { LiveEventCommandCentre } from './src/pages/AdminPreview.jsx';
            import EventGroupDrawDialog from './src/pages/admin-preview/EventGroupDrawDialog.jsx';
            import TournamentWorkspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';
            import TournamentAdminWorkspace from './src/pages/admin-preview/TournamentAdminWorkspace.jsx';
            import CalendarWorkspace from './src/pages/admin-preview/CalendarWorkspace.jsx';
            import EventBuilder from './src/components/admin/EventBuilder.jsx';
            import QuickEventBuilder from './src/components/admin/QuickEventBuilder.jsx';
            import './src/pages/AdminPreview.css';
            const session = { user: { id: 'fixture-user', email: 'owner@example.invalid' } };
            const event = { id: 11, organisation_id: 'org-a', event_name: 'Silver Open', slug: 'silver-open', sapa_status:'Silver', finance_managed:true, is_manual:true, is_visible:true, payment_method:'platform', start_date:'2035-01-21' };
            const bronze = { ...event, id:12, event_name:'Bronze Open', sapa_status:'Bronze' };
            const other = { ...event, id:13, organisation_id:'org-b', event_name:'Other Open' };
            const leagueEvent = { ...event, id:71, is_league:true, event_name:'Silver Team League', slug:'silver-team-league' };
            const foreignLeague = { ...leagueEvent, id:72, organisation_id:'org-b', event_name:'Foreign Team League' };
            const leaguePlayers = ['Carla West', 'Morgan West', 'Avery East', 'Jordan East'].map((name, index) => ({ id: 301 + index, name }));
            const leagueSeason = { eventId:71, revision:0, state:'draft', teams:[], fixtures:[], rules:{gamesPerFixture:4,winPoints:2,drawPoints:1,lossPoints:0} };
            const captainFixtureId = '00000000-0000-4000-8000-000000000071';
            const signupTeamIds = ['00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000102'];
            const scoreReportIds = ${JSON.stringify(scoreReportIds)};
            const scoreReports = ['Carla West','Avery East'].map((playerName,index)=>({
                id:scoreReportIds[index],fixtureId:captainFixtureId,teamId:signupTeamIds[index],
                playerName,revision:index+1,status:'pending',games:[
                    {homePlayerIds:['301','302'],awayPlayerIds:['303','304'],sets:[[6,4],[7,5]]},
                    {homePlayerIds:['302','305'],awayPlayerIds:['304','306'],sets:index?[[6,7],[7,6],[12,10]]:[[2,6],[4,6]]},
                ],
            }));
            const signupRequestIds = ['00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000202'];
            const leagueSignup = { open:false, configured:false, requests:[] };
            const signupSnapshot = () => ({...structuredClone(leagueSignup),eventId:leagueSeason.eventId,seasonRevision:leagueSeason.revision});
            const search = async () => [{ id: 31, name: 'New Player', email:'new@example.invalid' }];
            const registration = { id:'reg-1', full_name:'Previous Player', event_id:11, email:'old@example.invalid', division:'Open' };
            const paid = { ...registration, payment_status:'paid', status:'registered', payment_method:'eft' };
            const receipt = { id:'receipt-1', event_id:11, payment_type:'event_entry_fee', status:'success', payment_method:'eft', amount:700,
                reference:'MANUAL-ADMIN-reg-1', metadata:{ registration_id:'reg-1', source:'manual_event_admin', collection_recipient:'organiser', payment_note:'Original note' } };
            const division = { id: 51, name: 'Open', entry_fee:500, is_active:true };
            const cancelOrganisationId = '21aea330-a5af-4a59-ba10-a378e9052464';
            const cancelOtherOrganisationId = '21aea330-a5af-4a59-ba10-a378e9052465';
            const cancelClubId = '21aea330-a5af-4a59-ba10-a378e9052466';
            const cancelSession = {user:{id:'21aea330-a5af-4a59-ba10-a378e9052467',email:'cancel-fixture@example.invalid'}};
            const cancelEvent = {...event,id:601,organisation_id:cancelOrganisationId,club_id:cancelClubId,
                event_name:'Coastal Cup',slug:'coastal-cup',event_status:'active'};
            const cancelForeignEvent = {...cancelEvent,id:602,organisation_id:cancelOtherOrganisationId,club_id:null,event_name:'Foreign Cup'};
            const cancellationDivisions = [
                {...division,id:611,event_id:601,name:'Open'},
                {...division,id:612,event_id:601,name:'Advanced'},
                {...division,id:613,event_id:601,name:'Previously cancelled',is_active:false,cancelled_at:'2035-01-01T13:00:00Z'},
                {...division,id:621,event_id:602,name:'Foreign division'},
            ];
            const cancellationFixture = () => window.kind.startsWith('event-cancellation-');
            const cancellationPlatform = () => window.kind === 'event-cancellation-platform';
            const cancellationRole = () => window.kind === 'event-cancellation-staff' || window.cancellationRevoked ? 'staff'
                : window.kind === 'event-cancellation-admin' ? 'admin' : 'owner';
            const groupRows = [{ id:'ga', name:'Group A' }, { id:'gb', name:'Group B' }].map((group,index)=>({
                ...group,entries:[0,1].map(offset=>({id:'team-'+(index*2+offset+1),team_name:'Team '+(index*2+offset+1),group_id: group.id,seed_number:index*2+offset+1}))
            }));
            const draw = { id:'draw-a', status:'draft', format:'group_only', updated_at:'draw-v1' };
            const groupSnapshot = { draw, groups:groupRows, entries:groupRows.flatMap(row=>row.entries), audit:[], matchSets:[],
                matches:groupRows.map((row, index)=>({id:'match-'+index,group_id:row.id,stage:'group',status:'pending',updated_at:'match-v1',round_number:1,round_label:'Group',round_code:'group',bracket_position:1,entry_one:row.entries[0],entry_two:row.entries[1]})) };

            const tournamentDraw = { ...draw, draw_kind:'main', division_id:51, format:'knockout', status:'published' };
            const booking = { court_name:'Court 1', scheduled_start:'2035-01-21T12:00:00Z', scheduled_end:'2035-01-21T13:00:00Z' };
            const tournamentMatch = { ...booking, id:'match-tm-1', draw_id:draw.id, stage:'knockout', status:'scheduled', updated_at:'match-v1', round_number:1, round_label:'Final', entry_one_id:'tm-1', entry_two_id:'tm-2' };
            const tournament = { event, divisions:[division,{ id:52, name:'Reserved Division', is_active:false }], draws:[tournamentDraw], matches:[tournamentMatch],
                entries:[{id:'tm-1',team_name:'First Pair'},{id:'tm-2',team_name:'Second Pair'}], registrations:[], players:[], sets:[], standings:[],
                playDays:[{play_date:'2035-01-21', start_time:'10:00', end_time:'19:00', courts_count:1, is_active:true}],
                settings:{}, confirmations:[], finalisations:[], audit:[], access:[], capabilities:['draws','schedule','results'],
                sourceFingerprint:'source-fingerprint', schedule:{revision:2, status:'draft', source_fingerprint:'source-fingerprint', assignments:{'match-tm-1':booking}} };
            const generatorEvent = { ...event, id:505, event_name:'Fixture Eastern Cape Open', slug:'fixture-eastern-cape' };
            const generatorDivision = { ...division, id:'fixture-open-division', name:'Men’s Open' };
            const generatorSecond = { ...division, id:'fixture-advanced-division', name:'Men’s Challengers/Advanced(Indicative 2.0–5.0)' };
            const generator = { ...tournament, event:generatorEvent, divisions:[generatorDivision,generatorSecond],
                draws:[], matches:[], entries:[], schedule:null, settings:{},
                capabilities:['draws','players','seeds'],
                registrations:[
                  {id:'entry-one',division_id:generatorDivision.id,full_name:'One',email:'one@example.invalid',partner_name:'Two',partner_email:'two@example.invalid',payment_status:'paid',status:'registered'},
                  {id:'entry-two',division_id:generatorDivision.id,full_name:'Three',email:'three@example.invalid',partner_name:'Four',partner_email:'four@example.invalid',payment_status:'paid',status:'registered'},
                ],
                confirmations:[{division_id:generatorDivision.id, revision:7, players_confirmed_at:'checked', players_valid:true, format_confirmed_at:'checked', seeds_confirmed_at:'checked',
                    configuration:{format:'knockout',sets_to_win:1,seeded_team_count:2}, review:{excluded:[],exceptions:{},seeds:['entry-one','entry-two']}}],
            };
            const hostTournament = {
                ...structuredClone(generator), hostDrawPreparation:true, organisationId:'org-a',
                capabilities:['host_players_review','seeds','draws'],
                players:generator.registrations.flatMap(row => [row.email,row.partner_email].map(email=>({email,license_type:'full'}))),
                confirmations:[],
            };
            const pastLinked = { ...event, id:19, slug:'rankedin-past', is_manual:false, start_date:'2024-08-15', event_name:'Past Linked Cup', rankedin_id:'8901', rankedin_url:'https://www.rankedin.com/en/tournament/8901' };
            const failedLinked = { ...pastLinked, id:20, slug:'rankedin-failed', event_name:'Unavailable Cup', rankedin_id:'8902', rankedin_url:'https://www.rankedin.com/en/tournament/8902' };
            const manualLinked = { ...event, id:21, slug:'rankedin-manual', event_name:'Manual Linked Cup', rankedin_id:'8903', rankedin_url:'https://www.rankedin.com/en/tournament/8903' };
            const nativeDraw = { ...tournamentDraw, event_id:11, tournament_divisions:{name:'Open'} };
            const nativeMatch = { ...tournamentMatch, is_featured:false };
            const savedTiming = { ...nativeMatch, match_duration_minutes:75, not_before:'2035-01-21T12:30:00Z',
                scheduled_start:'2035-01-21T13:00:00Z', scheduled_end:'2035-01-21T14:15:00Z' };
            const overlappingMatch = { ...nativeMatch, id:'other-booking', draw_id:'second-draw',
                scheduled_start:'2035-01-21T14:30:00Z', scheduled_end:'2035-01-21T15:15:00Z' };
            const completedMatch = { ...nativeMatch, status:'completed', winner_entry_id:'tm-1', loser_entry_id:'tm-2', round_code:'final' };
            const linkedPlateMatches = [
                { ...completedMatch, id:'plate-first', entry_one_id:'plate-1', entry_two_id:'plate-2', winner_entry_id:'plate-1', bracket_position:1 },
                { ...completedMatch, id:'plate-second', entry_one_id:'plate-3', entry_two_id:'plate-4', winner_entry_id:'plate-3', bracket_position:2 },
            ];
            const linkedPlateEntries = [1,2,3,4].map(number=>({id:'plate-'+number,team_name:'Plate Team '+number,draw_id:draw.id,status:'active'}));
            const rankingEntries = [
                { ...tournament.entries[0], player_one_id:1, player_one_name:'Avery', player_two_id:2, player_two_name:'Morgan' },
                { ...tournament.entries[1], player_one_id:3, player_one_name:'Jordan', player_two_id:4, player_two_name:'Riley' },
            ];
            const rankingLedger = [{id:'already-recorded',playerId:'1',name:'Avery',points:90,placement:null,rule:null,roundCode:null}];
            let rankingReviewVersion=0;
            const rankingReviewTokens=new Map();
            const courtMatches = [
                { ...nativeMatch, id:'court-a', stage:'group', round_label:'Group 1', round_number:1, bracket_position:1, status:'pending',
                    court_name:'Court 4', scheduled_start:null, scheduled_end:null },
                { ...nativeMatch, id:'court-b', stage:'group', round_label:'Group 2', round_number:1, bracket_position:2, status:'pending',
                    court_name:null, scheduled_start:null, scheduled_end:null },
                { ...nativeMatch, id:'draw-finished', status:'completed', court_name:null, scheduled_start:null, scheduled_end:null },
                { ...nativeMatch, id:'court-other', draw_id:'other-draw', court_name:null, scheduled_start:null, scheduled_end:null },
            ];
            const otherNativeDraw = { ...nativeDraw, id:'other-draw', event_id:13, tournament_divisions:{name:'Other org'} };
            const secondNativeDraw = { ...nativeDraw, id:'second-draw', division_id:52, tournament_divisions:{name:'Advanced'} };
            const existingAnnouncement = { id:'announcement-1', event_id:11, division_id:51, draw_id:draw.id, message:'Use court entrance', updated_at:'notice-v1' };
            window.calls = [];
            const verifyAccess = async () => ({ event });
            const client = {
                auth:{ getUser: async () => ({ data:{ user:window.hostResultSignedOut ? null : cancellationFixture() ? cancelSession.user : session.user } }) },
                functions: {
                    async invoke(name,{body}) {
                        window.calls.push(['gateway',name,body]);
                        if (!cancellationFixture() || name !== 'paystack-refund' || body.event_id !== cancelEvent.id || window.cancellationRevoked) {
                            return {error:{message:'Fixture denied cancellation'}};
                        }
                        const eventAction=cancellationPlatform() ? 'cancel_event' : 'cancel_managed_event';
                        const divisionAction=cancellationPlatform() ? 'cancel_division' : 'cancel_managed_division';
                        if (!cancellationPlatform() && body.expected_organisation_id!==cancelOrganisationId) return {error:{message:'Fixture host scope mismatch'}};
                        if (body.action === eventAction) {
                            cancelEvent.event_status='cancelled';
                            return {data:{processed:true,cancelled:true,event_id:601,registrations_processed:6,refund_status:'complete'}};
                        }
                        const division=cancellationDivisions.find(row=>row.id===body.division_id && row.event_id===body.event_id);
                        if (body.action !== divisionAction || !division || division.cancelled_at ||
                            (!cancellationPlatform() && body.expected_division_name!==division.name)) return {error:{message:'Fixture division scope mismatch'}};
                        Object.assign(division,{is_active:false,cancelled_at:'2035-01-21T09:00:00Z',cancellation_refund_status:'needs_attention'});
                        return {data:{processed:true,cancelled:true,event_id:window.cancellationWrongReceipt ? 602 : 601,
                            division_id:division.id,registrations_processed:2,refund_status:'needs_attention'}};
                    },
                },
                rpc(name,args) {
                    window.calls.push([name,args]);
                    const request = (async()=>{
                    if (['review_admin_native_ranking_awards','confirm_admin_native_ranking_awards'].includes(name)) {
                        if (window.rankingUnavailable) return {error:{code:'PGRST202'}};
                        if (args.p_event!=='11' || args.p_division!=='51' || args.p_draw!==nativeDraw.id || nativeDraw.status!=='completed') {
                            return {error:{message:'The fixture event, division or draw did not match.'}};
                        }
                        const scope={version:1,eventId:'11',divisionId:'51',drawId:nativeDraw.id};
                        if (name==='review_admin_native_ranking_awards') {
                            const winner={round_code:'winner',round_label:'Winner',points:window.changeRankingRule?120:100};
                            const finalist={round_code:'finalist',round_label:'Finalist',points:65};
                            const group=window.manualRankingGroup;
                            const exactPlacement=group?{round_code:'r32_17',round_label:'17th+',points:15}:{round_code:'r16_11_12',round_label:'11th–12th',points:25};
                            const manualId='77777777-7777-4777-8777-777777777777';
                            const rows=rankingEntries.map((entry,index)=>{
                                const manualEntry=Boolean(group) || window.manualRanking===true && index===1;
                                const id=manualEntry?index===0?'66666666-6666-4666-8666-666666666666':manualId:entry.id;
                                const mode=manualEntry && args.p_overrides[id]===exactPlacement.round_code;
                                const rule=manualEntry?(mode?exactPlacement:null):index===0?winner:finalist;
                                const placementBand=group ? group==='split' && index===0?{low:65,high:128}:{low:33,high:64}
                                    : manualEntry ? {low:9,high:16} : {low:index+1,high:index+1};
                                const players=[{id:String(entry.player_one_id),name:entry.player_one_name},{id:String(entry.player_two_id),name:entry.player_two_name}]
                                    .filter(player=>!rankingLedger.some(saved=>saved.playerId===player.id));
                                return {entry_id:id,entry:{id,team_name:entry.team_name},placementBand,
                                    placement:group?'Placement not configured':manualEntry?'9th–16th':index===0?'1st':'2nd',
                                    roundCode:manualEntry?null:rule.round_code,selectedRoundCode:rule?.round_code||'',requiresManualPlacement:manualEntry,
                                    pointsRule:rule,players,overrideRules:manualEntry?[exactPlacement]:[],note:manualEntry?'Use the official placement band.':null};
                            }).filter(row=>row.players.length);
                            const state=rows.length===0?'recorded':rows.some(row=>!row.pointsRule)?'blocked':'ready';
                            const reviewToken=state==='ready'?'90000000-aaaa-4aaa-8aaa-'+String(++rankingReviewVersion).padStart(12,'0'):null;
                            if (reviewToken) rankingReviewTokens.set(reviewToken,{rows,winnerPoints:winner.points});
                            return {data:{...scope,eventId:window.rankingWrongScope?'12':scope.eventId,state,reviewToken,
                                expiresAt:reviewToken?'2035-01-21T09:20:00Z':null,rows,existing:rankingLedger.map(row=>({...row})),rules:[winner,finalist,exactPlacement],
                                issue:state==='blocked'?'Review a points rule for every placement.':null}};
                        }
                        const saved=rankingReviewTokens.get(args.p_review_token);
                        if (!saved || (window.changeRankingRule?120:100)!==saved.winnerPoints) {
                            return {error:{code:'40001',message:'The reviewed placements, rules or award ledger changed. Review the draw again.'}};
                        }
                        const awards=saved.rows.flatMap(row=>row.players.map(player=>{
                            const receipt={id:'award-'+player.id,playerId:player.id,points:row.pointsRule.points,roundCode:row.selectedRoundCode};
                            rankingLedger.push({...receipt,name:player.name,placement:row.placement,rule:row.pointsRule.round_label});
                            return receipt;
                        }));
                        if (window.rankingBadReceipt) awards[0].points+=1;
                        window.rankingAwardReceipts=awards;
                        return {data:{...scope,reviewToken:args.p_review_token,confirmedAt:'2035-01-21T09:05:00Z',awardCount:awards.length,awards}};
                    }
                    if (cancellationFixture()) {
                        if (name==='account_is_active') return {data:true};
                        if (name==='is_super_admin') return {data:cancellationPlatform() && args.user_email===cancelSession.user.email};
                        if (name==='can_manage_event') return {data:Number(args.p_event_id)===cancelEvent.id};
                        if (name==='admin_organisation_host_builder') {
                            if (Number(args.p_event_id)!==cancelEvent.id || args.p_organisation_id!==cancelOrganisationId ||
                                !['owner','admin'].includes(cancellationRole())) {
                                return {error:{message:'Current owner or admin access to the host organisation is required.'}};
                            }
                            return {data:{organisation:{id:cancelOrganisationId,status:'approved'},event_id:cancelEvent.id}};
                        }
                    }
                    if (window.kind==='rankedin-import' && name==='get_public_event_competition_handover') {
                        return {data:args.p_provider_id==='8905' ? {status:'unavailable'} : null};
                    }
                    if (window.kind.startsWith('native-team-league-') && name==='find_registration_partner') {
                        return {data:[...leaguePlayers,{id:400,name:'Carla West Ineligible'}].filter(player => args.p_ids?.includes(String(player.id))
                          || (args.p_search && player.name.toLowerCase().includes(args.p_search.toLowerCase())))};
                    }
                    if (name==='get_native_team_league_fixture_lineups') {
                        if (!['native-team-league-lineups','native-team-league-lineups-refresh'].includes(window.kind)) return {error:{code:'PGRST202',message:'Function missing'}};
                        const count=window.calls.filter(([rpc])=>rpc===name).length;
                        const data={eventId:71,fixtureId:captainFixtureId,home:{revision:2,pairs:[['301','302'],['302','305']]},
                            away:{revision:1,pairs:[['303','304'],['304','306']]}};
                        if (window.kind==='native-team-league-lineups-refresh') {
                            if (count===1) data.away=null;
                            if (count===2) await new Promise(resolve=>{window.releaseCaptainRefresh=resolve;});
                            if (count===3) return {error:{code:'42501',message:'Access denied'}};
                            if (count>1) data.home={revision:3,pairs:[['301','305'],['302','305']]};
                            return {data};
                        }
                        if (count===1) data.fixtureId='00000000-0000-4000-8000-000000000072';
                        if (count===2) data.eventId=72;
                        if (count===3) data.away.pairs[1]=['304','305'];
                        return {data};
                    }
                    if (name==='${scoreReportsRpc}' || name==='${scoreReportDecisionRpc}') {
                        if (window.kind!=='native-team-league-score-reports') return {error:{code:'PGRST202',message:'Function missing'}};
                        if (Number(args.p_event)!==leagueSeason.eventId) return {error:{code:'42501',message:'Choose a league in your workspace.'}};
                        const fixture=leagueSeason.fixtures[0];
                        if (name==='${scoreReportsRpc}') {
                            const submissions=fixture.games.length ? [] : structuredClone(scoreReports.filter(report=>report.status==='pending'));
                            const data={eventId:String(leagueSeason.eventId),revision:leagueSeason.revision,submissions};
                            if (window.scoreReportReadFault==='foreign') data.eventId='72';
                            if (window.scoreReportReadFault==='bad-fixture') submissions[0].fixtureId='${moveFixtureId}';
                            if (window.scoreReportReadFault==='bad-roster') submissions[0].games[0].homePlayerIds[0]='303';
                            if (window.scoreReportReadFault==='bad-score') submissions[0].games[0].sets[0][0]='6';
                            if (window.scoreReportReadFault==='outdated-season') {window.scoreReportReadFault=null; data.revision=++leagueSeason.revision;}
                            return {data};
                        }
                        const report=scoreReports.find(row=>row.id===args.p_submission);
                        if (window.scoreReportDecisionFault==='stale') {window.scoreReportDecisionFault=null;report.revision++;}
                        if (!report || report.status!=='pending' || fixture.games.length || args.p_expected_revision!==report.revision
                            || args.p_expected_season_revision!==leagueSeason.revision) return {error:{code:'40001',message:'The report changed.'}};
                        const approve=args.p_decision==='approve';
                        if (window.scoreReportDecisionFault==='wrong-score') {
                            const season=structuredClone(leagueSeason);
                            season.revision++;
                            season.fixtures[0].games=structuredClone(report.games);
                            season.fixtures[0].games[0].sets[0]=[6,2];
                            return {data:{eventId:String(season.eventId),seasonRevision:season.revision,season,
                                submission:{...structuredClone(report),status:'approved',revision:report.revision+1}}};
                        }
                        if (approve) {
                            fixture.games=structuredClone(report.games);
                            leagueSeason.revision++;
                        }
                        report.revision++;
                        report.status=approve?'approved':'declined';
                        return {data:{eventId:String(leagueSeason.eventId),seasonRevision:leagueSeason.revision,
                            season:structuredClone(leagueSeason),submission:structuredClone(report)}};
                    }
                    if (name==='get_native_team_league_registration' || name==='manage_native_team_league_registration') {
                        if (!['native-team-league-signup','native-team-league-signup-empty'].includes(window.kind)) return {error:{code:'PGRST202',message:'Function missing'}};
                        if (Number(args.p_event)!==leagueSeason.eventId) return {error:{code:'42501',message:'Choose a league in your workspace.'}};
                        if (name==='get_native_team_league_registration') {
                            if (!leagueSeason.revision) return {data:null};
                            const read=signupSnapshot();
                            if (window.kind==='native-team-league-signup' && window.calls.filter(([rpc])=>rpc===name).length===1) read.eventId=72;
                            return {data:read};
                        }
                        if (leagueSeason.revision!==args.p_expected_revision) return {error:{code:'40001',message:'League changed.'}};
                        const action=args.p_action;
                        if (action==='open') {
                            leagueSignup.open=leagueSignup.configured=true;
                            leagueSignup.requests=['Jamie West','Taylor East'].map((name,index)=>({id:signupRequestIds[index],revision:1,
                                playerId:String(index+305),name,teamId:leagueSeason.teams[index].id,teamName:leagueSeason.teams[index].name,status:'pending'}));
                        } else if (action==='close') {
                            leagueSignup.open=false;
                        } else {
                            const request=leagueSignup.requests.find(row=>row.id===args.p_request);
                            if (window.signupChanged) { window.signupChanged=false; request.revision++; }
                            if (request.revision!==args.p_expected_request_revision) return {error:{code:'40001',message:'The signup request changed. Refresh the list.'}};
                            const team=leagueSeason.teams.find(row=>row.id===request.teamId);
                            if (action==='approve') team.players.push({id:request.playerId,name:request.name});
                            if (action==='decline' && request.status==='approved') team.players=team.players.filter(player=>player.id!==request.playerId);
                            request.status=action==='approve' ? 'approved' : 'declined';
                            request.revision++;
                        }
                        leagueSeason.revision++;
                        return {data:signupSnapshot()};
                    }
                    if (name==='get_native_club_league') return window.kind==='native-team-league-cancellation'
                        ? {error:{code:'42501',message:'This event is a Team League'}}
                        : {error:{code:'PGRST202',message:'Club League is not installed'}};
                    if (name==='get_native_team_league' || name==='manage_native_team_league') {
                        if (Number(args.p_event)!==leagueSeason.eventId) return {error:{message:'Choose a team league in your workspace.'}};
                        if (name==='get_native_team_league') return {data:structuredClone(leagueSeason)};
                        if (window.staleLeague) { window.staleLeague=false; leagueSeason.revision++; }
                        if (args.p_expected_revision!==leagueSeason.revision) return {error:{message:'The team league changed. Reload to review the saved version.'}};
                        const data=args.p_data;
                        const action=args.p_action;
                        if (action==='save_setup') Object.assign(leagueSeason,structuredClone(data));
                        if (action==='generate') {
                            if (leagueSignup.open || leagueSignup.requests.some(request=>request.status==='pending')) return {error:{message:'Close signup and review its requests.'}};
                            if (leagueSeason.teams.some(team=>team.players.length<2 || !team.players.some(player=>player.id===team.captainId))) {
                                return {error:{message:'Every team needs at least two players and a captain.'}};
                            }
                            if (leagueSeason.pools?.length) {
                                const teamsByPool=leagueSeason.pools.map(pool=>[pool,leagueSeason.teams.filter(team=>team.poolId===pool.id)]);
                                if (teamsByPool.some(([,teams])=>teams.length<2) || teamsByPool.reduce((sum,[,teams])=>sum+teams.length,0)!==leagueSeason.teams.length) {
                                    return {error:{message:'Assign at least two teams in each pool.'}};
                                }
                                leagueSeason.fixtures=teamsByPool.flatMap(([pool,teams],poolIndex)=>{
                                    let round=0;
                                    return teams.flatMap((home,index)=>teams.slice(index+1).map((away,offset)=>({
                                        id:'pool-fixture-'+poolIndex+'-'+index+'-'+offset,round:++round,poolId:pool.id,
                                        homeTeamId:home.id,awayTeamId:away.id,startsAt:null,court:null,games:[],
                                    })));
                                });
                            } else leagueSeason.fixtures=[{id:'fixture-01',round:1,homeTeamId:leagueSeason.teams[0].id,
                                awayTeamId:leagueSeason.teams[1].id,startsAt:null,court:null,games:[]}];
                        }
                        if (action==='save_schedule') leagueSeason.fixtures=leagueSeason.fixtures.map(fixture => ({...fixture,...data.fixtures.find(row=>row.id===fixture.id)}));
                        if (action==='publish') leagueSeason.state='published';
                        if (action==='move_fixture') {
                            const fixture=leagueSeason.fixtures.find(row=>row.id===data.fixtureId);
                            if (leagueSeason.state!=='published' || !fixture || fixture.games.length) return {error:{message:'Choose an unscored published fixture.'}};
                            const { startsAt, court, durationMinutes }=data;
                            Object.assign(fixture,{ startsAt, court, durationMinutes });
                        }
                        if (action==='save_result') {
                            const fixture=leagueSeason.fixtures.find(fixture=>fixture.id===data.fixtureId);
                            if (JSON.stringify(fixture.games)===JSON.stringify(data.games)) return {data:structuredClone(leagueSeason)};
                            fixture.games=data.games;
                        }
                        if (action==='complete') leagueSeason.state='completed';
                        leagueSeason.revision++;
                        const saved = structuredClone(leagueSeason);
                        if (action==='move_fixture' && window.moveNoticeReply!=='legacy') {
                            saved.notifications=window.moveNoticeReply ?? {fixtureId:data.fixtureId,queued:2};
                        }
                        return {data:saved};
                    }
                    if (name==='get_native_team_league_participation') {
                        if (window.kind!=='native-team-league-participation') return {error:{code:'PGRST202',message:'Function missing'}};
                        if (String(args.p_event)!=='71' || args.p_expected_revision!==leagueSeason.revision || leagueSeason.state!=='completed') {
                            return {error:{code:'42501',message:'Exact completed league is required.'}};
                        }
                        const reads=window.calls.filter(([rpc])=>rpc===name).length;
                        if (reads===1) return {error:{code:'42501',message:'Access denied'}};
                        if (window.holdParticipationExport) await new Promise(resolve=>{window.releaseParticipationExport=resolve;});
                        const games=leagueSeason.fixtures.flatMap(fixture=>fixture.games.map((game,index)=>({
                            ...game,fixtureId:fixture.id,poolId:fixture.poolId,round:fixture.round,gameNumber:index+1,
                        })));
                        return {data:{eventId:reads===2 ? 72 : 71,seasonRevision:reads===3 ? leagueSeason.revision+1 : leagueSeason.revision,
                            fixtureCount:leagueSeason.fixtures.length,gamesPerFixture:leagueSeason.rules.gamesPerFixture,totalGames:games.length,
                            offset:args.p_offset,games:games.slice(args.p_offset,args.p_offset+args.p_limit)}};
                    }
                    if (name==='admin_organisation_host_builder') {
                        if ((window.kind==='host-native' || window.kind==='host-draw-complete'
                            || window.kind.startsWith('host-plate-') || window.kind.startsWith('host-main-result-')
                            || window.kind.startsWith('host-court-')) && !window.hostPlatesRevoked && !window.hostTimingRevoked) {
                            return {data:{organisation:{id:'org-a',status:'approved'},event_id:11}};
                        }
                        return {error:{message:'Current owner or admin access to the host organisation is required.'}};
                    }
                    if (name==='native_save_reviewed_match_schedule') {
                        const organisationId=window.kind.startsWith('host-court-')?'org-a':null;
                        if (args.p_organisation_id!==organisationId || args.p_event_id!==11 || args.p_draw_id!=='draw-a' ||
                            args.p_match_id!=='match-tm-1' || args.p_expected_draw!=='draw-v1' || args.p_expected_match!=='match-v1') {
                            return {error:{message:'The reviewed scope or timing changed.'}};
                        }
                        return {data:{eventId:11,drawId:'draw-a',matchId:window.hostTimingWrongReceipt?'other-match':'match-tm-1',
                            updatedAt:'2035-01-01T00:02:00+00:00',needsSchedulePublication:window.kind==='host-court-owner'}};
                    }
                    if (name==='native_manage_organisation_draw') {
                        let status=args.p_action==='complete'?'completed':'in_progress';
                        let featured=true;
                        if (window.kind.startsWith('host-results-')) {
                            const draw=hostTournament.draws.find(row=>row.id===args.p_draw_id && row.status!=='draft' && row.event_id===505);
                            const match=hostTournament.matches.find(row=>row.id===args.p_match_id && row.draw_id===draw?.id);
                            if (!draw || draw.updated_at!==args.p_expected_draw || args.p_organisation_id!=='org-a' ||
                                Number(args.p_event_id)!==505) return {error:{message:'Draw changed'}};
                            if (args.p_action==='live' && match?.updated_at===args.p_expected_match) {
                                status=match.status==='in_progress'?(match.scheduled_start?'scheduled':'pending'):'in_progress';
                                match.status=status;
                                match.updated_at=status==='in_progress'?'host-match-live':'host-match-cleared';
                            } else if (args.p_action==='feature' && match) {
                                if (window.hostControlsStale) {
                                    window.hostControlsStale=false;
                                    match.updated_at='host-controls-external';
                                }
                                if (match.updated_at!==args.p_expected_match) return {error:{message:'The reviewed match changed'}};
                                featured=!match.is_featured;
                                match.is_featured=featured;
                                match.updated_at=featured?'host-match-featured':'host-match-unfeatured';
                            } else if (args.p_action==='complete' && draw.status!=='completed') {
                                const current=hostTournament.matches.filter(row=>row.draw_id===draw.id);
                                if (Object.keys(args.p_matches).length!==current.length || current.some(m=>
                                    args.p_matches[m.id]?.[0]!==m.status || args.p_matches[m.id]?.[1]!==m.updated_at)) {
                                    return {error:{message:'The match review changed'}};
                                }
                                draw.status='completed';
                                draw.updated_at='host-draw-complete';
                            } else return {error:{message:'The match review changed'}};
                        }
                        return {data:{organisation_id:args.p_organisation_id,event_id:args.p_event_id,draw_id:args.p_draw_id,
                            match_id:args.p_match_id,action:args.p_action,status,featured}};
                    }
                    if (['native_record_reviewed_plate_result','native_record_reviewed_main_result'].includes(name)) {
                        const status = { live:'in_progress', played:'completed', walkover:'walkover', withdrawal:'walkover', retirement:'retired' }[args.p_result.kind];
                        let updated='match-v2';
                        if (window.kind.startsWith('host-results-')) {
                            const draw=hostTournament.draws.find(row=>row.id===args.p_draw_id && row.status!=='draft');
                            const match=hostTournament.matches.find(row=>row.id===args.p_match_id && row.draw_id===draw?.id);
                            if (window.hostResultStale && match) {
                                window.hostResultStale=false;
                                match.updated_at='host-match-external';
                            }
                            if (!draw || draw.updated_at!==args.p_expected_draw || !match || match.updated_at!==args.p_expected_match
                                || args.p_organisation_id!=='org-a' || Number(args.p_event_id)!==505) {
                                return {error:{message:'The reviewed match changed'}};
                            }
                            updated='host-score-'+window.calls.length;
                            Object.assign(match,{status,updated_at:updated,winner_entry_id:args.p_result.winner,result_summary:args.p_result.summary});
                        }
                        return {data:{organisation_id:args.p_organisation_id,event_id:args.p_event_id,draw_id:args.p_draw_id,
                            match_id:args.p_match_id,status,winner_entry_id:args.p_result.winner,updated_at:updated}};
                    }
                    if (name==='native_manage_organisation_draw_plate') {
                        const scope={organisation_id:args.p_organisation_id,event_id:args.p_event_id,
                            source_draw_id:args.p_draw_id,action:args.p_action};
                        if (window.kind.startsWith('host-results-plates-')) {
                            const parent=hostTournament.draws.find(row=>row.id===args.p_draw_id && row.event_id===505);
                            if (!parent || args.p_event_id!==505 || args.p_organisation_id!=='org-a' ||
                                args.p_expected_draw!==parent.updated_at) return {error:{message:'Choose the reviewed source draw'}};
                            if (args.p_action==='enable-silver') {
                                parent.scoring_rules.plate_mode='double';
                                parent.updated_at='host-silver-enabled';
                                return {data:{...scope,id:parent.id,division_id:parent.division_id,plate_mode:'double',updated_at:parent.updated_at}};
                            }
                            const opening=hostTournament.matches.filter(row=>row.draw_id===parent.id && row.round_number===1 && row.stage==='knockout');
                            if (window.hostPlateResultsChanged) {
                                window.hostPlateResultsChanged=false;
                                opening[0].updated_at='revised-opening-result';
                            }
                            if (Object.keys(args.p_expected_matches).length!==opening.length ||
                                opening.some(match=>args.p_expected_matches[match.id]!==match.updated_at)) {
                                return {error:{message:'The opening matches changed or still need results'}};
                            }
                            const kind=parent.draw_kind==='main'?'silver':'bronze';
                            const id='published-from-results-'+kind;
                            hostTournament.draws.push({...parent,id,draw_kind:kind,status:'published',updated_at:id+'-version'});
                            const savedEntries=opening.map((match,index)=>{
                                const entry=hostTournament.entries.find(row=>row.id===match.loser_entry_id);
                                return {...entry,id:id+'-entry-'+index,draw_id:id};
                            });
                            hostTournament.entries.push(...savedEntries);
                            hostTournament.matches.push({...tournamentMatch,id:id+'-match',draw_id:id,
                                entry_one_id:savedEntries[0].id,entry_two_id:savedEntries[1].id,
                                status:'pending',scheduled_start:null,scheduled_end:null,court_name:null,updated_at:id+'-match-version'});
                            hostTournament.sourceFingerprint='published-plate-needs-courts';
                            return {data:{...scope,id,kind,created:true}};
                        }
                        if (args.p_action==='enable-silver') {
                            window.silverEnabled=true;
                            nativeDraw.updated_at='draw-v2';
                            return {data:{...scope,id:nativeDraw.id,division_id:51,plate_mode:'double',updated_at:'draw-v2'}};
                        }
                        return {data:{...scope,id:'plate-new',kind:window.kind==='host-plate-bronze'?'bronze':'silver',created:true}};
                    }
                    if (name==='native_enable_silver_plate') {
                        if (window.rejectSilverReview) return {error:{message:'The draw changed. Reopen it before enabling the Silver plate.'}};
                        window.silverEnabled=true;
                        nativeDraw.updated_at='draw-v2';
                        return {data:{id:nativeDraw.id,event_id:11,division_id:51,plate_mode:'double',updated_at:'draw-v2'}};
                    }
                    if (name==='native_create_linked_plate') return {data:{id:'plate-new',kind:window.kind==='special-bronze'?'bronze':'silver',created:true}};
                    if (name==='native_apply_court_schedule') return {data:args.p_bookings.length};
                    if (name==='native_save_event_play_days') return {data:args.p_days.length};
                    if (name==='remove_event_play_day') return {data:null};
                    if (name==='can_manage_event') return { data: args.p_event_id===11 };
                    if (name==='correct_manual_event_payment') return {data:{paymentId:receipt.id,method:args.p_method,recipient:args.p_recipient}};
                    if (name==='reopen_native_draw_for_corrections') { nativeDraw.status='draft'; return { data:null }; }
                    if (name==='account_is_active' || name==='is_super_admin') return { data:!window.rankingRevoked };
                    if (name==='tm_host_rotation_schedule' && args.p_action==='read_draft_rotation_schedule') {
                        return {data:{organisationId:'org-a',eventId:505,drawId:args.p_payload.p_draw,action:args.p_action,bookings:[],review:''}};
                    }
                    if (name==='tm_opening_pairing') {
                        const active=hostTournament.draws.find(draw=>draw.id===args.p_draw);
                        const matches=hostTournament.matches.filter(match=>match.draw_id===active?.id && match.round_number===1);
                        if (args.p_action==='swap') {
                            const {p_draw_token:token,first,second}=args.p_payload;
                            if (window.rejectOpeningSwap || token!==active._review_token) {
                                return {error:{message:'The saved opening positions changed. Refresh and review again.'}};
                            }
                            const update=(slot,entry)=> {
                                matches.find(match=>match.id===slot.matchId)[slot.side===1?'entry_one_id':'entry_two_id']=entry;
                            };
                            update(first,second.entryId);
                            update(second,first.entryId);
                            active.updated_at='host-draw-v2';
                            active._review_token='host-review-v2';
                            hostTournament.sourceFingerprint='host-swap-source';
                        }
                        return {data:{eventId:505,organisationId:window.foreignOpeningReview?'org-b':'org-a',divisionId:generatorDivision.id,
                            drawId:active.id,action:args.p_action,updatedAt:active.updated_at,drawToken:active._review_token,
                            slots:matches.flatMap(match=>[{matchId:match.id,side:1,entryId:match.entry_one_id},
                                {matchId:match.id,side:2,entryId:match.entry_two_id}]),scheduleNeedsReview:true}};
                    }
                    if (name==='tm_host_schedule') {
                        if (window.kind.startsWith('host-court-') && args.p_organisation==='org-a' && args.p_event===11 && args.p_action==='snapshot') {
                            if (window.kind==='host-court-snapshot-unavailable') return {error:{message:'The timetable could not be loaded'}};
                            return {data:{hostSchedule:true,organisationId:'org-a',event,divisions:[division],
                                playDays:[{play_date:'2035-01-21',is_active:true,match_duration_minutes:45}]}};
                        }
                        if (!hostTournament.hostSchedule) return {error:{code:'PGRST202',message:'Host schedule is not installed'}};
                        if (args.p_organisation!=='org-a' || String(args.p_event)!=='505' || window.hostScheduleRevoked)
                            return {error:{code:'42501',message:'Current owner or admin access is required'}};
                        const fields=args.p_payload;
                        const receipt={organisationId:'org-a',eventId:505,action:args.p_action};
                        if (args.p_action==='snapshot') return {data:structuredClone(hostTournament)};
                        if (fields.p_source!==hostTournament.sourceFingerprint) return {error:{message:'Tournament source changed'}};
                        if (args.p_action==='save_availability') {
                            hostTournament.playDays=fields.p_days;
                            hostTournament.settings={...hostTournament.settings,...fields.p_settings};
                            hostTournament.settingsRevision+=1;
                            hostTournament.sourceFingerprint='host-court-hours-saved';
                            return {data:{...receipt,revision:hostTournament.settingsRevision,status:'saved'}};
                        }
                        if (args.p_action==='save_schedule') {
                            if (window.hostScheduleWriteStale) hostTournament.schedule.revision+=1;
                            if (fields.p_expected !== (hostTournament.schedule?.revision || 0))
                                return {error:{message:'The tournament changed. Reload and review the schedule.'}};
                            const revision=fields.p_expected+1;
                            hostTournament.schedule={...hostTournament.schedule,revision,status:'draft',source_fingerprint:fields.p_source,
                                assignments:fields.p_assignments,settings:fields.p_settings};
                            return {data:{...receipt,revision,status:'draft'}};
                        }
                        if (args.p_action==='publish_schedule') {
                            hostTournament.schedule.status='published';
                            hostTournament.schedule.published_assignments=structuredClone(hostTournament.schedule.assignments);
                            return {data:{...receipt,revision:hostTournament.schedule.revision,status:'published'}};
                        }
                    }
                    if (['tm_host_draw_preparation','tm_host_rotation_preparation','tm_host_group_qualification','tm_host_rotation_result'].includes(name)) {
                        if (args.p_organisation!=='org-a' || String(args.p_event)!=='505') {
                            return {error:{message:'No access to this host event'}};
                        }
                        const fields=args.p_payload;
                        const receipt={organisationId:args.p_organisation,eventId:505,action:args.p_action,divisionId:fields.p_division};
                        if (args.p_action==='snapshot') {
                            if (window.hostInitialFailure) {
                                window.hostInitialFailure=false;
                                return {error:{message:'Draw snapshot temporarily unavailable'}};
                            }
                            return {data:structuredClone(hostTournament)};
                        }
                        if (args.p_action==='confirm') {
                            const c=hostTournament.confirmations[0] || {division_id:fields.p_division,revision:0};
                            if (c.revision!==fields.p_expected) return {error:{message:'Preparation changed elsewhere'}};
                            if (fields.p_kind==='players') Object.assign(c,{players_confirmed_at:'checked',players_valid:true,review:fields.p_payload});
                            if (fields.p_kind==='format_and_seeds') Object.assign(c,{format_confirmed_at:'checked',seeds_confirmed_at:'checked',
                                configuration:fields.p_payload.configuration,review:{...c.review,seeds:fields.p_payload.seeds}});
                            if (fields.p_kind==='format') Object.assign(c,{format_confirmed_at:'checked',configuration:fields.p_payload});
                            c.revision+=fields.p_kind==='format_and_seeds'?2:1;
                            hostTournament.confirmations=[c];
                            return {data:receipt};
                        }
                        if (args.p_action==='save_draw') {
                            hostTournament.draws=[{id:'saved-host-draft',event_id:505,division_id:fields.p_division,format:fields.p_draw.format,
                                status:'draft',draw_kind:'main',updated_at:'saved-at',_review_token:'host-token-v1',scoring_rules:{americano:fields.p_draw.rotation}}];
                            hostTournament.entries=fields.p_draw.entries.map(entry=>({...entry,draw_id:'saved-host-draft'}));
                            hostTournament.matches=fields.p_draw.matches.map(match=>({...match,draw_id:'saved-host-draft'}));
                            return {data:{...receipt,drawId:'saved-host-draft'}};
                        }
                        if (args.p_action==='record_rotation_score' || args.p_action==='complete_rotation') {
                            const d=hostTournament.draws.find(row=>row.id===fields.p_draw);
                            if (!d || d.updated_at!==fields.p_expected) return {error:{message:'The Americano draw changed or is closed.'}};
                            if (args.p_action==='record_rotation_score') {
                                const m=hostTournament.matches.find(row=>row.id===fields.p_match && row.draw_id===d.id);
                                if (window.hostScoreStale) {
                                    window.hostScoreStale=false;
                                    m.updated_at='match-reloaded';
                                    return {error:{message:'The reviewed rotation match changed'}};
                                }
                                if (!m || m.updated_at!==fields.p_expected_match) return {error:{message:'The reviewed rotation match changed'}};
                                d.scoring_rules.americano.fixtures.find(f=>f.id===m.americano_fixture_key).score=fields.p_score;
                                m.status='completed';
                                m.updated_at='score-'+window.calls.length;
                                d.status='in_progress';
                                d.updated_at='draw-'+window.calls.length;
                                return {data:{...receipt,drawId:d.id,matchId:m.id,status:d.status}};
                            }
                            d.status='completed';
                            return {data:{...receipt,drawId:d.id,status:d.status}};
                        }
                        if (args.p_action==='qualify') {
                            if (window.staleGroupReview) {
                                window.staleGroupReview=false;
                                hostTournament.matches[0].updated_at='group-version-2';
                                return {error:{message:'Finish and review every group result before creating elimination'}};
                            }
                            if (hostTournament.matches.some(match => fields.p_group_versions[match.id] !== match.updated_at))
                                return {error:{message:'Group versions did not match'}};
                            hostTournament.matches.push(...fields.p_matches.map(match=>({...match,draw_id:'host-published-group'})));
                            return {data:{...receipt,drawId:'host-published-group',divisionId:generatorDivision.id}};
                        }
                        if (args.p_action==='publish_draw') {
                            if (window.hostStale) {
                                window.hostStale=false;
                                hostTournament.draws[0]._review_token='host-token-v2';
                                return {error:{message:'The saved draw changed. Reload and review the draft again'}};
                            }
                            hostTournament.draws[0].status='published';
                            if (hostTournament.hostSchedule) {
                                hostTournament.sourceFingerprint='host-draw-public';
                                if (hostTournament.schedule) hostTournament.schedule.source_fingerprint=hostTournament.sourceFingerprint;
                            }
                            return {data:{...receipt,drawId:'saved-host-draft'}};
                        }
                    }
                    if (name==='tm_snapshot') {
                        if (args.p_event === '505') return { data: window.kind === 'draw-generator-stale-seeds'
                            ? { ...generator, confirmations: generator.confirmations.map(confirmation => ({ ...confirmation, seeds_valid: false })) } : generator };
                        return args.p_event === '11' ? { data: tournament } : { error: { message:'No access to this tournament' } };
                    }
                    if (name==='tm_save_draw') {
                        generator.draws=[{id:'saved-test-draw',event_id:505,division_id:args.p_division,format:args.p_draw.format,status:'draft',draw_kind:'main',updated_at:'saved'}];
                        generator.entries=args.p_draw.entries.map(entry=>({...entry,draw_id:'saved-test-draw'}));
                        generator.matches=args.p_draw.matches.map(match=>({...match,draw_id:'saved-test-draw'}));
                        return {data:'saved-test-draw'};
                    }
                    if (name==='tm_save_schedule' && (window.kind.startsWith('tournament-private-') || window.kind === 'tournament-precise-schedule')) {
                        tournament.schedule={...tournament.schedule, revision:args.p_expected+1, status:'draft', source_fingerprint:args.p_source,
                            assignments:args.p_assignments, settings:args.p_settings};
                        return {data:tournament.schedule};
                    }
                    if (name==='tm_publish_draw' && window.kind.startsWith('tournament-private-')) {
                        tournamentDraw.status='published';
                        tournament.sourceFingerprint='draw-now-public';
                        if (tournament.schedule) tournament.schedule.source_fingerprint=tournament.sourceFingerprint;
                        return {data:true};
                    }
                    if (name==='tm_publish_schedule') { tournament.schedule.status = 'published'; return { data:true }; }
                    if (name==='tm_record_live_score') {
                        if (window.kind==='tournament-live-score-stale') return {error:{message:'The live match changed. Refresh and review the score again'}};
                        const updatedAt='2035-01-21T12:00:10Z';
                        tournamentMatch.result_summary=args.p_result.summary;
                        tournamentMatch.updated_at=updatedAt;
                        tournament.sets=args.p_result.sets.map((set,index)=>({match_id:tournamentMatch.id,set_number:index+1,
                            entry_one_games:set.games[0],entry_two_games:set.games[1]}));
                        return {data:{eventId:'11',drawId:tournamentDraw.id,matchId:tournamentMatch.id,status:'in_progress',updatedAt}};
                    }
                    if (name==='tm_record_reviewed_result') {
                        if (window.kind==='tournament-reviewed-final-stale') tournamentMatch.updated_at='match-v2';
                        if (args.p_expected_draw!==tournamentDraw.updated_at || args.p_expected_match!==tournamentMatch.updated_at)
                            return {error:{message:'The reviewed match changed. Refresh and review the result again'}};
                        const score=args.p_result;
                        const status={played:'completed',walkover:'walkover',withdrawal:'walkover',retirement:'retired'}[score.kind];
                        const updatedAt='2035-01-21T12:00:12Z';
                        Object.assign(tournamentMatch,{status,updated_at:updatedAt,result_type:score.kind,
                            result_summary:score.summary,winner_entry_id:score.winner});
                        tournament.sets=score.sets.map((set,index)=>({match_id:tournamentMatch.id,set_number:index+1,
                            entry_one_games:set.games[0],entry_two_games:set.games[1],entry_one_tiebreak:set.tiebreak?.[0],
                            entry_two_tiebreak:set.tiebreak?.[1],duration_minutes:set.duration}));
                        if (window.kind==='tournament-reviewed-correction-closed') tournament.finalisations=[{division_id:51,valid:false}];
                        return {data:{eventId:'11',drawId:tournamentDraw.id,matchId:tournamentMatch.id,status,updatedAt,winnerEntryId:score.winner}};
                    }
                    if (name==='tm_record_result') return { data:true };
                    if (name==='tm_review_division_finalisation') {
                        if (!['tournament-ranking-reviewed','tournament-ranking-wrong-review'].includes(window.kind)) {
                            return {error:{code:'PGRST202',message:'This connection uses the legacy finaliser'}};
                        }
                        return {data:{eventId:'11',divisionId:window.kind==='tournament-ranking-wrong-review' ? 52 : 51,
                            fingerprint:window.finalisationFingerprint}};
                    }
                    if (['tm_finalise','tm_finalise_reviewed_division'].includes(name) && window.kind.startsWith('tournament-ranking')) {
                        if (args.p_event!==event.id || args.p_division!==division.id) return {error:{message:'Wrong division'}};
                        if (name==='tm_finalise_reviewed_division' && args.p_expected!==window.finalisationFingerprint) {
                            return {error:{code:'40001',message:'Division results changed before finalisation'}};
                        }
                        Object.assign(nativeDraw,{status:'completed',updated_at:'draw-finalised'});
                        tournament.draws=[{...nativeDraw}];
                        tournament.finalisations=[{division_id:division.id,valid:true}];
                        return {data:name==='tm_finalise' ? true : {eventId:'11',divisionId:51,fingerprint:args.p_expected}};
                    }
                    if (name==='replace_registration_player') return { data:{ registration_id:'reg-1',new_email:'new@example.invalid',new_name:'New Player' } };
                    if (name==='private_draw_rehearsal_snapshot') return { data:{ version:1, owner_id:session.user.id, event } };
                    return { data:0 };
                    })();
                    request.abortSignal=()=>request;
                    return request;
                },
                from(table) {
                    let rows=table==='calendar'?(window.kind.startsWith('rankedin-')?[pastLinked,failedLinked,manualLinked]:[event,bronze,other]):[];
                    if (table==='calendar' && window.kind.startsWith('native-team-league-')) rows=[event, foreignLeague,
                        {...leagueEvent,is_visible:window.kind!=='native-team-league-host',is_weekly:window.kind==='native-team-league-weekly'}];
                    if (table==='players_public' && window.kind.startsWith('native-team-league-')) rows=leaguePlayers.map(player => ({ ...player, approved:true, account_type:'player' }));
                    if (table==='federations') rows=[{slug:'sapa',rankedin_events_org_id:'11331'}];
                    if (table==='draws') rows=[nativeDraw,otherNativeDraw];
                    if (table==='event_registrations' && window.kind.startsWith('payment-')) rows=[paid];
                    if (table==='payments' && window.kind.startsWith('payment-')) rows=[window.kind==='payment-stale' ? {...receipt, payment_method:'cash'} : receipt];
                    if (table==='draw_matches') rows=window.kind.startsWith('court-bulk') ? courtMatches : [nativeMatch];
                    if (window.kind==='host-court-clear-unbooked' && table==='draw_matches') {
                        rows=[{...savedTiming,status:'pending',court_name:null,scheduled_start:null,scheduled_end:null}];
                    }
                    if (window.kind.startsWith('court-timing-')) {
                        if (table==='draws' && window.courtTimingConflict) rows.push(secondNativeDraw);
                        if (table==='draw_matches') {
                            rows = window.kind==='court-timing-new' ? [nativeMatch] : window.kind==='court-timing-live'
                                ? [{...savedTiming,status:'in_progress'}] : [savedTiming];
                            if (window.courtTimingStarted) rows=[{...savedTiming,status:'in_progress',updated_at:'match-v2'}];
                            if (window.courtTimingConflict) rows.push(overlappingMatch);
                        }
                    }
                    if (window.kind==='draw-ranking' && table==='draws') { nativeDraw.status='completed'; }
                    if (['draw-ranking','draw-complete','host-draw-complete','tournament-ranking'].includes(window.kind) && table==='draw_matches') rows=[window.changeResultRevision ? { ...completedMatch, updated_at:'match-v2' } : completedMatch];
                    if (table==='tournament_divisions') rows=[{id:51,event_id:11,ranking_tier_id:'tier-a',ranking_category:1}];
                    if (table==='ranking_tiers') rows=[{id:'tier-a',code:'silver',name:'Silver'}];
                    if (table==='ranking_points_table') rows=[
                        {id:'rule-winner',tier_id:'tier-a',category:1,round_code:'winner',round_label:'Winner',points:window.changeRankingRule?120:100},
                        {id:'rule-finalist',tier_id:'tier-a',category:1,round_code:'finalist',round_label:'Finalist',points:65},
                    ];
                    if (table==='player_ranking_points' && ['draw-ranking','tournament-ranking'].includes(window.kind)) {
                        throw new Error('The New Admin must use the server ranking award RPC');
                    }
                    if (table==='event_play_days') rows=[{event_id:11,play_date:'2035-01-21',match_duration_minutes:45,is_active:true}];
                    if (table==='event_play_days' && window.kind==='court-timing-no-default') rows=[];
                    if (table==='draw_entries') rows=(['draw-ranking','tournament-ranking'].includes(window.kind)?rankingEntries:tournament.entries).map(row=>({...row,draw_id:draw.id}));
                    if (window.kind.startsWith('special-') && table==='draws') {
                        if (window.kind==='special-days' || window.kind==='special-division' || window.kind==='special-remove') rows=[];
                        else {
                            const legacyPlateMode = window.kind.endsWith('-empty-custom') ? [] : window.kind.endsWith('-used-custom') ? ['places_3_4'] : 'none';
                            nativeDraw.scoring_rules=window.kind.startsWith('special-enable') ? {plate_mode:window.silverEnabled?'double':legacyPlateMode} : {plate_mode:'triple'};
                            nativeDraw.draw_kind=window.kind==='special-bronze'?'silver':'main';
                        }
                    }
                    if (window.kind==='special-automatic' && table==='draw_matches') rows=courtMatches.map(row=>({...row,court_name:null}));
                    if ((['special-silver','special-bronze'].includes(window.kind) || window.kind.startsWith('special-enable-silver')) && table==='draw_matches') rows=linkedPlateMatches;
                    if ((['special-silver','special-bronze'].includes(window.kind) || window.kind.startsWith('special-enable-silver')) && table==='draw_entries') rows=linkedPlateEntries;
                    if (window.kind.startsWith('host-plate-')) {
                        if (table==='draws') {
                            nativeDraw.status=window.kind==='host-plate-score-silver'?'published':'completed';
                            nativeDraw.draw_kind=({
                                'host-plate-bronze':'silver', 'host-plate-score-silver':'silver', 'host-plate-score-bronze':'bronze',
                            })[window.kind]||'main';
                            nativeDraw.scoring_rules={plate_mode:window.kind==='host-plate-enable-route'
                                ? (window.silverEnabled?'double':'none') : 'triple',sets_to_win:2};
                        }
                        if (table==='draw_matches') {
                            rows=window.kind==='host-plate-score-silver'
                                ? [{...linkedPlateMatches[0],status:'scheduled',winner_entry_id:null}, linkedPlateMatches[1]]
                                : window.kind==='host-plate-score-bronze'
                                    ? [{...linkedPlateMatches[0],result_type:'played',result_summary:[2,0]}, linkedPlateMatches[1]]
                                    : linkedPlateMatches;
                        }
                        if (table==='draw_entries') rows=linkedPlateEntries;
                    }
                    if (window.kind.startsWith('host-main-result-')) {
                        const knockout = window.kind==='host-main-result-knockout';
                        const resolved = window.kind==='host-main-result-group-locked';
                        if (table==='draws') {
                            nativeDraw.format=knockout?'knockout':'group_knockout';
                            nativeDraw.scoring_rules={sets_to_win:2};
                        }
                        if (table==='draw_matches' && !knockout) {
                            const group={...nativeMatch,id:'match-group',group_id:'group-a',stage:'group',round_label:'Group A',
                                ...(resolved?{status:'completed',winner_entry_id:'tm-1',result_summary:[2,0]}:{})};
                            rows=resolved?[group,nativeMatch]:[group];
                        }
                    }
                    if (window.kind.startsWith('special-') && table==='event_play_days') rows=[
                        { id:501,event_id:11,play_date:'2035-01-21',start_time:'08:00',end_time:'18:00',courts_count:1,
                          match_duration_minutes:45,minimum_break_minutes:10,is_active:true,updated_at:'day-v1' },
                    ];
                    if (window.kind.startsWith('special-') && table==='tournament_divisions') rows=[
                        {id:51,event_id:11,name:'Open',is_active:true}, {id:52,event_id:13,name:'Other Event Open',is_active:true},
                    ];
                    if (window.kind.startsWith('special-') && table==='draw_player_reviews') rows=[
                        {division_id:51,event_id:11,updated_at:'review-v1',state:{fingerprint:'retain-fingerprint',workflow:{format:'knockout', ...(window.kind==='special-automatic'?{schedule_days:{'2035-01-21':{start_time:'10:00',rounds:2}}}:{})}}},
                    ];
                    if (table==='native_draw_announcements') rows=[existingAnnouncement, {...existingAnnouncement,id:'other-announcement',event_id:13,message:'Other announcement'}];
                    if (cancellationFixture()) {
                        if (table==='calendar') rows=[cancelEvent,cancelForeignEvent];
                        if (table==='tournament_divisions') rows=cancellationDivisions.map(row=>row.id===612 && window.cancellationDivisionMoved ? {...row,event_id:602} : row);
                    }
                    let bounds=null;
                    let write=null;
                    const filters={};
                    const query={select(){return query;},order(){return query;},eq(key,value){filters[key]=value;rows=rows.filter(r=>
                        window.kind.startsWith('native-team-league-') || cancellationFixture() ? String(r[key])===String(value) : r[key]===value);return query;},
                        ilike(key,value){rows=rows.filter(r=>String(r[key]??'').toLowerCase()===String(value).toLowerCase());return query;},
                        is(key,value){return query.eq(key,value);},
                        in(key,values){rows=rows.filter(r=>values.includes(r[key]));return query;},
                        range(start,end){bounds=[start,end];return query;},abortSignal(){return query;},limit(max){rows=rows.slice(0,max);return query;},
                        single(){
                            if(write && rows[0]){
                                if(window.failSecondCourt && table==='draw_matches' && rows[0].id==='court-b') return Promise.resolve({ error:{message:'Changed by another operator'} });
                                window.calls.push([write.kind,table,filters,write.fields]);
                                if(write.kind==='update') Object.assign(rows[0],write.fields);
                            }
                            return Promise.resolve({data:rows[0]});
                        },maybeSingle(){const request=query.single();request.abortSignal=()=>request;return request;},
                        update(fields){write={kind:'update',fields};return query;},delete(){write={kind:'delete'};return query;},
                        insert(payload){window.calls.push(['insert',table,payload]);
                            rows=[{id:99}];
                            return query;},
                        upsert(payload){window.calls.push(['upsert',table,payload]);return Promise.resolve({data:[]});},
                        then(resolve){return Promise.resolve({data:bounds?rows.slice(bounds[0],bounds[1]+1):rows}).then(resolve);} };
                    return query;
                }
            };
            window.nativeLeagueClient=client;
            function Editor({ onClose }) {
                return <section role="dialog" aria-label="Synthetic quick event editor"><button onClick={()=>onClose({refresh:false})}>Close quick editor</button></section>;
            }
            function CalendarFixture() {
              const route=useLocation();
              return <><output data-query={route.search} /><CalendarWorkspace session={session} client={client}
                scope={{id:'org:org-a'}} permissions={{role:'org_owner',orgs:[{id:'org-a',member_role:'owner'}]}}
                scopeId="org:org-a" canManageEvents QuickCreationDialog={Editor} /></>;
            }
            function GeneratorFixture() {
                const { pathname, search } = useLocation();
                const go = useNavigate();
                const open = (division, workspace) => {
                    const params = new URLSearchParams({event:generatorEvent.id,workspace});
                    if(division?.id) params.set('division',division.id);
                    go('/admin-preview/tournaments?'+params);
                };
                return <><output data-query={search}/>{pathname.endsWith('/event') ?
                    <EventDrawWorkspace event={generatorEvent} divisions={generator.divisions} draws={[]} registrationCount={d=>generator.registrations.filter(r=>r.division_id===d.id).length}
                        tournamentWorkspaces={generator.capabilities} onOpenTournament={open} onDrawDetails={()=>{}} /> :
                    <TournamentWorkspace client={client} session={session} scopeId="all" />}</>;
            }
            function HostGeneratorFixture() {
                const { search } = useLocation();
                const go = useNavigate();
                const params = new URLSearchParams(search);
                const hostDraw = params.get('action')==='host-draw';
                const eventPath = '/admin-preview/event?event=505&tab=draws';
                function open(division, workspace) {
                    const next = new URLSearchParams({event:'505',tab:'draws',action:'host-draw',workspace});
                    if (division?.id) next.set('division',division.id);
                    go('/admin-preview/event?'+next);
                }
                return <><output data-query={search}/>{hostDraw ?
                    <TournamentWorkspace client={client} session={session} scopeId="org:org-a" returnHref={eventPath}
                        hostEvent={{id:505,organisationId:'org-a'}} /> :
                    <EventDrawWorkspace event={generatorEvent} divisions={generator.divisions} draws={hostTournament.draws}
                        registrationCount={d=>hostTournament.registrations.filter(r=>r.division_id===d.id).length}
                        tournamentWorkspaces={window.kind.startsWith('host-results-') ? ['draws','schedule','results']
                            : window.kind.startsWith('host-schedule-') ? ['draws','schedule'] : ['draws']}
                        onOpenTournament={open} onDrawDetails={()=>{}} />}</>;
            }
            function Fixture({ kind }) {
                if (kind.startsWith('event-cancellation-')) {
                    const staff = kind === 'event-cancellation-staff';
                    const permissions = cancellationPlatform() ? {role:'super_admin'} : {
                        role:'org_owner',
                        orgs:[{id:cancelOrganisationId,name:'Fixture Host',status:'approved',member_role:cancellationRole()}],
                        ...(staff ? {clubs:[{id:cancelClubId,name:'Fixture Club',member_role:'admin'}]} : {}),
                    };
                    const eventId = kind === 'event-cancellation-foreign' ? '602' : '601';
                    return <MemoryRouter initialEntries={['/admin-preview/event?event='+eventId]}>
                        <AdminPreview session={cancelSession} permissions={permissions}/>
                    </MemoryRouter>;
                }
                if (kind.startsWith('native-team-league-')) {
                    const host=['native-team-league-host','native-team-league-foreign','native-team-league-signup','native-team-league-signup-empty','native-team-league-lineups-refresh','native-team-league-pools','native-team-league-participation','native-team-league-move-published','native-team-league-score-reports'].includes(kind);
                    const permissions=host ? { role:'org_owner', orgs:[{id:'org-a',name:'Fixture Club',member_role:'owner',status:'approved'}] }
                        : kind==='native-team-league-unassigned' ? { role:'custom',allowed_tabs:['event-mgmt'] } : {role:'super_admin'};
                    const route=kind==='native-team-league-platform' ? '/admin-preview/events'
                        : '/admin-preview/event?tab=team-league&event='+(kind==='native-team-league-foreign' ? 72 : kind==='native-team-league-knockout' ? 11 : 71);
                    if (['native-team-league-host','native-team-league-cancellation'].includes(kind) && !leagueSeason.fixtures.length) {
                        leagueSeason.teams=['West','East'].map((name,index)=>({id:name,name,captainId:String(leaguePlayers[index*2].id),
                            players:leaguePlayers.slice(index*2,index*2+2).map(player=>({...player,id:String(player.id)}))}));
                        leagueSeason.fixtures=[{id:'hidden-01',round:1,homeTeamId:'West',awayTeamId:'East',startsAt:'2035-01-21T08:00:00.000000Z',court:'Court 1',games:[]}];
                    }
                    if (['native-team-league-overlap','native-team-league-move-published'].includes(kind) && !leagueSeason.fixtures.length) {
                        leagueSeason.revision=4;
                        leagueSeason.teams=['West','East','North','South'].map((name,index)=>({id:name,name,captainId:String(index*2+301),
                            players:[301,302].map(id=>({id:String(id+index*2),name:name+' '+id}))}));
                        leagueSeason.fixtures=[
                            ['first',1,'West','East','07:00','Centre Court',90],
                            ['second',1,'North','South','08:30','Centre Court',60],
                            ['third',2,'West','North','09:30','Show Court',45],
                        ].map(([id,round,homeTeamId,awayTeamId,time,court,durationMinutes])=>({id,round,homeTeamId,awayTeamId,
                            startsAt:'2035-01-21T'+time+':00.000000Z',court,durationMinutes,games:[]}));
                        if (kind==='native-team-league-move-published') {
                            leagueSeason.state='published';
                            leagueSeason.rules.gamesPerFixture=1;
                            leagueSeason.fixtures[0].id='${moveFixtureId}';
                            leagueSeason.fixtures[1].games=[{homePlayerIds:['305','306'],awayPlayerIds:['307','308'],sets:[[6,4],[6,4]]}];
                        }
                    }
                    if ((kind.startsWith('native-team-league-lineups') || kind==='native-team-league-score-reports') && !leagueSeason.fixtures.length) {
                        leagueSeason.revision=6;
                        leagueSeason.state='published';
                        leagueSeason.rules.gamesPerFixture=2;
                        const [homeTeamId,awayTeamId]=kind==='native-team-league-score-reports'?signupTeamIds:['west-team','east-team'];
                        leagueSeason.teams=[['West',homeTeamId,{id:305,name:'Jamie West'}],['East',awayTeamId,{id:306,name:'Taylor East'}]]
                            .map(([name,id,extra],index)=>({id,name,captainId:String(leaguePlayers[index*2].id),
                                players:[...leaguePlayers.slice(index*2,index*2+2),extra].map(player=>({...player,id:String(player.id)}))}));
                        leagueSeason.fixtures=[{id:captainFixtureId,round:1,homeTeamId,awayTeamId,startsAt:'2035-01-21T08:00:00.000000Z',court:'Court 1',games:[]}];
                    }
                    if (kind==='native-team-league-signup' && !leagueSeason.teams.length) {
                        leagueSeason.revision=7;
                        leagueSeason.pools=[];
                        leagueSeason.teams=['West','East'].map((name,index)=>({id:signupTeamIds[index],name,captainId:String(leaguePlayers[index*2].id),
                            players:leaguePlayers.slice(index*2,index*2+2).map(player=>({...player,id:String(player.id)}))}));
                    }
                    if (kind==='native-team-league-pools' && !leagueSeason.teams.length) {
                        leagueSeason.revision=4;
                        leagueSeason.pools=[];
                        leagueSeason.rules.gamesPerFixture=1;
                        leagueSeason.teams=['West','East','North','South','Central'].map((name,index)=>({
                            id:'00000000-0000-4000-8000-'+String(100+index).padStart(12,'0'),name,captainId:String(301+index*2),
                            players:[0,1].map(position=>({id:String(301+index*2+position),name:name+' Player '+(position+1)})),
                        }));
                    }
                    if (kind==='native-team-league-participation' && !leagueSeason.fixtures.length) {
                        const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
                        leagueSeason.state='completed';
                        leagueSeason.revision=12;
                        leagueSeason.rules.gamesPerFixture=14;
                        leagueSeason.pools=['Premier','Challenger'].map((name,index)=>({id:id(301+index),name}));
                        leagueSeason.teams=['West','East','North','South'].map((name,index)=>({id:id(401+index),name,
                            poolId:leagueSeason.pools[Math.floor(index/2)].id,captainId:String(index*2+301),
                            players:[0,1].map(slot=>({id:String(index*2+301+slot),name:(index===0 && slot===0 ? '=' : '')+name+' Player '+(slot+1)})),
                        }));
                        leagueSeason.fixtures=leagueSeason.pools.map(({id:poolId},index)=>{
                            const [home,away]=leagueSeason.teams.slice(index*2,index*2+2);
                            return {id:id(501+index),poolId,round:1,homeTeamId:home.id,awayTeamId:away.id,startsAt:'2035-01-21T08:00:00.000000Z',
                                durationMinutes:90,court:'Court '+(index+1),games:Array.from({length:14},(_,game)=>({
                                    homePlayerIds:home.players.map(player=>player.id),awayPlayerIds:away.players.map(player=>player.id),
                                    sets:game%2===0 ? [[6,1],[7,5]] : [[1,6],[5,7]],
                                }))};
                        });
                    }
                    return <MemoryRouter initialEntries={[route]}><AdminPreview session={session} permissions={permissions}/></MemoryRouter>;
                }
                const [added,setAdded]=useState(null);
                if (kind.startsWith('tournament-ranking')) {
                    const delegated = kind === 'tournament-ranking-delegated';
                    tournament.draws = [{ ...nativeDraw }];
                    if (delegated) {
                        tournament.draws = [{ ...nativeDraw, status: 'completed' }];
                        tournament.finalisations = [{ division_id: division.id, valid: true }];
                    }
                    tournament.matches = [completedMatch];
                    window.finalisationFingerprint=${JSON.stringify(divisionFinalisationFingerprint)};
                    window.correctCompletedScore = () => {
                        window.finalisationFingerprint='e'.repeat(32);
                        tournament.matches= [ { ...completedMatch, result_summary:[2,1] } ];
                    };
                    tournament.capabilities = ['results', 'corrections'];
                    return <MemoryRouter initialEntries={['/admin-preview/tournaments?event=11&workspace=results']}>
                        <TournamentAdminWorkspace client={client} session={session} scopeId="all" canBuildEvents={!delegated} />
                    </MemoryRouter>;
                }
                if (kind.startsWith('tournament-')) {
                    if (kind === 'tournament-draw-layout') tournament.divisions[1].name = 'Ladies Challengers/Advanced(Indicative 2.0–3.5)';
                    if (kind === 'tournament-schedule') window.advanceScheduleRevision = () => {
                        tournament.schedule = { ...tournament.schedule, revision: tournament.schedule.revision + 1 };
                    };
                    if (kind === 'tournament-precise-schedule' && tournament.matches.length === 1) {
                        const otherDraw = { ...tournamentDraw, id: 'second-draw', division_id: 52 };
                        const otherBooking = { court_name: 'Court 2', scheduled_start: '2035-01-22T15:00:00Z', scheduled_end: '2035-01-22T16:00:00Z' };
                        tournament.divisions[1].is_active = true;
                        tournament.draws.push(otherDraw);
                        tournament.matches.push({ ...tournamentMatch, ...otherBooking, id: 'match-tm-2', draw_id: otherDraw.id,
                            status: 'in_progress', entry_one_id: 'tm-3', entry_two_id: 'tm-4' });
                        tournament.entries.push({ id: 'tm-3', team_name: 'Third Pair' }, { id: 'tm-4', team_name: 'Fourth Pair' });
                        tournament.playDays.push({ ...tournament.playDays[0], play_date: '2035-01-22', courts_count: 2 });
                        const published = { ...tournament.schedule.assignments, 'match-tm-2': otherBooking };
                        tournament.schedule = { ...tournament.schedule, status: 'published', assignments: published,
                            published_assignments: published, published_revision: 2 };
                        window.readPublishedCourtSchedule = () => tournament.schedule.published_assignments;
                    }
                    if (kind.startsWith('tournament-private-') && !tournament.privateSchedulePlanning) {
                        Object.assign(tournamentDraw,{status:'draft',scoring_rules:{preparation_revision:1}});
                        Object.assign(tournamentMatch,{status:'pending',court_name:null,scheduled_start:null,scheduled_end:null,bracket_position:1});
                        tournament.privateSchedulePlanning=true;
                        tournament.privateScheduleBlockers=kind==='tournament-private-blocked' ? [{divisionId:51,reason:'refresh-draft'}] : [];
                        tournament.confirmations=[{division_id:51,revision:1,players_confirmed_at:'checked',format_confirmed_at:'checked',seeds_confirmed_at:'checked'}];
                        tournament.schedule=kind==='tournament-private-stale' ? {revision:2,status:'draft',source_fingerprint:'stale',assignments:{'match-tm-1':{...booking,pinned:true}}} : null;
                    }
                    if (kind === 'tournament-result' && tournament.matches.length === 1) {
                        tournamentDraw.draw_kind='consolation';
                        tournament.matches.push({id:'awaiting-placement',draw_id:draw.id,stage:'placement',status:'pending',
                            round_number:2,round_label:'Awaiting placement',entry_one_id:'tm-1'});
                    }
                    if (kind.startsWith('tournament-live-score')) {
                        tournamentDraw.event_id=event.id;
                        tournamentDraw.scoring_rules={sets_to_win:2};
                        tournamentMatch.status='in_progress';
                        tournament.capabilities=kind.endsWith('read-only')?['corrections']:['results'];
                    }
                    if (kind.startsWith('tournament-reviewed-')) {
                        const correction=kind.startsWith('tournament-reviewed-correction');
                        const closed=kind.startsWith('tournament-reviewed-correction-closed');
                        const rotation=kind==='tournament-reviewed-rotation';
                        const {id,event_name,start_date,end_date,venue,slug}=event;
                        tournament.event={id,event_name,start_date,end_date,venue,slug,is_visible:!correction};
                        Object.assign(tournamentDraw,{event_id:id,scoring_rules:{sets_to_win:2}});
                        Object.assign(tournamentMatch,{status:correction?'completed':rotation?'scheduled':'in_progress',result_summary:[correction?2:1,0]});
                        if (correction) Object.assign(tournamentMatch,{result_type:'played',winner_entry_id:'tm-1',loser_entry_id:'tm-2'});
                        tournament.capabilities=kind==='tournament-reviewed-correction'||closed?['corrections']:['results'];
                        tournament.sets=[
                            {match_id:tournamentMatch.id,set_number:1,entry_one_games:7,entry_two_games:6,
                                entry_one_tiebreak:7,entry_two_tiebreak:4,duration_minutes:49},
                            {match_id:tournamentMatch.id,set_number:2,entry_one_games:correction?6:2,entry_two_games:correction?4:1},
                        ];
                        if (closed) {
                            tournamentDraw.status='completed';
                            tournament.canCorrectCompletedResults=kind==='tournament-reviewed-correction-closed';
                            tournament.finalisations=[{division_id:51,valid:true}];
                            tournament.sets=[];
                        }
                        if (rotation) {
                            const players=[1,2,3,4].map(n=>({id:'rot-'+n,name:'Player '+n}));
                            const fixtures=[{id:'r1-m1',round:1,wave:0,court:1,one:['rot-1','rot-2'],two:['rot-3','rot-4']}];
                            Object.assign(tournamentDraw,{format:'americano',scoring_rules:{americano:{points:24,players,fixtures}}});
                            tournamentMatch.americano_fixture_key='r1-m1';
                            tournament.sets=[];
                        }
                    }
                    const route = kind.startsWith('tournament-reviewed-') ? '?event=11&workspace=results'
                        : { 'tournament-draw':'?event=11&workspace=draws&division=52', 'tournament-other':'?event=13&workspace=results',
                        'tournament-draw-layout':'?event=11&workspace=draws&division=52',
                        'tournament-schedule':'?event=11&workspace=schedule', 'tournament-precise-schedule':'?event=11&workspace=schedule', 'tournament-result':'?event=11&workspace=results',
                        'tournament-live-score':'?event=11&workspace=results','tournament-live-score-stale':'?event=11&workspace=results',
                        'tournament-live-score-read-only':'?event=11&workspace=results','tournament-private-schedule':'?event=11&workspace=overview',
                        'tournament-private-stale':'?event=11&workspace=schedule', 'tournament-private-blocked':'?event=11&workspace=schedule' }[kind];
                    return <MemoryRouter initialEntries={['/admin-preview/tournaments'+route]}><TournamentWorkspace client={client} session={session} scopeId="all" /></MemoryRouter>;
                }
                if (kind.startsWith('payment-')) return <EventPaymentDialog action={{ type:'correct', registration:{...paid, _editablePayment:receipt} }} client={client} session={session}
                    event={event} divisions={[division]} scopeId={kind==='payment-tenant'?'org:org-a':'all'} onClose={result=>window.calls.push(['closed',result])}/>;
                if (kind==='host-rotation-results') {
                    if (!hostTournament.draws.length) {
                        generator.divisions=[generatorDivision];
                        hostTournament.divisions=[generatorDivision];
                        const id='host-rotation-play';
                        const rounds=2;
                        const players=['Asha','Ben','Carla','Dev'].map((name,index)=>({id:'player-'+index,name}));
                        const fixtures=[{id:'r1-m1',round:1,one:['player-0','player-3'],two:['player-1','player-2'],score:null},
                            {id:'r2-m1',round:2,one:['player-0','player-2'],two:['player-3','player-1'],score:null}];
                        hostTournament.draws=[{id,event_id:505,division_id:generatorDivision.id,draw_kind:'main',status:'published',
                            format:'americano',updated_at:'rotation-original',scoring_rules:{americano:{players,fixtures,rounds,points:24,courts:1}}}];
                        hostTournament.matches=fixtures.map(f=>({id:'stored-'+f.id,draw_id:id,stage:'group',status:'pending',
                            round_number:f.round,americano_fixture_key:f.id,updated_at:'initial-'+f.id}));
                    }
                    return <MemoryRouter initialEntries={['/admin-preview/event?event=505&tab=draws']}><HostGeneratorFixture /></MemoryRouter>;
                }
                if (['host-ranked-all','host-ranked-best','host-ranked-singletons','host-ranked-placement'].includes(kind)) {
                    if (!hostTournament.draws.length) {
                        generator.divisions=[generatorDivision];
                        hostTournament.divisions=[generatorDivision];
                        const drawId='host-published-group';
                        const singletons=kind==='host-ranked-singletons';
                        const placement=kind==='host-ranked-placement';
                        const all=!placement && kind!=='host-ranked-best';
                        hostTournament.draws=[{id:drawId,event_id:505,division_id:generatorDivision.id,draw_kind:'main',
                            status:'published',format:'group_knockout',group_count:2,advancers_per_group:all?null:1,
                            updated_at:'published-v1',scoring_rules:placement
                                ? {qualification:{mode:'best_placed',extras:2},plate_mode:'double',playoff_mode:'top4'}
                                : {qualification:{mode:all?'all':'best_placed',extras:all?0:1}}}];
                        if (placement) hostTournament.groupPlacementReservations={[drawId]:{token:'placement-court-v1',fixtures:{
                            places_3_4_r1_m1:{court_name:'Court 7',scheduled_start:'2035-06-07T20:00:00Z',scheduled_end:'2035-06-07T21:00:00Z',published:true},
                        }}};
                        hostTournament.entries=(singletons?[1,4]:[1,2,3,4,5]).map(n=>({id:'team-'+n,draw_id:drawId,team_name:'Team '+n,
                            group_id:n<4?'ga':'gb',seed_number:n}));
                        const games=singletons?[]:[[1,2,6,1],[1,3,6,2],[2,3,6,0],[4,5,6,4]];
                        hostTournament.matches=games.map(([one,two],index)=>({id:'qualifying-group-'+index,draw_id:drawId,
                            stage:'group',status:index===1?'retired':'completed',round_label:'Group match',round_number:1,bracket_position:1,
                            group_id:one<4?'ga':'gb',entry_one_id:'team-'+one,entry_two_id:'team-'+two,
                            winner_entry_id:'team-'+one,updated_at:'group-version-1',result_summary:index===1?[2,0]:null,
                        }));
                        hostTournament.sets=games.map(([one,two,p1,p2],index)=>({id:'set-'+index,match_id:'qualifying-group-'+index,
                            set_number:1,entry_one_games:p1,entry_two_games:p2,is_match_tiebreak:false}));
                    }
                    return <MemoryRouter initialEntries={['/admin-preview/event?event=505&tab=draws']}><HostGeneratorFixture /></MemoryRouter>;
                }
                if (kind==='host-fixed-qualification') {
                    if (!hostTournament.draws.length) {
                        generator.divisions=[generatorDivision];
                        hostTournament.divisions=[generatorDivision];
                        const drawId='host-published-group';
                        hostTournament.draws=[{id:drawId,event_id:505,division_id:generatorDivision.id,draw_kind:'main',
                            status:'published',format:'group_knockout',group_count:2,advancers_per_group:1,updated_at:'published-v1',scoring_rules:{}}];
                        hostTournament.entries=groupRows.flatMap(group=>group.entries.map(entry=>({...entry,draw_id:drawId})));
                        hostTournament.standings=groupRows.flatMap(group=>group.entries.map((entry,index)=>({
                            draw_id:drawId,group_id:group.id,entry_id:entry.id,position:index+1,requires_manual_resolution:false,
                        })));
                        hostTournament.matches=groupRows.map((group,index)=>({id:'qualifying-group-'+index,draw_id:drawId,
                            stage:'group',status:'completed',round_label:'Group match',round_number:1,bracket_position:1,
                            group_id:group.id,entry_one_id:group.entries[0].id,entry_two_id:group.entries[1].id,
                            winner_entry_id:group.entries[0].id,updated_at:'group-version-1',
                        }));
                    }
                    return <MemoryRouter initialEntries={['/admin-preview/event?event=505&tab=draws']}><HostGeneratorFixture /></MemoryRouter>;
                }
                if (['host-americano','host-team-americano'].includes(kind)) {
                    if (kind==='host-americano' && hostTournament.registrations.length===2) {
                        hostTournament.registrations.push(...[5,6].map(n=>({id:'solo-'+n,division_id:generatorDivision.id,
                            full_name:'Individual '+n,email:'solo-'+n+'@example.invalid',payment_status:'paid',status:'registered'})));
                        hostTournament.players.push(...hostTournament.registrations.slice(2).map(row=>({email:row.email,license_type:'full'})));
                    }
                    return <MemoryRouter initialEntries={['/admin-preview/event?event=505&tab=draws']}><HostGeneratorFixture /></MemoryRouter>;
                }
                if (kind.startsWith('host-results-')) {
                    if (!hostTournament.hostSchedule) {
                        const stored={id:'host-results-draw',event_id:505,division_id:generatorDivision.id,
                            status:'published',format:'knockout',draw_kind:'main',updated_at:'host-results-draw-v1',
                            scoring_rules:{sets_to_win:2}};
                        Object.assign(hostTournament,{hostSchedule:true,privateSchedulePlanning:true,privateScheduleBlockers:[],
                            capabilities:[...hostTournament.capabilities,'schedule','host_schedule_settings'],
                            event:{...generatorEvent,is_visible:kind!=='host-results-hidden',end_date:generatorEvent.start_date},
                            sourceFingerprint:'host-results-source',playDays:tournament.playDays,
                            schedule:{revision:1,status:'published',source_fingerprint:'host-results-source',assignments:{'host-results-match':booking}},
                            draws:[stored,{...stored,id:'host-results-draft',division_id:generatorSecond.id,status:'draft'}],
                            entries:tournament.entries.map(row=>({...row,draw_id:stored.id})),
                            matches:[{...tournamentMatch,id:'host-results-match',draw_id:stored.id,status:'scheduled',updated_at:'host-match-v1'},
                                {...tournamentMatch,id:'host-private-other-match',draw_id:'host-results-draft',round_label:'Private fixture'}],
                        });
                        if (kind.startsWith('host-results-controls-')) {
                            Object.assign(hostTournament.matches[0],{is_featured:false,result_summary:[1,0]});
                            if (kind==='host-results-controls-cap') {
                                for (let n=1;n<=4;n++) {
                                    hostTournament.matches.push({...hostTournament.matches[0],id:'existing-feature-'+n,
                                        is_featured:true,bracket_position:n+1,round_label:'Featured fixture '+n});
                                }
                            }
                        }
                        if (kind.startsWith('host-results-plates-')) {
                            const bronze=kind==='host-results-plates-bronze';
                            const inline=kind==='host-results-plates-inline';
                            hostTournament.divisions=[generatorDivision];
                            Object.assign(stored,{scoring_rules:{sets_to_win:2,plate_mode:bronze || inline?'triple':'none'}});
                            hostTournament.draws=[stored];
                            hostTournament.matches=[];
                            hostTournament.entries=[];
                            for (const [draw, label] of [[stored,'Main'], ...bronze ? [[{...stored,id:'host-silver-source',draw_kind:'silver',updated_at:'host-silver-version'},'Silver']] : []]) {
                                if (draw!==stored) hostTournament.draws.push(draw);
                                for (let n=1;n<=2;n++) {
                                    const id=draw.id+'-opening-'+n;
                                    hostTournament.entries.push({id:id+'-winner',draw_id:draw.id,team_name:label+' winning pair '+n},
                                        {id:id+'-loser',draw_id:draw.id,team_name:label+' losing pair '+n});
                                    hostTournament.matches.push({...tournamentMatch,id,draw_id:draw.id,round_number:1,bracket_position:n,
                                        round_label:'Semifinal',status:'completed',round_code:'r2',
                                        entry_one_id:id+'-winner',entry_two_id:id+'-loser',winner_entry_id:id+'-winner',
                                        loser_entry_id:id+'-loser',updated_at:id+'-version'});
                                }
                            }
                            if (inline) hostTournament.matches.push({...tournamentMatch,id:'inline-placement',draw_id:stored.id,
                                stage:'placement',round_code:'places_3_4_r1',round_label:'Places 3–4',round_number:3});
                            const foreign={...stored,id:'foreign-plate-source',event_id:606,scoring_rules:{plate_mode:'none'}};
                            hostTournament.draws.push(foreign);
                            hostTournament.matches.push({...tournamentMatch,id:'foreign-plate-fixture',draw_id:foreign.id,round_label:'Foreign plate fixture'});
                        }
                        if (kind==='host-results-finder') {
                            const inactiveDivision={...generatorSecond,id:'inactive-division',name:'Excluded inactive division',is_active:false};
                            hostTournament.divisions.push(inactiveDivision);
                            const addDraw=(id,attributes={})=>{
                                const draw={...stored,id,updated_at:id+'-version',...attributes};
                                hostTournament.draws.push(draw);
                                return draw;
                            };
                            const addMatch=(draw,id,team,details={})=>{
                                const entryIds=[id+'-one',id+'-two'];
                                hostTournament.entries.push({id:entryIds[0],draw_id:draw.id,team_name:team,player_one_name:details.player},
                                    {id:entryIds[1],draw_id:draw.id,team_name:'Visiting Pair'});
                                hostTournament.matches.push({...tournamentMatch,id,draw_id:draw.id,entry_one_id:entryIds[0],
                                    entry_two_id:entryIds[1],updated_at:id+'-version',scheduled_start:'2035-01-21T08:00:00Z',
                                    ...details});
                            };
                            for (let n=1;n<=26;n++) {
                                addMatch(stored,'finder-early-'+n,'Early Pair '+n,{bracket_position:n});
                            }
                            const late={scheduled_start:'2035-01-21T17:00:00Z',court_name:'Court 7',round_label:'Quarterfinal',player:'Élodie'};
                            addMatch(stored,'finder-late-main','Late Pair',late);
                            addMatch(addDraw('finder-silver',{draw_kind:'silver'}),'finder-late-silver','Late Pair',late);
                            addMatch(addDraw('finder-bronze',{draw_kind:'bronze'}),'finder-bronze-match','Bronze Pair');
                            addMatch(addDraw('finder-foreign',{event_id:606}),'finder-foreign-match','Excluded foreign pair');
                            addMatch(addDraw('finder-inactive',{division_id:inactiveDivision.id}),'finder-inactive-match','Excluded inactive pair');
                            addMatch(hostTournament.draws[1],'finder-private-match','Excluded private pair');
                        }
                    }
                    return <MemoryRouter initialEntries={['/admin-preview/event?event=505&tab=draws']}><HostGeneratorFixture /></MemoryRouter>;
                }
                if (kind==='host-tournament-generator' || kind.startsWith('host-schedule-')) {
                    if (kind.startsWith('host-schedule-') && kind!=='host-schedule-legacy' && !hostTournament.hostSchedule) {
                        const isHidden=kind==='host-schedule-hidden';
                        Object.assign(hostTournament,{hostSchedule:true,privateSchedulePlanning:true,privateScheduleBlockers:[],
                            capabilities:[...hostTournament.capabilities,'schedule','host_schedule_settings'],
                            divisions:[generatorDivision], settingsRevision:0,
                            event:{...generatorEvent,is_visible:!isHidden,end_date:generatorEvent.start_date},
                            settings:{divisionColors:{[generatorDivision.id]:'#64d7fb'},
                                divisionFinalTimes:{[generatorDivision.id]:''},divisionDurations:{[generatorDivision.id]:null}},
                            sourceFingerprint:'host-private-draw-source',playDays:isHidden?tournament.playDays:[],
                            schedule:isHidden?{revision:1,status:'draft',source_fingerprint:'host-private-draw-source',assignments:{'host-finals-match':booking}}:null,
                            confirmations:structuredClone(generator.confirmations),
                            entries:tournament.entries.map(entry=>({...entry,draw_id:'saved-host-draft'})),
                            matches:[{...tournamentMatch,id:'host-finals-match',draw_id:'saved-host-draft',status:'pending',
                                bracket_position:1,court_name:null,scheduled_start:null,scheduled_end:null}],
                            draws:[{id:'saved-host-draft',event_id:505,division_id:generatorDivision.id,status:isHidden?'published':'draft',
                                format:'knockout',draw_kind:'main',updated_at:'host-draw-v1',_review_token:'host-review-v1',
                                scoring_rules:{preparation_revision:7}}],
                        });
                        if (kind==='host-schedule-saved-swap') {
                            hostTournament.playDays=tournament.playDays;
                            hostTournament.entries.push(...[3,4].map(n=>({id:'tm-'+n,team_name:'Pair '+n,draw_id:'saved-host-draft'})));
                            Object.assign(hostTournament.matches[0],{round_number:2,entry_one_id:null,entry_two_id:null});
                            hostTournament.matches.push(...[0,1].map(index=>({...hostTournament.matches[0],id:'opening-'+(index+1),
                                round_number:1,round_label:'Semifinal',bracket_position:index+1,entry_one_id:'tm-'+(index*2+1),
                                entry_two_id:'tm-'+(index*2+2),winner_to_match_id:'host-finals-match',winner_to_slot:index+1})));
                            hostTournament.schedule={revision:1,status:'draft',source_fingerprint:hostTournament.sourceFingerprint,
                                assignments:{'opening-1':{...booking,pinned:true}}};
                        }
                        if (kind.startsWith('host-schedule-shift')) {
                            hostTournament.playDays=tournament.playDays.map(day=>({...day,courts_count:2}));
                            Object.assign(hostTournament.draws[0],{status:'published',format:'group_only'});
                            const slots = [
                                {id:'shift-a', name:'Team A', court:'Court 1', start:'12:00:00', end:'13:00:00', status:'scheduled'},
                                {id:'shift-b', name:'Team B', court:'Court 1', start:'13:15:00', end:'14:15:00', status:'scheduled'},
                                {id:'shift-locked', name:'Live team', court:'Court 1', start:'15:00:00', end:'16:00:00', status:'in_progress'},
                                {id:'shift-other', name:'Other court', court:'Court 2', start:'13:00:00', end:'14:00:00', status:'scheduled'},
                            ];
                            if (kind!=='host-schedule-shift') slots.unshift({
                                id:'shift-scored',name:'Earlier scored team',court:'Court 1',start:'10:15:00',end:'11:15:00',status:'completed',
                            });
                            const assignments=Object.fromEntries(slots.map(slot=>[slot.id,{
                                court_name:slot.court,scheduled_start:'2035-01-21T'+slot.start+'Z',scheduled_end:'2035-01-21T'+slot.end+'Z'}]));
                            hostTournament.entries=slots.flatMap(slot=>[1,2].map(n=>({
                                id:slot.id+'-'+n,draw_id:'saved-host-draft',team_name:slot.name+' '+n,
                            })));
                            hostTournament.matches=slots.map((slot,index)=>({...hostTournament.matches[0],...assignments[slot.id],
                                id:slot.id,status:slot.status,stage:'group',round_label:'Group',bracket_position:index+1,
                                entry_one_id:slot.id+'-1',entry_two_id:slot.id+'-2'}));
                            hostTournament.schedule={revision:4,status:'published',source_fingerprint:hostTournament.sourceFingerprint,
                                assignments,published_assignments:structuredClone(assignments)};
                            if (kind!=='host-schedule-shift') {
                                hostTournament.sourceFingerprint='host-scored-source';
                                hostTournament.schedule.settings={rest:20,finalsTime:'17:30'};
                            }
                            if (kind==='host-schedule-shift-stale-draft') hostTournament.schedule.status='draft';
                            if (kind==='host-schedule-shift-incompatible') hostTournament.matches[0].court_name='Court 2';
                            if (kind==='host-schedule-shift-missing') hostTournament.matches.push({
                                ...hostTournament.matches[1],id:'shift-missing',status:'pending',court_name:null,scheduled_start:null,scheduled_end:null,
                            });
                            window.readHostTimetable=()=>structuredClone(hostTournament.schedule);
                            window.bumpHostTimetable=()=>{hostTournament.schedule.revision+=1;};
                            window.refreshHostTimetableFixture=change=>{
                                hostTournament.sourceFingerprint='updated-host-source';
                                hostTournament.schedule.source_fingerprint='updated-host-source';
                                if (change==='remove-days') hostTournament.playDays=[];
                                document.querySelector('.tm-event-heading button').click();
                            };
                        }
                    }
                    return <MemoryRouter initialEntries={['/admin-preview/event?event=505&tab=draws']}><HostGeneratorFixture /></MemoryRouter>;
                }
                if (kind==='draw-move-preview') {
                    if (generator.registrations.length === 2) {
                        generator.registrations.push(...[3,4,5,6].map(n=>({id:'pair-'+n,division_id:generatorDivision.id,
                            full_name:'Player '+n,email:'player-'+n+'@example.invalid',partner_name:'Partner '+n,
                            partner_email:'partner-'+n+'@example.invalid',payment_status:'paid',status:'registered'})));
                        generator.confirmations[0].review.seeds=generator.registrations.map(row=>row.id);
                    }
                    return <MemoryRouter initialEntries={['/admin-preview/event?event=505']}><GeneratorFixture /></MemoryRouter>;
                }
                if (kind==='draw-generator' || kind==='draw-generator-stale-seeds') return <MemoryRouter initialEntries={['/admin-preview/event?event=505']}><GeneratorFixture /></MemoryRouter>;
                if (kind.startsWith('public-draw-')) return <EventDrawWorkspace event={kind==='public-draw-linked'
                    ? {...event, rankedin_id:'75314', rankedin_url:'https://www.rankedin.com/en/tournament/75314'} : event} divisions={[division]}
                    draws={[kind==='public-draw-live'?nativeDraw:{...nativeDraw,status:'draft'},otherNativeDraw]}
                    registrationCount={()=>4} onDrawDetails={()=>{}} />;
                if (['host-plate-enable-route','host-plate-score-silver','host-court-owner'].includes(kind) || kind.startsWith('host-main-result-')) return <LiveEventCommandCentre event={event} divisions={[division]}
                    registrations={[]} activity={[]} payments={[]} draws={[kind==='host-court-owner'?nativeDraw:{...nativeDraw,status:'completed'}]} go={()=>{}}
                    canOperateHostDraw client={client} session={session} scopeId="org:org-a" initialTab="draws" />;
                if (kind==='native-draw' || kind.startsWith('special-') || kind.startsWith('court-') || kind.startsWith('host-') || ['draw-complete','draw-ranking'].includes(kind)) return <NativeDrawOperationsDialog client={client} session={session} event={['host-foreign','host-plate-foreign','host-court-foreign'].includes(kind)?other:kind==='court-timing-no-default'?{...event,start_date:'2035-01-20'}:event}
                    scopeId={kind.startsWith('host-')||['court-tenant','special-enable-silver-tenant'].includes(kind)?'org:org-a':'all'} onClose={()=>window.calls.push(['closed'])} />;
                if (kind.startsWith('rankedin-')) return <MemoryRouter><CalendarWorkspace session={session} client={client}
                  scope={{id:'all'}} permissions={{role:'super_admin'}} scopeId="all" canManageEvents /></MemoryRouter>;
                if (kind==='calendar') return <MemoryRouter initialEntries={['/?create=quick&keep=1']}><CalendarFixture /></MemoryRouter>;
                if (kind==='dashboard') return <EventManagerDashboard events={[event,bronze,other]} registrations={[]} go={()=>{}} client={client} canReadSnapshots session={session} />;
                if (kind==='replace') return <EventReplacementDialog client={client} session={session} scopeId="org:org-a" event={event} team={[registration]} search={search} verifyAccess={verifyAccess} onClose={()=>window.calls.push(['closed'])}/>;
                if (kind==='group') return <EventGroupDrawDialog client={client} session={session} scopeId="org:org-a" event={event} division={division}
                    draw={draw} load={async ()=>groupSnapshot} verifyAccess={verifyAccess} onClose={()=>window.calls.push(['closed'])}/>;
                if (kind==='rehearsal') return <EventRehearsal client={client} session={session} event={event} onClose={()=>window.calls.push(['closed'])}/>;
                if (kind==='full-builder') return <EventBuilder isOpen theme="preview" onClose={()=>{}} beforeSave={async context=>{window.calls.push([context.operation]);return false;}}/>;
                if (kind==='registration-builder') return <EventBuilder isOpen theme="preview" onClose={()=>{}} initialSection="Registration"
                    editingEvent={{...event,registration_closes_at:'2035-01-02T11:00:00Z'}} beforeSave={async context=>{window.calls.push([context.operation]);return false;}}/>;
                if (kind.startsWith('handover-settings')) return <MemoryRouter><LiveEventCommandCentre initialAction="registration-settings"
                    event={kind==='handover-settings-cancelled'?{...event,event_status:'cancelled'}:event}
                    registrations={[]} payments={[]} divisions={[]} activity={[]} go={()=>{}} client={client} session={session}
                    scopeId={kind==='handover-settings-tenant'?'org:org-a':'all'} canManagePayments={kind!=='handover-settings-tenant'}/></MemoryRouter>;
                if (kind==='quick-builder') return <QuickEventBuilder isOpen theme="preview" onClose={()=>{}} beforeSave={async context=>{window.calls.push([context.operation]);return false;}}/>;
                const secondDivision = { id: 52, name: 'Intermediate', entry_fee: 350, is_active: kind === 'entry-multiple' };
                return added ? <EventEntryPaymentLinks links={added.links} /> : <EventEntryForm event={event} divisions={[division, secondDivision]} search={search}
                    save={async draft=>{window.calls.push(['entry',draft]);return{registrations:[{id:'reg-new',pay_token:'fake-token'}]};}} onReview={setAdded}/>;
            }
            const root=createRoot(document.getElementById('root'));
            window.show=kind=>{window.kind=kind;root.render(<Fixture key={kind} kind={kind}/>);};
        `, loader: 'jsx', resolveDir: root },
        bundle: true, jsx: 'automatic', platform: 'browser', format: 'iife', outfile: output,
        define: { 'import.meta.env': '{}' },
        plugins: [{ name: 'fixture-connectors', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'client', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/eventSnapshots(?:\.js)?$/ }, () => ({ path: 'snapshots', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/useClubs(?:\.js)?$/ }, () => ({ path: 'clubs', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/useAdminPermissions(?:\.js)?$/ }, () => ({ path: 'permissions', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/googleMaps(?:\.js)?$/ }, () => ({ path: 'maps', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/(?:AdvancedEventDetailsDialog|CreateEventDialog|CreateQuickEventDialog|QuickEventDetailsDialog)(?:\.jsx)?$/ }, () => ({ path: 'editor', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, args => ({ contents: {
                client: `const fixtureClient=()=>['native-team-league-', 'event-cancellation-'].some(prefix=>window.kind?.startsWith(prefix)) ? window.nativeLeagueClient : null;
                    export const supabase={auth:{getUser:async()=>fixtureClient()?.auth.getUser() || ({data:{user:{id:'fixture-user',email:'owner@example.invalid'}}})},
                    functions:{invoke(name,args){return fixtureClient().functions.invoke(name,args);}},
                    rpc(name,args){return fixtureClient().rpc(name,args);},
                    from(){const query={select(){return query},eq(){return query},in(){return query},order(){return query},limit(){return query},
                        maybeSingle(){return Promise.resolve({data:null})},then(resolve){return Promise.resolve({data:[]}).then(resolve)}};return fixtureClient()?.from(...arguments) || query}};
                    export const isSupabaseConfigured=()=>Boolean(fixtureClient());`,
                snapshots: 'export const loadEventSnapshots=async()=>({}); export const eventSnapshot=async()=>({}); export const readEventProfiles=async()=>[];',
                clubs: 'const clubs=[]; export const useClubs=()=>({clubs,loading:false});',
                permissions: 'const permissions={role:"super_admin"}; export const useAdminPermissions=()=>({permissions});',
                maps: 'export const loadGoogleMaps=async()=>null; export const attachPlacesAutocomplete=async()=>()=>{};',
                editor: 'import { createElement } from "react"; export default props=>props.initialSection ? createElement("output", {"data-testid":"initial-editor-section"}, props.initialSection) : null; export const EditorFrame=()=>null;',
            }[args.path], resolveDir: root }));
        } }],
    });
    browser = await puppeteer.launch({ headless: true, protocolTimeout: 20000, args: ['--no-sandbox'] });
});

after(async () => {
    await browser?.close();
    await rm(fixtureDir, { recursive: true, force: true });
});

async function open(kind) {
    const page = await browser.newPage();
    page.on('pageerror', error => console.error(kind, error.message));
    page.setDefaultTimeout(7500);
    await page.setRequestInterception(true);
    page.on('request', request => {
        if (request.url() === `${fixtureOrigin}/`) return request.respond({ contentType: 'text/html', body: '<main id="root"></main>' });
        if (request.url() === `${fixtureOrigin}/private-draw-rehearsal/index.html`) {
            return request.respond({ contentType: 'text/html', body: '<main>Isolated fixture</main>' });
        }
        if (kind.startsWith('rankedin-') && request.url().startsWith('https://api.rankedin.com/v1/')) {
            const url = new URL(request.url());
            const useRoute = path => url.pathname.includes(path);
            const response = body => request.respond({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(body) });
            if (useRoute('GetOrganisationEventsAsync')) return response({ payload: url.searchParams.get('IsFinished') === 'true'
                ? [{ Id: 8903, Name: 'Manual Linked Cup', StartDate: '2035-01-21' }]
                : [{ eventId: 8904, eventName: 'Imported Silver Cup', startDate: '2035-01-22', city: 'Cape Town' },
                    { eventId: 8905, eventName: 'Moved Silver Cup', startDate: '2035-01-23' }] });
            if (useRoute('GetClassesAndDrawNamesAsync')) {
                if (url.searchParams.get('tournamentId') === '8902') return request.respond({ status: 503, headers: { 'access-control-allow-origin': '*' } });
                return response([{ Name: 'Open', IsPublished: true, TournamentDraws: [{}] }]);
            }
            if (useRoute('GetStandingsAsync')) return response({ IsFinished: true, Classes: [{ Id: 1, Name: 'Open' }], Rankings: [{ Id: 2 }] });
            if (useRoute('GetResultsAsync')) return response({ Data: [{ Standing: 1, Player1Name: 'First Player', Player2Name: 'Second Player' }] });
            if (useRoute('GetInfoAsync')) return response({ TournamentSidebarModel: { LocationName: 'Fixture Courts' } });
            if (useRoute('GetRegulationsAsync')) return response('Synthetic regulations');
        }
        return request.abort();
    });
    await page.goto(`${fixtureOrigin}/`);
    await page.addStyleTag({ path: path.join(fixtureDir, 'fixture.css') });
    await page.addScriptTag({ path: output });
    await page.evaluate(kind => window.show(kind), kind);
    return page;
}

async function clickText(page, label, selector = 'button') {
    await page.waitForFunction((label, selector) => [...document.querySelectorAll(selector)].some(node =>
        node.getClientRects().length && !node.matches(':disabled') && node.textContent.trim() === label), { polling: 50 }, label, selector);
    await page.evaluate((label, selector) => [...document.querySelectorAll(selector)].find(node =>
        node.getClientRects().length && !node.matches(':disabled') && node.textContent.trim() === label).click(), label, selector);
}

const cancellationGatewayCalls = page => page.evaluate(() => window.calls.filter(([type]) => type === 'gateway'));
const cancellationOptions = 'button[aria-label="Event options"]';
const cancellationSubmit = 'dialog[open] form button.ap-danger-button';
const cancellationCheckbox = 'dialog[open] form input[type=checkbox]';
const cancellationOrgId = '21aea330-a5af-4a59-ba10-a378e9052464';

async function showCancellationOptions(page) {
    await page.waitForSelector('[role=dialog], dialog[open]', { hidden:true });
    await page.waitForSelector(cancellationOptions, { visible:true });
    await page.click(cancellationOptions);
    await page.waitForSelector('[role=dialog] a', { visible:true });
}

async function openCancellation(page, scope) {
    await showCancellationOptions(page);
    await clickText(page, 'Cancel ' + scope, '[role=dialog] button b');
    await page.waitForSelector('dialog[open]');
    assert.equal(await page.$eval('dialog[open] h2', heading => heading.textContent), 'Cancel ' + scope);
}

async function chooseCancellationDivision(page, name) {
    await page.click('dialog[open] button[aria-haspopup=listbox]');
    await clickText(page, name, 'dialog[open] [role=option]');
}

async function cancellationReceipt(page, title) {
    const selector = 'dialog[open] form [role=status], dialog[open] form [role=alert]';
    await page.waitForSelector(selector);
    const receipt = await page.$eval(selector, node => node.textContent);
    assert.ok(receipt.includes(title), receipt);
    return receipt;
}

test('tournament cancellation stays hidden for an event using native league registrations', async () => {
    const page = await open('native-team-league-cancellation');
    try {
        await page.waitForSelector('[aria-label="Team league workspace"]');
        await showCancellationOptions(page);
        assert.doesNotMatch(await page.$eval('[role=dialog]', menu => menu.textContent), /Cancel event|Cancel division/);
        assert.deepEqual(await cancellationGatewayCalls(page), []);
    } finally { await page.close(); }
});

test('organiser owner confirms only the selected local division and sees its refund receipt', async () => {
    const page = await open('event-cancellation-owner');
    try {
        await openCancellation(page, 'division');
        assert.equal(await page.$eval(cancellationSubmit, button => button.disabled), true);
        assert.doesNotMatch(await page.$eval('dialog select', node => node.textContent), /Previously cancelled|Foreign division/);
        await chooseCancellationDivision(page, 'Open');
        await page.click(cancellationCheckbox);
        assert.equal(await page.$eval(cancellationSubmit, button => button.disabled), false);
        await chooseCancellationDivision(page, 'Advanced');
        assert.equal(await page.$eval(cancellationSubmit, button => button.disabled), true, 'Changing scope must require checking the acknowledgement again');
        await page.click(cancellationCheckbox);
        await page.type('dialog textarea', '  Court unavailable  ');
        assert.equal(await page.$eval(cancellationSubmit, button => button.disabled), true, 'Editing the reason must require reviewing the acknowledgement again');
        assert.deepEqual(await cancellationGatewayCalls(page), []);
        await page.click(cancellationCheckbox);
        await page.click(cancellationSubmit);
        assert.match(await cancellationReceipt(page,'Division cancelled'), /2 entries processed.*needs attention/);
        assert.deepEqual(await cancellationGatewayCalls(page), [['gateway','paystack-refund',{
            action:'cancel_managed_division',event_id:601,division_id:612,expected_organisation_id:cancellationOrgId,
            expected_division_name:'Advanced',cancellation_reason:'Court unavailable',
        }]]);
        assert.ok(await page.evaluate(org => window.calls.some(([type,args]) => type==='admin_organisation_host_builder'
            && args.p_organisation_id===org && Number(args.p_event_id)===601), cancellationOrgId));
        assert.deepEqual(await page.evaluate(() => window.calls.filter(([type,table]) =>
            ['update','insert','upsert','delete'].includes(type) && ['calendar','tournament_divisions'].includes(table))), []);
        await page.$eval('dialog form', form => form.requestSubmit());
        assert.equal((await cancellationGatewayCalls(page)).length, 1, 'A confirmed operation may only be submitted once');
        await clickText(page, 'Close', 'dialog footer button');
        await page.waitForSelector('dialog[open]', { hidden:true });
        await openCancellation(page, 'division');
        assert.match(await page.$eval('dialog select', node => node.textContent), /Open/);
        assert.doesNotMatch(await page.$eval('dialog select', node => node.textContent), /Advanced|Foreign division/);
    } finally { await page.close(); }
});

test('organiser admin can cancel only after confirmation and platform keeps its event cancellation', async () => {
    for (const kind of ['event-cancellation-admin','event-cancellation-platform']) {
        const page = await open(kind);
        try {
            await openCancellation(page, 'event');
            assert.equal(await page.$eval(cancellationSubmit, button => button.disabled), true);
            await page.$eval('dialog form', form => form.requestSubmit());
            assert.deepEqual(await cancellationGatewayCalls(page), []);
            await clickText(page, 'Keep unchanged', 'dialog footer button');
            await page.waitForSelector('dialog[open]', { hidden:true });
            await page.waitForFunction(selector => document.activeElement?.matches(selector), {}, cancellationOptions);
            assert.deepEqual(await cancellationGatewayCalls(page), []);
            await openCancellation(page, 'event');
            await page.click(cancellationCheckbox);
            await page.click(cancellationSubmit);
            assert.match(await cancellationReceipt(page,'Event cancelled'), /6 entries processed.*complete/);
            assert.deepEqual(await cancellationGatewayCalls(page), [['gateway','paystack-refund',{
                action:kind.endsWith('admin') ? 'cancel_managed_event' : 'cancel_event',event_id:601,
                ...(kind.endsWith('admin') ? {expected_organisation_id:cancellationOrgId} : {}),
            }]]);
            await clickText(page, 'Close', 'dialog footer button');
            await showCancellationOptions(page);
            assert.doesNotMatch(await page.$eval('[role=dialog]', node => node.textContent), /Cancel division|Cancel event/);
        } finally { await page.close(); }
    }
});

test('organisation staff and a foreign organisation cannot start Event Manager cancellation', async () => {
    const staff = await open('event-cancellation-staff');
    try {
        await showCancellationOptions(staff);
        assert.doesNotMatch(await staff.$eval('[role=dialog]', node => node.textContent), /Cancel division|Cancel event/);
        assert.deepEqual(await cancellationGatewayCalls(staff), []);
    } finally { await staff.close(); }
    const foreign = await open('event-cancellation-foreign');
    try {
        await foreign.waitForFunction(() => document.body.textContent.includes('This event is not available in your admin scope'));
        assert.equal(await foreign.$(cancellationOptions), null);
        assert.deepEqual(await cancellationGatewayCalls(foreign), []);
    } finally { await foreign.close(); }
});

test('platform division cancellation keeps the existing gateway action', async () => {
    const page = await open('event-cancellation-platform');
    try {
        await openCancellation(page, 'division');
        await chooseCancellationDivision(page, 'Open');
        assert.deepEqual(await cancellationGatewayCalls(page), []);
        await page.click(cancellationCheckbox);
        await page.click(cancellationSubmit);
        await cancellationReceipt(page, 'Division cancelled');
        assert.deepEqual(await cancellationGatewayCalls(page), [['gateway','paystack-refund',{
            action:'cancel_division',event_id:601,division_id:611,expected_division_name:'Open',
        }]]);
    } finally { await page.close(); }
});

test('organiser cancellation rechecks revoked access and a division that moved after review', async () => {
    for (const property of ['cancellationRevoked','cancellationDivisionMoved']) {
        const page = await open('event-cancellation-owner');
        try {
            await openCancellation(page, 'division');
            await chooseCancellationDivision(page, 'Advanced');
            await page.click(cancellationCheckbox);
            await page.evaluate(property => { window[property]=true; }, property);
            await page.click(cancellationSubmit);
            await page.waitForSelector('dialog [role=alert]');
            const alert = await page.$eval('dialog [role=alert]', node => node.textContent);
            assert.match(alert, property==='cancellationRevoked' ? /owner or admin access|organisation access|access is required/i : /selected division.*verified|division.*not found|division.*scope/i);
            assert.deepEqual(await cancellationGatewayCalls(page), []);
            assert.equal(await page.$eval(cancellationSubmit, button => button.disabled), true);
        } finally { await page.close(); }
    }
});

test('a foreign cancellation receipt leaves the organiser in review without allowing a repeat request', async () => {
    const page = await open('event-cancellation-owner');
    try {
        await openCancellation(page, 'division');
        await chooseCancellationDivision(page, 'Advanced');
        await page.click(cancellationCheckbox);
        await page.evaluate(() => { window.cancellationWrongReceipt=true; });
        await page.click(cancellationSubmit);
        await page.waitForSelector('dialog [role=alert]');
        assert.match(await page.$eval('dialog [role=alert]', node => node.textContent), /cancellation (?:was not|could not be) confirmed/i);
        assert.equal(await page.$('dialog [role=status]'), null);
        await page.$eval('dialog form', form => form.requestSubmit());
        assert.equal((await cancellationGatewayCalls(page)).length, 1);
    } finally { await page.close(); }
});

const leagueCalls = page => page.evaluate(() => window.calls.filter(([name]) => name === 'manage_native_team_league'));

async function setLeagueInput(page, selector, value) {
    await page.$eval(selector, (node, value) => {
        const prototype = node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, value);
        node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    }, value);
}

async function addTeamLeaguePlayer(page, name) {
    await clickText(page, 'Add player');
    await setLeagueInput(page, '.ap-league-roster input[type=search]', name);
    const list = '[aria-label="Team league workspace"] [aria-label="Matching players"] button';
    await page.waitForFunction((list, name) => [...document.querySelectorAll(list)].some(node => node.textContent.includes(name)), { polling: 50 }, list, name);
    assert.equal(await page.$$eval(list, nodes => nodes.some(node => node.textContent.includes('Ineligible'))), false);
    await page.$eval(list, node => node.click());
}

test('native team league runs from platform Event Manager through reviewed standings and completion', async () => {
    const page = await open('native-team-league-platform');
    const teamLeague = '[aria-label="Team league workspace"]';
    const dialog = 'dialog.ap-league-dialog';
    const waitText = text => page.waitForFunction(text => document.body.textContent.includes(text), { polling: 50 }, text);
    const change = (selector, value) => setLeagueInput(page, selector, value);
    const finish = () => clickText(page, 'Done', `${dialog} button`);
    try {
        await clickText(page, 'Silver Team League');
        await clickText(page, 'Manage team league');
        await page.waitForSelector(teamLeague);
        await change(`${teamLeague} input[type=number]`, '1');
        for (const [name, players, captain] of [['West', ['Carla West', 'Morgan West'], '301'], ['East', ['Avery East', 'Jordan East'], '303']]) {
            await clickText(page, 'Add team');
            await change('.ap-league-team-editor input:not([type])', name);
            for (const player of players) await addTeamLeaguePlayer(page, player);
            await change('.ap-league-team-editor select', captain);
        }
        await clickText(page, 'Review team setup');
        assert.equal((await leagueCalls(page)).length, 0);
        await clickText(page, 'Save setup', `${dialog} button`);
        await finish();
        assert.equal(await page.$$eval('[aria-label="Team league workspaces"] button', nodes => nodes.some(node => node.textContent === 'Player signup')), false);
        await clickText(page, 'Go to fixtures');
        await clickText(page, 'Generate fixtures');
        await clickText(page, 'Generate private fixtures', `${dialog} button`);
        await finish();
        await page.$eval('.ap-league-planner summary', node => node.click());
        await change('.ap-league-planner input[type=time]', '10:00');
        await change('.ap-league-planner input:not([type])', 'Court 1, Court 2');
        await clickText(page, 'Fill draft timetable');
        assert.equal((await leagueCalls(page)).length, 2);
        await change('[aria-label="West vs East court"]', 'Centre Court');
        await clickText(page, 'Review schedule');
        await clickText(page, 'Save schedule', `${dialog} button`);
        await finish();
        await clickText(page, 'Review publication');
        await clickText(page, 'Publish league', `${dialog} button`);
        await finish();
        assert.equal(await page.$$eval('[aria-label="Fixture results"] button', buttons => buttons.some(button => button.textContent.trim() === 'Player participation')), false);
        await clickText(page, 'Enter result');
        await clickText(page, 'Review result', `${dialog} button`);
        await waitText('Choose two different players from each roster');
        assert.equal(await page.$('[aria-label="Captain lineups"]'), null);
        assert.equal((await leagueCalls(page)).length, 4);
        for (const [label, value] of [['West player 1','301'], ['West player 2','302'], ['East player 1','303'], ['East player 2','304']]) {
            await change(`[aria-label="Game 1 ${label}"]`, value);
        }
        for (const [label, value] of [['1 home','6'], ['1 away','2'], ['2 home','7'], ['2 away','6']]) {
            await change(`[aria-label="Game 1 set ${label} score"]`, value);
        }
        await clickText(page, 'Review result', `${dialog} button`);
        await waitText('Carla West & Morgan West vs Avery East & Jordan East');
        await clickText(page, 'Save result', `${dialog} button`);
        await finish();
        assert.deepEqual(await page.$$eval('[aria-label="League standings"] tbody tr', rows => rows.map(row => [row.children[1].textContent, row.lastElementChild.textContent])), [['West','2'],['East','0']]);

        await change('[aria-label="Fixture results"] select', 'scored');
        await clickText(page, 'Correct result');
        await clickText(page, 'Review result', `${dialog} button`);
        await clickText(page, 'Save result', `${dialog} button`);
        await finish();
        await clickText(page, 'Correct result');
        await change('[aria-label="Game 1 set 1 away score"]', '3');
        await clickText(page, 'Review result', `${dialog} button`);
        await page.evaluate(() => { window.staleLeague = true; });
        await clickText(page, 'Save result', `${dialog} button`);
        await waitText('The team league changed.');
        assert.equal(await page.$$eval(`${dialog} button`, buttons => buttons.find(button => button.textContent === 'Save result')?.disabled), true);
        await clickText(page, 'Cancel', `${dialog} button`);
        await waitText('1 of 1 fixtures scored');
        await clickText(page, 'Review completion');
        await clickText(page, 'Complete league', `${dialog} button`);
        await finish();
        assert.deepEqual(await page.$$eval('[aria-label="Fixture results"] button', buttons => buttons.map(button => button.textContent.trim())), ['Player participation']);
        await clickText(page, 'Player participation');
        await waitText('Player participation is unavailable on this version of the league service.');
        await clickText(page, 'Back to results');

        const calls = (await leagueCalls(page)).map(([, args]) => args);
        assert.deepEqual(calls.map(({p_event,p_action,p_expected_revision})=>[p_event,p_action,p_expected_revision]), [
            [71,'save_setup',0], [71,'generate',1], [71,'save_schedule',2], [71,'publish',3], [71,'save_result',4], [71,'save_result',5], [71,'save_result',5], [71,'complete',6],
        ]);
        assert.deepEqual(calls[0].p_data.teams.map(team => [team.name,team.captainId,team.players.map(player => player.id)]), [
            ['West','301',['301','302']], ['East','303',['303','304']],
        ]);
        assert.deepEqual(calls[2].p_data, { fixtures:[{id:'fixture-01',startsAt:'2035-01-21T08:00:00.000Z',court:'Centre Court',durationMinutes:90}] });
        assert.deepEqual(calls[4].p_data, { fixtureId:'fixture-01',games:[{homePlayerIds:['301','302'],awayPlayerIds:['303','304'],sets:[[6,2],[7,6]]}] });
    } finally { await page.close(); }
});

test('the organiser reviews a published fixture move, preserves scored bookings and refreshes after a stale change', async () => {
    const page = await open('native-team-league-move-published');
    const dialog = 'dialog.ap-league-dialog';
    const schedule = '[aria-label="Fixtures and schedule"]';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const button = '[aria-label="Move fixture for West vs East"]';
    try {
        await clickText(page, 'Fixtures & schedule');
        await page.waitForSelector(button);
        assert.equal(await page.$('[aria-label="Move fixture for North vs South"]'), null);
        await waitText(schedule, 'Result recorded');
        await page.click(button);
        await waitText(dialog, 'West vs East');
        await setLeagueInput(page, `${dialog} input[type=datetime-local]`, '2035-01-21T09:01');
        await clickText(page, 'Review fixture move', `${dialog} button`);
        await waitText(`${dialog} [role=alert]`, 'Centre Court has overlapping fixture bookings');
        assert.deepEqual(await leagueCalls(page), []);

        await setLeagueInput(page, `${dialog} input[type=datetime-local]`, '2035-01-21T10:00');
        await setLeagueInput(page, `${dialog} input[maxlength="120"]`, 'Court 3');
        await setLeagueInput(page, `${dialog} input[type=number]`, '60');
        await clickText(page, 'Review fixture move', `${dialog} button`);
        await waitText(dialog, 'Current booking');
        await waitText(dialog, 'New booking');
        await waitText(dialog, 'Court 3');
        await waitText(dialog, 'Eligible players on both teams can receive a push update for an upcoming public fixture');
        assert.deepEqual(await leagueCalls(page), []);
        await clickText(page, 'Edit booking', `${dialog} button`);
        assert.equal(await page.$eval(`${dialog} input[maxlength="120"]`, node => node.value), 'Court 3');
        await clickText(page, 'Review fixture move', `${dialog} button`);
        await clickText(page, 'Confirm fixture move', `${dialog} button`);
        await waitText(`${dialog} [role=status]`, 'Fixture moved. The published schedule is updated.');
        await waitText(`${dialog} [role=status]`, '2 player notifications queued.');
        await clickText(page, 'Done', `${dialog} button`);
        await waitText(schedule, 'Court 3');
        await waitText(schedule, 'Result recorded');
        assert.equal(await page.evaluate(button => document.activeElement === document.querySelector(button), button), true);
        assert.deepEqual((await leagueCalls(page)).map(([, args]) => args), [{
            p_event: 71, p_expected_revision: 4, p_action: 'move_fixture',
            p_data: { fixtureId: moveFixtureId, startsAt: '2035-01-21T08:00:00.000Z', court: 'Court 3', durationMinutes: 60 },
        }]);

        await page.click(button);
        await setLeagueInput(page, `${dialog} input[maxlength="120"]`, 'Court 4');
        await clickText(page, 'Review fixture move', `${dialog} button`);
        await page.evaluate(() => { window.staleLeague = true; });
        await clickText(page, 'Confirm fixture move', `${dialog} button`);
        await waitText(`${dialog} [role=alert]`, 'The team league changed.');
        assert.equal(await page.$$eval(`${dialog} button`, nodes => nodes.find(node => node.textContent.includes('Confirm fixture move')).disabled), true);
        await clickText(page, 'Cancel', `${dialog} button`);
        await waitText(schedule, 'Court 3');
        assert.equal(await page.$eval(schedule, node => node.textContent.includes('Court 4')), false);
        assert.equal((await leagueCalls(page)).length, 2);
    } finally { await page.close(); }
});

test('a published fixture move distinguishes zero queued notifications, an older server and an invalid receipt', async () => {
    const page = await open('native-team-league-move-published');
    const dialog = 'dialog.ap-league-dialog';
    const schedule = '[aria-label="Fixtures and schedule"]';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const move = async (court, reply) => {
        await page.evaluate(reply => { window.moveNoticeReply = reply; }, reply);
        await page.click('[aria-label="Move fixture for West vs East"]');
        await setLeagueInput(page, `${dialog} input[maxlength="120"]`, court);
        await clickText(page, 'Review fixture move', `${dialog} button`);
        await clickText(page, 'Confirm fixture move', `${dialog} button`);
    };
    try {
        await clickText(page, 'Fixtures & schedule');
        await move('Court 3', { fixtureId: moveFixtureId, queued: 0 });
        await waitText(`${dialog} [role=status]`, '0 player notifications queued.');
        await clickText(page, 'Done', `${dialog} button`);
        await waitText(schedule, 'Court 3');

        await move('Court 4', 'legacy');
        await waitText(`${dialog} [role=status]`, 'Player notification status is unavailable.');
        await clickText(page, 'Done', `${dialog} button`);
        await waitText(schedule, 'Court 4');

        await move('Court 5', { fixtureId: '00000000-0000-4000-8000-000000000074', queued: 2 });
        await waitText(`${dialog} [role=alert]`, 'The player notification receipt could not be verified.');
        assert.equal(await page.$(`${dialog} [role=status]`), null);
        assert.equal(await page.$eval(schedule, node => node.textContent.includes('Court 5')), false);
        await clickText(page, 'Cancel', `${dialog} button`);
        await waitText(schedule, 'Court 5');
        assert.deepEqual((await leagueCalls(page)).map(([, args]) => args.p_action), ['move_fixture', 'move_fixture', 'move_fixture']);
        assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'send_push_broadcast')), false);
    } finally { await page.close(); }
});

test('native team league pages through completed player participation and exports verified games across pools', async () => {
    const page = await open('native-team-league-participation');
    const results = '[aria-label="Fixture results"]';
    const report = '[aria-label="Player participation report"]';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const readCalls = () => page.evaluate(() => window.calls.filter(([name]) => name === 'get_native_team_league_participation').map(([,args]) => args));
    const rows = () => page.$$eval(`${report} tbody tr`, tableRows => tableRows.map(row => [...row.cells].map(cell => cell.textContent.trim())));
    try {
        await waitText(results, '2 of 2 fixtures scored');
        assert.deepEqual(await readCalls(), []);
        await clickText(page, 'Player participation');
        await waitText(`${report} [role=alert]`, 'Your account does not have access');
        assert.equal(await page.$(`${report} table`), null);
        for (let invalid=0; invalid<2; invalid++) {
            await clickText(page, 'Retry report');
            await waitText(`${report} [role=alert]`, 'could not be matched to this completed league');
            assert.equal(await page.$(`${report} table`), null);
        }
        await clickText(page, 'Retry report');
        await waitText(`${report} [role=status]`, 'Games 1–25 of 28');
        assert.equal((await rows()).length, 25);
        assert.deepEqual((await rows())[0], ['Premier','1','1','West=West Player 1 & West Player 2','EastEast Player 1 & East Player 2','6–1, 7–5','West']);
        await clickText(page, 'Next page');
        await waitText(`${report} [role=status]`, 'Games 26–28 of 28');
        assert.deepEqual((await rows()).map(row => [row[0],row[2],row[6]]), [['Challenger','12','South'],['Challenger','13','North'],['Challenger','14','South']]);
        assert.equal(await page.$$eval(`${report} footer button`, buttons => buttons.find(button => button.textContent === 'Next page').disabled), true);

        await page.evaluate(() => {
            const urls = new Map();
            const makeUrl = URL.createObjectURL.bind(URL);
            const click = HTMLAnchorElement.prototype.click;
            window.participationDownloads = [];
            URL.createObjectURL = blob => { const url = makeUrl(blob); urls.set(url, blob); return url; };
            HTMLAnchorElement.prototype.click = function () {
                if (this.download.startsWith('4m-league-participation-')) {
                    window.participationDownloads.push({ filename: this.download, blob: urls.get(this.href) });
                } else {
                    click.call(this);
                }
            };
        });
        await clickText(page, 'Export all as CSV');
        await page.waitForFunction(() => window.participationDownloads.length === 1, { polling: 50 });
        const first = await page.evaluate(async () => {
            const {filename,blob}=window.participationDownloads[0];
            return {filename,type:blob.type,text:await blob.text()};
        });
        assert.equal(first.filename, '4m-league-participation-71-v12.csv');
        assert.match(first.type, /^text\/csv/);
        const lines = first.text.trim().split(/\r?\n/);
        assert.equal(lines.length, 113);
        assert.match(lines[0], /"Player ID","Player"/);
        assert.ok(lines.slice(1,57).every(row => row.includes('"Premier"')));
        assert.ok(lines.slice(57).every(row => row.includes('"Challenger"')));
        assert.ok(lines.some(row => row.includes("\"'=West Player 1\"")));
        assert.match(lines.at(-1), /"South Player 2"/);

        await page.evaluate(() => { window.holdParticipationExport = true; });
        await clickText(page, 'Export all as CSV');
        await page.waitForFunction(() => typeof window.releaseParticipationExport === 'function', { polling: 50 });
        await clickText(page, 'Back to results');
        await waitText(results, '2 of 2 fixtures scored');
        await page.evaluate(async () => { window.releaseParticipationExport(); await new Promise(resolve => setTimeout(resolve, 0)); });
        assert.equal(await page.evaluate(() => window.participationDownloads.length), 1);
        assert.equal((await leagueCalls(page)).length, 0);
        assert.deepEqual(await readCalls(), [[0,25],[0,25],[0,25],[0,25],[25,25],[0,500],[0,500]].map(([offset,limit]) => ({
            p_event:'71',p_expected_revision:12,p_offset:offset,p_limit:limit,
        })));
    } finally { await page.close(); }
});

test('native team league reviews organiser signup decisions before fixtures while preserving unsaved setup', async () => {
    const page = await open('native-team-league-signup');
    const signup = '[aria-label="League player signup"]';
    const schedule = '[aria-label="Fixtures and schedule"]';
    const dialog = 'dialog.ap-league-dialog';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const setTeams = () => clickText(page, 'Teams & rules');
    const checkFixtureBlock = async (text) => {
        await clickText(page, 'Fixtures & schedule');
        await waitText(schedule, text);
        assert.equal(await page.$eval(`${schedule} button.ap-primary`, button => button.disabled), true);
        await clickText(page, 'Go to player signup');
    };
    const confirm = async title => {
        await clickText(page, title, `${dialog} button`);
        await clickText(page, 'Done', `${dialog} button`);
    };
    const assertDraft = async (inRoster) => {
        await setTeams();
        assert.equal(await page.$eval('.ap-league-team-editor input:not([type])', input => input.value), 'West draft name');
        assert.equal(await page.$eval('[aria-label="League pools"] input', input => input.value), 'Proposed pool name');
        assert.equal(await page.$$eval('[aria-label="Teams and rules"] input[type=number]', inputs => inputs[1].value), '3');
        assert.equal(await page.$eval('.ap-league-roster', element => element.textContent.includes('Jamie West')), inRoster);
    };
    try {
        await page.waitForSelector('.ap-league-team-editor input');
        await setLeagueInput(page, '.ap-league-team-editor input:not([type])', 'West draft name');
        await setLeagueInput(page, '[aria-label="Teams and rules"] label:nth-child(2) input[type=number]', '3');
        await clickText(page, 'Add pool');
        await setLeagueInput(page, '[aria-label="League pools"] input', 'Proposed pool name');
        await clickText(page, 'Player signup');
        await waitText(signup, 'could not be verified for this event');
        await clickText(page, 'Retry signup check');
        await clickText(page, 'Open league signup', `${signup} button`);
        await confirm('Open league signup');
        await waitText(signup, 'Jamie West');
        await checkFixtureBlock('Close signup and review the pending requests');

        await clickText(page, 'Close league signup', `${signup} button`);
        await confirm('Close league signup');
        await checkFixtureBlock('Review the pending signup requests');

        await clickText(page, 'Approve', `${signup} tbody tr:first-child button`);
        await waitText(dialog, 'Add Jamie West to the saved West roster.');
        await page.evaluate(() => { window.signupChanged = true; });
        await clickText(page, 'Approve signup', `${dialog} button`);
        await waitText(dialog, 'The signup request changed.');
        await clickText(page, 'Cancel', `${dialog} button`);
        await assertDraft(false);
        await clickText(page, 'Player signup');
        await clickText(page, 'Approve', `${signup} tbody tr:first-child button`);
        await confirm('Approve signup');
        await assertDraft(true);

        await clickText(page, 'Player signup');
        await clickText(page, 'Decline', `${signup} tbody tr:first-child button`);
        await confirm('Decline signup');
        await page.$eval(`${signup} summary`, summary => summary.click());
        await clickText(page, 'Reverse approval', `${signup} button`);
        await waitText(dialog, 'Remove Jamie West from the saved West roster.');
        await confirm('Reverse approval');
        await waitText(signup, 'No pending signup requests.');
        await assertDraft(false);

        await page.$eval('[aria-label="Remove Proposed pool name"]', button => button.click());
        await clickText(page, 'Review team setup');
        await confirm('Save setup');
        await clickText(page, 'Go to fixtures');
        await clickText(page, 'Generate fixtures');
        await confirm('Generate private fixtures');
        await waitText(schedule, 'West draft name vs East');

        const [west, east] = ['00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000202'];
        const calls = await page.evaluate(() => window.calls.filter(([name]) => name === 'manage_native_team_league_registration').map(([, args]) => args));
        assert.deepEqual(calls.map(({p_event,p_expected_revision,p_action,p_request,p_expected_request_revision}) =>
          [p_event,p_expected_revision,p_action,p_request,p_expected_request_revision]), [
            [71,7,'open',null,null], [71,8,'close',null,null], [71,9,'approve',west,1], [71,9,'approve',west,2],
            [71,10,'decline',east,1], [71,11,'decline',west,3],
        ]);
        const writes = (await leagueCalls(page)).map(([, args]) => args);
        assert.deepEqual(writes.map(({p_expected_revision,p_action}) => [p_expected_revision,p_action]), [[12,'save_setup'],[13,'generate']]);
        assert.equal(writes[0].p_data.rules.winPoints, 3);
        assert.deepEqual(writes[0].p_data.pools, []);
        assert.deepEqual(writes[0].p_data.teams[0].players.map(player=>player.id), ['301','302']);
    } finally { await page.close(); }
});

test('native team league opens signup with names only and requires fixture-ready rosters and captains', async () => {
    const page = await open('native-team-league-signup-empty');
    const signup = '[aria-label="League player signup"]';
    const schedule = '[aria-label="Fixtures and schedule"]';
    const dialog = 'dialog.ap-league-dialog';
    const captain = '.ap-league-team-editor select';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const change = (selector, value) => setLeagueInput(page, selector, value);
    const confirm = async title => {
        await clickText(page, title, `${dialog} button`);
        await clickText(page, 'Done', `${dialog} button`);
    };
    const readiness = async () => page.$$eval(`${schedule} [aria-label="Teams that need attention"] li`, rows =>
        rows.map(row => [row.querySelector('strong').textContent, row.querySelector('p').textContent]));
    const generateBlocked = async () => assert.equal(await page.$eval(`${schedule} button.ap-primary`, button => button.disabled), true);
    try {
        for (const name of ['West', 'East']) {
            await clickText(page, 'Add team');
            await change('.ap-league-team-editor input:not([type])', name);
        }
        await clickText(page, 'Review team setup');
        await waitText(dialog, '0 players · No captain assigned');
        await confirm('Save setup');
        await clickText(page, 'Go to player signup');
        await clickText(page, 'Open league signup', `${signup} button`);
        await confirm('Open league signup');
        await clickText(page, 'Close league signup', `${signup} button`);
        await confirm('Close league signup');

        await clickText(page, 'Approve', `${signup} tbody tr:first-child button`);
        await confirm('Approve signup');
        await clickText(page, 'Approve', `${signup} tbody tr:first-child button`);
        await confirm('Approve signup');
        await page.$eval(`${signup} summary`, summary => summary.click());
        await clickText(page, 'Reverse approval', `${signup} details tbody tr:nth-child(2) button`);
        await confirm('Reverse approval');
        await clickText(page, 'Go to fixture readiness');
        await waitText(schedule, 'Each team needs at least two players and a captain');
        await generateBlocked();
        assert.deepEqual(await readiness(), [['West','Add 1 player · Assign a captain'],['East','Add 2 players · Assign a captain']]);
        await page.$eval('[aria-label="Edit West roster"]', button => button.click());
        await waitText('.ap-league-roster', 'Jamie West');
        assert.equal(await page.$eval(captain, input => input.value), '');

        await addTeamLeaguePlayer(page, 'Carla West');
        await change(captain, '305');
        await change(captain, '');
        const east = await page.$eval('.ap-league-team-picker select option:nth-child(2)', option => option.value);
        await change('.ap-league-team-picker select', east);
        await addTeamLeaguePlayer(page, 'Avery East');
        await addTeamLeaguePlayer(page, 'Jordan East');
        await change(captain, '303');
        await clickText(page, 'Review team setup');
        await confirm('Save setup');
        await clickText(page, 'Go to fixtures');
        await generateBlocked();
        assert.deepEqual(await readiness(), [['West','Assign a captain']]);
        await page.$eval('[aria-label="Edit West roster"]', button => button.click());
        assert.equal(await page.$eval(captain, input => input.value), '');
        await change(captain, '305');
        await clickText(page, 'Review team setup');
        await confirm('Save setup');
        await clickText(page, 'Go to fixtures');
        await clickText(page, 'Generate fixtures');
        await confirm('Generate private fixtures');
        await waitText(schedule, 'West vs East');

        const writes = (await leagueCalls(page)).map(([, args]) => args);
        assert.deepEqual(writes.map(({p_expected_revision,p_action}) => [p_expected_revision,p_action]),
            [[0,'save_setup'],[6,'save_setup'],[7,'save_setup'],[8,'generate']]);
        assert.deepEqual(writes[0].p_data.teams.map(({name,players,captainId})=>[name,players,captainId]), [['West',[],null],['East',[],null]]);
        assert.deepEqual(writes[1].p_data.teams.map(({players,captainId})=>[players.map(player=>player.id),captainId]),
            [[['305','301'],null],[['303','304'],'303']]);
        assert.deepEqual(writes[2].p_data.teams.map(team=>team.captainId), ['305','303']);
    } finally { await page.close(); }
});

test('native team league runs unequal pools through shared scheduling and separate standings', async () => {
    const page = await open('native-team-league-pools');
    const setup = '[aria-label="Teams and rules"]';
    const schedule = '[aria-label="Fixtures and schedule"]';
    const results = '[aria-label="Fixture results"]';
    const dialog = 'dialog.ap-league-dialog';
    const poolEditor = '[aria-label="League pools"]';
    const teamPicker = `${setup} .ap-league-team-picker select`;
    const teamPool = '[aria-label="Team pool"]';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const change = (selector, value) => setLeagueInput(page, selector, value);
    const option = (selector, text) => page.$eval(selector, (select, text) =>
        [...select.options].find(item => item.textContent.trim().split(' · ')[0] === text).value, text);
    const confirm = async title => {
        await clickText(page, title, `${dialog} button`);
        await clickText(page, 'Done', `${dialog} button`);
    };
    const saveSetup = async () => {
        await clickText(page, 'Review team setup');
        await confirm('Save setup');
        await clickText(page, 'Go to fixtures');
    };
    const assign = async (team, pool) => {
        await change(teamPicker, await option(teamPicker, team));
        await change(teamPool, await option(teamPool, pool));
    };
    try {
        await clickText(page, 'Add pool');
        await change(`${poolEditor} .ap-league-pool-row:nth-child(2) input`, 'Premier');
        await clickText(page, 'Add pool');
        await change(`${poolEditor} .ap-league-pool-row:nth-child(3) input`, 'Challenger');
        await assign('West', 'Premier');
        await assign('North', 'Challenger');
        await assign('South', 'Challenger');
        const [premier, challenger] = await page.$$eval(`${teamPool} option[value]:not([value=""])`, options => options.map(item => item.value));
        await saveSetup();
        await waitText('[aria-label="Pools that need teams"]', 'Premier');
        await waitText('[aria-label="Pools that need teams"]', 'Assign 1 more team');
        await waitText('[aria-label="Teams that need attention"]', 'Assign a pool');
        assert.equal(await page.$eval(`${schedule} button.ap-primary`, button => button.disabled), true);
        await page.$eval('[aria-label="Edit East roster"]', button => button.click());
        assert.equal(await page.$eval(`${setup} .ap-league-team-editor input`, input => input.value), 'East');
        await change(teamPool, premier);
        await assign('Central', 'Challenger');
        await saveSetup();
        await clickText(page, 'Generate fixtures');
        await waitText(dialog, '4 fixtures across 2 pools.');
        await confirm('Generate private fixtures');

        await page.$eval('.ap-league-planner summary', node => node.click());
        await change('.ap-league-planner input[type=time]', '10:00');
        await change('.ap-league-planner input[type=number]', '1');
        await change('.ap-league-planner input:not([type])', 'Centre Court');
        await clickText(page, 'Fill draft timetable');
        await change('[aria-label="Schedule pool"]', challenger);
        assert.deepEqual(await page.$$eval(`${schedule} tbody th`, rows => rows.map(row => row.textContent)), ['North vs South']);
        await change('[aria-label="North vs South start time (SAST)"]', '2035-01-21T10:30');
        await clickText(page, 'Review schedule');
        await waitText(`${schedule} [role=alert]`, 'Centre Court has overlapping fixture bookings.');
        assert.equal((await leagueCalls(page)).some(([,args]) => args.p_action === 'save_schedule'), false);
        await change('[aria-label="North vs South start time (SAST)"]', '2035-01-21T11:30');
        await clickText(page, 'Review schedule');
        await waitText(dialog, 'This review includes all pools.');
        await waitText(dialog, 'West vs East');
        await confirm('Save schedule');
        await clickText(page, 'Review publication');
        await confirm('Publish league');

        await change('[aria-label="Results pool"]', premier);
        assert.deepEqual(await page.$$eval(`${results} tbody th`, rows => rows.map(row => row.textContent)), ['West vs East']);
        await clickText(page, 'Enter result');
        for (const [field, value] of [['West player 1','301'],['West player 2','302'],['East player 1','303'],['East player 2','304'],
            ['set 1 home score','6'],['set 1 away score','2'],['set 2 home score','6'],['set 2 away score','1']]) {
            await change(`[aria-label="Game 1 ${field}"]`, value);
        }
        await clickText(page, 'Review result', `${dialog} button`);
        await confirm('Save result');
        assert.equal(await page.$('[aria-label="Challenger standings"]'), null);
        await change('[aria-label="Results pool"]', 'all');
        assert.deepEqual(await page.$$eval('[aria-label="Premier standings"] tbody tr', rows => rows.map(row =>
            [row.children[1].textContent,row.lastElementChild.textContent])), [['West','2'],['East','0']]);
        assert.deepEqual(await page.$$eval('[aria-label="Challenger standings"] tbody tr', rows => rows.map(row =>
            [row.children[1].textContent,row.children[2].textContent])), [['North','0'],['South','0'],['Central','0']]);

        const writes = (await leagueCalls(page)).map(([, args]) => args);
        assert.deepEqual(writes.map(({p_expected_revision,p_action}) => [p_expected_revision,p_action]),
            [[4,'save_setup'],[5,'save_setup'],[6,'generate'],[7,'save_schedule'],[8,'publish'],[9,'save_result']]);
        assert.deepEqual(writes[0].p_data.teams.map(team=>team.poolId), [premier,null,challenger,challenger,null]);
        assert.deepEqual(writes[1].p_data.pools, [{id:premier,name:'Premier'},{id:challenger,name:'Challenger'}]);
        assert.deepEqual(writes[3].p_data.fixtures.map(row => row.id), ['pool-fixture-0-0-0','pool-fixture-1-0-0','pool-fixture-1-0-1','pool-fixture-1-1-0']);
        assert.equal(writes[5].p_data.fixtureId, 'pool-fixture-0-0-0');
    } finally { await page.close(); }
});

test('native team league schedule review flags overlapping courts and teams in different rounds before saving', async () => {
    const page = await open('native-team-league-overlap');
    const dialog = 'dialog.ap-league-dialog';
    const schedule = '[aria-label="Fixtures and schedule"]';
    const change = (selector, value) => setLeagueInput(page, selector, value);
    const alert = text => page.waitForFunction((scope, message) => document.querySelector(scope + ' [role=alert]')?.textContent.includes(message),
        { polling: 50 }, schedule, text);
    try {
        await page.waitForSelector('[aria-label="North vs South start time (SAST)"]');
        await change('[aria-label="North vs South start time (SAST)"]', '2035-01-21T10:29');
        await clickText(page, 'Review schedule');
        await alert('Centre Court has overlapping fixture bookings');
        assert.equal((await leagueCalls(page)).length, 0);
        await change('[aria-label="North vs South start time (SAST)"]', '2035-01-21T10:30');
        await change(`${schedule} header select`, '2');
        await change('[aria-label="West vs North start time (SAST)"]', '2035-01-21T11:29');
        await clickText(page, 'Review schedule');
        await alert('North has overlapping fixture bookings');
        assert.equal((await leagueCalls(page)).length, 0);
        await change('[aria-label="West vs North start time (SAST)"]', '2035-01-21T11:35');
        await clickText(page, 'Review schedule');
        await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('45 min'), { polling: 50 }, dialog);
        await clickText(page, 'Save schedule', `${dialog} button`);
        await clickText(page, 'Done', `${dialog} button`);
        const [saved] = (await leagueCalls(page)).map(([, args]) => args);
        assert.equal(saved.p_action, 'save_schedule');
        assert.equal(saved.p_expected_revision, 4);
        assert.deepEqual(saved.p_data.fixtures.map(row => [row.id, row.durationMinutes]), [['first',90],['second',60],['third',45]]);
    } finally { await page.close(); }
});

test('native team league reviews exact captain reports on mobile and counts only approved games', async () => {
    const page = await open('native-team-league-score-reports');
    const reports = '[aria-label="Captain score reports"]';
    const fixtureResults = '[aria-label="Fixture results"]';
    const standings = '[aria-label="League standings"]';
    const dialog = 'dialog.ap-league-dialog[open]';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const review = side => page.click(`${reports} button[aria-label$="from ${side}"]`);
    const decide = label => clickText(page, label, `${dialog} button`);
    const decisions = () => page.evaluate(name => window.calls.filter(([rpc]) => rpc === name), scoreReportDecisionRpc);
    try {
        await page.setViewport({width:390,height:844});
        await waitText(reports, '2 reports awaiting review');
        assert.equal(await page.$eval(reports, el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth), true);
        await waitText(fixtureResults, '0 of 1 fixtures scored');
        await review('West');
        await waitText(dialog, 'Reported by Carla West (West)');
        await waitText(dialog, 'Game 1 · 6–4, 7–5');
        await waitText(dialog, 'Morgan West & Jamie West vs Jordan East & Taylor East');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('dialog[open]'));
        assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), /from West$/);
        assert.deepEqual(await decisions(), []);

        await review('West');
        await decide('Decline report');
        await waitText(dialog, 'Score report declined.');
        await decide('Done');
        await waitText(reports, '1 report awaiting review');
        await page.waitForFunction(() => document.activeElement.textContent === 'Captain score reports');
        await waitText(fixtureResults, '0 of 1 fixtures scored');
        assert.equal(await page.$eval(`${standings} tbody tr:first-child td:last-child`, cell => cell.textContent), '0');

        await review('East');
        await waitText(dialog, 'Reported by Avery East (East)');
        await waitText(dialog, 'Game 2 · 6–7, 7–6, 12–10');
        await decide('Approve result');
        await waitText(dialog, 'Fixture result saved.');
        await decide('Done');
        await waitText(reports, 'No score reports awaiting review.');
        await waitText(fixtureResults, '1 of 1 fixtures scored');
        assert.equal(await page.$eval(`${standings} tbody tr:first-child td:last-child`, cell => cell.textContent), '2');
        await page.select(`${fixtureResults} select`, 'scored');
        await waitText(fixtureResults, '2–0');
        await clickText(page, 'Correct result', `${fixtureResults} button`);
        await waitText(dialog, 'Published fixture · League revision 7');
        assert.equal(await page.$eval('[aria-label="Game 2 set 3 home score"]', field => field.value), '12');
        assert.deepEqual(await leagueCalls(page), []);
        assert.deepEqual(await decisions(), ['decline','approve'].map((p_decision, index) => [scoreReportDecisionRpc, {
            p_event:71,p_submission:scoreReportIds[index],p_expected_revision:index+1,p_expected_season_revision:6,p_decision,
        }]));
    } finally { await page.close(); }
});

test('native team league refuses unverified or stale captain reports and receipts', async () => {
    const page = await open('native-team-league-score-reports');
    const reports = '[aria-label="Captain score reports"]';
    const fixtureResults = '[aria-label="Fixture results"]';
    const dialog = 'dialog.ap-league-dialog[open]';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const refresh = () => clickText(page, 'Refresh reports', `${reports} button`);
    const decide = label => clickText(page, label, `${dialog} button`);
    const review = () => page.click(`${reports} button[aria-label$="from West"]`);
    const decisions = () => page.evaluate(name => window.calls.filter(([rpc]) => rpc === name), scoreReportDecisionRpc);
    try {
        await waitText(reports, '2 reports awaiting review');
        for (const fault of ['foreign','bad-fixture','bad-roster','bad-score']) {
            await page.evaluate(fault => { window.scoreReportReadFault = fault; }, fault);
            await refresh();
            await waitText(`${reports} [role="alert"]`, 'could not be verified for this event');
            assert.equal(await page.$(`${reports} ul`), null);
        }
        assert.deepEqual(await decisions(), []);
        await page.evaluate(() => { window.scoreReportReadFault = 'outdated-season'; });
        await refresh();
        await waitText(`${reports} [role="alert"]`, 'The saved league changed.');
        await clickText(page, 'Refresh league', `${reports} button`);
        await waitText(reports, '2 reports awaiting review');

        await review();
        await page.evaluate(() => { window.scoreReportDecisionFault = 'stale'; });
        await decide('Approve result');
        await waitText(`${dialog} [role="alert"]`, 'This report or fixture changed.');
        assert.equal(await page.$(`${dialog} [role="status"]`), null);
        await decide('Close');
        await waitText(reports, '2 reports awaiting review');
        await waitText(fixtureResults, '0 of 1 fixtures scored');

        await review();
        await page.evaluate(() => { window.scoreReportDecisionFault = 'wrong-score'; });
        await decide('Approve result');
        await waitText(`${dialog} [role="alert"]`, 'The score report decision could not be verified.');
        assert.equal(await page.$(`${dialog} [role="status"]`), null);
        await decide('Close');
        await waitText(reports, '2 reports awaiting review');
        await waitText(fixtureResults, '0 of 1 fixtures scored');
        assert.deepEqual(await leagueCalls(page), []);
        assert.deepEqual(await decisions(), [1,2].map(p_expected_revision => [scoreReportDecisionRpc, {
            p_event:71,p_submission:scoreReportIds[0],p_expected_revision,p_expected_season_revision:7,p_decision:'approve',
        }]));
    } finally { await page.close(); }
});

test('native team league rejects foreign captain receipts and prefills each reviewed side independently', async () => {
    const page = await open('native-team-league-lineups');
    const dialog = 'dialog.ap-league-dialog';
    const panel = '[aria-label="Captain lineups"]';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const input = label => `[aria-label="${label}"]`;
    const change = (label, value) => setLeagueInput(page, input(label), value);
    const value = label => page.$eval(input(label), node => node.value);
    try {
        await clickText(page, 'Enter result');
        await waitText(dialog, 'Published fixture · League revision 6');
        assert.equal(await page.$('[aria-label="Captain score reports"]'), null);
        for (let attempt=0;attempt<3;attempt++) {
            await clickText(page, 'Retry captain lineups', `${panel} button`);
            assert.equal(await value('Game 1 West player 1'), '');
        }
        await waitText(panel, 'Submission revision 2');
        await waitText(panel, 'Submission revision 1');
        await change('Game 1 East player 1', '306');
        await change('Game 1 set 1 home score', '6');
        await waitText(panel, 'Different players selected in game 1.');
        await clickText(page, 'Use West captain lineup', `${panel} button`);
        assert.equal(await value('Game 1 West player 1'), '301');
        assert.equal(await value('Game 2 West player 2'), '305');
        assert.equal(await value('Game 1 East player 1'), '306');
        assert.equal(await value('Game 1 set 1 home score'), '6');
        await clickText(page, 'Use East captain lineup', `${panel} button`);
        assert.equal(await value('Game 1 East player 1'), '303');
        assert.equal(await value('Game 2 East player 2'), '306');
        assert.equal(await value('Game 2 West player 2'), '305');
        assert.equal((await leagueCalls(page)).length, 0);

        await change('Game 2 West player 1', '301');
        await waitText(panel, 'Different players selected in game 2.');
        for (const [label, score] of [['1 set 1 away','2'],['1 set 2 home','6'],['1 set 2 away','4'],
            ['2 set 1 home','2'],['2 set 1 away','6'],['2 set 2 home','4'],['2 set 2 away','6']]) {
            await change(`Game ${label} score`, score);
        }
        await clickText(page, 'Review result', `${dialog} button`);
        await waitText(dialog, 'Carla West & Jamie West vs Jordan East & Taylor East');
        assert.equal((await leagueCalls(page)).length, 0);
        await clickText(page, 'Save result', `${dialog} button`);
        await clickText(page, 'Done', `${dialog} button`);

        const reads = await page.evaluate(() => window.calls.filter(([name]) => name === 'get_native_team_league_fixture_lineups'));
        assert.deepEqual(reads, Array.from({length:4},()=>['get_native_team_league_fixture_lineups',
            {p_event:71,p_fixture:'00000000-0000-4000-8000-000000000071'}]));
        assert.deepEqual(await leagueCalls(page), [['manage_native_team_league',{
            p_event:71,p_expected_revision:6,p_action:'save_result',p_data:{fixtureId:'00000000-0000-4000-8000-000000000071',games:[
                {homePlayerIds:['301','302'],awayPlayerIds:['303','304'],sets:[[6,2],[6,4]]},
                {homePlayerIds:['301','305'],awayPlayerIds:['304','306'],sets:[[2,6],[4,6]]},
            ]},
        }]]);
    } finally { await page.close(); }
});

test('native team league refreshes late captain submissions without changing the organiser’s scorecard', async () => {
    const page = await open('native-team-league-lineups-refresh');
    const dialog = 'dialog.ap-league-dialog';
    const panel = '[aria-label="Captain lineups"]';
    const waitText = (selector, text) => page.waitForFunction((selector, text) =>
        document.querySelector(selector)?.textContent.includes(text), { polling: 50 }, selector, text);
    const input = label => `[aria-label="${label}"]`;
    const change = (label, value) => setLeagueInput(page, input(label), value);
    const value = label => page.$eval(input(label), node => node.value);
    try {
        await clickText(page, 'Enter result');
        await waitText(panel, 'Awaiting captain lineup.');
        await clickText(page, 'View West submission', `${panel} summary`);
        await waitText(`${panel} details[open]`, 'Carla West & Morgan West');
        for (const [field, selected] of [['Game 1 West player 1','301'],['Game 1 West player 2','302'],
            ['Game 2 West player 1','301'],['Game 2 West player 2','305'],['Game 1 East player 1','306'],['Game 1 set 1 home score','6']]) {
            await change(field, selected);
        }

        await clickText(page, 'Refresh captain lineups', `${panel} button`);
        await page.waitForFunction(() => typeof window.releaseCaptainRefresh === 'function', { polling: 50 });
        assert.equal(await page.$eval(panel, node => node.getAttribute('aria-busy')), 'true');
        assert.equal(await page.$$eval(`${panel} button`, buttons => buttons.every(button => button.disabled)), true);
        await waitText(`${panel} details[open]`, 'Carla West & Morgan West');
        await page.evaluate(() => window.releaseCaptainRefresh());
        await waitText(`${panel} details[open]`, 'Carla West & Jamie West');
        await waitText(panel, 'Submission revision 3');
        await waitText(panel, 'Submission revision 1');
        assert.equal(await value('Game 1 West player 2'), '302');
        assert.equal(await value('Game 1 East player 1'), '306');
        assert.equal(await value('Game 1 set 1 home score'), '6');

        await clickText(page, 'Refresh captain lineups', `${panel} button`);
        await waitText(`${panel} [role=alert]`, 'Captain lineups could not be loaded.');
        assert.equal(await page.$(`${panel} details`), null);
        await clickText(page, 'Retry captain lineups', `${panel} button`);
        await clickText(page, 'Use East captain lineup', `${panel} button`);
        assert.equal(await value('Game 1 East player 1'), '303');
        assert.equal(await value('Game 2 East player 2'), '306');
        assert.equal(await value('Game 1 West player 2'), '302');
        assert.equal(await value('Game 1 set 1 home score'), '6');
        for (const [field, score] of [['1 set 1 away','2'],['1 set 2 home','6'],['1 set 2 away','4'],
            ['2 set 1 home','2'],['2 set 1 away','6'],['2 set 2 home','4'],['2 set 2 away','6']]) {
            await change(`Game ${field} score`, score);
        }

        await clickText(page, 'Review result', `${dialog} button`);
        await waitText(dialog, 'Carla West & Morgan West vs Avery East & Jordan East');
        assert.equal((await leagueCalls(page)).length, 0);
        await clickText(page, 'Save result', `${dialog} button`);
        await clickText(page, 'Done', `${dialog} button`);
        const reads = await page.evaluate(() => window.calls.filter(([name]) => name === 'get_native_team_league_fixture_lineups'));
        assert.deepEqual(reads, Array.from({length:4},()=>['get_native_team_league_fixture_lineups',
            {p_event:71,p_fixture:'00000000-0000-4000-8000-000000000071'}]));
        assert.deepEqual(await leagueCalls(page), [['manage_native_team_league',{
            p_event:71,p_expected_revision:6,p_action:'save_result',p_data:{fixtureId:'00000000-0000-4000-8000-000000000071',games:[
                {homePlayerIds:['301','302'],awayPlayerIds:['303','304'],sets:[[6,2],[6,4]]},
                {homePlayerIds:['301','305'],awayPlayerIds:['304','306'],sets:[[2,6],[4,6]]},
            ]},
        }]]);
    } finally { await page.close(); }
});

test('native team league deep link opens the organiser’s hidden draft and rejects other scopes and tournament events', async () => {
    for (const [kind, visible, shouldRead] of [
        ['host', 'Private draft', true], ['foreign', 'This event is not available in your admin scope.', false],
        ['unassigned', 'Silver Team League', false], ['knockout', 'Silver Open', false], ['weekly', 'Silver Team League', false],
    ]) {
        const page = await open(`native-team-league-${kind}`);
        try {
            await page.waitForFunction(text => document.body.textContent.includes(text), { polling: 50 }, visible);
            assert.equal(await page.$$eval('[role=tab]', tabs => tabs.some(tab => tab.textContent === 'Team league')), shouldRead, kind);
            assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name === 'get_native_team_league')),
                shouldRead ? [['get_native_team_league',{p_event:71}]] : [], kind);
            if (shouldRead) {
                assert.equal(await page.$$eval('.ap-league-panel button', buttons => buttons.find(button => button.textContent === 'Review publication')?.disabled), true);
                assert.match(await page.$eval('.ap-league-panel', node => node.textContent), /Make the event visible/);
            }
            assert.equal((await leagueCalls(page)).length, 0);
        } finally { await page.close(); }
    }
});

test('the Bronze switch updates the event list and the status filter keeps its chevron aligned', async () => {
    const dashboard = await open('dashboard');
    try {
        await dashboard.waitForFunction(() => document.body.textContent.includes('Silver Open'), { polling: 50 });
        await dashboard.$eval('#root', root => {
            root.classList.add('ap-root');
            root.style.display = 'block';
        });
        const filter = 'button[aria-label="Event status"]';
        for (const width of [1280, 375]) {
            await dashboard.setViewport({ width, height: 844 });
            const layout = await dashboard.$eval(filter, button => {
                const title = button.firstElementChild;
                const label = title.getBoundingClientRect();
                const icon = button.querySelector('svg.ap-select-chevron').getBoundingClientRect();
                const control = button.getBoundingClientRect();
                return { text: title.textContent, labelRight: label.right, iconLeft: icon.left,
                    rightInset: control.right - icon.right, centreOffset: (icon.top + icon.bottom - label.top - label.bottom) / 2 };
            });
            assert.equal(layout.text, 'Upcoming');
            assert.ok(Math.abs(layout.centreOffset) <= 1, `${width}px viewport keeps the arrow centred with the label`);
            assert.ok(layout.iconLeft >= layout.labelRight && layout.rightInset >= 6 && layout.rightInset <= 16, JSON.stringify({ width, ...layout }));
        }
        await dashboard.focus(filter);
        await dashboard.keyboard.press('Enter');
        await dashboard.waitForSelector('input[aria-label="Search Event status"]', { visible: true });
        await dashboard.keyboard.press('Escape');
        await dashboard.waitForFunction(selector => document.activeElement.matches(selector), {}, filter);
        assert.equal(await dashboard.evaluate(() => document.body.textContent.includes('Bronze Open')), false);
        await dashboard.$eval('[role=switch]', button => button.click());
        await dashboard.waitForFunction(() => document.body.textContent.includes('Bronze Open'), { polling: 50 });
    } finally { await dashboard.close(); }
});

test('scoped Calendar opens its quick modal and consumes the create command', async () => {
    const calendar = await open('calendar');
    try {
        await calendar.waitForSelector('[aria-label="Synthetic quick event editor"]');
        await calendar.waitForSelector('[data-query="?keep=1"]');
        await clickText(calendar, 'Close quick editor');
        assert.equal(await calendar.$('[aria-label="Synthetic quick event editor"]'), null);
        await calendar.waitForFunction(() => document.body.textContent.includes('Silver Open'), { polling: 50 });
        assert.equal(await calendar.evaluate(() => document.body.textContent.includes('Other Open')), false);
    } finally { await calendar.close(); }
});

test('staff entry preselects the only active division, saves pending and returns the existing payment link', async () => {
    const entry = await open('entry');
    try {
        await entry.waitForFunction(() => document.querySelector('select')?.value === '51');
        await entry.type('.ap-event-player-search input', 'New');
        await entry.waitForSelector('[aria-label="Matching players"] button');
        await entry.$eval('[aria-label="Matching players"] button', button => button.click());
        await clickText(entry, 'Review player (pending)');
        assert.equal(await entry.evaluate(() => window.calls.length), 0);
        await clickText(entry, 'Confirm and add pending');
        await entry.waitForSelector('a[href$="pay_token=fake-token"]');
        assert.equal(await entry.evaluate(() => window.calls.length), 1);
        assert.equal(await entry.evaluate(() => window.calls[0][1].division.id), 51);
    } finally { await entry.close(); }
});

test('staff entry requires a choice when more than one active division is available', async () => {
    const entry = await open('entry-multiple');
    try {
        await entry.type('.ap-event-player-search input', 'New');
        await entry.waitForSelector('[aria-label="Matching players"] button');
        await entry.$eval('[aria-label="Matching players"] button', button => button.click());
        assert.equal(await entry.$eval('select', select => select.value), '');
        assert.equal(await entry.$eval('button[type="submit"]', submit => submit.disabled), true);
        await entry.$eval('.ap-select-trigger', button => button.click());
        await clickText(entry, 'Intermediate · R 350,00', '[role=option]');
        await clickText(entry, 'Review player (pending)');
        await clickText(entry, 'Confirm and add pending');
        await entry.waitForSelector('a[href$="pay_token=fake-token"]');
        assert.equal(await entry.evaluate(() => window.calls[0][1].division.id), 52);
        assert.equal(await entry.evaluate(() => window.calls[0][1].amountDue), 350);
    } finally { await entry.close(); }
});

test('player substitution requires a confirmed replacement selection', async () => {
    const replace = await open('replace');
    try {
        await replace.type('.ap-event-player-search input', 'New');
        await replace.waitForSelector('[aria-label="Matching players"] button');
        await replace.$eval('[aria-label="Matching players"] button', button => button.click());
        assert.equal(await replace.evaluate(() => window.calls.length), 0);
        await clickText(replace, 'Confirm replacement');
        await replace.waitForFunction(() => document.querySelector('[role=status]')?.textContent.includes('taken over'), { polling: 50 });
        assert.equal(await replace.evaluate(() => window.calls[0][0]), 'replace_registration_player');
    } finally { await replace.close(); }
});

test('group moves save a versioned fixture after review', async () => {
    const group = await open('group');
    try {
        await group.waitForSelector('.ap-select-trigger');
        await group.$eval('.ap-select-trigger', button => button.click());
        await clickText(group, 'Group A · Team 1', '[role=option]');
        await group.evaluate(() => [...document.querySelectorAll('.ap-select-trigger')].at(1).click());
        await clickText(group, 'Group B · Swap with Team 3', '[role=option]');
        await clickText(group, 'Review group change');
        assert.equal(await group.evaluate(() => window.calls.length), 0);
        await clickText(group, 'Confirm');
        await group.waitForFunction(() => document.querySelector('[role=status]')?.textContent.includes('updated'), { polling: 50 });
        assert.equal(await group.evaluate(() => window.calls[0][1].p_expected), 'draw-v1');
    } finally { await group.close(); }
});

test('a fresh rehearsal stays in its sandbox before leaving', async () => {
    const rehearsal = await open('rehearsal');
    try {
        await rehearsal.waitForSelector('iframe[sandbox="allow-scripts allow-downloads"]');
        await clickText(rehearsal, 'Start fresh copy');
        await clickText(rehearsal, 'Replace private copy');
        await rehearsal.waitForFunction(() => window.calls.filter(call => call[0] === 'private_draw_rehearsal_snapshot').length === 2, { polling: 50 });
        await clickText(rehearsal, 'Leave rehearsal');
        assert.deepEqual(await rehearsal.evaluate(() => window.calls.map(call => call[0])), ['private_draw_rehearsal_snapshot', 'private_draw_rehearsal_snapshot', 'closed']);
    } finally { await rehearsal.close(); }
});

test('full and quick creation mount the original light event-builder mode', async () => {
    for (const kind of ['full-builder', 'quick-builder']) {
        const page = await open(kind);
        try {
            await page.waitForSelector('.ap-live-event-editor');
            assert.equal(await page.evaluate(() => window.calls.length), 0);
        } finally { await page.close(); }
    }
});

test('handover settings opens the existing registration editor for an authorised active event', async () => {
    const manager = await open('handover-settings');
    try {
        const selector = '[data-testid="initial-editor-section"]';
        await manager.waitForSelector(selector);
        assert.equal(await manager.$eval(selector, output => output.textContent), 'Registration');
    } finally { await manager.close(); }

    for (const kind of ['handover-settings-tenant', 'handover-settings-cancelled']) {
        const blocked = await open(kind);
        try {
            await blocked.waitForSelector('.ap-record-tabs');
            assert.equal(await blocked.$('[data-testid="initial-editor-section"]'), null);
        } finally { await blocked.close(); }
    }

    const editor = await open('registration-builder');
    try {
        await editor.waitForFunction(() => document.querySelector('.ap-live-event-editor')?.textContent.includes('Step 2 of 6 — Registration'));
        await editor.waitForFunction(() => Boolean(document.querySelector('input[name="registration_closes_at"]')?.value));
        assert.match(await editor.$eval('input[name="registration_closes_at"]', field => field.value), /^2035-01-02T/);
        assert.deepEqual(await editor.evaluate(() => window.calls), []);
    } finally { await editor.close(); }
});

test('verified Tournament deep link selects the requested division and denies an unassigned event', async () => {
    const assigned = await open('tournament-draw');
    try {
        await assigned.waitForSelector('.tm-division-choice[aria-pressed=true]');
        assert.match(await assigned.$eval('.tm-division-choice[aria-pressed=true]', button => button.textContent), /Reserved Division/);
        assert.equal(await assigned.$eval('.tm-tabs [aria-current=page]', link => link.textContent), 'Draws');
        assert.deepEqual(await assigned.evaluate(() => window.calls), [['tm_snapshot', { p_event: '11' }]]);
    } finally { await assigned.close(); }
    const unassigned = await open('tournament-other');
    try {
        await unassigned.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('No access'), { polling: 50 });
        assert.equal(await unassigned.$('.tm-tabs'), null);
        assert.deepEqual(await unassigned.evaluate(() => window.calls), [['tm_snapshot', { p_event: '13' }]]);
    } finally { await unassigned.close(); }
});

test('the long division name stays inside the Draws selector at desktop and phone widths', async () => {
    const page = await open('tournament-draw-layout');
    try {
        await page.waitForSelector('.tm-division-choice[aria-pressed=true]');
        for (const width of [1366, 390]) {
            await page.setViewport({ width, height: 900 });
            const layout = await page.$eval('.tm-draw-layout', node => {
                const [rail, draw] = node.children;
                const choice = rail.querySelector('button[aria-pressed=true]');
                const railBox = rail.getBoundingClientRect();
                const drawBox = draw.getBoundingClientRect();
                return { label: choice.querySelector('strong').textContent, wraps: choice.scrollWidth <= choice.clientWidth,
                    separated: railBox.right <= drawBox.left || railBox.bottom <= drawBox.top,
                    fits: Math.max(railBox.right, drawBox.right) <= document.documentElement.clientWidth };
            });
            assert.match(layout.label, /Ladies Challengers\/Advanced/);
            assert.ok(layout.wraps && layout.separated && layout.fits, `Draws layout overflowed at ${width}px`);
        }
    } finally { await page.close(); }
});

test('Tournament Results finalises a division and lets a platform admin review and award its ranking points', async () => {
    const page = await open('tournament-ranking');
    try {
        await clickText(page, 'Results & standings');
        assert.equal(await page.evaluate(() => document.body.textContent.includes('Review ranking points')), false);
        await clickText(page, 'Finalise division');
        await clickText(page, 'Confirm finalisation', 'dialog button');
        await clickText(page, 'Review ranking points');
        assert.match(await page.$eval('dialog header', node => node.textContent), /Silver Open · Open/);
        await page.waitForFunction(() => document.querySelector('dialog [aria-label="Final placements and points"]')
            ?.textContent.includes('Avery (awarded) · 90 recorded points'), { polling: 50 });
        await clickText(page, 'Review points to award', 'dialog button');
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'insert')), false);
        await clickText(page, 'Award ranking points', 'dialog button');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === '3 player awards recorded.', { polling: 50 });
        const writes = await page.evaluate(rpc => window.calls.filter(call => ['tm_finalise',rpc].includes(call[0])), awardConfirmRpc);
        assert.deepEqual(writes[0], ['tm_finalise', { p_event:11, p_division:51 }]);
        assert.deepEqual(writes[1], [awardConfirmRpc, { ...awardScope, p_review_token:firstAwardToken }]);
        assert.equal(writes.length, 2);
        assert.match(await page.$eval('dialog [aria-label="Recorded ranking awards"]', node => node.textContent), /Morgan.*1st.*Winner.*100 recorded points/);
        await clickText(page, 'Done', 'dialog button');
        await page.waitForSelector('dialog[open]', { hidden: true });
        await clickText(page, 'Review ranking points');
        await page.waitForFunction(() => document.querySelector('dialog [aria-label="Final placements and points"]')
            ?.textContent.includes('Points for these players are already recorded.'), { polling: 50 });
        assert.equal(await page.evaluate(rpc => window.calls.filter(call => call[0] === rpc).length, awardConfirmRpc), 1);
        assert.equal(await page.evaluate(() => window.calls.filter(call => call[0] === 'insert').length), 0);
    } finally { await page.close(); }

    const delegated = await open('tournament-ranking-delegated');
    try {
        await clickText(delegated, 'Results & standings');
        assert.match(await delegated.$eval('.tm-panel', node => node.textContent), /Finalised/);
        assert.equal(await delegated.evaluate(() => document.body.textContent.includes('Review ranking points')), false);
    } finally { await delegated.close(); }
});

test('division finalisation verifies the reviewed revision and preserves the results when review is stale', async () => {
    const writes = page => page.evaluate(() => window.calls.filter(([name]) => ['tm_finalise','tm_finalise_reviewed_division'].includes(name)));
    const openReview = async page => {
        await clickText(page, 'Results & standings');
        await clickText(page, 'Finalise division');
        await page.waitForSelector('dialog[open]');
    };
    const page = await open('tournament-ranking-reviewed');
    try {
        await openReview(page);
        assert.match(await page.$eval('dialog[open]', node => node.textContent), /Open · 1 match resolved/);
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cancel');
        assert.deepEqual(await writes(page), []);
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog[open]', { hidden: true });
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Finalise division');
        await clickText(page, 'Finalise division');
        await clickText(page, 'Confirm finalisation', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body > [role=status]')?.textContent === 'Division finalised', { polling: 50 });
        assert.deepEqual(await writes(page), [['tm_finalise_reviewed_division', { p_event:11, p_division:51,
            p_expected:divisionFinalisationFingerprint }]]);
    } finally { await page.close(); }

    for (const kind of ['tournament-ranking-reviewed', 'tournament-ranking-legacy-stale']) {
        const stale = await open(kind);
        try {
            await openReview(stale);
            await stale.waitForSelector('dialog[open] button:not(:disabled)[type=submit]');
            await stale.evaluate(() => window.correctCompletedScore());
            await clickText(stale, 'Confirm finalisation', 'dialog button');
            await stale.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('Division results changed'), { polling: 50 });
            assert.deepEqual((await writes(stale)).map(([name]) => name), kind.endsWith('legacy-stale') ? [] : ['tm_finalise_reviewed_division']);
            assert.equal(await stale.evaluate(() => document.body.textContent.includes('Review ranking points')), false);
        } finally { await stale.close(); }
    }

    const wrong = await open('tournament-ranking-wrong-review');
    try {
        await openReview(wrong);
        await wrong.waitForSelector('dialog [role=alert]');
        assert.equal(await wrong.$eval('dialog button[type=submit]', button => button.disabled), true);
        assert.deepEqual(await writes(wrong), []);
    } finally { await wrong.close(); }
});

test('Tournament schedule publication leaves a cancelled review private and rechecks its exact revision', async () => {
    const page = await open('tournament-schedule');
    try {
        await page.waitForSelector('.tm-match-card');
        const writes = () => page.evaluate(() => window.calls.filter(call => call[0] === 'tm_publish_schedule'));
        await clickText(page, 'Publish schedule');
        await page.waitForSelector('dialog[open]');
        assert.match(await page.$eval('dialog', element => element.textContent), /1 booking across 1 playing day/);
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep private');
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog[open]', { hidden: true });
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Publish schedule');
        assert.deepEqual(await writes(), []);

        await clickText(page, 'Publish schedule');
        await page.evaluate(() => window.advanceScheduleRevision());
        await clickText(page, 'Publish timetable', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body > [role=alert]')?.textContent.includes('The saved timetable changed'),
            { polling: 50 });
        assert.deepEqual(await writes(), []);
        await clickText(page, 'Refresh');
        await clickText(page, 'Publish schedule');
        await clickText(page, 'Publish timetable', 'dialog button');
        await page.waitForFunction(() => document.body.textContent.includes('Schedule published to the public court calendar'), { polling: 50 });
        assert.deepEqual(await writes(), [['tm_publish_schedule', { p_event: 11, p_expected: 3 }]]);
    } finally { await page.close(); }
});

test('a scheduled match moves to an exact SAST start and stays private until publication', async () => {
    const page = await open('tournament-precise-schedule');
    const field = '[aria-label="Court booking"] form';
    const choose = async label => {
        await page.focus('button[aria-label="Find a scheduled match"]');
        await page.keyboard.press('Enter');
        const search = 'input[aria-label="Search Find a scheduled match"]';
        await page.waitForSelector(search, { visible: true });
        await page.type(search, label);
        await page.keyboard.press('Enter');
    };
    const setTime = value => page.$eval(`${field} input[type="time"]`, (input, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    const waitText = text => page.waitForFunction(text => document.body.textContent.includes(text), { polling: 50 }, text);
    const writes = () => page.evaluate(() => window.calls.filter(([name]) => ['tm_save_schedule', 'tm_publish_schedule'].includes(name)));
    try {
        await page.setViewport({ width: 375, height: 840 });
        await page.waitForSelector('button[aria-label="Find a scheduled match"]');
        await choose('Third Pair');
        await waitText('This booking is locked because the match has started');
        assert.equal(await page.$(field), null);
        await choose('First Pair');
        assert.equal(await page.$eval(`${field} input[type="time"]`, input => input.value), '14:00');
        assert.equal(await page.$eval(`${field} select`, select => select.options.length), 2);
        const original = await page.evaluate(() => window.readPublishedCourtSchedule());
        await page.select(`${field} select`, '2035-01-22');
        await page.select(`${field} label:nth-of-type(2) select`, 'Court 2');
        await setTime('16:45');
        await clickText(page, 'Move booking in draft');
        await waitText('court overlap');
        assert.deepEqual(await writes(), []);
        assert.equal(await page.$eval('[aria-label="Court booking"] .muted', node => node.textContent.includes('14:00–15:00')), true);
        await setTime('15:45');
        await clickText(page, 'Move booking in draft');
        await waitText('Match moved in the private draft');
        assert.ok(await page.$('.tm-match-card[aria-label$=" at 15:45"][aria-pressed="true"]'));
        assert.deepEqual(await writes(), []);
        await clickText(page, 'Save draft');
        await waitText('Private changes saved');
        const [[operation, save]] = await writes();
        assert.equal(operation, 'tm_save_schedule');
        assert.equal(save.p_event, 11);
        assert.equal(save.p_expected, 2);
        assert.deepEqual(save.p_assignments['match-tm-1'], { court_name: 'Court 2', scheduled_start: '2035-01-22T13:45:00.000Z',
            scheduled_end: '2035-01-22T14:45:00.000Z', pinned: true });
        assert.deepEqual(save.p_assignments['match-tm-2'], original['match-tm-2']);
        assert.deepEqual(await page.evaluate(() => window.readPublishedCourtSchedule()), original);
        await clickText(page, 'Publish schedule');
        await clickText(page, 'Publish timetable', 'dialog button');
        await waitText('Schedule published to the public court calendar');
        assert.deepEqual((await writes()).at(-1), ['tm_publish_schedule', { p_event: 11, p_expected: 3 }]);
    } finally { await page.close(); }
});

test('staff can plan private courts before the draw goes public, then publish the same reviewed schedule', async () => {
    const page = await open('tournament-private-schedule');
    const rpc = names => page.evaluate(names => window.calls.filter(([name]) => names.includes(name)), names);
    try {
        await clickText(page, 'Plan courts');
        await clickText(page, 'Generate private schedule');
        await page.waitForSelector('.tm-match-card');
        assert.match(await page.$eval('[aria-label="Draw publication"]', section => section.textContent), /unlock schedule publication/);
        assert.equal(await page.$$eval('.tm-actions button', buttons => buttons.find(button => button.textContent.trim() === 'Publish schedule').disabled), true);
        const [[, firstSave]] = await rpc(['tm_save_schedule']);
        assert.equal(firstSave.p_event, 11);
        assert.equal(firstSave.p_expected, 0);
        assert.deepEqual(Object.keys(firstSave.p_assignments), ['match-tm-1']);
        assert.deepEqual(await rpc(['tm_publish_draw', 'tm_publish_schedule', 'tm_record_result']), []);

        await clickText(page, 'Results', '.tm-tabs a');
        await page.waitForFunction(() => document.querySelector('.tm-body')?.textContent.includes('No matches are ready to start.'));
        assert.equal(await page.$('.tm-live-card'), null);
        await clickText(page, 'Schedule', '.tm-tabs a');
        await clickText(page, 'Review draws', 'a');
        await page.waitForSelector('.tm-panel label.tm-check input');
        await page.$eval('.tm-panel label.tm-check input', checkbox => checkbox.click());
        await clickText(page, 'Publish draw');
        await clickText(page, 'Open schedule');
        await page.waitForSelector('.tm-match-card');
        assert.match(await page.$eval('.tm-match-card', card => card.getAttribute('aria-label')), /17:00/);
        assert.deepEqual(await rpc(['tm_publish_schedule']), []);

        await clickText(page, 'Publish schedule');
        await clickText(page, 'Publish timetable', 'dialog button');
        await page.waitForFunction(() => document.body.textContent.includes('Schedule published to the public court calendar'));
        assert.equal((await rpc(['tm_save_schedule'])).length, 1);
        assert.deepEqual(await rpc(['tm_publish_schedule']), [['tm_publish_schedule', { p_event:11, p_expected:1 }]]);
    } finally { await page.close(); }
});

test('the Schedule workspace explains preparation blockers and can rebuild a stale draft with its pinned booking', async () => {
    const blocked = await open('tournament-private-blocked');
    try {
        await blocked.waitForFunction(() => document.body.textContent.includes('Open: confirm preparation and save a fresh draw'));
        assert.equal(await blocked.evaluate(() => window.calls.some(([name]) => name === 'tm_save_schedule')), false);
    } finally { await blocked.close(); }

    const stale = await open('tournament-private-stale');
    try {
        stale.once('dialog', dialog => dialog.accept());
        await clickText(stale, 'Rebuild schedule draft');
        await stale.waitForFunction(() => document.body.textContent.includes('Private schedule rebuilt for review.'));
        const [, save] = await stale.evaluate(() => window.calls.find(([name]) => name === 'tm_save_schedule'));
        assert.deepEqual(save.p_assignments['match-tm-1'], { court_name:'Court 1', scheduled_start:'2035-01-21T12:00:00Z', scheduled_end:'2035-01-21T13:00:00Z', pinned:true });
        assert.equal(save.p_expected, 2);
        assert.equal(save.p_source, 'source-fingerprint');
    } finally { await stale.close(); }
});

test('a legacy consolation draw saves an explicitly entered score to its scoped fixture', async () => {
    const page = await open('tournament-result');
    try {
        await page.waitForSelector('.tm-live-card');
        assert.doesNotMatch(await page.$eval('.tm-body', main => main.textContent), /Awaiting placement/);
        await clickText(page, 'Enter result');
        await page.waitForSelector('dialog[open]');
        await page.evaluate(() => [...document.querySelectorAll('dialog label')].find(label => label.textContent.startsWith('Winner')).querySelector('button').click());
        await clickText(page, 'First Pair', '[role=option]');
        await page.type('dialog input[type=number]:nth-of-type(1)', '6');
        const scoreFields = await page.$$('dialog input[type=number]');
        await scoreFields[1].type('4');
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'tm_record_result')), false);
        await clickText(page, 'Save result');
        await page.waitForFunction(() => document.body.textContent.includes('Result saved'), { polling: 50 });
        assert.deepEqual(await page.evaluate(() => window.calls.find(call => call[0] === 'tm_record_result')), ['tm_record_result', { p_event: 11, p_match: 'match-tm-1', p_expected: 'match-v1', p_result: {kind:'played',winner:'tm-1',reason:'',sets:[[6,4]]} }]);
    } finally { await page.close(); }
});

test('a Tournament Manager scorer reviews and publishes the actual live score without saving a final result', async () => {
    const page = await open('tournament-live-score');
    const writes = () => page.evaluate(() => window.calls.filter(([name]) => ['tm_record_live_score','tm_record_result'].includes(name)));
    try {
        await page.waitForFunction(() => [...document.querySelectorAll('.tm-live-card button')].some(button => button.textContent.trim() === 'Update live score'));
        await page.evaluate(() => [...document.querySelectorAll('.tm-live-card button')].find(button => button.textContent.trim() === 'Update live score').focus());
        await page.keyboard.press('Enter');
        await page.waitForSelector('dialog[open]');
        const fields = await page.$$('dialog[open] fieldset input[type=number]:not(details input)');
        assert.equal(fields.length,4);
        for (const [index,score] of ['6','4','2','1'].entries()) await fields[index].type(score);
        await clickText(page, 'Review live score');
        assert.match(await page.$eval('dialog[open]', dialog => dialog.textContent), /1–0 sets · 6–4, 2–1/);
        assert.deepEqual(await writes(), []);
        await clickText(page, 'Save reviewed score');
        await page.waitForFunction(() => document.querySelector('.tm-live-card')?.textContent.includes('1–0 sets · 6–4, 2–1'));
        assert.match(await page.$eval('.tm-live-card', card => card.textContent), /Court 1.*Live/s);
        assert.deepEqual(await writes(), [['tm_record_live_score', {p_event:11,p_draw:'draw-a',p_match:'match-tm-1',
            p_expected_draw:'draw-v1',p_expected_match:'match-v1',p_result:{kind:'live',winner:null,summary:[1,0],sets:[
                {games:[6,4],duration:null,tiebreak:null,match_tiebreak:false},{games:[2,1],duration:null,tiebreak:null,match_tiebreak:false}]}}]]);
        assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()),'Update live score');
    } finally { await page.close(); }
});

test('live score review stops on a stale match and stays unavailable without a results grant', async () => {
    const stale = await open('tournament-live-score-stale');
    try {
        await clickText(stale, 'Update live score');
        await clickText(stale, 'Review live score');
        await clickText(stale, 'Save reviewed score');
        await stale.waitForFunction(() => document.querySelector('dialog[open] [role=alert]')?.textContent.includes('The live match changed'));
        assert.equal(await stale.$eval('dialog[open] button[type=submit]', button => button.disabled),true);
        assert.equal(await stale.evaluate(() => window.calls.filter(([name]) => name === 'tm_record_live_score').length),1);
        assert.equal(await stale.evaluate(() => window.calls.some(([name]) => name === 'tm_record_result')),false);
    } finally { await stale.close(); }

    const readOnly = await open('tournament-live-score-read-only');
    try {
        await readOnly.waitForSelector('.tm-live-card');
        assert.doesNotMatch(await readOnly.$eval('.tm-live-card', card => card.textContent),/Update live score/);
        assert.equal(await readOnly.evaluate(() => window.calls.some(([name]) => name === 'tm_record_live_score')),false);
    } finally { await readOnly.close(); }
});

function tournamentScoreWrites(page) {
    return page.evaluate(() => window.calls.filter(([name]) => ['tm_record_reviewed_result','tm_record_live_score','tm_record_result'].includes(name)));
}

async function stageTournamentFinal(page) {
    await clickText(page, 'Enter result');
    await page.waitForSelector('dialog[open] fieldset');
    const fields = 'dialog[open] fieldset input[type=number]:not(details input)';
    assert.deepEqual(await page.$$eval(fields, inputs => inputs.map(input => input.value)), ['7','6','2','1']);
    await page.$$eval(fields, inputs => {
        const setValue=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
        [[inputs[2],'6'],[inputs[3],'4']].forEach(([input,value]) => {
            setValue.call(input,value);
            input.dispatchEvent(new Event('input',{bubbles:true}));
        });
    });
    await clickText(page, 'Review result', 'dialog button');
    await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('7–6 (7–4), 6–4'));
}

test('a delegated Tournament Manager scorer keeps live tiebreak and duration when saving a reviewed final', async () => {
    const page = await open('tournament-reviewed-final');
    try {
        await stageTournamentFinal(page);
        assert.match(await page.$eval('dialog[open]', dialog => dialog.textContent), /Set 1 · 49 min/);
        await page.waitForFunction(() => document.activeElement.id==='reviewed-result-title');
        assert.deepEqual(await tournamentScoreWrites(page), []);
        await clickText(page, 'Save reviewed score', 'dialog button');
        await page.waitForSelector('dialog[open]', {hidden:true});
        assert.deepEqual(await tournamentScoreWrites(page), [['tm_record_reviewed_result',{
            p_event:11,p_draw:'draw-a',p_match:'match-tm-1',p_expected_draw:'draw-v1',p_expected_match:'match-v1',
            p_result:{kind:'played',winner:'tm-1',summary:[2,0],sets:[
                {games:[7,6],tiebreak:[7,4],duration:49,match_tiebreak:false},
                {games:[6,4],tiebreak:null,duration:null,match_tiebreak:false},
            ]},
        }]]);
        await clickText(page, 'Results & standings');
        assert.match(await page.$eval('.tm-live-card', card => card.textContent), /completed.*2–0 sets · 7–6 \(7–4\), 6–4/s);
        assert.equal(await page.$$eval('.tm-live-card button', buttons => buttons.some(button => button.textContent==='Correct result')), false);
    } finally { await page.close(); }
});

test('a reviewed Tournament Manager final rejects a score changed during confirmation', async () => {
    const page = await open('tournament-reviewed-final-stale');
    try {
        await stageTournamentFinal(page);
        await clickText(page, 'Save reviewed score', 'dialog button');
        await page.waitForFunction(() => document.querySelector('dialog[open] [role=alert]')?.textContent.includes('The reviewed match changed'));
        assert.equal(await page.$eval('dialog[open] button[type=submit]', button => button.disabled), true);
        assert.deepEqual((await tournamentScoreWrites(page)).map(([name])=>name), ['tm_record_reviewed_result']);
        assert.match(await page.$eval('.tm-live-card', card => card.textContent), /Live.*1–0 sets/s);
    } finally { await page.close(); }
});

test('Tournament Manager corrections require a reason and a corrections grant', async () => {
    const page = await open('tournament-reviewed-correction');
    try {
        await clickText(page, 'Results & standings');
        await clickText(page, 'Correct result');
        await clickText(page, 'Review correction', 'dialog button');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('Enter a correction reason.'));
        await page.type('dialog textarea', 'Court sheet confirmed');
        await clickText(page, 'Review correction', 'dialog button');
        await page.waitForFunction(() => document.querySelector('dialog')?.textContent.includes('Correction reason · Court sheet confirmed'));
        assert.deepEqual(await tournamentScoreWrites(page), []);
        await clickText(page, 'Save reviewed score', 'dialog button');
        await page.waitForSelector('dialog[open]', {hidden:true});
        assert.equal((await tournamentScoreWrites(page))[0][1].p_result.reason, 'Court sheet confirmed');
    } finally { await page.close(); }

    const denied=await open('tournament-reviewed-correction-denied');
    try {
        await clickText(denied, 'Results & standings');
        await denied.waitForSelector('.tm-live-card');
        assert.doesNotMatch(await denied.$eval('.tm-live-card', card => card.textContent), /Correct result/);
        assert.deepEqual(await tournamentScoreWrites(denied), []);
    } finally { await denied.close(); }
});

test('a score-only correction on a completed draw keeps the winner and reopens finalisation review', async () => {
    const page = await open('tournament-reviewed-correction-closed');
    try {
        await clickText(page, 'Results & standings');
        await clickText(page, 'Correct result');
        await page.waitForSelector('dialog[open] input[type=number]');
        const setSummary = (one, two) => page.$$eval('dialog[open] input[type=number]', (fields, values) => {
            fields.forEach((field, index) => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, values[index]);
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }, [one, two]);
        await page.type('dialog textarea', 'Checked the court scorecard');
        await setSummary('0', '2');
        await clickText(page, 'Review correction', 'dialog button');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('Keep the original winner'), { polling: 50 });
        assert.deepEqual(await tournamentScoreWrites(page), []);
        await setSummary('2', '1');
        await clickText(page, 'Review correction', 'dialog button');
        await clickText(page, 'Save reviewed score', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body')?.textContent.includes('Results changed after finalisation'), { polling: 50 });
        const [[name, payload]] = await tournamentScoreWrites(page);
        assert.equal(name, 'tm_record_reviewed_result');
        assert.deepEqual(payload.p_result, { kind:'played', winner:'tm-1', summary:[2,1], sets:[], reason:'Checked the court scorecard' });
        assert.equal(await page.$$eval('.tm-panel button', buttons => buttons.some(button => button.textContent === 'Finalise division' && !button.disabled)), true);
    } finally { await page.close(); }

    const legacy = await open('tournament-reviewed-correction-closed-legacy');
    try {
        await clickText(legacy, 'Results & standings');
        await legacy.waitForSelector('.tm-live-card');
        assert.doesNotMatch(await legacy.$eval('.tm-live-card', card => card.textContent), /Correct result/);
        assert.deepEqual(await tournamentScoreWrites(legacy), []);
    } finally { await legacy.close(); }
});

test('Tournament Manager preserves the match start and Americano rally score contracts', async () => {
    const page = await open('tournament-reviewed-rotation');
    try {
        await clickText(page, 'Start');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Match started'));
        await clickText(page, 'Enter result');
        const scores = await page.$$('dialog[open] input[type=number]');
        assert.equal(scores.length, 2);
        await scores[0].type('13');
        await scores[1].type('11');
        await clickText(page, 'Save result', 'dialog button');
        await page.waitForSelector('dialog[open]', {hidden:true});
        assert.deepEqual(await tournamentScoreWrites(page), [
            ['tm_record_result',{p_event:11,p_match:'match-tm-1',p_expected:'match-v1',p_result:{kind:'live'}}],
            ['tm_record_result',{p_event:11,p_match:'match-tm-1',p_expected:'match-v1',p_result:{kind:'played',score:[13,11],reason:''}}],
        ]);
    } finally { await page.close(); }
});

test('Calendar RankedIn import reviews external IDs before making only the selected public import', async () => {
    const page = await open('rankedin-import');
    try {
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => !button.disabled && button.textContent.trim() === 'Import RankedIn events'), { polling: 50 });
        await clickText(page, 'Import RankedIn events');
        await page.waitForSelector('dialog .cw-bulk-rankedin-list input[type=checkbox]');
        assert.match(await page.$eval('dialog', dialog => dialog.textContent), /Manual Linked Cup · Linked record needs manual review/);
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'insert')), false);
        await clickText(page, 'Confirm event import');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Added 1, updated 0'), { polling: 50 });
        assert.match(await page.$eval('dialog', dialog => dialog.textContent), /Skipped 1 tournament already moved to 4M/);
        const mutations = await page.evaluate(() => window.calls.filter(call => call[0] === 'insert'));
        assert.equal(mutations.length, 1);
        assert.equal(mutations[0][1], 'calendar');
        assert.equal(mutations[0][2].rankedin_id, '8904');
        assert.equal(mutations[0][2].venue, 'Fixture Courts');
        assert.equal(mutations[0][2].is_visible, true);
    } finally { await page.close(); }
});

test('Calendar bulk refresh writes only the reviewed past cache and preserves it on provider failure', async () => {
    const page = await open('rankedin-refresh');
    try {
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => !button.disabled && button.textContent.trim() === 'Refresh past RankedIn draws and results'), { polling: 50 });
        await clickText(page, 'Refresh past RankedIn draws and results');
        await page.waitForSelector('dialog [aria-label="Past RankedIn events"]');
        assert.doesNotMatch(await page.$eval('dialog', dialog => dialog.textContent), /Manual Linked Cup/);
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'upsert')), false);
        await clickText(page, 'Confirm cache refresh');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Refreshed 1 event caches. 1 could not be confirmed.'), { polling: 50 });
        const mutations = await page.evaluate(() => window.calls.filter(call => call[0] === 'upsert'));
        assert.equal(mutations.length, 1);
        assert.equal(mutations[0][1], 'rankedin_results_cache');
        assert.equal(mutations[0][2].event_id, 19);
        assert.equal(mutations[0][2].winners[0].resultSource, 'rankedin-standings');
    } finally { await page.close(); }
});

test('view public draw points to the canonical host and remains absent for a draft', async () => {
    const live = await open('public-draw-live');
    try {
        const link = await live.waitForSelector('a[href="https://4mpadel.co.za/native-draws/silver-open"]');
        assert.match(await link.evaluate(node=>node.textContent), /View public draw/);
        assert.match(await live.$eval('.ap-draw-source', panel => panel.textContent), /4M drawsPublished/);
        assert.equal(await live.$('.ap-draw-source a'), null);
    } finally { await live.close(); }
    const draft = await open('public-draw-draft');
    try {
        await draft.waitForFunction(()=>document.querySelector('.ap-draw-list')?.textContent.includes('draft'));
        assert.equal(await draft.$('a[href*="/native-draws/"], a[href*="/draws-preview/"]'), null);
    } finally { await draft.close(); }
});

test('the linked provider record is distinct from a private 4M draft', async () => {
    const page = await open('public-draw-linked');
    try {
        await page.waitForSelector('.ap-draw-source a');
        assert.match(await page.$eval('.ap-draw-source', panel => panel.textContent), /4M drawsPrivate draftLinked RankedIn tournament#75314/);
        assert.equal(await page.$eval('.ap-draw-source a', link => link.href), 'https://www.rankedin.com/en/tournament/75314');
        assert.equal(await page.$('a[href*="/native-draws/"]'), null);
    } finally { await page.close(); }
});

test('verified host reviews live and completion changes through exact organisation RPCs', async () => {
    const owner = await open('host-native');
    try {
        await owner.waitForFunction(() => [...document.querySelectorAll('dialog label')].some(label => label.textContent.startsWith('Match')), { polling: 50 });
        await owner.evaluate(() => [...document.querySelectorAll('dialog label')].find(label => label.textContent.startsWith('Match')).querySelector('button').click());
        await clickText(owner, 'Final · First Pair vs Second Pair', '[role=option]');
        await clickText(owner, 'Mark match live');
        assert.equal(await owner.evaluate(()=>window.calls.some(([name])=>name==='native_manage_organisation_draw')), false);
        await clickText(owner, 'Confirm draw action');
        await owner.waitForFunction(()=>document.querySelector('dialog [role=status]')?.textContent.includes('Match marked live'));
        const requests = await owner.evaluate(()=>window.calls.filter(([name])=>name==='native_manage_organisation_draw'));
        assert.deepEqual(requests,[['native_manage_organisation_draw',{p_organisation_id:'org-a',p_event_id:11,p_draw_id:'draw-a',
            p_expected_draw:'draw-v1',p_action:'live',p_match_id:'match-tm-1',p_expected_match:'match-v1'}]]);
        assert.equal(await owner.evaluate(()=>window.calls.some(([name])=>name==='update')), false);
    } finally { await owner.close(); }
    const completion = await open('host-draw-complete');
    try {
        await clickText(completion, 'Mark draw complete');
        await clickText(completion, 'Confirm draw action');
        await completion.waitForFunction(()=>document.querySelector('dialog [role=status]')?.textContent.includes('Draw marked complete'));
        const options = await completion.evaluate(()=>window.calls.find(([name])=>name==='native_manage_organisation_draw')[1]);
        assert.equal(options.p_action,'complete');
        assert.deepEqual(options.p_matches,{'match-tm-1':['completed','match-v1']});
        assert.equal(await completion.evaluate(()=>window.calls.some(([name])=>name==='player_ranking_points')),false);
    } finally { await completion.close(); }
    const foreign = await open('host-foreign');
    try {
        await foreign.waitForFunction(()=>document.querySelector('dialog [role=alert]')?.textContent.includes('no longer available'));
        assert.equal(await foreign.evaluate(()=>window.calls.some(([name])=>name==='native_manage_organisation_draw')),false);
    } finally { await foreign.close(); }
});

test('native draw operations mark live and feature the exact reviewed version, one reviewed action at a time', async () => {
    for (const [label, expected] of [['Mark match live', { status:'in_progress' }], ['Feature match', { is_featured:true }]]) {
        const page = await open('native-draw');
        try {
            await page.waitForFunction(() => [...document.querySelectorAll('dialog label')].some(label => label.textContent.startsWith('Match')), { polling: 50 });
            assert.doesNotMatch(await page.$eval('dialog', dialog => dialog.textContent), /Other org|Other announcement/);
            await page.evaluate(() => [...document.querySelectorAll('dialog label')].find(label => label.textContent.startsWith('Match')).querySelector('button').click());
            await clickText(page, 'Final · First Pair vs Second Pair', '[role=option]');
            await clickText(page, label);
            assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'update')), false);
            await clickText(page, 'Confirm draw action');
            await page.waitForFunction(() => /Match marked live|Match featured/.test(document.querySelector('dialog [role=status]')?.textContent), { polling: 50 });
            const mutation = await page.evaluate(() => window.calls.find(call => call[0] === 'update'));
            assert.equal(mutation[1], 'draw_matches');
            assert.deepEqual(mutation[2], {id:'match-tm-1',draw_id:'draw-a',status:'scheduled',updated_at:'match-v1'});
            delete mutation[3].updated_at;
            assert.deepEqual(mutation[3], expected);
        } finally { await page.close(); }
    }
});

test('native draw corrections reopen only the reviewed main draw and verify the saved draft', async () => {
    const page = await open('native-draw');
    try {
        await clickText(page, 'Reopen draw for corrections');
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'reopen_native_draw_for_corrections')), false);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Draw reopened for corrections.', { polling: 50 });
        assert.deepEqual(await page.evaluate(() => window.calls.find(call => call[0] === 'reopen_native_draw_for_corrections')), ['reopen_native_draw_for_corrections',{p_draw_id:'draw-a'}]);
    } finally { await page.close(); }
});

test('native draw announcements publish and remove only the reviewed event and draw scope', async () => {
    const publish = await open('native-draw');
    try {
        await publish.waitForSelector('dialog textarea');
        await publish.type('dialog textarea', 'Use the south door');
        await clickText(publish, 'Review announcement');
        assert.equal(await publish.evaluate(() => window.calls.some(call => call[0] === 'insert')), false);
        await clickText(publish, 'Confirm draw action');
        await publish.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Announcement published.', { polling: 50 });
        assert.deepEqual(await publish.evaluate(() => window.calls.find(call => call[0] === 'insert')), ['insert','native_draw_announcements',
            {event_id:11,division_id:51,draw_id:'draw-a',title:null,message:'Use the south door',is_pinned:false}]);
    } finally { await publish.close(); }

    const remove = await open('native-draw');
    try {
        await clickText(remove, 'Remove announcement');
        assert.equal(await remove.evaluate(() => window.calls.some(call => call[0] === 'delete')), false);
        await clickText(remove, 'Confirm draw action');
        await remove.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Announcement removed.', { polling: 50 });
        const mutation = await remove.evaluate(() => window.calls.find(call => call[0] === 'delete'));
        assert.deepEqual(mutation.slice(0, 3), ['delete','native_draw_announcements',
            { id:'announcement-1',event_id:11,updated_at:'notice-v1',division_id:51,draw_id:'draw-a' }]);
    } finally { await remove.close(); }
});

test('Event Manager Draw generator selects a division with no saved draw and saves the reviewed private bracket', async () => {
    const page = await open('draw-generator');
    try {
        await clickText(page, 'Draw generator');
        await page.waitForSelector('[data-query="?event=505&workspace=draws&division=fixture-open-division"]');
        await clickText(page, 'Generate draw preview');
        await page.waitForFunction(() => document.body.textContent.includes('One / Two') && document.body.textContent.includes('Three / Four'), { polling: 50 });
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'tm_save_draw')), false);
        const before = await page.$$eval('.tm-panel [title]', nodes => nodes.map(node => node.title).filter(title => title.includes(' / ')));
        await clickText(page, 'Edit opening positions', 'summary');
        for (const [label, value] of [['First position', '1'], ['Second position', '2']]) {
            await page.$eval('.tm-body', (body, { label, value }) => {
                const input = [...body.querySelectorAll('details select')].find(node => node.closest('label').textContent.startsWith(label));
                input.value = value;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }, { label, value });
        }
        await clickText(page, 'Swap positions');
        await page.waitForFunction(() => document.body.textContent.includes('Opening positions swapped in the preview.'));
        const after = await page.$$eval('.tm-panel [title]', nodes => nodes.map(node => node.title).filter(title => title.includes(' / ')));
        assert.deepEqual(after, [...before].reverse());
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'tm_save_draw')), false);
        await clickText(page, 'Save draft');
        await page.waitForFunction(() => document.body.textContent.includes('Private draw saved'), { polling: 50 });
        const mutation = await page.evaluate(() => window.calls.find(call => call[0] === 'tm_save_draw'));
        assert.equal(mutation[1].p_event, 505);
        assert.equal(mutation[1].p_division, 'fixture-open-division');
        assert.equal(mutation[1].p_expected, 7);
        assert.equal(mutation[1].p_draw.format, 'knockout');
        assert.equal(mutation[1].p_draw.entries.length, 2);
        assert.equal(mutation[1].p_draw.matches.length, 1);
        const saved = mutation[1].p_draw;
        assert.equal(saved.entries.find(entry => entry.id === saved.matches[0].entry_one_id).team_name, after[0]);
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'tm_publish_draw')), false);
    } finally { await page.close(); }
});

test('a whole opening pairing moves with the intervening pairings and saves only as a private draft', async () => {
    const page = await open('draw-move-preview');
    try {
        await clickText(page, 'Draw generator');
        await clickText(page, 'Generate draw preview');
        await clickText(page, 'Edit opening positions', 'summary');
        await page.$eval('[aria-label="Opening-round edit"] label:nth-child(2) input', radio => radio.click());
        const before = await page.$eval('details[open] select', select => [...select.options].slice(1)
            .map(option => [option.value, option.textContent.split(' · ')[1]]));
        assert.equal(before.length, 4);
        const [first, , , last] = before;
        await page.$$eval('details[open] select', (selects, [from, to]) => {
            for (const [select, value] of [[selects[0], from], [selects[1], to]]) {
                select.value = value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }, [last[0], first[0]]);
        await clickText(page, 'Move pairing');
        await page.waitForFunction(() => document.body.textContent.includes('Opening pairing moved in the preview.'));
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'tm_save_draw')), false);
        await clickText(page, 'Save draft');
        await page.waitForFunction(() => document.body.textContent.includes('Private draw saved'), { polling: 50 });
        const [, { p_draw: saved }] = await page.evaluate(() => window.calls.find(call => call[0] === 'tm_save_draw'));
        const names = new Map(saved.entries.map(entry => [entry.id, entry.team_name]));
        const opening = saved.matches.filter(match => match.stage === 'knockout' && match.round_number === 1)
            .sort((a, b) => a.bracket_position - b.bracket_position);
        assert.deepEqual(opening.map(match => [match.entry_one_id, match.entry_two_id].map(id => names.get(id) || 'Bye').join(' vs ')),
            [last, ...before.slice(0, -1)].map(([, matchup]) => matchup));
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'tm_publish_draw')), false);
    } finally { await page.close(); }
});

test('Draws keeps long division choices inside the rail and carries the selected division between tabs', async () => {
    const page = await open('draw-generator');
    try {
        await page.setViewport({ width: 1280, height: 900 });
        await clickText(page, 'Draw generator');
        const activeChoice = '.tm-division-choice[aria-pressed=true]';
        const advancedDraws = '[data-query="?event=505&workspace=draws&division=fixture-advanced-division"]';
        await page.waitForSelector(activeChoice);
        await page.$$eval('.tm-division-choice', choices => choices[1].click());
        await page.waitForSelector(advancedDraws);
        const desktop = await page.$eval(activeChoice, choice => {
            const rail = choice.parentElement.getBoundingClientRect();
            return { text: choice.textContent, fits: choice.getBoundingClientRect().right <= rail.right && choice.scrollWidth <= choice.clientWidth };
        });
        assert.match(desktop.text, /Challengers/);
        assert.equal(desktop.fits, true);
        await clickText(page, 'Players', '.tm-tabs a');
        await page.waitForSelector('[data-query="?event=505&workspace=players&division=fixture-advanced-division"]');
        await clickText(page, 'Divisions', '.tm-tabs a');
        await page.waitForSelector('.tm-division-card.selected');
        assert.match(await page.$eval('.tm-division-card.selected', card => card.textContent), /Challengers/);
        await clickText(page, 'Draws', '.tm-tabs a');
        await page.setViewport({ width: 390, height: 844 });
        await page.waitForSelector(advancedDraws);
        await page.waitForSelector(activeChoice, { visible: true });
        assert.match(await page.$eval(activeChoice, choice => choice.textContent), /Challengers/);
        assert.equal(await page.$eval(activeChoice, choice => choice.scrollWidth <= choice.clientWidth), true);
    } finally { await page.close(); }
});

test('Draws requires stale seeds to be confirmed again before creating a new preview', async () => {
    const page = await open('draw-generator-stale-seeds');
    try {
        await clickText(page, 'Draw generator');
        await page.waitForSelector('.tm-draw-summary');
        assert.match(await page.$eval('.tm-draw-summary', node => node.textContent), /Seeding.*Needs confirmation/);
        assert.equal(await page.$$eval('button', buttons => buttons.find(button => button.textContent === 'Generate draw preview').disabled), true);
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'tm_save_draw')), false);
    } finally { await page.close(); }
});

test('per-match court setup saves only the reviewed fixture and preserves a start time when the court changes', async () => {
    const page = await open('court-single');
    try {
        await page.waitForFunction(() => [...document.querySelectorAll('dialog label')].some(node => node.textContent.startsWith('Match')), { polling: 50 });
        await page.evaluate(() => [...document.querySelectorAll('dialog label')].find(node => node.textContent.startsWith('Match')).querySelector('button').click());
        await clickText(page, 'Final · First Pair vs Second Pair', '[role=option]');
        await clickText(page, 'Match court setup');
        const courtInput = '.ap-native-court-setup input[placeholder="Court 1"]';
        await page.$eval(courtInput, input => { input.focus(); input.select(); });
        await page.keyboard.type('Court 3');
        await clickText(page, 'Review court changes');
        await page.waitForFunction(() => document.querySelector('.ap-native-court-review')?.textContent.includes('Court 3 · 2035-01-21 14:00 SAST'), { polling: 50 });
        await clickText(page, 'Back');
        assert.equal(await page.$eval(courtInput, input => input.value), 'Court 3');
        await clickText(page, 'Review court changes');
        assert.deepEqual(await matchTimingWrites(page), []);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Match court setup saved.', { polling: 50 });
        assert.deepEqual(await matchTimingWrites(page), [[matchTimingRpc, platformMatchTiming({court_name:'Court 3'})]]);
    } finally { await page.close(); }
});

const matchTimingWrites = page => page.evaluate(rpc => window.calls.filter(([name]) => name === rpc || name === 'update'), matchTimingRpc);
const platformMatchTiming = changes => ({p_organisation_id:null,p_event_id:11,p_draw_id:'draw-a',p_expected_draw:'draw-v1',
    p_match_id:'match-tm-1',p_expected_match:'match-v1',p_changes:changes});

async function selectNativeFinal(page) {
    await page.waitForFunction(() => [...document.querySelectorAll('dialog label')].some(label => label.textContent.startsWith('Match')), { polling: 50 });
    await page.evaluate(() => [...document.querySelectorAll('dialog label')].find(label => label.textContent.startsWith('Match')).querySelector('button').click());
    await clickText(page, 'Final · First Pair vs Second Pair', '[role=option]');
}

async function openMatchCourtSetup(page) {
    await selectNativeFinal(page);
    await clickText(page, 'Match court setup');
}

function enterMatchTiming(page, label, value) {
    return page.evaluate((text, next) => {
        const input = [...document.querySelectorAll('.ap-native-court-setup label')].find(node => node.textContent === text).querySelector('input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, next);
        input.dispatchEvent(new Event('input', {bubbles:true}));
        input.dispatchEvent(new Event('change', {bubbles:true}));
    }, label, value);
}

test('individual timing review saves the exact duration, earliest start and derived end together', async () => {
    const page = await open('court-timing-new');
    try {
        await openMatchCourtSetup(page);
        await enterMatchTiming(page, 'Match duration (minutes)', '75');
        await enterMatchTiming(page, 'Earliest start (SAST)', '2035-01-21T14:30');
        await clickText(page, 'Review court changes');
        await page.waitForFunction(() => document.querySelector('.ap-native-court-setup [role=alert]')?.textContent.includes('earliest start'), { polling: 50 });
        await enterMatchTiming(page, 'Scheduled start (SAST)', '2035-01-21T14:30');
        await clickText(page, 'Review court changes');
        const review = await page.$eval('.ap-native-court-review', node => node.textContent);
        assert.match(review, /14:30 SAST.*Scheduled end 2035-01-21 15:45 SAST.*75 minutes.*Earliest start 2035-01-21 14:30 SAST/);
        assert.deepEqual(await matchTimingWrites(page), []);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Match court setup saved.', { polling: 50 });
        assert.deepEqual(await matchTimingWrites(page), [[matchTimingRpc, platformMatchTiming({
            scheduled_start:'2035-01-21T12:30:00.000Z', scheduled_end:'2035-01-21T13:45:00.000Z',
            match_duration_minutes:75, not_before:'2035-01-21T12:30:00.000Z',
        })]]);
    } finally { await page.close(); }
});

test('an organisation owner reviews the exact match timing in Event Manager and confirms a scoped receipt', async () => {
    const page = await open('host-court-owner');
    try {
        await clickText(page, 'Manage native draw');
        await openMatchCourtSetup(page);
        assert.doesNotMatch(await page.$eval('dialog', dialog => dialog.textContent), /Bulk court setup/);
        await enterMatchTiming(page, 'Scheduled start (SAST)', '');
        await clickText(page, 'Review court changes');
        assert.match(await page.$eval('.ap-native-court-setup [role=alert]', node => node.textContent), /Keep a court and start time/);
        await enterMatchTiming(page, 'Scheduled start (SAST)', '2035-01-21T15:00');
        await enterMatchTiming(page, 'Earliest start (SAST)', '2035-01-21T14:30');
        await clickText(page, 'Review court changes');
        assert.match(await page.$eval('.ap-native-court-review', node => node.textContent), /Court 1 · 2035-01-21 15:00 SAST.*Scheduled end 2035-01-21 15:45 SAST.*Earliest start 2035-01-21 14:30 SAST/);
        assert.deepEqual(await matchTimingWrites(page), []);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Open Schedule, rebuild the draft and publish it'), { polling: 50 });
        assert.deepEqual(await matchTimingWrites(page), [[matchTimingRpc, {...platformMatchTiming({
            scheduled_start:'2035-01-21T13:00:00.000Z', scheduled_end:'2035-01-21T13:45:00.000Z', not_before:'2035-01-21T12:30:00.000Z',
        }),p_organisation_id:'org-a'}]]);
    } finally { await page.close(); }
});

test('an organisation host can clear overrides for an unbooked match', async () => {
    const page = await open('host-court-clear-unbooked');
    try {
        await openMatchCourtSetup(page);
        await enterMatchTiming(page, 'Match duration (minutes)', '');
        await enterMatchTiming(page, 'Earliest start (SAST)', '');
        await clickText(page, 'Review court changes');
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Match court setup saved.', { polling: 50 });
        assert.deepEqual(await matchTimingWrites(page), [[matchTimingRpc, {...platformMatchTiming({
            match_duration_minutes:null, not_before:null,
        }),p_organisation_id:'org-a'}]]);
    } finally { await page.close(); }
});

test('an unavailable organisation timetable leaves match scoring available', async () => {
    const page = await open('host-court-snapshot-unavailable');
    try {
        await selectNativeFinal(page);
        assert.match(await page.$eval('dialog [role=status]', node => node.textContent), /Match timing is unavailable/);
        assert.doesNotMatch(await page.$eval('dialog', dialog => dialog.textContent), /Match court setup/);
        await clickText(page, 'Mark match live');
        assert.equal(await page.$eval('dialog h3', heading => heading.textContent), 'Mark match live');
        assert.deepEqual(await matchTimingWrites(page), []);
    } finally { await page.close(); }
});

test('organisation match timing requires current host access and a matching receipt', async () => {
    for (const [kind, signal, message, writes] of [
        ['host-court-revoked', 'hostTimingRevoked', 'host organisation is required', 0],
        ['host-court-wrong-receipt', 'hostTimingWrongReceipt', 'Could not verify the reviewed match timing change', 1],
    ]) {
        const page = await open(kind);
        try {
            await openMatchCourtSetup(page);
            await enterMatchTiming(page, 'Match duration (minutes)', '75');
            await clickText(page, 'Review court changes');
            await page.evaluate(signal => { window[signal] = true; }, signal);
            await clickText(page, 'Confirm draw action');
            await page.waitForFunction(message => document.querySelector('dialog [role=alert]')?.textContent.includes(message), { polling: 50 }, message);
            const requests = await matchTimingWrites(page);
            assert.equal(requests.length, writes);
            assert.ok(requests.every(([name]) => name === matchTimingRpc));
        } finally { await page.close(); }
    }
    const foreign = await open('host-court-foreign');
    try {
        await foreign.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('no longer available'), { polling: 50 });
        assert.doesNotMatch(await foreign.$eval('dialog', dialog => dialog.textContent), /Match court setup/);
        assert.deepEqual(await matchTimingWrites(foreign), []);
    } finally { await foreign.close(); }
});

test('moving a custom-duration match keeps its length and rechecks later bookings before saving', async () => {
    const page = await open('court-timing-saved');
    try {
        await openMatchCourtSetup(page);
        await enterMatchTiming(page, 'Scheduled start (SAST)', '2035-01-21T16:00');
        await clickText(page, 'Review court changes');
        assert.match(await page.$eval('.ap-native-court-review', node => node.textContent), /16:00 SAST.*Scheduled end 2035-01-21 17:15 SAST/);
        await page.evaluate(() => { window.courtTimingConflict = true; });
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('overlap on Court 1'), { polling: 50 });
        assert.deepEqual(await matchTimingWrites(page), []);
    } finally { await page.close(); }
});

test('clearing individual timing uses the play-day duration and keeps the existing start', async () => {
    const page = await open('court-timing-saved');
    try {
        await openMatchCourtSetup(page);
        await enterMatchTiming(page, 'Match duration (minutes)', '');
        await enterMatchTiming(page, 'Earliest start (SAST)', '');
        await clickText(page, 'Review court changes');
        assert.match(await page.$eval('.ap-native-court-review', node => node.textContent), /Scheduled end 2035-01-21 15:45 SAST.*Use the play-day duration.*Earliest start cleared/);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Match court setup saved.', { polling: 50 });
        assert.deepEqual(await matchTimingWrites(page), [[matchTimingRpc, platformMatchTiming({
            scheduled_end:'2035-01-21T13:45:00.000Z', match_duration_minutes:null, not_before:null,
        })]]);
    } finally { await page.close(); }
});

test('clearing a duration with no play-day default leaves the booked match unchanged', async () => {
    const page = await open('court-timing-no-default');
    try {
        await openMatchCourtSetup(page);
        await enterMatchTiming(page, 'Match duration (minutes)', '');
        await clickText(page, 'Review court changes');
        await page.waitForFunction(() => document.querySelector('.ap-native-court-setup [role=alert]')?.textContent.includes('Set a default match duration'), { polling: 50 });
        assert.deepEqual(await matchTimingWrites(page), []);
    } finally { await page.close(); }
});

test('live fixtures keep their timing locked and preserve the platform court-label edit', async () => {
    const page = await open('court-timing-live');
    try {
        await openMatchCourtSetup(page);
        assert.equal(await page.$eval('.ap-native-court-setup input[type=datetime-local]', input => input.disabled), true);
        assert.equal(await page.$('.ap-native-court-setup input[type=number]'), null);
        await enterMatchTiming(page, 'Court name', 'Centre Court');
        await clickText(page, 'Review court changes');
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Match court setup saved.', { polling: 50 });
        const writes = await matchTimingWrites(page);
        assert.equal(writes.length, 1);
        const [method, table, filters, { updated_at: updatedAt, ...fields }] = writes[0];
        assert.equal(method, 'update');
        assert.equal(table, 'draw_matches');
        assert.deepEqual(filters, {id:'match-tm-1',draw_id:'draw-a',status:'in_progress',updated_at:'match-v1'});
        assert.ok(updatedAt);
        assert.deepEqual(fields, {court_name:'Centre Court'});
    } finally { await page.close(); }
});

test('a fixture that starts after timing review cannot be rescheduled', async () => {
    const page = await open('court-timing-saved');
    try {
        await openMatchCourtSetup(page);
        await enterMatchTiming(page, 'Scheduled start (SAST)', '2035-01-21T16:00');
        await clickText(page, 'Review court changes');
        await page.evaluate(() => { window.courtTimingStarted = true; });
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('timing is locked'), { polling: 50 });
        assert.deepEqual(await matchTimingWrites(page), []);
    } finally { await page.close(); }
});

test('bulk court setup uses SAST, keeps existing court assignments, and updates only the reviewed draw fixtures', async () => {
    const page = await open('court-bulk');
    try {
        await clickText(page, 'Bulk court setup');
        await page.type('.ap-native-court-setup input[placeholder="Court 1"]', 'Court 2');
        await page.$eval('.ap-native-court-setup input[type=datetime-local]', input => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2035-01-21T14:00');
            input.dispatchEvent(new Event('input', {bubbles:true}));
            input.dispatchEvent(new Event('change', {bubbles:true}));
        });
        await clickText(page, 'Review court changes');
        await page.waitForFunction(() => document.querySelector('.ap-native-court-review')?.textContent.includes('Court 2 · 2035-01-21 15:00 SAST'), { polling: 50 });
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'update')), false);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Court setup saved for 2 matches.', { polling: 50 });
        const updates = await page.evaluate(() => window.calls.filter(call => call[0] === 'update'));
        assert.deepEqual(updates.map(row => row[2].id), ['court-a', 'court-b']);
        assert.ok(updates.every(row => row[2].draw_id === 'draw-a'));
        assert.equal(updates[0][3].court_name, undefined);
        assert.equal(updates[0][3].scheduled_start, '2035-01-21T12:00:00.000Z');
        assert.equal(updates[0][3].scheduled_end, '2035-01-21T12:45:00.000Z');
        assert.equal(updates[1][3].court_name, 'Court 2');
        assert.equal(updates[1][3].scheduled_start, '2035-01-21T13:00:00.000Z');
    } finally { await page.close(); }
});

test('bulk court setup accounts for a partial write and denies a tenant scope before reading draw controls', async () => {
    const partial = await open('court-bulk');
    try {
        await clickText(partial, 'Bulk court setup');
        await partial.type('.ap-native-court-setup input[placeholder="Court 1"]', 'Court 2');
        await partial.$eval('.ap-native-court-setup input[type=datetime-local]', input => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2035-01-21T14:00');
            input.dispatchEvent(new Event('input', {bubbles:true}));
        });
        await partial.evaluate(() => { window.failSecondCourt=true; });
        await clickText(partial, 'Review court changes');
        await clickText(partial, 'Confirm draw action');
        await partial.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('Saved 1 of 2 reviewed matches'), { polling: 50 });
        const writes = await partial.evaluate(() => window.calls.filter(call => call[0] === 'update').map(call => call[2].id));
        assert.deepEqual(writes, ['court-a']);
    } finally { await partial.close(); }

    const tenant = await open('court-tenant');
    try {
        await tenant.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('host organisation is required'), { polling: 50 });
        const calls = await tenant.evaluate(() => window.calls);
        assert.deepEqual(calls, [
            ['can_manage_event', { p_event_id: 11 }],
            ['admin_organisation_host_builder', { p_organisation_id: 'org-a', p_event_id: 11 }],
        ]);
        assert.doesNotMatch(await tenant.$eval('dialog', node => node.textContent), /Bulk court setup|Match court setup/);
    } finally { await tenant.close(); }
});


test('the original correction dialog confirms the same receipt through the audited RPC', async () => {
    const page = await open('payment-correct');
    try {
        await page.waitForSelector('dialog[open]');
        assert.match(await page.$eval('dialog .ap-payment-amount', node => node.textContent), /700/);
        for (const [label, choice] of [['Payment received via', 'Cash'], ['Payment received by', '4M']]) {
            await page.focus(`dialog button[aria-label="${label}"]`);
            await page.keyboard.press('Enter');
            await page.waitForSelector(`dialog input[aria-label="Search ${label}"]:focus`);
            await page.keyboard.type(choice);
            await page.keyboard.press('Enter');
            assert.equal(await page.$eval(`dialog button[aria-label="${label}"] span`, node => node.textContent), choice);
        }
        assert.deepEqual(await page.evaluate(() => window.calls), []);
        await clickText(page, 'Save payment');
        await page.waitForSelector('dialog [role="status"]');
        assert.deepEqual(await page.evaluate(() => window.calls.filter(([action]) => action === 'correct_manual_event_payment')), [
            ['correct_manual_event_payment', { p_event:11, p_registration:'reg-1', p_payment:'receipt-1', p_method:'cash', p_recipient:'4m', p_note:'Original note' }],
        ]);
        await clickText(page, 'Done');
        assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['closed', { refresh:true }]);
    } finally { await page.close(); }
});

test('manual receipt corrections stop when the receipt changes or the workspace is scoped to a tenant', async () => {
    for (const [kind, message] of [['payment-stale', 'The receipt changed.'], ['payment-tenant', 'all-workspaces administrator']]) {
        const page = await open(kind);
        try {
            await clickText(page, 'Save payment');
            await page.waitForSelector('dialog [role="alert"]');
            assert.ok((await page.$eval('dialog [role="alert"]', node => node.textContent)).includes(message));
            assert.equal(await page.evaluate(() => window.calls.some(([action]) => action === 'correct_manual_event_payment')), false);
        } finally { await page.close(); }
    }
});

test('marking a native draw complete checks exact reviewed match states, draw version, event and division', async () => {
    const page = await open('draw-complete');
    try {
        await clickText(page, 'Mark draw complete');
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'update')), false);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Draw marked complete.', { polling: 50 });
        const mutation = await page.evaluate(() => window.calls.find(call => call[0] === 'update'));
        assert.deepEqual(mutation.slice(1,3), ['draws', { id:'draw-a',event_id:11,division_id:51,status:'published',updated_at:'draw-v1' }]);
        assert.equal(mutation[3].status, 'completed');
        assert.ok(mutation[3].completed_at);
    } finally { await page.close(); }
});

test('ranking awards review uses the exact server review and records new awards once', async () => {
    const page = await open('draw-ranking');
    try {
        await clickText(page, 'Review ranking points');
        await page.waitForFunction(() => document.querySelector('[aria-label="Final placements and points"]')?.textContent.includes('Avery (awarded)'), { polling: 50 });
        await clickText(page, 'Review points to award');
        await page.waitForFunction(() => document.querySelector('.ap-native-court-review')?.textContent.includes('Morgan'), { polling: 50 });
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'insert')), false);
        const checked = await page.evaluate(rpc => window.calls.filter(call => call[0] === rpc), awardReviewRpc);
        assert.deepEqual(checked, [[awardReviewRpc, { ...awardScope, p_overrides:{} }]]);
        await clickText(page, 'Award ranking points');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === '3 player awards recorded.', { polling: 50 });
        const writes = await page.evaluate(rpc => window.calls.filter(call => ['insert',rpc].includes(call[0])), awardConfirmRpc);
        assert.deepEqual(writes, [[awardConfirmRpc, { ...awardScope, p_review_token:firstAwardToken }]]);
        const awards = await page.evaluate(() => window.rankingAwardReceipts.map(row => [row.playerId,row.roundCode,row.points]));
        assert.deepEqual(awards, [['2','winner',100],['3','finalist',65],['4','finalist',65]]);
    } finally { await page.close(); }
});

test('native draw completion and ranking awards reject stale reviewed data without any write', async () => {
    const completion = await open('draw-complete');
    try {
        await clickText(completion, 'Mark draw complete');
        await completion.evaluate(() => { window.changeResultRevision=true; });
        await clickText(completion, 'Confirm draw action');
        await completion.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('reviewed results changed'), { polling: 50 });
        assert.equal(await completion.evaluate(() => window.calls.some(call => call[0] === 'update')), false);
    } finally { await completion.close(); }

    const ranking = await open('draw-ranking');
    try {
        await clickText(ranking, 'Review ranking points');
        await clickText(ranking, 'Review points to award');
        await ranking.evaluate(() => { window.changeRankingRule=true; });
        await clickText(ranking, 'Award ranking points');
        await ranking.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('placements, rules or award ledger changed'), { polling: 50 });
        assert.equal(await ranking.evaluate(() => window.calls.some(call => call[0] === 'insert')), false);
        assert.equal(await ranking.evaluate(() => window.rankingAwardReceipts), undefined);
        assert.equal(await ranking.$eval('dialog button[type=submit]', button => button.disabled), true);
        await clickText(ranking, 'Reload points review');
        await ranking.waitForFunction(() => document.querySelector('[aria-label="Final placements and points"]')?.textContent.includes('120 proposed points'), { polling: 50 });
        await clickText(ranking, 'Review points to award');
        await clickText(ranking, 'Award ranking points');
        await ranking.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === '3 player awards recorded.', { polling: 50 });
        assert.match(await ranking.$eval('dialog [aria-label="Recorded ranking awards"]', node => node.textContent), /120 recorded points/);
    } finally { await ranking.close(); }
});

test('manual knockout awards send only the offered placement choice and confirm the exact server review', async () => {
    const page = await open('draw-ranking');
    try {
        await page.evaluate(() => { window.manualRanking=true; });
        await clickText(page, 'Review ranking points');
        const menu = 'dialog [aria-label="Final placements and points"] select';
        await page.waitForSelector(menu);
        assert.deepEqual(await page.$eval(menu, select => [...select.options].map(option => option.value)), ['', 'r16_11_12']);
        assert.equal(await page.$('dialog button[type=submit]'), null);
        await page.select(menu, 'r16_11_12');
        await clickText(page, 'Review points to award');
        await page.waitForFunction(() => document.querySelector('dialog h3')?.textContent === 'Review ranking awards');
        assert.match(await page.$eval('dialog ol', node => node.textContent), /Jordan.*9th–16th.*11th–12th.*25 points/);
        const latestReview = await page.evaluate(rpc => window.calls.filter(call => call[0] === rpc).at(-1), awardReviewRpc);
        assert.deepEqual(latestReview, [awardReviewRpc, { ...awardScope, p_overrides:{'77777777-7777-4777-8777-777777777777':'r16_11_12'} }]);
        assert.equal(await page.evaluate(rpc => window.calls.some(call => call[0] === rpc), awardConfirmRpc), false);
        await clickText(page, 'Award ranking points');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === '3 player awards recorded.');
        assert.match(await page.$eval('dialog [aria-label="Recorded ranking awards"]', node => node.textContent), /Jordan.*9th–16th.*11th–12th.*25 recorded points/);
    } finally { await page.close(); }
});

test('ranking awards group one offered rule for the same exact placement band after an explicit choice', async () => {
    const page = await open('draw-ranking');
    try {
        await page.evaluate(() => { window.manualRankingGroup='same'; });
        await clickText(page, 'Review ranking points');
        const menus='dialog [aria-label="Final placements and points"] select';
        await page.waitForFunction(selector => document.querySelectorAll(selector).length === 2, {}, menus);
        assert.deepEqual(await page.$$eval(menus, fields => fields.map(field => field.value)), ['', '']);
        assert.equal(await page.$('dialog button[type=submit]'), null);
        await clickText(page, 'Apply rule to 2 teams');
        assert.deepEqual(await page.$$eval(menus, fields => fields.map(field => field.value)), ['r32_17', 'r32_17']);
        assert.equal(await page.evaluate(rpc => window.calls.some(call => call[0] === rpc), awardConfirmRpc), false);
        await clickText(page, 'Review points to award');
        await page.waitForFunction(() => document.querySelector('dialog h3')?.textContent === 'Review ranking awards');
        assert.deepEqual(await page.evaluate(rpc => window.calls.filter(call => call[0] === rpc).at(-1), awardReviewRpc), [awardReviewRpc, {
            ...awardScope, p_overrides:{'66666666-6666-4666-8666-666666666666':'r32_17','77777777-7777-4777-8777-777777777777':'r32_17'},
        }]);
    } finally { await page.close(); }

    const split = await open('draw-ranking');
    try {
        await split.evaluate(() => { window.manualRankingGroup='split'; });
        await clickText(split, 'Review ranking points');
        await split.waitForFunction(() => document.querySelectorAll('dialog [aria-label="Final placements and points"] select').length === 2);
        assert.equal(await split.evaluate(() => [...document.querySelectorAll('dialog button')].some(button => button.textContent.startsWith('Apply rule to'))), false);
    } finally { await split.close(); }
});

test('ranking awards require verified scope and platform access and report an unavailable server without writing', async () => {
    const fixtures = [
        ['rankingUnavailable','Server ranking review is unavailable'],
        ['rankingWrongScope','Could not verify the ranking review'],
        ['rankingRevoked','A verified super-admin account is required'],
        ['rankingBadReceipt','4M could not verify every recorded award'],
    ];
    for (const [flag, message] of fixtures) {
        const page = await open('draw-ranking');
        try {
            if (flag === 'rankingUnavailable' || flag === 'rankingWrongScope') await page.evaluate(key => { window[key]=true; }, flag);
            await clickText(page, 'Review ranking points');
            if (flag === 'rankingRevoked' || flag === 'rankingBadReceipt') {
                await clickText(page, 'Review points to award');
                await page.evaluate(key => { window[key]=true; }, flag);
                await clickText(page, 'Award ranking points');
            }
            await page.waitForFunction(expected => [...document.querySelectorAll('dialog [role=alert]')].some(node => node.textContent.includes(expected)), {}, message);
            assert.equal(await page.evaluate(rpc => window.calls.filter(call => call[0] === rpc).length, awardConfirmRpc), flag === 'rankingBadReceipt' ? 1 : 0);
            assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'insert')), false);
            assert.equal(await page.$('dialog [aria-label="Recorded ranking awards"]'), null);
        } finally { await page.close(); }
    }
});

test('linked Silver and Bronze plate reviews show only opening-round losers and submit exact revisions', async () => {
    for (const [kind, label] of [['special-silver','Create Silver plate'], ['special-bronze','Create Bronze plate']]) {
        const page = await open(kind);
        try {
            await clickText(page, label);
            assert.match(await page.$eval('dialog', node => node.textContent), /Plate Team 2Plate Team 4/);
            assert.doesNotMatch(await page.$eval('dialog', node => node.textContent), /Plate Team 1|Plate Team 3/);
            assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'native_create_linked_plate')), false);
            await clickText(page, 'Confirm draw action');
            await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('created and published'), { polling: 50 });
            const calls = await page.evaluate(() => window.calls.filter(call => call[0] === 'native_create_linked_plate'));
            assert.deepEqual(calls, [['native_create_linked_plate', {
                p_event_id:11,p_parent_draw:'draw-a',p_expected_parent:'draw-v1',p_expected_matches:{'plate-first':'match-v1','plate-second':'match-v1'},
            }]]);
        } finally { await page.close(); }
    }
});

test('the organisation Event Manager enables Silver on an eligible completed main draw after review', async () => {
    const page = await open('host-plate-enable-route');
    try {
        await clickText(page, 'Manage native draw');
        await clickText(page, 'Enable Silver plate');
        assert.match(await page.$eval('dialog', node => node.textContent), /Open · Main draw · completed/);
        assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'native_manage_organisation_draw_plate')), false);
        await clickText(page, 'Back');
        await clickText(page, 'Enable Silver plate');
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Silver plate enabled'));
        const calls = await page.evaluate(() => window.calls.filter(([name]) => name === 'native_manage_organisation_draw_plate'));
        assert.deepEqual(calls, [['native_manage_organisation_draw_plate', {
            p_organisation_id:'org-a',p_event_id:11,p_draw_id:'draw-a',p_expected_draw:'draw-v1',p_action:'enable-silver',
        }]]);
        assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'native_enable_silver_plate')), false);
    } finally { await page.close(); }
});

test('approved organisation owners and admins review Silver and Bronze plates in their exact host workspace', async () => {
    for (const [kind, label] of [['host-plate-silver','Create Silver plate'], ['host-plate-bronze','Create Bronze plate']]) {
        const page = await open(kind);
        try {
            await clickText(page, label);
            assert.match(await page.$eval('dialog', node => node.textContent), /Plate Team 2Plate Team 4/);
            assert.doesNotMatch(await page.$eval('dialog', node => node.textContent), /Plate Team 1|Plate Team 3/);
            assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'native_manage_organisation_draw_plate')), false);
            await clickText(page, 'Confirm draw action');
            await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('created and published'));
            const calls = await page.evaluate(() => window.calls.filter(([name]) => name === 'native_manage_organisation_draw_plate'));
            assert.deepEqual(calls, [['native_manage_organisation_draw_plate', {
                p_organisation_id:'org-a',p_event_id:11,p_draw_id:'draw-a',p_expected_draw:'draw-v1',p_action:'create-plate',
                p_expected_matches:{'plate-first':'match-v1','plate-second':'match-v1'},
            }]]);
        } finally { await page.close(); }
    }
    const foreign = await open('host-plate-foreign');
    try {
        await foreign.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('no longer available'));
        assert.doesNotMatch(await foreign.$eval('dialog', node => node.textContent), /Enable Silver|Create Silver|Create Bronze/);
        assert.equal(await foreign.evaluate(() => window.calls.some(([name]) => name === 'native_manage_organisation_draw_plate')), false);
    } finally { await foreign.close(); }
    const revoked = await open('host-plate-bronze');
    try {
        await clickText(revoked, 'Create Bronze plate');
        await revoked.evaluate(() => { window.hostPlatesRevoked=true; });
        await clickText(revoked, 'Confirm draw action');
        await revoked.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('host organisation is required'));
        assert.equal(await revoked.evaluate(() => window.calls.some(([name]) => name === 'native_manage_organisation_draw_plate')), false);
    } finally { await revoked.close(); }
});

test('host scores Silver matches and corrects completed Bronze results through the exact reviewed plate action', async () => {
    const selectFirstMatch = async page => {
        await page.waitForFunction(() => [...document.querySelectorAll('dialog label')].some(label => label.textContent.startsWith('Match')));
        await page.evaluate(() => [...document.querySelectorAll('dialog label')].find(label => label.textContent.startsWith('Match')).querySelector('button').click());
        await clickText(page, 'Final · Plate Team 1 vs Plate Team 2', '[role=option]');
    };
    const scores = page => page.evaluate(() => window.calls.filter(([name]) => name === 'native_record_reviewed_plate_result'));
    const silver = await open('host-plate-score-silver');
    try {
        await clickText(silver, 'Manage native draw');
        await selectFirstMatch(silver);
        await clickText(silver, 'Enter result');
        await clickText(silver, 'Review result');
        assert.match(await silver.$eval('dialog [role=alert]', node => node.textContent), /Enter the overall set score/);
        await silver.select('section[aria-label="Enter plate result"] label:nth-of-type(2) select', 'sets');
        const inputs = await silver.$$('section[aria-label="Enter plate result"] input');
        await inputs[0].type('2');
        await inputs[1].type('0');
        await clickText(silver, 'Review result');
        assert.match(await silver.$eval('dialog', node => node.textContent), /Winner · Plate Team 1/);
        assert.deepEqual(await scores(silver), []);
        await clickText(silver, 'Back');
        assert.deepEqual(await silver.$$eval('section[aria-label="Enter plate result"] input', inputs => inputs.map(input => input.value)), ['2', '0']);
        await clickText(silver, 'Review result');
        await clickText(silver, 'Confirm draw action');
        await silver.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Plate result saved'), { polling: 50 });
        assert.deepEqual(await scores(silver), [['native_record_reviewed_plate_result', {
            p_organisation_id:'org-a',p_event_id:11,p_draw_id:'draw-a',p_expected_draw:'draw-v1',p_match_id:'plate-first',p_expected_match:'match-v1',
            p_result:{ kind:'played',winner:'plate-1',summary:[2,0],sets:[] },
        }]]);
    } finally { await silver.close(); }

    const bronze = await open('host-plate-score-bronze');
    try {
        await selectFirstMatch(bronze);
        await clickText(bronze, 'Correct result');
        await clickText(bronze, 'Review correction');
        assert.match(await bronze.$eval('dialog [role=alert]', node => node.textContent), /Enter a correction reason/);
        await bronze.type('dialog textarea', 'Checked with officials');
        await clickText(bronze, 'Review correction');
        assert.deepEqual(await scores(bronze), []);
        await clickText(bronze, 'Confirm draw action');
        await bronze.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Plate result corrected'), { polling: 50 });
        assert.equal((await scores(bronze))[0][1].p_result.reason, 'Checked with officials');
    } finally { await bronze.close(); }

    const live = await open('host-plate-score-silver');
    try {
        await clickText(live, 'Manage native draw');
        await selectFirstMatch(live);
        await clickText(live, 'Enter result');
        await clickText(live, 'Add set');
        assert.equal((await live.$$('section[aria-label="Enter plate result"] fieldset')).length, 3);
        await clickText(live, 'Cancel score entry');
        assert.equal(await live.$('section[aria-label="Enter plate result"]'), null);
        await clickText(live, 'Enter result');
        const games = await live.$$('section[aria-label="Enter plate result"] fieldset:first-of-type > .ap-native-match-score-pair input');
        await games[0].type('7');
        await games[1].type('6');
        await live.$eval('section[aria-label="Enter plate result"] fieldset:first-of-type summary', summary => summary.click());
        const tiebreak = await live.$$('section[aria-label="Enter plate result"] fieldset:first-of-type details input');
        await tiebreak[0].type('7');
        await tiebreak[1].type('5');
        await tiebreak[2].type('33');
        await clickText(live, 'Review live score');
        assert.match(await live.$eval('dialog', node => node.textContent), /7–6 \(7–5\)/);
        assert.deepEqual(await scores(live), []);
        await clickText(live, 'Confirm draw action');
        await live.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Live score saved'), { polling: 50 });
        assert.deepEqual((await scores(live))[0][1].p_result, {
            kind:'live', winner:null, summary:[1,0], sets:[{ games:[7,6], tiebreak:[7,5], duration:33, match_tiebreak:false }],
        });
    } finally { await live.close(); }

    const revoked = await open('host-plate-score-silver');
    try {
        await clickText(revoked, 'Manage native draw');
        await selectFirstMatch(revoked);
        await clickText(revoked, 'Enter result');
        await revoked.select('section[aria-label="Enter plate result"] label:nth-of-type(1) select', 'walkover');
        await revoked.select('section[aria-label="Enter plate result"] label:nth-of-type(2) select', '1');
        await clickText(revoked, 'Review result');
        await revoked.evaluate(() => { window.hostPlatesRevoked = true; });
        await clickText(revoked, 'Confirm draw action');
        await revoked.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('Current owner or admin access'), { polling: 50 });
        assert.deepEqual(await scores(revoked), []);
    } finally { await revoked.close(); }
});

test('host enters group and knockout results from Event Manager and cannot correct groups after elimination', async () => {
    const writes = page => page.evaluate(() => window.calls.filter(([name]) => name === 'native_record_reviewed_main_result'));
    for (const [kind, round, match] of [
        ['host-main-result-group', 'Group A', 'match-group'],
        ['host-main-result-knockout', 'Final', 'match-tm-1'],
        ['host-main-result-group-locked', 'Group A', 'match-group'],
    ]) {
        const page = await open(kind);
        try {
            await clickText(page, 'Manage native draw');
            await page.waitForFunction(() => [...document.querySelectorAll('dialog label')].some(label => label.textContent.startsWith('Match')));
            await page.evaluate(() => [...document.querySelectorAll('dialog label')].find(label => label.textContent.startsWith('Match')).querySelector('button').click());
            await clickText(page, round + ' · First Pair vs Second Pair', '[role=option]');
            if (kind.endsWith('-locked')) {
                assert.match(await page.$eval('dialog', node => node.textContent), /Group results are locked after elimination is created/);
                assert.equal(await page.evaluate(() => [...document.querySelectorAll('dialog button')].some(node => node.textContent.trim() === 'Correct result')), false);
                assert.deepEqual(await writes(page), []);
                continue;
            }
            await clickText(page, 'Enter result');
            await page.select('section[aria-label="Enter match result"] label:nth-of-type(2) select', 'sets');
            const inputs = await page.$$('section[aria-label="Enter match result"] input');
            await inputs[0].type('2');
            await inputs[1].type('1');
            await clickText(page, 'Review result');
            assert.match(await page.$eval('dialog', node => node.textContent), /Winner · First Pair/);
            assert.deepEqual(await writes(page), []);
            await clickText(page, 'Confirm draw action');
            await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Match result saved'), { polling: 50 });
            assert.deepEqual(await writes(page), [['native_record_reviewed_main_result', {
                p_organisation_id:'org-a',p_event_id:11,p_draw_id:'draw-a',p_expected_draw:'draw-v1',
                p_match_id:match,p_expected_match:'match-v1',p_result:{ kind:'played',winner:'tm-1',summary:[2,1],sets:[] },
            }]]);
        } finally { await page.close(); }
    }
});

test('legacy main draw enables Silver after confirmation and keeps plate creation as a separate reviewed action', async () => {
    const page = await open('special-enable-silver');
    try {
        await clickText(page, 'Enable Silver plate');
        assert.match(await page.$eval('dialog', node => node.textContent), /Open · Main draw · published/);
        assert.match(await page.$eval('dialog', node => node.textContent), /use Create Silver plate/);
        assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'native_enable_silver_plate')), false);
        await clickText(page, 'Back');
        await clickText(page, 'Enable Silver plate');
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Silver plate enabled'));
        const actions = await page.evaluate(() => window.calls.filter(([name]) => ['native_enable_silver_plate','native_create_linked_plate'].includes(name)));
        assert.deepEqual(actions, [['native_enable_silver_plate', { p_event_id: 11, p_draw_id: 'draw-a', p_expected_draw: 'draw-v1' }]]);

        await page.evaluate(() => { window.show('native-draw'); });
        await page.evaluate(() => { window.show('special-enable-silver'); });
        await clickText(page, 'Create Silver plate');
        assert.match(await page.$eval('dialog', node => node.textContent), /Plate Team 2Plate Team 4/);
        assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'native_create_linked_plate')), false);
    } finally { await page.close(); }
});

test('published draws with empty custom placements can enable Silver and configured placements cannot', async () => {
    const empty = await open('special-enable-silver-empty-custom');
    try {
        await clickText(empty, 'Enable Silver plate');
        await clickText(empty, 'Confirm draw action');
        await empty.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent.includes('Silver plate enabled'));
        assert.deepEqual(await empty.evaluate(() => window.calls.filter(([name]) => name === 'native_enable_silver_plate')),
            [['native_enable_silver_plate', { p_event_id: 11, p_draw_id: 'draw-a', p_expected_draw: 'draw-v1' }]]);
    } finally { await empty.close(); }

    const configured = await open('special-enable-silver-used-custom');
    try {
        await configured.waitForFunction(() => document.querySelector('dialog')?.textContent.includes('View public draw'));
        assert.equal(await configured.evaluate(() => document.querySelector('dialog')?.textContent.includes('Enable Silver plate')), false);
        assert.equal(await configured.evaluate(() => window.calls.some(([name]) => name === 'native_enable_silver_plate')), false);
    } finally { await configured.close(); }
});

test('legacy Silver enable rejects a stale server review and disallows tenant attempts', async () => {
    const stale = await open('special-enable-silver');
    try {
        await clickText(stale, 'Enable Silver plate');
        await stale.evaluate(() => { window.rejectSilverReview=true; });
        await clickText(stale, 'Confirm draw action');
        await stale.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('draw changed'));
        assert.equal(await stale.evaluate(() => Boolean(window.silverEnabled)), false);
    } finally { await stale.close(); }

    const tenant = await open('special-enable-silver-tenant');
    try {
        await tenant.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('host organisation is required'));
        assert.equal(await tenant.evaluate(() => document.querySelector('dialog')?.textContent.includes('Enable Silver plate')), false);
        assert.equal(await tenant.evaluate(() => window.calls.some(([name]) => name === 'native_enable_silver_plate')), false);
    } finally { await tenant.close(); }
});

test('play-day changes work before a draw exists, using exact event and day versions', async () => {
    const page = await open('special-days');
    try {
        await clickText(page, 'Play days & courts');
        await page.waitForSelector('input[type=date]');
        await page.$eval('input[type=date]', input => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2035-01-22');
            input.dispatchEvent(new Event('input', {bubbles:true}));
        });
        await clickText(page, 'Add play day');
        await clickText(page, 'Review playing hours');
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'native_save_event_play_days')), false);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Playing hours and courts saved.', { polling: 50 });
        const payload = await page.evaluate(() => window.calls.find(call => call[0] === 'native_save_event_play_days')[1]);
        assert.equal(payload.p_event_id,11);
        assert.deepEqual(payload.p_expected, { '2035-01-21':'day-v1','2035-01-22':null });
        assert.deepEqual(payload.p_days.map(day => day.play_date), ['2035-01-21','2035-01-22']);
    } finally { await page.close(); }

    const remove = await open('special-remove');
    try {
        await clickText(remove, 'Play days & courts');
        await clickText(remove, 'Remove 2035-01-21');
        assert.equal(await remove.evaluate(() => window.calls.some(call => call[0] === 'remove_event_play_day')), false);
        await clickText(remove, 'Confirm draw action');
        await remove.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Play day removed.', { polling: 50 });
        assert.deepEqual(await remove.evaluate(() => window.calls.find(call => call[0] === 'remove_event_play_day')),
            ['remove_event_play_day',{p_event_id:11,p_play_date:'2035-01-21'}]);
    } finally { await remove.close(); }
});

test('division schedule never offers another event and preserves its shared player review fields', async () => {
    const page = await open('special-division');
    try {
        await clickText(page, 'Division schedule');
        await page.waitForFunction(() => [...document.querySelectorAll('dialog label')].some(label => label.textContent.startsWith('Scheduling priority')), { polling: 50 });
        assert.doesNotMatch(await page.$eval('dialog', element => element.textContent), /Other Event Open/);
        await page.evaluate(() => [...document.querySelectorAll('dialog label')].find(label => label.textContent.startsWith('Scheduling priority')).querySelector('input').focus());
        await page.keyboard.type('2');
        await page.evaluate(() => [...document.querySelectorAll('dialog label')].find(label => label.textContent === 'Rounds').querySelector('input').focus());
        await page.keyboard.type('3');
        await clickText(page, 'Review division plan');
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'update')), false);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Division schedule saved.', { polling: 50 });
        const mutation = await page.evaluate(() => window.calls.find(call => call[0] === 'update'));
        assert.deepEqual(mutation.slice(1,3), ['draw_player_reviews',{event_id:11,division_id:51,updated_at:'review-v1'}]);
        assert.equal(mutation[3].confirmed_by,'fixture-user');
        assert.deepEqual(mutation[3].state,{fingerprint:'retain-fingerprint',workflow:{format:'knockout',schedule_days:{'2035-01-21':{start_time:'',rounds:3}},schedule_priority:2}});
    } finally { await page.close(); }
});

test('automatic court planning consumes saved division hours and confirms the entire reviewed set atomically', async () => {
    const page = await open('special-automatic');
    try {
        await clickText(page, 'Preview automatic court plan');
        await page.waitForFunction(() => document.querySelector('.ap-native-court-review, dialog [role=alert]'), { polling: 50 });
        const review = await page.evaluate(() => document.querySelector('.ap-native-court-review, dialog [role=alert]').textContent);
        assert.match(review, /2035-01-21 10:00 SAST/);
        assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'native_apply_court_schedule')), false);
        await clickText(page, 'Confirm draw action');
        await page.waitForFunction(() => document.querySelector('dialog [role=status]')?.textContent === 'Court bookings saved for 2 matches.', { polling: 50 });
        const calls = await page.evaluate(() => window.calls.filter(call => call[0] === 'native_apply_court_schedule'));
        assert.equal(calls.length,1);
        assert.equal(calls[0][1].p_event_id,11);
        const planned = calls[0][1].p_bookings;
        assert.deepEqual(planned.map(item => [item.match_id,item.draw_id,item.expected_version]),
            [['court-a','draw-a','match-v1'],['court-b','draw-a','match-v1']]);
        assert.equal(planned[0].scheduled_start, '2035-01-21T08:00:00.000Z');
    } finally { await page.close(); }
});

test('the organisation Draw generator reviews eligibility and seeds, saves privately, and reloads before a stale publication can be retried', async () => {
    const page = await open('host-tournament-generator');
    try {
        await page.evaluate(() => { window.hostInitialFailure=true; });
        await clickText(page, 'Draw generator');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=alert]')?.textContent.includes('Draw snapshot temporarily unavailable'), { polling:50 });
        assert.equal(await page.$('input[aria-label="Search tournaments"]'), null);
        await clickText(page, 'Try again');
        await page.waitForSelector('.tm-tabs');
        assert.deepEqual(await page.$$eval('.tm-tabs a', links => links.map(link => link.textContent)), ['Players', 'Divisions', 'Draws']);
        await clickText(page, 'Review player list');
        assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(button => /Add player \/ team|^Edit$/.test(button.textContent))), false);
        await clickText(page, 'Confirm player list');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Player list confirmed'));
        await page.$eval('.tm-tabs a:nth-child(3)', link => link.click());
        await clickText(page, 'Review format and seeds');
        await clickText(page, 'Confirm seeds');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Seed order'));
        await page.$eval('.tm-tabs a:nth-child(3)', link => link.click());
        await clickText(page, 'Generate draw preview');
        await clickText(page, 'Save draft');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Private draw saved'));
        await page.$eval('input[type=checkbox]', input => input.click());
        await page.evaluate(() => { window.hostStale=true; });
        await clickText(page, 'Publish draw');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=alert]')?.textContent.includes('The saved draw changed'));
        assert.equal(await page.$$eval('button', buttons => buttons.find(button => button.textContent === 'Publish draw')?.disabled), true);
        await clickText(page, 'Refresh');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Tournament refreshed'));
        assert.equal(await page.$eval('input[type=checkbox]', input => input.checked), false);
        await page.$eval('input[type=checkbox]', input => input.click());
        await clickText(page, 'Publish draw');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent === 'Draw published');
        const calls = await page.evaluate(() => window.calls);
        assert.ok(calls.every(([method, args]) => (method === 'tm_host_draw_preparation' || method === 'tm_host_schedule' && args.p_action === 'snapshot')
            && args.p_organisation === 'org-a' && String(args.p_event) === '505'));
        const actions = calls.map(([, args]) => args);
        assert.deepEqual(actions.filter(args => args.p_action === 'confirm').map(args => [args.p_payload.p_kind, args.p_payload.p_expected]),
            [['players', 0], ['format_and_seeds', 1]]);
        assert.deepEqual(actions.find(args => args.p_action === 'save_draw')?.p_payload.p_draw.entries.length, 2);
        assert.deepEqual(actions.filter(args => args.p_action === 'publish_draw').map(args => args.p_payload.p_draw_token), ['host-token-v1', 'host-token-v2']);
        await page.$eval('a.tm-back', link => link.click());
        await page.waitForSelector('.ap-primary');
        assert.match(await page.$eval('output', output => output.getAttribute('data-query')), /event=505&tab=draws$/);
    } finally { await page.close(); }
});

test('an organisation host sets court hours, keeps the timetable private and publishes the reviewed revision separately', async () => {
    const page = await open('host-schedule-workflow');
    const writes = () => page.evaluate(() => window.calls.filter(([, args]) => args.p_action !== 'snapshot'));
    try {
        await clickText(page, 'Open court schedule');
        await clickText(page, 'Set court availability');
        await page.waitForSelector('.tm-body input[type=number]');
        assert.equal(await page.$('input[placeholder="e.g. Mixed Open"]'), null);
        const tabs = await page.$$eval('.tm-tabs a', links => links.map(link => link.textContent));
        assert.deepEqual(tabs, ['Playing days & courts', 'Players', 'Divisions', 'Draws', 'Schedule']);
        await page.$eval('.tm-body input[type=number]', input => { input.focus(); input.select(); });
        await page.keyboard.type('2');
        await clickText(page, 'Save availability');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('court availability saved'), { polling: 50 });
        await clickText(page, 'Open court schedule');
        await clickText(page, 'Generate private schedule');
        await page.waitForSelector('.tm-match-card');
        assert.equal(await page.$$eval('.tm-actions button', buttons => buttons.find(button => button.textContent.trim() === 'Publish schedule').disabled), true);
        const [availability, privateSave] = await writes();
        assert.equal(availability[0], 'tm_host_schedule');
        assert.equal(availability[1].p_payload.p_expected, 0);
        assert.equal(availability[1].p_payload.p_days[0].courts_count, 2);
        assert.equal(availability[1].p_payload.p_settings.divisionColors, undefined);
        assert.deepEqual(availability[1].p_payload.p_settings.divisionFinalTimes, {});
        assert.deepEqual(availability[1].p_payload.p_settings.divisionDurations, {});
        assert.equal(privateSave[1].p_payload.p_source, 'host-court-hours-saved');
        assert.equal(privateSave[1].p_payload.p_settings.divisionColors, undefined);
        assert.ok(privateSave[1].p_payload.p_assignments['host-finals-match']);

        await clickText(page, 'Review draws', 'a');
        await page.waitForSelector('.tm-body input[type=checkbox]');
        await page.$eval('.tm-body input[type=checkbox]', checkbox => checkbox.click());
        await clickText(page, 'Publish draw');
        await clickText(page, 'Open schedule');
        const beforeSchedulePublish = await writes();
        assert.deepEqual(beforeSchedulePublish.map(([name, args]) => [name,args.p_action]), [
            ['tm_host_schedule','save_availability'], ['tm_host_schedule','save_schedule'], ['tm_host_draw_preparation','publish_draw'],
        ]);
        await clickText(page, 'Publish schedule');
        await clickText(page, 'Publish timetable', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Schedule published'));
        const finalWrites = await writes();
        assert.ok(finalWrites.every(([, args]) => args.p_organisation === 'org-a' && String(args.p_event) === '505'));
        assert.deepEqual(finalWrites.at(-1), ['tm_host_schedule',{p_organisation:'org-a',p_event:505,p_action:'publish_schedule',
            p_payload:{p_expected:1,p_source:'host-draw-public'}}]);
    } finally { await page.close(); }
});

test('an organiser goes from a published court schedule through reviewed scoring and draw completion', async () => {
    const page = await open('host-results-workflow');
    try {
        await clickText(page, 'Open court schedule');
        await clickText(page, 'Open results');
        await page.waitForSelector('.tm-live-card');
        assert.doesNotMatch(await page.$eval('.tm-body', main => main.textContent), /Private fixture/);
        await clickText(page, 'Start');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Match started'), { polling: 50 });
        await clickText(page, 'Enter result');
        await page.select('section[aria-label="Enter match result"] label:nth-of-type(2) select', 'sets');
        const fields = await page.$$('section[aria-label="Enter match result"] input');
        await fields[0].type('2');
        await fields[1].type('1');
        await clickText(page, 'Review result');
        assert.match(await page.$eval('dialog', dialog => dialog.textContent), /Winner · First Pair/);
        assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'native_record_reviewed_main_result')), false);
        await clickText(page, 'Save reviewed score');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Result saved'), { polling: 50 });
        await clickText(page, 'Results & standings');
        assert.match(await page.$eval('.tm-live-card', card => card.textContent), /2–1 sets/);
        await clickText(page, 'Correct result');
        await clickText(page, 'Review correction');
        assert.match(await page.$eval('dialog [role=alert]', alert => alert.textContent), /Enter a correction reason/);
        await page.type('dialog textarea', 'Checked against the court sheet');
        await clickText(page, 'Review correction');
        await clickText(page, 'Save reviewed score');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Result corrected'), { polling: 50 });
        assert.equal(await page.$$eval('button', buttons => buttons.some(button => /Award ranking|Finalise division/.test(button.textContent))), false);
        page.once('dialog', dialog => dialog.accept());
        await clickText(page, 'Mark draw complete');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Draw marked complete'), { polling: 50 });
        const writes = await page.evaluate(() => window.calls.filter(([name]) => name.startsWith('native_')));
        assert.deepEqual(writes.map(([name]) => name), [
            'native_manage_organisation_draw','native_record_reviewed_main_result','native_record_reviewed_main_result','native_manage_organisation_draw',
        ]);
        assert.deepEqual(writes[1][1], {
            p_organisation_id:'org-a',p_event_id:505,p_draw_id:'host-results-draw',p_expected_draw:'host-results-draw-v1',
            p_match_id:'host-results-match',p_expected_match:'host-match-live',
            p_result:{kind:'played',winner:'tm-1',summary:[2,1],sets:[]},
        });
        assert.equal(writes[2][1].p_result.reason, 'Checked against the court sheet');
        assert.match(writes[3][1].p_matches['host-results-match'][1], /^host-score-/);
        assert.equal(writes[3][1].p_matches['host-private-other-match'], undefined);
        assert.equal(writes[3][1].p_action, 'complete');
    } finally { await page.close(); }
});

test('host match finder reaches the late fixtures and scopes linked plate score review', async () => {
    const page = await open('host-results-finder');
    const panel = 'section[aria-label="Find match"]';
    const searchBox = panel + ' input[type=search]';
    const filter = panel + ' button[aria-label="Filter matches by draw"]';
    const cards = panel + ' .tm-live-card';
    const writes = () => page.evaluate(() => window.calls.filter(([name]) => name.startsWith('native_')));
    const search = async query => {
        await page.$eval(searchBox, input => { input.focus(); input.select(); });
        await page.keyboard.type(query);
    };
    const chooseDraw = async label => {
        await page.$eval(filter, button => button.click());
        await clickText(page, label, panel + ' [role=option]');
    };
    const saveWalkover = async resultLabel => {
        await clickText(page, 'Enter result', cards + ' button');
        const score = 'section[aria-label="' + resultLabel + '"]';
        await page.select(score + ' label select', 'walkover');
        await page.select(score + ' label:nth-of-type(2) select', '1');
        await clickText(page, 'Review result');
        assert.match(await page.$eval('dialog', dialog => dialog.textContent), /Winner · Late Pair/);
        await clickText(page, 'Save reviewed score');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Result saved')
            && !document.querySelector('dialog[open]'), { polling: 50 });
    };
    try {
        await clickText(page, 'Open results');
        await page.waitForSelector('.tm-live-card');
        assert.equal(await page.$$eval('.tm-live-card', rows => rows.length), 12);
        assert.doesNotMatch(await page.$eval('.tm-body', main => main.textContent), /Late Pair/);
        await clickText(page, 'Find match');
        await page.waitForSelector(searchBox);
        assert.equal(await page.$$eval(cards, rows => rows.length), 24);
        await clickText(page, 'Show more matches');
        assert.equal(await page.$$eval(cards, rows => rows.length), 30);
        assert.doesNotMatch(await page.$eval(panel, section => section.textContent), /Excluded|Men’s Challengers/);

        await search('elodie court 7 quarterfinal');
        assert.equal(await page.$$eval(cards, rows => rows.length), 2);
        await chooseDraw('Men’s Open · Main draw');
        assert.equal(await page.$$eval(cards, rows => rows.length), 1);
        assert.match(await page.$eval(cards, row => row.textContent), /Main draw · Quarterfinal/);
        assert.deepEqual(await writes(), []);
        await saveWalkover('Enter match result');
        assert.deepEqual((await writes())[0], ['native_record_reviewed_main_result', {
            p_organisation_id:'org-a',p_event_id:505,p_draw_id:'host-results-draw',p_expected_draw:'host-results-draw-v1',
            p_match_id:'finder-late-main',p_expected_match:'finder-late-main-version',
            p_result:{kind:'walkover',winner:'finder-late-main-one',sets:[],summary:null},
        }]);

        await chooseDraw('Men’s Open · Silver plate');
        assert.equal(await page.$$eval(cards, rows => rows.length), 1);
        assert.match(await page.$eval(cards, row => row.textContent), /Silver plate · Quarterfinal/);
        await saveWalkover('Enter plate result');
        assert.deepEqual((await writes())[1], ['native_record_reviewed_plate_result', {
            p_organisation_id:'org-a',p_event_id:505,p_draw_id:'finder-silver',p_expected_draw:'finder-silver-version',
            p_match_id:'finder-late-silver',p_expected_match:'finder-late-silver-version',
            p_result:{kind:'walkover',winner:'finder-late-silver-one',sets:[],summary:null},
        }]);

        await chooseDraw('All draws');
        await search('Excluded');
        assert.match(await page.$eval(panel + ' [role=status]', status => status.textContent), /No matches found/);
        assert.equal(await page.$$eval(cards, rows => rows.length), 0);
        assert.equal((await writes()).length, 2);
    } finally { await page.close(); }
});

test('host match controls feature the exact fixture and clear Live without changing scores or bookings', async () => {
    const page = await open('host-results-controls-live');
    const writes = () => page.evaluate(() => window.calls.filter(([name]) => name.startsWith('native_')));
    try {
        await clickText(page, 'Open results');
        await clickText(page, 'Start');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Match started'), {polling:50});
        await clickText(page, 'Match controls');
        assert.match(await page.$eval('dialog', dialog => dialog.textContent), /First Pair vs Second Pair/);
        assert.match(await page.$eval('dialog', dialog => dialog.textContent), /Saved scores and court bookings are kept/);
        assert.equal((await writes()).length, 1);
        await clickText(page, 'Feature match', 'dialog button');
        await page.waitForFunction(() => !document.querySelector('dialog[open]')
            && document.querySelector('.tm-live-card').textContent.includes('Featured'), {polling:50});
        await clickText(page, 'Match controls');
        await clickText(page, 'Clear live status', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Live status cleared')
            && !document.querySelector('dialog[open]'), {polling:50});
        assert.match(await page.$eval('.tm-live-card', card => card.textContent), /scheduled.*1–0 sets.*SAST/);
        await clickText(page, 'Match controls');
        await clickText(page, 'Remove featured match', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Match removed from featured list')
            && !document.querySelector('dialog[open]'), {polling:50});
        assert.doesNotMatch(await page.$eval('.tm-live-card', card => card.textContent), /Featured/);
        const actions=(await writes()).map(([method,args])=>{
            assert.equal(method,'native_manage_organisation_draw');
            assert.equal(args.p_organisation_id,'org-a');
            assert.equal(args.p_event_id,505);
            assert.equal(args.p_draw_id,'host-results-draw');
            assert.equal(args.p_expected_draw,'host-results-draw-v1');
            assert.equal(args.p_match_id,'host-results-match');
            return [args.p_action,args.p_expected_match];
        });
        assert.deepEqual(actions,[['live','host-match-v1'],['feature','host-match-live'],
            ['live','host-match-featured'],['feature','host-match-cleared']]);
    } finally { await page.close(); }
});

test('host match controls stop at the feature cap, stale revision and changed actor', async () => {
    const limited = await open('host-results-controls-cap');
    try {
        await clickText(limited, 'Open results');
        await clickText(limited, 'Match controls');
        assert.match(await limited.$eval('dialog', dialog => dialog.textContent), /Four matches are already featured/);
        assert.equal(await limited.$$eval('dialog button', controls => controls.find(button => button.textContent==='Feature match').disabled), true);
        assert.equal(await limited.evaluate(() => window.calls.some(([name]) => name === 'native_manage_organisation_draw')), false);
    } finally { await limited.close(); }

    const page=await open('host-results-controls-stale');
    const writes=()=>page.evaluate(()=>window.calls.filter(([name])=>name==='native_manage_organisation_draw'));
    try {
        await clickText(page, 'Open results');
        await clickText(page, 'Match controls');
        await page.evaluate(() => { window.hostControlsStale=true; });
        await clickText(page, 'Feature match', 'dialog button');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('The reviewed match changed'), {polling:50});
        assert.equal((await writes()).length, 1);
        await clickText(page, 'Cancel', 'dialog button');
        await clickText(page, 'Refresh');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Tournament refreshed'), {polling:50});
        assert.doesNotMatch(await page.$eval('.tm-live-card', card => card.textContent), /Featured/);
        await clickText(page, 'Match controls');
        await page.evaluate(() => { window.hostResultSignedOut=true; });
        await clickText(page, 'Feature match', 'dialog button');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('signed-in account changed'), {polling:50});
        assert.equal((await writes()).length, 1);
    } finally { await page.close(); }
});

test('organiser Results enables and publishes a linked Silver plate before handing it to Schedule', async () => {
    const page = await open('host-results-plates-silver');
    const writes = () => page.evaluate(() => window.calls.filter(([name]) => name.startsWith('native_')));
    try {
        await clickText(page, 'Open results');
        await clickText(page, 'Results & standings');
        await clickText(page, 'Enable Silver plate');
        assert.match(await page.$eval('dialog', dialog => dialog.textContent), /Publishing that draw requires a separate review/);
        assert.deepEqual(await writes(), []);
        await clickText(page, 'Cancel', 'dialog button');
        assert.deepEqual(await writes(), []);
        await clickText(page, 'Enable Silver plate');
        await clickText(page, 'Confirm Silver setting', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Silver plate enabled'), { polling:50 });
        assert.deepEqual(await writes(), [['native_manage_organisation_draw_plate', {
            p_organisation_id:'org-a',p_event_id:505,p_draw_id:'host-results-draw',p_expected_draw:'host-results-draw-v1',p_action:'enable-silver',
        }]]);
        assert.doesNotMatch(await page.$eval('.tm-body', main => main.textContent), /Foreign plate fixture/);
        await clickText(page, 'Review Silver plate');
        assert.deepEqual(await page.$$eval('dialog li', rows => rows.map(row => row.textContent)), ['Main losing pair 1','Main losing pair 2']);
        assert.match(await page.$eval('dialog', dialog => dialog.textContent), /Confirm to publish a new draw/);
        assert.equal((await writes()).length,1);
        await clickText(page, 'Publish Silver plate', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Silver plate available'), { polling:50 });
        assert.deepEqual((await writes())[1], ['native_manage_organisation_draw_plate', {
            p_organisation_id:'org-a',p_event_id:505,p_draw_id:'host-results-draw',p_expected_draw:'host-silver-enabled',p_action:'create-plate',
            p_expected_matches:{'host-results-draw-opening-1':'host-results-draw-opening-1-version',
                'host-results-draw-opening-2':'host-results-draw-opening-2-version'},
        }]);
        assert.equal(await page.$$eval('button', buttons => buttons.some(button => button.textContent === 'Review Silver plate')), false);
        await clickText(page, 'Review court schedule');
        await page.waitForFunction(() => document.querySelector('output')?.getAttribute('data-query').includes('workspace=schedule'), { polling:50 });
        assert.match(await page.$eval('output', output => output.getAttribute('data-query')), /division=fixture-open-division/);
        assert.match(await page.$eval('.tm-body', main => main.textContent), /Draws, results or court availability changed/);
        await clickText(page, 'Results', '.tm-tabs a');
        await clickText(page, 'Find match');
        await page.waitForSelector('section[aria-label="Find match"] input[type=search]');
        await page.type('section[aria-label="Find match"] input[type=search]', 'Silver plate');
        await clickText(page, 'Enter result');
        await page.select('section[aria-label="Enter plate result"] label select', 'walkover');
        await page.select('section[aria-label="Enter plate result"] label:nth-of-type(2) select', '1');
        await clickText(page, 'Review result');
        await clickText(page, 'Save reviewed score', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Result saved')
            && !document.querySelector('dialog[open]'), { polling:50 });
        await clickText(page, 'Results & standings');
        page.once('dialog', dialog => dialog.accept());
        await clickText(page, 'Mark Silver plate complete');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Draw marked complete'), { polling:50 });
        assert.equal((await writes())[2][0], 'native_record_reviewed_plate_result');
        const completion=(await writes())[3];
        assert.equal(completion[0], 'native_manage_organisation_draw');
        assert.equal(completion[1].p_draw_id, 'published-from-results-silver');
        assert.equal(completion[1].p_expected_draw, 'published-from-results-silver-version');
        assert.match(completion[1].p_matches['published-from-results-silver-match'][1], /^host-score-/);
    } finally { await page.close(); }
});

test('organiser linked Bronze review rejects revoked identity and stale opening results before publishing', async () => {
    const page = await open('host-results-plates-bronze');
    const writes = () => page.evaluate(() => window.calls.filter(([name]) => name === 'native_manage_organisation_draw_plate'));
    const recover = async () => {
        await clickText(page, 'Cancel', 'dialog button');
        await clickText(page, 'Refresh');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Tournament refreshed'), { polling:50 });
        await clickText(page, 'Review Bronze plate');
    };
    try {
        await clickText(page, 'Open results');
        await clickText(page, 'Results & standings');
        await clickText(page, 'Review Bronze plate');
        assert.deepEqual(await page.$$eval('dialog li', rows => rows.map(row => row.textContent)), ['Silver losing pair 1','Silver losing pair 2']);
        await page.evaluate(() => { window.hostResultSignedOut=true; });
        await clickText(page, 'Publish Bronze plate', 'dialog button');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('signed-in account changed'), { polling:50 });
        assert.deepEqual(await writes(), []);
        await page.evaluate(() => { window.hostResultSignedOut=false; });
        await recover();
        await page.evaluate(() => { window.hostPlateResultsChanged=true; });
        await clickText(page, 'Publish Bronze plate', 'dialog button');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('The opening matches changed'), { polling:50 });
        assert.equal((await writes()).length,1);
        await recover();
        await clickText(page, 'Publish Bronze plate', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Bronze plate available'), { polling:50 });
        assert.deepEqual((await writes())[1], ['native_manage_organisation_draw_plate', {
            p_organisation_id:'org-a',p_event_id:505,p_draw_id:'host-silver-source',p_expected_draw:'host-silver-version',p_action:'create-plate',
            p_expected_matches:{'host-silver-source-opening-1':'revised-opening-result',
                'host-silver-source-opening-2':'host-silver-source-opening-2-version'},
        }]);
    } finally { await page.close(); }
});

test('organiser linked plate creation leaves inline placement brackets alone', async () => {
    const page = await open('host-results-plates-inline');
    try {
        await clickText(page, 'Open results');
        await clickText(page, 'Results & standings');
        assert.equal(await page.$('section[aria-label="Linked plates"]'), null);
        assert.equal(await page.evaluate(() => window.calls.some(([method]) => method === 'native_manage_organisation_draw_plate')), false);
    } finally { await page.close(); }
});

test('host Results requires a fresh match review and blocks a changed signed-in actor', async () => {
    const page = await open('host-results-stale');
    const scoreWrites = () => page.evaluate(() => window.calls.filter(([name]) => name === 'native_record_reviewed_main_result'));
    const reviewWalkover = async () => {
        await clickText(page, 'Enter result');
        await page.select('section[aria-label="Enter match result"] label select', 'walkover');
        await page.select('section[aria-label="Enter match result"] label:nth-of-type(2) select', '1');
        await clickText(page, 'Review result');
    };
    try {
        await clickText(page, 'Open results');
        await reviewWalkover();
        await page.evaluate(() => { window.hostResultStale=true; });
        await clickText(page, 'Save reviewed score');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('The reviewed match changed'));
        assert.equal((await scoreWrites()).length,1);
        await clickText(page, 'Close');
        await clickText(page, 'Refresh');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Tournament refreshed'));
        await reviewWalkover();
        await page.evaluate(() => { window.hostResultSignedOut=true; });
        await clickText(page, 'Save reviewed score');
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('signed-in account changed'));
        assert.equal((await scoreWrites()).length,1);
    } finally { await page.close(); }
});

test('host Results displays a hidden event without offering scoring writes', async () => {
    const page = await open('host-results-hidden');
    try {
        await clickText(page, 'Open results');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Make the event public'), { polling: 50 });
        assert.equal(await page.$$eval('button', buttons => buttons.some(button => /^(Enter result|Start)$/.test(button.textContent))), false);
        assert.equal(await page.evaluate(() => window.calls.some(([name]) => name.startsWith('native_'))), false);
    } finally { await page.close(); }
});

test('an organisation host can review the saved timetable while the event is hidden', async () => {
    const page = await open('host-schedule-hidden');
    try {
        await clickText(page, 'Open court schedule');
        await page.waitForSelector('.tm-match-card');
        assert.match(await page.$eval('.tm-body', main => main.textContent), /Make the event public before publishing its schedule/);
        assert.equal(await page.$$eval('.tm-actions button', buttons => buttons.find(button => button.textContent.trim() === 'Publish schedule').disabled), true);
        assert.equal(await page.evaluate(() => window.calls.some(([, args]) => args.p_action === 'publish_schedule')), false);
    } finally { await page.close(); }
});

async function openHostBookingShift(page, minutes) {
    await clickText(page, 'Open court schedule');
    await clickText(page, 'Shift bookings');
    await page.waitForSelector('dialog[open] input[name="minutes"]');
    await page.select('dialog select[name="court"]', 'Court 1');
    await page.type('dialog input[name="minutes"]', String(minutes));
    await clickText(page, 'Review shift', 'dialog button');
}

function hostTimetableWrites(page) {
    return page.evaluate(() => window.calls.filter(([name, args]) =>
        name === 'tm_host_schedule' && ['save_schedule', 'publish_schedule'].includes(args.p_action)));
}

test('an organisation host reviews a bulk booking shift and publishes the saved draft separately', async () => {
    const page = await open('host-schedule-shift');
    try {
        await page.setViewport({ width: 390, height: 844 });
        const original = await page.evaluate(() => window.readHostTimetable());
        await openHostBookingShift(page, 60);
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('court overlap'));
        assert.deepEqual(await hostTimetableWrites(page), []);
        assert.deepEqual(await page.evaluate(() => window.readHostTimetable()), original);
        assert.equal(await page.$('dialog ul'), null);
        await page.$eval('dialog input[name="minutes"]', input => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '15');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await clickText(page, 'Review shift', 'dialog button');
        await page.waitForFunction(() => document.activeElement.textContent === 'Review booking shift');
        const reviewed = await page.$$eval('dialog ul li', rows => rows.map(row => row.textContent));
        assert.deepEqual(reviewed, [
            'Team A 1 vs Team A 2Court 1 · 14:00–15:00 → 14:15–15:15',
            'Team B 1 vs Team B 2Court 1 · 15:15–16:15 → 15:30–16:30',
        ]);
        assert.deepEqual(await hostTimetableWrites(page), []);
        await clickText(page, 'Save shift as draft', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Booking shift saved'), { polling: 50 });
        const [[method, save]] = await hostTimetableWrites(page);
        assert.equal(method, 'tm_host_schedule');
        assert.deepEqual([save.p_organisation, save.p_event, save.p_action, save.p_payload.p_expected, save.p_payload.p_source],
            ['org-a', 505, 'save_schedule', 4, 'host-private-draw-source']);
        assert.deepEqual(save.p_payload.p_assignments, {
            ...original.assignments,
            'shift-a': { court_name: 'Court 1', scheduled_start: '2035-01-21T12:15:00.000Z', scheduled_end: '2035-01-21T13:15:00.000Z', pinned: true },
            'shift-b': { court_name: 'Court 1', scheduled_start: '2035-01-21T13:30:00.000Z', scheduled_end: '2035-01-21T14:30:00.000Z', pinned: true },
        });
        assert.deepEqual(await page.evaluate(() => window.readHostTimetable().published_assignments), original.published_assignments);
        await clickText(page, 'Publish schedule');
        await clickText(page, 'Publish timetable', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Schedule published'));
        assert.equal((await hostTimetableWrites(page)).at(-1)[1].p_payload.p_expected, 5);
        assert.deepEqual(await page.evaluate(() => window.readHostTimetable().published_assignments), save.p_payload.p_assignments);
    } finally { await page.close(); }
});

test('a changed timetable requires a fresh bulk booking shift review before any save', async () => {
    const page = await open('host-schedule-shift');
    try {
        await openHostBookingShift(page, 15);
        await page.waitForSelector('dialog ul li');
        await page.evaluate(() => window.bumpHostTimetable());
        await clickText(page, 'Save shift as draft', 'dialog button');
        await page.waitForSelector('dialog[open]', { hidden: true });
        assert.match(await page.$eval('.tm-body [role=alert]', alert => alert.textContent), /The timetable changed/);
        assert.deepEqual(await hostTimetableWrites(page), []);
        assert.equal(await page.$$eval('.tm-actions button', buttons =>
            buttons.find(button => button.textContent === 'Shift bookings').disabled), true);
    } finally { await page.close(); }
});

test('a published booking shift uses the live source while keeping the earlier scored booking', async () => {
    const page = await open('host-schedule-shift-scored');
    try {
        const original = await page.evaluate(() => window.readHostTimetable());
        await openHostBookingShift(page, 15);
        const reviewed = await page.$eval('dialog ul', list => list.textContent);
        assert.match(reviewed, /Team A.*Team B/);
        assert.doesNotMatch(reviewed, /Earlier scored team/);
        assert.deepEqual(await hostTimetableWrites(page), []);
        await clickText(page, 'Save shift as draft', 'dialog button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Booking shift saved'));
        const [[, save]] = await hostTimetableWrites(page);
        assert.equal(save.p_payload.p_source, 'host-scored-source');
        assert.equal(save.p_payload.p_expected, 4);
        assert.equal(save.p_payload.p_settings.rest, 20);
        assert.equal(save.p_payload.p_settings.finalsTime, '17:30');
        assert.deepEqual(save.p_payload.p_assignments['shift-scored'], original.assignments['shift-scored']);
        assert.equal(save.p_payload.p_assignments['shift-b'].scheduled_start, '2035-01-21T13:30:00.000Z');
        assert.deepEqual(await page.evaluate(() => window.readHostTimetable().published_assignments), original.published_assignments);
    } finally { await page.close(); }
});

test('an incompatible published baseline and a stale draft require a rebuild before shifting bookings', async () => {
    for (const kind of ['host-schedule-shift-incompatible', 'host-schedule-shift-missing', 'host-schedule-shift-stale-draft']) {
        const page = await open(kind);
        try {
            await clickText(page, 'Open court schedule');
            await page.waitForFunction(() => document.querySelector('.tm-body')?.textContent.includes('Rebuild schedule draft'));
            assert.equal(await page.$$eval('.tm-actions button', buttons => buttons.some(button => button.textContent === 'Shift bookings')), false);
            assert.deepEqual(await hostTimetableWrites(page), []);
        } finally { await page.close(); }
    }
});

test('refreshing an open booking shift invalidates its review and closes it if the day is removed', async () => {
    const page = await open('host-schedule-shift');
    try {
        await openHostBookingShift(page, 15);
        await page.waitForSelector('dialog ul li');
        await page.evaluate(() => window.refreshHostTimetableFixture('update-source'));
        await page.waitForFunction(() => document.querySelector('dialog [role=alert]')?.textContent.includes('The timetable changed'));
        assert.equal(await page.$eval('dialog button.primary', button => button.disabled), true);
        assert.equal(await page.$eval('dialog ul', list => list.children.length), 2);
        await page.evaluate(() => window.refreshHostTimetableFixture('remove-days'));
        await page.waitForSelector('dialog[open]', { hidden: true });
        assert.match(await page.$eval('.tm-body h2', heading => heading.textContent), /Set playing days and courts/);
        assert.deepEqual(await hostTimetableWrites(page), []);
    } finally { await page.close(); }
});

test('a bulk booking shift rejected during the draft save leaves the public timetable intact', async () => {
    const page = await open('host-schedule-shift');
    try {
        const original = await page.evaluate(() => window.readHostTimetable());
        await openHostBookingShift(page, 15);
        await page.waitForSelector('dialog ul li');
        await page.evaluate(() => { window.hostScheduleWriteStale=true; });
        await clickText(page, 'Save shift as draft', 'dialog button');
        await page.waitForSelector('dialog[open]', { hidden: true });
        assert.match(await page.$eval('.tm-body [role=alert]', alert => alert.textContent), /The tournament changed/);
        const writes = await hostTimetableWrites(page);
        assert.deepEqual(writes.map(([, args]) => [args.p_action, args.p_payload.p_expected]), [['save_schedule', 4]]);
        assert.deepEqual(await page.evaluate(() => window.readHostTimetable()), { ...original, revision: 5 });
    } finally { await page.close(); }
});

test('an organisation host reviews a saved opening swap, then rebuilds around the original court pin', async () => {
    const page = await open('host-schedule-saved-swap');
    try {
        await clickText(page, 'Draw generator');
        await clickText(page, 'Edit saved positions');
        const editor = '[aria-label="Edit saved opening positions"]';
        await page.waitForSelector(editor + ' select');
        await page.select(editor + ' label:nth-of-type(1) select', '2');
        await page.select(editor + ' label:nth-of-type(2) select', '3');
        await clickText(page, 'Review swap');
        assert.deepEqual(await page.$$eval(editor + ' tbody tr', rows => rows.map(row => [...row.cells].map(cell => cell.textContent))), [
            ['2', 'Second Pair', 'Pair 3'], ['3', 'Pair 3', 'Second Pair'],
        ]);
        assert.deepEqual(await page.evaluate(() => window.calls.filter(([method]) => method==='tm_opening_pairing').map(([,args]) => args.p_action)), ['review']);
        await clickText(page, 'Save swap');
        await clickText(page, 'Review court bookings');
        await clickText(page, 'Review pinned bookings', 'summary');
        assert.equal(await page.$eval('.tm-actions button[disabled]', button => button.textContent.trim()), 'Publish schedule');
        assert.match(await page.$eval('details[open]', details => details.textContent), /First Pair.*Pair 3.*Unpin/);
        page.once('dialog', dialog => dialog.accept());
        await clickText(page, 'Rebuild schedule draft');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Private schedule rebuilt for review'));
        const writes = await page.evaluate(() => window.calls.filter(([,args]) => ['swap','save_schedule'].includes(args.p_action)));
        assert.deepEqual(writes[0], ['tm_opening_pairing', {p_event:505,p_draw:'saved-host-draft',p_action:'swap',p_organisation:'org-a',p_payload:{
            p_draw_token:'host-review-v1',first:{matchId:'opening-1',side:2,entryId:'tm-2'},second:{matchId:'opening-2',side:1,entryId:'tm-3'},
        }}]);
        assert.equal(writes[1][1].p_payload.p_source, 'host-swap-source');
        assert.equal(writes[1][1].p_payload.p_expected, 1);
        assert.equal(writes[1][1].p_payload.p_assignments['opening-1'].scheduled_start, '2035-01-21T12:00:00Z');
        assert.equal(writes[1][1].p_payload.p_assignments['opening-1'].pinned, true);
    } finally { await page.close(); }
});

test('the saved opening editor rejects a mismatched organisation and a stale reviewed swap', async () => {
    const page = await open('host-schedule-saved-swap');
    try {
        await clickText(page, 'Draw generator');
        await page.evaluate(() => { window.foreignOpeningReview=true; });
        await clickText(page, 'Edit saved positions');
        const editor = '[aria-label="Edit saved opening positions"]';
        await page.waitForSelector(editor + ' [role="alert"]');
        assert.equal(await page.$(editor + ' select'), null);
        await page.evaluate(() => { window.foreignOpeningReview=false; });
        await clickText(page, 'Retry review');
        await page.waitForSelector(editor + ' select');
        await page.select(editor + ' label:nth-of-type(1) select', '2');
        await page.select(editor + ' label:nth-of-type(2) select', '3');
        await clickText(page, 'Review swap');
        await page.evaluate(() => { window.rejectOpeningSwap=true; });
        await clickText(page, 'Save swap');
        await page.waitForFunction(selector => !document.querySelector(selector)
            && document.querySelector('.tm-body [role=alert]')?.textContent.includes('The saved opening positions changed'), {}, editor);
        assert.equal(await page.$$eval('.tm-body button', buttons => buttons.find(button => button.textContent === 'Edit saved positions')?.disabled), true);
        assert.deepEqual(await page.evaluate(() => window.calls.filter(([method]) => method==='tm_opening_pairing').map(([,args]) => args.p_action)),
            ['review','review','swap']);
        assert.equal(await page.evaluate(() => window.calls.some(([,args]) => args.p_action==='save_schedule')), false);
    } finally { await page.close(); }
});

test('host scheduling preserves the older draw workspace and never falls back after a scope denial', async () => {
    const older = await open('host-schedule-legacy');
    try {
        await clickText(older, 'Open court schedule');
        await older.waitForFunction(() => document.querySelector('.tm-body')?.textContent.includes('requires the tournament scheduling update'), { polling: 50 });
        assert.deepEqual(await older.$$eval('.tm-tabs a', links => links.map(link => link.textContent)), ['Players','Divisions','Draws']);
        assert.deepEqual(await older.evaluate(() => window.calls.map(([name]) => name)), ['tm_host_schedule','tm_host_draw_preparation']);
    } finally { await older.close(); }

    const revoked = await open('host-schedule-revoked');
    try {
        await revoked.evaluate(() => { window.hostScheduleRevoked=true; });
        await clickText(revoked, 'Open court schedule');
        await revoked.waitForFunction(() => document.querySelector('.tm-body [role=alert]')?.textContent.includes('Current owner or admin access is required'), { polling: 50 });
        assert.deepEqual(await revoked.evaluate(() => window.calls.map(([name]) => name)), ['tm_host_schedule']);
    } finally { await revoked.close(); }
});

test('organisation hosts review and publish both Americano rotation variants inside the Draw generator', async () => {
    for (const [kind, label, expectedVariant] of [
        ['host-americano', 'Americano', undefined], ['host-team-americano', 'Team Americano', 'team'],
    ]) {
        const page = await open(kind);
        try {
            await clickText(page, 'Draw generator');
            await page.waitForSelector('.tm-tabs');
            await clickText(page, 'Review player list');
            await clickText(page, 'Confirm player list');
            await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Player list confirmed'), { polling: 50 });
            await page.$eval('.tm-tabs a:nth-child(3)', link => link.click());
            await clickText(page, 'Review format and seeds');
            const format = 'button[aria-label="Competition format"]';
            const formats = '[role=listbox][aria-label="Competition format"] [role=option]';
            await page.waitForSelector(format);
            await page.$eval(format, button => button.click());
            await page.waitForFunction(selector => [...document.querySelectorAll(selector)].some(option => option.getClientRects().length), { polling: 50 }, formats);
            await page.$$eval(formats, (options, text) => options.find(option => option.firstChild.textContent === text).click(), label);
            await clickText(page, 'Confirm format');
            await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Format and rules confirmed'), { polling: 50 });
            await page.$eval('.tm-tabs a:nth-child(3)', link => link.click());
            await clickText(page, 'Generate draw preview');
            await clickText(page, 'Save draft');
            await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Private draw saved'), { polling: 50 });
            await page.$eval('input[type=checkbox]', input => input.click());
            await clickText(page, 'Publish draw');
            await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent === 'Draw published', { polling: 50 });
            assert.deepEqual(await page.$$eval('.tm-tabs a', links => links.map(link => link.textContent)), ['Players','Divisions','Draws']);
            const writes = (await page.evaluate(() => window.calls)).filter(([, args]) => !['snapshot','read_draft_rotation_schedule'].includes(args.p_action));
            assert.ok(writes.every(([, args]) => args.p_organisation === 'org-a' && String(args.p_event)==='505'));
            assert.deepEqual(writes.map(([method, args]) => [method, args.p_action]), [
                ['tm_host_draw_preparation', 'confirm'], ['tm_host_rotation_preparation', 'confirm'],
                ['tm_host_rotation_preparation', 'save_draw'], ['tm_host_rotation_preparation', 'publish_draw'],
            ]);
            const preview = writes[2][1].p_payload.p_draw.rotation;
            assert.equal(preview.variant, expectedVariant);
            assert.ok(preview.fixtures.every(row => row.score === null && !row.scheduled_start));
            assert.equal(writes[3][1].p_payload.p_draw_token, 'host-token-v1');
        } finally { await page.close(); }
    }
});

test('hosts review fixed group qualifiers and regenerate a stale elimination preview before placing the exact bracket', async () => {
    const page = await open('host-fixed-qualification');
    try {
        await clickText(page, 'Draw generator');
        const panel = 'section[aria-label="Elimination phase"]';
        await page.waitForSelector(panel);
        assert.match(await page.$eval(panel, section => section.textContent), /Group 1 · Team 1.*Group 2 · Team 3/);
        await clickText(page, 'Review elimination bracket');
        await page.waitForSelector(panel + ' input[type=checkbox]');
        await page.$eval(panel + ' input', input => input.click());
        await page.evaluate(() => { window.staleGroupReview=true; });
        await clickText(page, 'Create elimination phase');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=alert]')?.textContent.includes('review every group result'));
        await clickText(page, 'Refresh');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Tournament refreshed'));
        assert.equal(await page.$(panel + ' input[type=checkbox]'), null);
        await clickText(page, 'Review elimination bracket');
        await page.waitForSelector(panel + ' input[type=checkbox]');
        await page.$eval(panel + ' input', input => input.click());
        await clickText(page, 'Create elimination phase');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Elimination matches created'));
        assert.equal(await page.$(panel), null);
        const changes = (await page.evaluate(() => window.calls)).filter(([, args]) => args.p_action !== 'snapshot');
        assert.equal(changes.length, 2);
        for (const [method, args] of changes) {
            assert.equal(method, 'tm_host_group_qualification');
            assert.equal(args.p_organisation, 'org-a');
            assert.equal(String(args.p_event), '505');
            assert.equal(args.p_payload.p_draw, 'host-published-group');
            assert.equal(args.p_payload.p_expected, 'published-v1');
            assert.deepEqual(args.p_payload.p_group_sets, {});
            const [final] = args.p_payload.p_matches;
            assert.equal(final.key, 'r1-m1');
            assert.deepEqual(new Set([final.entry_one_id, final.entry_two_id]), new Set(['team-1','team-3']));
        }
        assert.deepEqual(changes.map(([, args]) => args.p_payload.p_group_versions['qualifying-group-0']), ['group-version-1','group-version-2']);
    } finally { await page.close(); }
});

test('hosts enter and correct reviewed Americano scores and complete only when every stored fixture is scored', async () => {
    const page = await open('host-rotation-results');
    const panel = 'section[aria-label="Americano results"]';
    const dialog = 'dialog[open]';
    const completeDisabled = () => page.$$eval(panel + ' button', buttons => buttons.find(b=>b.textContent === 'Complete rotation')?.disabled);
    const fill = async (selector, value) => {
        await page.$eval(selector, input => { input.focus(); input.select(); });
        await page.keyboard.type(String(value));
    };
    const scores = async (one,two) => {
        await page.waitForSelector(dialog);
        await fill(dialog + ' [aria-label="Pair 1 rally points"]', one);
        await fill(dialog + ' [aria-label="Pair 2 rally points"]', two);
    };
    const saved = message => page.waitForFunction(text => document.querySelector('.tm-body [role=status]')?.textContent === text, { polling: 50 }, message);
    try {
        await clickText(page, 'Draw generator');
        await page.waitForSelector(panel);
        assert.equal(await completeDisabled(), true);
        await clickText(page, 'Enter score');
        await scores(14,11);
        assert.equal(await page.$eval(dialog + ' [type=submit]', button => button.disabled), true);
        await scores(14,10);
        await page.evaluate(() => { window.hostScoreStale=true; });
        await clickText(page, 'Save score');
        await page.waitForFunction(() => document.querySelector('dialog[open] [role=alert]')?.textContent.includes('rotation match changed'), { polling: 50 });
        await clickText(page, 'Cancel');
        await clickText(page, 'Refresh');
        await saved('Tournament refreshed');

        await clickText(page, 'Enter score');
        await scores(14,10);
        await clickText(page, 'Save score');
        await saved('Score saved');
        assert.equal(await completeDisabled(), true);
        await clickText(page, 'Correct score');
        await scores(12,12);
        assert.equal(await page.$eval(dialog + ' [type=submit]', button => button.disabled), true);
        await page.type(dialog + ' input[maxlength]', 'Checked the scorecard');
        await clickText(page, 'Save score');
        await saved('Score corrected');
        assert.match(await page.$eval(panel, section => section.textContent), /12–12/);

        await clickText(page, 'Enter score');
        await scores(16,8);
        await clickText(page, 'Save score');
        await saved('Score saved');
        assert.equal(await completeDisabled(), false);
        await clickText(page, 'Complete rotation');
        await clickText(page, 'Cancel');
        await clickText(page, 'Complete rotation');
        await clickText(page, 'Confirm completion');
        await saved('Americano rotation completed');
        assert.match(await page.$eval(panel, section => section.textContent), /This rotation is complete/);
        const writes = (await page.evaluate(() => window.calls)).filter(([method])=>method==='tm_host_rotation_result');
        assert.deepEqual(writes.map(([, args])=>args.p_action), [
            'record_rotation_score','record_rotation_score','record_rotation_score','record_rotation_score','complete_rotation',
        ]);
        assert.ok(writes.every(([, args]) => args.p_organisation==='org-a' && String(args.p_event)==='505' && args.p_payload.p_draw==='host-rotation-play'));
        assert.deepEqual(writes.slice(0,2).map(([, args])=>args.p_payload.p_expected_match), ['initial-r1-m1','match-reloaded']);
        assert.deepEqual(writes[2][1].p_payload.p_score,[12,12]);
        assert.equal(writes[2][1].p_payload.p_reason,'Checked the scorecard');
        assert.deepEqual(Object.keys(writes[4][1].p_payload.p_match_versions).sort(), ['stored-r1-m1','stored-r2-m1']);
        assert.equal(await page.$$eval(panel + ' button', buttons => buttons.some(b=>/Enter score|Correct score|Complete rotation/.test(b.textContent))), false);
    } finally { await page.close(); }
});

test('hosts review ranked all and best-placed groups, including the adjustment for unequal groups', async () => {
    for (const [kind, expected] of [
        ['host-ranked-all',['team-1','team-4','team-5','team-2','team-3']],
        ['host-ranked-best',['team-1','team-4','team-5']],
    ]) {
        const page = await open(kind);
        const panel = 'section[aria-label="Elimination phase"]';
        try {
            await clickText(page, 'Draw generator');
            await page.waitForSelector(panel + ' ol');
            const names = expected.map(id=>id.replace('team-', 'Team '));
            assert.deepEqual(await page.$$eval(panel + ' ol li', items=>items.map(item=>item.textContent)), names);
            if (kind==='host-ranked-best') {
                assert.match(await page.$eval('table[aria-label="Best-placed comparison"]', table=>table.textContent), /Team 5.*Qualified.*Team 2.*Did not qualify/);
                assert.match(await page.$eval(panel, section=>section.textContent), /same size/);
            }
            await clickText(page, 'Review elimination bracket');
            await page.waitForSelector(panel + ' input[type=checkbox]');
            await page.$eval(panel + ' input', input=>input.click());
            await clickText(page, 'Create elimination phase');
            await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Elimination matches created'));
            const calls = (await page.evaluate(() => window.calls)).filter(([method])=>method==='tm_host_group_qualification');
            assert.equal(calls.length,1);
            const [,args] = calls[0];
            assert.equal(args.p_organisation,'org-a');
            assert.equal(String(args.p_event),'505');
            assert.equal(args.p_payload.p_draw,'host-published-group');
            assert.deepEqual(args.p_payload.p_ranked_qualifiers,expected);
            assert.deepEqual(args.p_payload.p_group_results['qualifying-group-1'],['ga','team-1','team-3','team-1','retired',[2,0]]);
            assert.equal(args.p_payload.p_matches.length,kind==='host-ranked-all'?7:3);
        } finally { await page.close(); }
    }
});

test('hosts can review and confirm exactly the eligible best-placed override with a reason', async () => {
    const page = await open('host-ranked-best');
    const panel = 'section[aria-label="Elimination phase"]';
    const reason = panel + ' textarea';
    const confirmation = panel + ' input[type="checkbox"]:not([aria-label])';
    const reviewDisabled = () => page.$$eval(panel + ' button',
        buttons => buttons.find(button => button.textContent === 'Review elimination bracket').disabled);
    const calls = () => page.evaluate(() => window.calls.filter(([method]) => method === 'tm_host_group_qualification'));
    try {
        await clickText(page, 'Draw generator');
        await clickText(page, 'Override selection', panel + ' button');
        assert.deepEqual(await page.$$eval(panel + ' input[aria-label]', inputs =>
            inputs.map(input => [input.getAttribute('aria-label'), input.checked])), [['Advance Team 5', true], ['Advance Team 2', false]]);
        await page.$eval(panel + ' input[aria-label="Advance Team 2"]', input => input.click());
        assert.equal(await reviewDisabled(), true);
        await page.$eval(panel + ' input[aria-label="Advance Team 5"]', input => input.click());
        assert.equal(await reviewDisabled(), true);
        await page.type(reason, 'Reviewed the group scorecards');
        assert.equal(await reviewDisabled(), false);

        await clickText(page, 'Use automatic selection', panel + ' button');
        assert.equal(await page.$(reason), null);
        assert.deepEqual(await page.$$eval(panel + ' ol li', items => items.map(item => item.textContent)), ['Team 1', 'Team 4', 'Team 5']);

        await clickText(page, 'Override selection', panel + ' button');
        await page.$eval(panel + ' input[aria-label="Advance Team 5"]', input => input.click());
        await page.$eval(panel + ' input[aria-label="Advance Team 2"]', input => input.click());
        await page.type(reason, 'Reviewed the group scorecards');
        await clickText(page, 'Review elimination bracket', panel + ' button');
        assert.deepEqual(await page.$$eval(panel + ' ol li', items => items.map(item => item.textContent)), ['Team 1', 'Team 4', 'Team 2']);
        assert.equal(await page.$$eval(panel + ' button',
            buttons => buttons.find(button => button.textContent === 'Create elimination phase').disabled), true);
        assert.deepEqual(await calls(), []);

        await page.$eval(confirmation, input => input.click());
        await page.type(reason, ' with both referees');
        assert.equal(await page.$(confirmation), null);
        await clickText(page, 'Review elimination bracket', panel + ' button');
        assert.match(await page.$eval(panel, section => section.textContent), /Reviewed the group scorecards with both referees/);
        await page.$eval(confirmation, input => input.click());
        await clickText(page, 'Create elimination phase', panel + ' button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Elimination matches created'), { polling: 50 });

        const writes = await calls();
        assert.equal(writes.length, 1);
        const [, args] = writes[0];
        assert.equal(args.p_organisation, 'org-a');
        assert.equal(String(args.p_event), '505');
        assert.equal(args.p_payload.p_expected, 'published-v1');
        assert.deepEqual(args.p_payload.p_ranked_override, {
            candidate_ids: ['team-5', 'team-2'], entry_ids: ['team-2'], reason: 'Reviewed the group scorecards with both referees',
        });
        assert.deepEqual(args.p_payload.p_ranked_qualifiers, ['team-1', 'team-4', 'team-2']);
        assert.deepEqual(args.p_payload.p_group_results['qualifying-group-1'], ['ga', 'team-1', 'team-3', 'team-1', 'retired', [2, 0]]);
        const actual = args.p_payload.p_matches.filter(match => match.round_number === 1)
            .flatMap(match => [match.entry_one_id, match.entry_two_id]).filter(Boolean).sort();
        assert.deepEqual(actual, ['team-1', 'team-2', 'team-4']);
    } finally { await page.close(); }
});

test('legacy all-team draws can qualify singleton groups without requiring nonexistent matches', async () => {
    const page = await open('host-ranked-singletons');
    const panel = 'section[aria-label="Elimination phase"]';
    try {
        await clickText(page, 'Draw generator');
        await clickText(page, 'Review elimination bracket');
        await page.waitForSelector(panel + ' input[type=checkbox]');
        await page.$eval(panel + ' input[type=checkbox]', input => input.click());
        await clickText(page, 'Create elimination phase');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Elimination matches created'));
        const payload = await page.evaluate(() => window.calls.find(([method]) => method === 'tm_host_group_qualification')[1].p_payload);
        assert.deepEqual(new Set(payload.p_ranked_qualifiers), new Set(['team-1', 'team-4']));
        assert.deepEqual(payload.p_group_versions, {});
        assert.equal(payload.p_matches.length, 1);
    } finally { await page.close(); }
});

test('hosts review the exact finishing-place routes and their reserved court before creating elimination', async () => {
    const page = await open('host-ranked-placement');
    const panel = 'section[aria-label="Elimination phase"]';
    try {
        await clickText(page, 'Draw generator');
        await clickText(page, 'Review elimination bracket', panel + ' button');
        const playoff = panel + ' section[aria-label="Places 3–4"]';
        await page.waitForSelector(playoff);
        const bracketText = await page.$eval(playoff, section => section.textContent);
        assert.match(bracketText, /Loser of M1/);
        assert.match(bracketText, /Loser of M2/);
        assert.match(bracketText, /Court 7/);
        assert.equal(await page.$$eval(panel + ' section[aria-label="Places 3–4"]', sections => sections.length), 1);
        assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name === 'tm_host_group_qualification')), []);
        await page.$eval(panel + ' input[type="checkbox"]', input => input.click());
        await clickText(page, 'Create elimination phase', panel + ' button');
        await page.waitForFunction(() => document.querySelector('.tm-body [role=status]')?.textContent.includes('Elimination matches created'), { polling: 50 });
        const calls = await page.evaluate(() => window.calls.filter(([name]) => name === 'tm_host_group_qualification'));
        assert.equal(calls.length, 1);
        const [, args] = calls[0];
        assert.equal(args.p_organisation, 'org-a');
        assert.equal(args.p_payload.p_group_booking_token, 'placement-court-v1');
        assert.deepEqual(new Set(args.p_payload.p_ranked_qualifiers), new Set(['team-1','team-2','team-4','team-5']));
        const rows = args.p_payload.p_matches;
        const [placement] = rows.filter(match => match.stage === 'placement');
        assert.equal(rows.length, 4);
        assert.equal(placement.key, 'places_3_4_r1_m1');
        assert.deepEqual(rows.filter(match => match.loser_to_match_id === placement.id).map(match => match.loser_to_slot), [1,2]);
    } finally { await page.close(); }
});
