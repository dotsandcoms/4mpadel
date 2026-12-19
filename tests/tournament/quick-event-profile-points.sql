-- Use the real profile predecessor and award/confirmation routines. The
-- settlement fixture supplies the sign-off read without replaying finance.
create table private.event_settlement_signoffs(event_id bigint primary key, signed_at timestamptz, profile_published_at timestamptz);
create function private.event_settlement_state(event public.calendar) returns jsonb
language sql stable as $$
  select jsonb_build_object('signed_at',signed_at) from private.event_settlement_signoffs where event_id=event.id
$$;
\set sapa_tier `sed -n '/^create function private.settlement_requires_sapa(/,/^\$\$;/p' supabase/migrations/20261217093923_event_settlement_signoff.sql`
select :'sapa_tier'
\gexec
\set profile_reader `sed -n '/^create function private.sapa_profile_event_points(/,/^-- Keep /p' supabase/migrations/20261218052431_sapa_event_finalisation.sql`
select :'profile_reader'
\gexec

-- One unsigned and one signed ordinary tournament provide a baseline for the
-- publication rules that already existed before the Quick Event change.
insert into private.event_settlement_signoffs(event_id,signed_at,profile_published_at) values(960101,now(),now());
create temp table prior_profile_points as select public.sapa_profile_event_points(960001) points;
do $$ begin
  assert (select points @> '[{"eventId":"960101","points":120}]' from prior_profile_points);
  assert not (select points @> '[{"eventId":"960102"}]' from prior_profile_points);
end $$;

\ir ../../supabase/migrations/20261219130000_quick_event_profile_points.sql

do $$
declare
  event constant bigint:=960114;
  division uuid:=gen_random_uuid();
  draw uuid:=gen_random_uuid();
  winner uuid:=gen_random_uuid();
  runner_up uuid:=gen_random_uuid();
  final uuid:=gen_random_uuid();
  receipt jsonb;
  review jsonb;
  proof jsonb;
  award public.player_ranking_points;
  award_display jsonb;
begin
  assert (select points=public.sapa_profile_event_points(960001) from prior_profile_points);
  perform test_fixture.claims(6,6);
  insert into public.players(id,name,email,approved) values(960009,'Unapproved fixture','unapproved-quick@example.invalid',false);
  insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,sapa_status,is_quick_event)
    values(event,'Test Quick Event',current_date,current_date,'Test club','fixture-quick-points',true,test_fixture.draw_object(101),'Bronze',true);
  insert into public.tournament_divisions(id,event_id,name,format,gender,ranking_tier_id,ranking_category)
    select division,event,'Men''s Open','doubles','Men',id,1 from public.ranking_tiers where code='bronze';
  insert into public.draws(id,event_id,division_id,format,status,scoring_rules)
    values(draw,event,division,'knockout','published','{"sets_to_win":2}');
  insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_two_id,player_one_name,player_two_name)
    values(winner,draw,'Winning pair',960001,960009,'A1','B1'),(runner_up,draw,'Runner-up pair',960003,null,'A2','Unlinked B2');
  insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
    status,entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,result_type)
    values(final,draw,'knockout','final','Final',1,1,'completed',winner,runner_up,winner,runner_up,'played');
  insert into public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games)
    values(final,1,6,2),(final,2,6,4);

  proof:=public.tm_review_division_finalisation(event,division);
  perform public.tm_finalise_reviewed_division(event,division,proof->>'fingerprint');
  review:=public.review_admin_native_ranking_awards(event,division,draw,'{}',true);
  assert review->>'state'='ready',review::text;
  assert not (public.sapa_profile_event_points(960001) @> '[{"eventId":"960114"}]');
  receipt:=public.confirm_admin_native_ranking_awards(event,division,draw,(review->>'reviewToken')::uuid);
  assert receipt->>'awardCount'='3' and jsonb_array_length(receipt->'skippedProfiles')=1;
  assert private.tm_tournament_finished_at(event) is null;
  assert not exists(select from private.event_settlement_signoffs where event_id=event);
  select * into strict award from public.player_ranking_points where event_id=event and player_id=960001;
  award_display:=jsonb_build_array(jsonb_build_object('eventId',event::text,'divisionId',division::text,
    'position','1st','points',award.points));
  assert public.sapa_profile_event_points(960001) @> award_display;
  assert not (public.sapa_profile_event_points(960004) @> '[{"eventId":"960114"}]');
  assert not (public.sapa_profile_event_points(960009) @> '[{"eventId":"960114"}]');

  update public.calendar set is_visible=false where id=event;
  assert not (public.sapa_profile_event_points(960001) @> '[{"eventId":"960114"}]');
  update public.calendar set is_visible=true,event_status='cancelled' where id=event;
  assert not (public.sapa_profile_event_points(960001) @> '[{"eventId":"960114"}]');
  update public.calendar set event_status='active' where id=event;
  update public.draw_match_sets set entry_two_games=3 where match_id=final and set_number=1;
  assert not (public.sapa_profile_event_points(960001) @> '[{"eventId":"960114"}]');
  update public.draw_match_sets set entry_two_games=2 where match_id=final and set_number=1;
  assert public.sapa_profile_event_points(960001) @> award_display;

  update public.player_ranking_points set points=points+1 where id=award.id;
  assert not (public.sapa_profile_event_points(960001) @> '[{"eventId":"960114"}]');
  update public.player_ranking_points set points=award.points where id=award.id;
  insert into public.player_ranking_points(player_id,event_id,division_id,round_code,points,event_date,config_snapshot)
    values(960004,event,division,award.round_code,award.points,award.event_date,award.config_snapshot);
  assert not (public.sapa_profile_event_points(960004) @> '[{"eventId":"960114"}]');
  update public.player_ranking_points set reversal_of=award.id where event_id=event and player_id=960004;
  assert not (public.sapa_profile_event_points(960001) @> '[{"eventId":"960114"}]');
end $$;

do $$
declare
  event constant bigint:=960115;
  division uuid:=gen_random_uuid();
begin
  insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,sapa_status,is_quick_event)
    values(event,'Test official standings',current_date,current_date,'Test club','fixture-official-standings',true,test_fixture.draw_object(101),'Bronze',true);
  insert into public.tournament_divisions(id,event_id,name,format,gender,ranking_tier_id,ranking_category)
    select division,event,'Men''s Open','doubles','Men',id,1 from public.ranking_tiers where code='bronze';
  -- The separately deployed Quick Event award writer stores its review in the
  -- ledger snapshot, including a null draw ID for uploaded official standings.
  insert into public.player_ranking_points(player_id,event_id,division_id,round_code,points,config_snapshot)
    values(960001,event,division,'winner',200,'{"source":"quick_event_standings","method":"official_standings","draw_id":null,"label":"1st","points_rule":{"round_code":"winner","points":200}}');
  assert public.sapa_profile_event_points(960001) @> '[{"eventId":"960115","position":"1st","points":200}]';

  update public.player_ranking_points set points=201 where event_id=event;
  assert not (public.sapa_profile_event_points(960001) @> '[{"eventId":"960115"}]');
  update public.player_ranking_points set points=200 where event_id=event;
  insert into public.draws(event_id,division_id,format,status) values(event,division,'knockout','draft');
  assert not (public.sapa_profile_event_points(960001) @> '[{"eventId":"960115"}]');
end $$;
\echo Quick Event profile award publication and ordinary tournament sign-off passed.
\ir admin-player-awards.sql
