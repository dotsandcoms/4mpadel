-- Run only in the live-admin-order.sql rollback. Exercise both standard
-- and timed standings, using four pairs, six matches and the real points grid.
savepoint rankings_check;
reset role;
\ir ../../supabase/migrations/20261218091517_sapa_ranking_event_limits.sql
\ir ../../supabase/migrations/20261219112200_skip_unlinked_native_ranking_awards.sql
select test_fixture.claims(6,6) as claims \gset
insert into public.players(id,name,email,approved,notification_prefs)
  select n,'Fixture '||n,'fixture-'||n||'@example.invalid',true,
    jsonb_build_object('tournament_finished',n<>960008) from generate_series(960001,960008) n;
insert into auth.users(id,email,email_confirmed_at)
  select gen_random_uuid(),email,now() from public.players where id between 960001 and 960008;
do $$
declare
  event bigint;
  division uuid;
  draw uuid;
  pool uuid;
  org uuid:=test_fixture.draw_object(101);
  teams uuid[];
  proof jsonb;
  plan jsonb;
  token uuid;
  receipt jsonb;
  sheet jsonb;
  expected integer[];
  batch jsonb;
  claim jsonb;
begin
  assert not has_function_privilege('authenticated','private.native_award_placements(uuid,integer)','execute');
  assert not has_function_privilege('authenticated','public.tournament_result_email_jobs(text,jsonb)','execute');
  assert not has_table_privilege('service_role','private.tournament_result_emails','select');
  -- Cover the prior Advanced schedule, revised Bronze 3, and a revised-date
  -- tournament with explicit per-place points agreed before the cutoff.
  -- Repeat the fixed awards so the cutoff falls inside a tie in both years.
  for scenario in 1..13 loop
    event:=960100+scenario;
    update public.ranking_tiers set revised_from=date '2026-12-10'+case when scenario=1 then 1 else 0 end where code='bronze';
    division:=gen_random_uuid();
    draw:=gen_random_uuid();
    pool:=gen_random_uuid();
    teams:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
    expected:=case scenario when 1 then array[120,72,43,43] when 2 then array[11,6,5,4] else array[48,29,17,17] end;
    perform test_fixture.claims(6,6);
    insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,sapa_status)
      values(event,'Test Bronze','2026-12-10','2026-12-10','Test club','bronze-'||scenario,true,org,'Bronze');
    insert into public.tournament_divisions(id,event_id,name,format,gender,ranking_tier_id,ranking_category)
      select division,event,'Men''s Advanced','doubles','Men',id,case when scenario=1 then 2 else 3 end
        from public.ranking_tiers where code='bronze';
    insert into public.draws(id,event_id,division_id,format,status,group_count,scoring_rules)
      values(draw,event,division,'group_only','published',1,
        case when scenario>1 then '{"match_format":{"group":"timed_games_30"}}'::jsonb else '{}'::jsonb end
        ||case when scenario>=3 then '{"ranking_points":{"placements":{"1st":48,"2nd":29,"3rd":17,"4th":17},"basis":"Bronze 3"}}'::jsonb
          else '{}'::jsonb end);
    insert into public.draw_groups(id,draw_id,name) values(pool,draw,'A');
    insert into public.event_registrations(event_id,division_id,division,full_name,email,partner_name,partner_email,status,payment_status)
      select event,division,'Men''s Advanced','A'||i,'fixture-'||(959999+2*i)||'@example.invalid',
        'B'||i,'fixture-'||(960000+2*i)||'@example.invalid','registered','paid' from generate_series(1,4) i;
    insert into public.draw_entries(id,draw_id,group_id,team_name,player_one_id,player_two_id,player_one_name,player_two_name)
      select teams[i],draw,pool,'Pair '||i,959999+2*i,960000+2*i,'A'||i,'B'||i from generate_series(1,4) i;
    insert into public.draw_matches(draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,
        status,entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,result_type,result_summary)
      select draw,pool,'group','group_r'||r,'Group',r,slot,'completed',teams[a],teams[b],teams[a],teams[b],'played','{1,0}'
      from (values(1,1,1,4),(1,2,2,3),(2,1,1,3),(2,2,2,4),(3,1,1,2),(3,2,3,4)) f(r,slot,a,b);
    insert into public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games)
      select id,1,6,2 from public.draw_matches where draw_id=draw;
    perform public.tm_refresh_standings(draw);
    perform test_fixture.claims(1,1);
    proof:=public.tm_host_division_finalisation(org,event,division);
    perform public.tm_host_division_finalisation(org,event,division,proof->>'fingerprint');
    assert not exists(select from private.tm_rankings_handoff_candidates(event,null,null,null));
    proof:=public.tm_review_tournament_finish(event,org);
    assert not exists(select from private.tournament_result_emails where event_id=event);
    assert not exists(select from public.tournament_notification_jobs where event_id=event and type='tournament_finished');
    perform public.tm_finish_reviewed_tournament(event,org,proof->>'reviewToken');
    perform public.tm_finish_reviewed_tournament(event,org,proof->>'reviewToken');
    assert public.tm_rankings_handoff_status(event,org)#>>'{rows,0,state}'='awaiting_review';
    assert (select count(*)=8 from private.tournament_result_emails where event_id=event);
    assert (select count(*)=8 and count(distinct email)=8 and bool_and(path='/events/'||event||'?tab=Results')
      from public.tournament_notification_jobs where event_id=event and type='tournament_finished');
    -- Simulate the scheduler in a later transaction (now() is fixed in this rollback).
    update public.tournament_notification_jobs set fire_at=now() where event_id=event;
    perform public.refresh_tournament_notifications();
    perform public.refresh_tournament_notifications();
    assert (select count(*)=8 and count(*) filter(where status='skipped')=1
      and bool_and(not (public.push_delivery_context(id) ? 'skip')) filter(where status='pending')
      from public.push_outbox where type='tournament_finished' and path='/events/'||event||'?tab=Results');
    perform test_fixture.expect_state('select public.tournament_result_email_jobs(''claim'')','42501');
    perform set_config('request.jwt.claims','{"role":"service_role"}',true);
    batch:=public.tournament_result_email_jobs('claim');
    assert jsonb_array_length(batch)=8 and jsonb_array_length(public.tournament_result_email_jobs('claim'))=0;
    assert batch#>>'{0,details,summary,matches}'='6';
    assert batch#>>'{0,details,summary,divisions,0,rows,0,name}'='A1 & B1',batch::text;
    assert (batch#>'{0,details,summary}')::text not like '%@%';
    claim:=((batch->0)-'details')||jsonb_build_object('payload','test','email',batch#>>'{0,details,email}',
      'summary',batch#>'{0,details,summary}');
    assert public.tournament_result_email_jobs('prepare',claim)='true';
    assert public.tournament_result_email_jobs('sent',claim||'{"providerId":"fixture"}')='true';
    assert public.tournament_result_email_jobs('prepare',claim) is null;
    assert public.tournament_result_email_jobs('prepare',(batch->1)||'{"email":"wrong@example.invalid","payload":"test"}') is null;
    perform test_fixture.claims(1,1);
    assert not exists(select from public.player_ranking_points where event_id=event);
    perform test_fixture.expect_state(format('select public.review_admin_native_ranking_awards(%s,%L,%L)',event,division,draw),'42501');
    perform test_fixture.claims(6,6);
    if scenario=13 then
      update public.draw_entries set player_two_id=null where id=teams[1];
      update public.draw_entries set player_one_id=null,player_two_id=null where id=teams[4];
      assert private.tm_rankings_handoff_state(event,division,draw)='needs_review';
      plan:=public.review_admin_native_ranking_awards(event,division,draw,'{}',true);
      assert plan->>'state'='ready' and jsonb_array_length(plan->'skippedProfiles')=3,plan::text;
      receipt:=public.confirm_admin_native_ranking_awards(event,division,draw,(plan->>'reviewToken')::uuid);
      assert receipt->>'awardCount'='5' and receipt->'skippedProfiles'=plan->'skippedProfiles';
      assert private.tm_rankings_handoff_state(event,division,draw)='recorded';
      sheet:=public.get_event_points_sheet(event);
      assert jsonb_array_length(sheet#>'{divisions,0,rows}')=5,sheet::text;
      plan:=private.native_sapa_award_division('men',date '2026-12-10',division);
      assert plan#>>'{summary,awardCount}' is not distinct from '5',plan::text;
      assert (select array_agg(a->>'playerId' order by a->>'playerId')
        =array['960001','960003','960004','960005','960006'] from jsonb_array_elements(plan->'awards') a);

      update public.draw_entries set player_two_name='Unreviewed player' where id=teams[1];
      assert private.tm_rankings_handoff_state(event,division,draw)='needs_review';
      plan:=private.native_sapa_award_division('men',date '2026-12-10',division);
      assert plan ? 'issue',plan::text;

      update public.draw_entries set player_two_id=960002,player_two_name='B1' where id=teams[1];
      assert private.tm_rankings_handoff_state(event,division,draw)='awaiting_review';
      assert not exists(select from public.player_ranking_points where event_id=event and player_id=960002);
      plan:=private.native_sapa_award_division('men',date '2026-12-10',division);
      assert plan ? 'issue',plan::text;
      plan:=public.review_admin_native_ranking_awards(event,division,draw,'{}',true);
      receipt:=public.confirm_admin_native_ranking_awards(event,division,draw,(plan->>'reviewToken')::uuid);
      assert receipt->>'awardCount'='1' and receipt#>>'{awards,0,playerId}'='960002';
      assert private.tm_rankings_handoff_state(event,division,draw)='recorded';
      plan:=private.native_sapa_award_division('men',date '2026-12-10',division);
      assert plan#>>'{summary,awardCount}' is not distinct from '6',plan::text;
      continue;
    end if;
    assert public.list_admin_rankings_handoffs()->'rows' @> jsonb_build_array(jsonb_build_object(
      'divisionId',division,'format','group_only','state','awaiting_review'));
    plan:=public.review_admin_native_ranking_awards(event,division,draw);
    assert plan->>'state'='ready',plan::text;
    assert (select array_agg((r#>>'{pointsRule,points}')::int order by n)=expected
      from jsonb_array_elements(plan->'rows') with ordinality as q(r,n));
    token:=(plan->>'reviewToken')::uuid;

    update public.draw_standings set requires_manual_resolution=true where entry_id=teams[1];
    assert private.tm_rankings_handoff_state(event,division,draw)='needs_finalisation';
    update public.draw_standings set requires_manual_resolution=false,position=2 where entry_id=teams[1];
    assert private.tm_rankings_handoff_state(event,division,draw)='needs_review';
    perform test_fixture.expect_state(format('select public.confirm_admin_native_ranking_awards(%s,%L,%L,%L)',event,division,draw,token),'40001');
    perform public.tm_refresh_standings(draw);
    insert into public.draw_groups(draw_id,name,display_order) values(draw,'B',2);
    assert private.tm_rankings_handoff_state(event,division,draw)='needs_review';
    delete from public.draw_groups where draw_id=draw and name='B';
    update public.draw_entries set player_one_id=960003 where id=teams[1];
    assert private.tm_rankings_handoff_state(event,division,draw)='needs_review';
    update public.draw_entries set player_one_id=960001 where id=teams[1];
    receipt:=public.confirm_admin_native_ranking_awards(event,division,draw,token);
    assert receipt->>'awardCount'='8';
    assert receipt=public.confirm_admin_native_ranking_awards(event,division,draw,token);
    assert private.tm_rankings_handoff_state(event,division,draw)='recorded';
    assert (select count(*)=8 and bool_and(points=expected[((player_id-960001)/2+1)::int]) from public.player_ranking_points where event_id=event);
    sheet:=public.get_event_points_sheet(event);
    assert sheet is not null;
    plan:=private.native_sapa_award_division('men',date '2026-12-10',division);
    assert plan#>>'{summary,awardCount}' is not distinct from '8',plan::text;
  end loop;
end $$;
\ir sapa-ranking-limits.sql
\ir quick-event-profile-points.sql
rollback to rankings_check;
\echo Round-robin review, finish-only emails and pushes, exact placements, idempotent awards and SAPA edition proof passed.
