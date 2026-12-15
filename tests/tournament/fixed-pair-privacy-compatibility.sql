do $$ begin
  assert (select md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='5fa71a0ba58ccbd1c49500dc2620e683'
    from pg_proc p where p.oid='public.tm_result_fingerprint(uuid)'::regprocedure);
  assert (select public.tm_result_fingerprint(test_fixture.draw_object(202))=result_fingerprint
    and public.tm_source_fingerprint(940032)=source_fingerprint from historical_americano_baseline);
  assert (select fingerprint=public.tm_result_fingerprint(division_id)
    from public.tournament_finalisations where division_id=test_fixture.draw_object(202));
  assert (select source_players#>>'{0,email}'='historical@example.invalid'
    from private.americano_saved_rosters where draw_id=test_fixture.draw_object(302));
end $$;

set role anon;
do $$ begin
  assert (select scoring_rules#>'{americano,players}'=
    '[{"id":"83000000-0000-4000-8000-000000000421","name":"Historical player"}]'::jsonb
    from public.draws where id='83000000-0000-4000-8000-000000000302');
  assert public.get_event_points_sheet(940032)#>>'{divisions,0,rows,0,points}'='100';
end $$;
reset role;
do $$ begin
  assert (select sheet=public.get_event_points_sheet(940032) from baseline_points);
end $$;

-- Reviewer and scorer use the same finished native knockout.
insert into public.calendar(id,event_name,start_date,end_date,venue,is_manual,event_status,sapa_status)
values (940049,'Fictional reviewed awards',current_date-3,current_date-1,'Fixture Courts',true,'completed','Gold');
select test_fixture.claims(6,6) as claims \gset
insert into public.tournament_divisions(id,event_id,name,ranking_tier_id,ranking_category)
select test_fixture.draw_object(247),940049,'Fixture awards',id,1 from public.ranking_tiers where code='gold';
insert into public.draws(id,event_id,division_id,draw_kind,format,status,published_at,completed_at)
values (test_fixture.draw_object(347),940049,test_fixture.draw_object(247),'main',
  'knockout','completed',now()-interval '3 days',now()-interval '1 day');
insert into public.players(id,name,email)
select n,'Fixture award player '||n,'award-player-'||n||'@example.invalid' from generate_series(1131,1134) n;
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_two_id,player_one_name,player_two_name)
values (test_fixture.draw_object(447),test_fixture.draw_object(347),'Winning pair',1131,1132,'Winner A','Winner B'),
  (test_fixture.draw_object(448),test_fixture.draw_object(347),'Runner-up pair',1133,1134,'Runner A','Runner B');
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,status,result_type)
values (test_fixture.draw_object(547),test_fixture.draw_object(347),'knockout','final','Final',1,1,
  test_fixture.draw_object(447),test_fixture.draw_object(448),test_fixture.draw_object(447),
  test_fixture.draw_object(448),'completed','played');
insert into public.draw_match_sets(id,match_id,set_number,entry_one_games,entry_two_games)
select test_fixture.draw_object(550+n),test_fixture.draw_object(547),n,6,2 from generate_series(1,2) n;
insert into public.tournament_access(event_id,user_id,capabilities)
values(940049,test_fixture.actor(4),array['results']);

set role authenticated;
select test_fixture.claims(4,4) as claims \gset
select test_fixture.expect_state(
  'select public.review_admin_native_ranking_awards(940049,test_fixture.draw_object(247),test_fixture.draw_object(347))','42501');
select test_fixture.claims(6,6) as claims \gset
do $$
declare review jsonb; receipt jsonb;
begin
  review:=public.review_admin_native_ranking_awards(940049,test_fixture.draw_object(247),test_fixture.draw_object(347));
  assert review->>'state'='ready', review::text;
  receipt:=public.confirm_admin_native_ranking_awards(940049,test_fixture.draw_object(247),test_fixture.draw_object(347),
    (review->>'reviewToken')::uuid);
  assert (receipt->>'awardCount')::integer=4;
  assert receipt=public.confirm_admin_native_ranking_awards(940049,test_fixture.draw_object(247),test_fixture.draw_object(347),
    (review->>'reviewToken')::uuid);
end $$;
reset role;
do $$ begin
  assert (select array_agg(points order by player_id)=array[1000,1000,600,600]
    from public.player_ranking_points where event_id=940049);
end $$;
set role anon;
do $$ begin
  assert public.get_event_points_sheet(940049)#>>'{divisions,0,rows,0,points}'='1000';
end $$;
reset role;
