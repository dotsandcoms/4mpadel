-- Included in the composed, disposable reviewed-tournament-finish.sql transaction.
\set ON_ERROR_STOP on
\if :{?group_tie_resolution_migration}
\else
  \set group_tie_resolution_migration supabase/migrations/20261210083931_reviewed_group_tie_resolution.sql
\endif
do $$ begin
  if current_database()<>'fourm_prod_finish_fixture'
    or to_regprocedure('public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)') is null
    or to_regprocedure('public.tm_host_group_qualification(uuid,bigint,text,jsonb)') is null
    or to_regclass('pg_temp.historical_americano_baseline') is null then
    raise exception 'Include the group tie fixture only inside the disposable composed tournament test';
  end if;
end $$;
\i :group_tie_resolution_migration

do $$ begin
  assert has_function_privilege('authenticated','public.tm_review_group_ties(bigint,uuid,uuid)','execute');
  assert has_function_privilege('authenticated','public.tm_resolve_group_tie(bigint,uuid,uuid,uuid,text,uuid[],text)','execute');
  assert not has_function_privilege('anon','public.tm_review_group_ties(bigint,uuid,uuid)','execute');
  assert not has_function_privilege('anon','public.tm_resolve_group_tie(bigint,uuid,uuid,uuid,text,uuid[],text)','execute');
  assert not has_table_privilege('anon','private.tournament_group_tie_decisions','select, insert, update, delete');
  assert not has_table_privilege('authenticated','private.tournament_group_tie_decisions','select, insert, update, delete');
  assert not has_table_privilege('service_role','private.tournament_group_tie_decisions','select, insert, update, delete');
end $$;

select test_fixture.claims(6,6) as claims \gset
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,sapa_status)
values (940053,'Fictional reviewed group tie',current_date,current_date,'Fixture courts','fixture-reviewed-group-tie',
  true,test_fixture.draw_object(101),'Gold');
insert into public.tournament_divisions(id,event_id,name,format,gender,ranking_tier_id,ranking_category)
select test_fixture.draw_object(253),940053,'Fixture Open','doubles','men',id,1
from public.ranking_tiers where code='gold';
insert into public.tournament_access(event_id,user_id,capabilities) values
  (940053,test_fixture.actor(4),array['results']),
  (940053,test_fixture.actor(5),array['corrections']);
insert into public.draws(id,event_id,division_id,draw_kind,format,status,group_count,advancers_per_group,scoring_rules)
values (test_fixture.draw_object(21100),940053,test_fixture.draw_object(253),
  'main','group_knockout','published',2,1,'{"sets_to_win":2,"qualification":{"mode":"fixed"}}');
insert into public.draw_groups(id,draw_id,name,display_order)
select test_fixture.draw_object(21200+n),test_fixture.draw_object(21100),'Group '||n,n
from generate_series(1,2) n;
insert into public.players(id,name,email,approved)
select n,'Tie player '||n,'tie-player-'||n||'@example.invalid',true from generate_series(4001,4012) n;
insert into public.draw_entries(id,draw_id,group_id,team_name,player_one_id,player_one_name,player_two_id,player_two_name)
select test_fixture.draw_object(21300+n),test_fixture.draw_object(21100),test_fixture.draw_object(21201+(n-1)/3),
  'Pair '||n,4000+2*n-1,'Tie player '||(4000+2*n-1),4000+2*n,'Tie player '||(4000+2*n)
from generate_series(1,6) n;
insert into public.draw_matches(id,draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,
    status,entry_one_id,entry_two_id)
select test_fixture.draw_object(21400+n),test_fixture.draw_object(21100),test_fixture.draw_object(21200+group_number),
  'group','G1','Groups',1,n,'pending',test_fixture.draw_object(21300+a),test_fixture.draw_object(21300+b)
from (values (1,1,1,2),(2,1,1,3),(3,1,2,3),(4,2,4,5),(5,2,4,6),(6,2,5,6)) m(n,group_number,a,b);

create temp table group_tie_fixture_receipts(label text primary key,payload jsonb not null);
grant select,insert on group_tie_fixture_receipts to authenticated;

create function pg_temp.group_tie_fixture_score(fixture integer,winner integer,sets jsonb,reason text default null)
returns jsonb language sql as $$
  select public.native_record_reviewed_main_result(test_fixture.draw_object(101),940053,m.draw_id,d.updated_at,m.id,m.updated_at,
    jsonb_strip_nulls(jsonb_build_object('kind','played','winner',test_fixture.draw_object(21300+winner),
      'sets',sets,'reason',reason)))
  from public.draw_matches m join public.draws d on d.id=m.draw_id
  where m.id=test_fixture.draw_object(21400+fixture) and d.event_id=940053
$$;

create function pg_temp.group_tie_fixture_qualify(first_pair integer default 3, fixture integer default 7)
returns jsonb language sql as $$
  select public.tm_host_group_qualification(test_fixture.draw_object(101),940053,'qualify',
    jsonb_build_object('p_draw',d.id,'p_expected',d.updated_at,
      'p_group_versions',(select jsonb_object_agg(m.id,m.updated_at)
        from public.draw_matches m where m.draw_id=d.id and m.stage='group'),
      'p_group_results',(select jsonb_object_agg(m.id,jsonb_build_array(m.group_id,m.entry_one_id,m.entry_two_id,
          m.winner_entry_id,m.status,m.result_summary))
        from public.draw_matches m where m.draw_id=d.id and m.stage='group'),
      'p_group_sets',(select jsonb_object_agg(s.match_id::text||':'||s.set_number,
          jsonb_build_array(s.entry_one_games,s.entry_two_games,s.is_match_tiebreak))
        from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id where m.draw_id=d.id and m.stage='group'),
      'p_group_booking_token',public.tm_host_schedule(test_fixture.draw_object(101),940053,'snapshot','{}')
        ->'groupPlacementReservations'->(d.id::text)->'token',
      'p_matches',jsonb_build_array(jsonb_build_object(
        'id',test_fixture.draw_object(21400+fixture),'key','r1-m1','stage','knockout','round_code','r1','round_label','Final',
        'round_number',1,'bracket_position',1,
        'entry_one_id',test_fixture.draw_object(21300+first_pair),'entry_two_id',test_fixture.draw_object(21304)))))
  from public.draws d where d.id=test_fixture.draw_object(21100) and d.event_id=940053
$$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
-- A beats B, C beats A, B beats C. Every pair in group 1 wins and loses
-- one match, with the same set and game totals. Group 2 has a clear order.
select pg_temp.group_tie_fixture_score(1,1,'[{"games":[6,4]},{"games":[6,3]}]');
select pg_temp.group_tie_fixture_score(2,3,'[{"games":[4,6]},{"games":[3,6]}]');
select pg_temp.group_tie_fixture_score(3,2,'[{"games":[6,4]},{"games":[6,3]}]');
select pg_temp.group_tie_fixture_score(4,4,'[{"games":[6,2]},{"games":[6,2]}]');
select pg_temp.group_tie_fixture_score(5,4,'[{"games":[6,3]},{"games":[6,3]}]');
select pg_temp.group_tie_fixture_score(6,5,'[{"games":[6,4]},{"games":[6,4]}]');
reset role;

insert into group_tie_fixture_receipts
select 'other-group',jsonb_agg(to_jsonb(s)-'updated_at' order by entry_id)
from public.draw_standings s where s.group_id=test_fixture.draw_object(21202);
insert into group_tie_fixture_receipts
select 'initial-scores',jsonb_agg(to_jsonb(s) order by s.match_id,s.set_number)
from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id where m.draw_id=test_fixture.draw_object(21100);

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
insert into group_tie_fixture_receipts values ('initial-review',
  public.tm_review_group_ties(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101)));
do $verify$
declare
  review jsonb:=(select payload from group_tie_fixture_receipts where label='initial-review');
  cohort jsonb:=review#>'{groups,0}';
begin
  assert jsonb_array_length(review->'groups')=1;
  assert cohort->>'groupId'=test_fixture.draw_object(21201)::text and cohort->>'groupName'='Group 1' and cohort->>'firstPlace'='1';
  assert cohort->'entryIds' @> to_jsonb(array[test_fixture.draw_object(21301),test_fixture.draw_object(21302),test_fixture.draw_object(21303)])
    and jsonb_array_length(cohort->'entryIds')=3;
  assert nullif(cohort->>'token','') is not null;
  begin
    perform pg_temp.group_tie_fixture_qualify();
    raise exception 'The unresolved group unexpectedly qualified' using errcode='P0400';
  exception when raise_exception then
    if sqlerrm not like 'Resolve the group standings and any ties%' then raise; end if;
  end;
end
$verify$;

select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state($q$select public.tm_review_group_ties(940053,test_fixture.draw_object(21100),test_fixture.draw_object(102))$q$,'42501');
select test_fixture.expect_state($q$
  select public.tm_resolve_group_tie(940053,test_fixture.draw_object(21100),test_fixture.draw_object(102),test_fixture.draw_object(21201),
    payload#>>'{groups,0,token}',array[test_fixture.draw_object(21303),test_fixture.draw_object(21301),test_fixture.draw_object(21302)],
    'Fictional reviewed tie procedure')
  from group_tie_fixture_receipts where label='initial-review'
$q$,'42501');
select test_fixture.claims(4,4) as claims \gset
select test_fixture.expect_state($q$select public.tm_review_group_ties(940053,test_fixture.draw_object(21100),null)$q$,'42501');
select test_fixture.expect_state($q$
  select public.tm_resolve_group_tie(940053,test_fixture.draw_object(21100),null,test_fixture.draw_object(21201),
    payload#>>'{groups,0,token}',array[test_fixture.draw_object(21303),test_fixture.draw_object(21301),test_fixture.draw_object(21302)],
    'Fictional reviewed tie procedure')
  from group_tie_fixture_receipts where label='initial-review'
$q$,'42501');

select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($q$
  select public.tm_resolve_group_tie(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101),test_fixture.draw_object(21201),
    payload#>>'{groups,0,token}',array[test_fixture.draw_object(21303),test_fixture.draw_object(21301)],
    'A partial cohort must be rejected')
  from group_tie_fixture_receipts where label='initial-review'
$q$,'22023');
select test_fixture.expect_state($q$
  select public.tm_resolve_group_tie(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101),test_fixture.draw_object(21201),
    payload#>>'{groups,0,token}',array[test_fixture.draw_object(21303),test_fixture.draw_object(21303),test_fixture.draw_object(21302)],
    'A duplicated team must be rejected')
  from group_tie_fixture_receipts where label='initial-review'
$q$,'22023');
insert into group_tie_fixture_receipts
select 'resolved',public.tm_resolve_group_tie(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101),
  test_fixture.draw_object(21201),payload#>>'{groups,0,token}',
  array[test_fixture.draw_object(21303),test_fixture.draw_object(21301),test_fixture.draw_object(21302)],'Fictional reviewed tie procedure')
from group_tie_fixture_receipts where label='initial-review';
do $$ begin
  assert public.tm_review_group_ties(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101))->'groups'='[]'::jsonb;
end $$;

-- The old Admin computes base positions in the browser and writes standings
-- directly. Its write cannot erase an official order for the same results.
do $legacy_upsert$
declare
  target_group constant uuid:=test_fixture.draw_object(21201);
begin
  assert public.can_manage_native_draw(940053);
  assert has_table_privilege(current_user,'public.draw_standings','UPDATE');
  assert (select array_agg(entry_id order by position)=array[test_fixture.draw_object(21303),test_fixture.draw_object(21301),test_fixture.draw_object(21302)]
    from public.draw_standings where group_id=target_group);
  update public.draw_standings s set position=legacy.base_position,requires_manual_resolution=true,updated_at=clock_timestamp()
  from (values (test_fixture.draw_object(21301),1),(test_fixture.draw_object(21302),2),
      (test_fixture.draw_object(21303),3)) legacy(entry_id,base_position)
  where s.group_id=target_group and s.entry_id=legacy.entry_id;
  assert (select array_agg(entry_id order by position)=array[test_fixture.draw_object(21303),test_fixture.draw_object(21301),test_fixture.draw_object(21302)]
    and bool_and(not requires_manual_resolution) from public.draw_standings where group_id=target_group);
end
$legacy_upsert$;
reset role;

do $$ begin
  assert (select payload->>'groupId'=test_fixture.draw_object(21201)::text
     and payload->'entryIds'=to_jsonb(array[test_fixture.draw_object(21303),test_fixture.draw_object(21301),test_fixture.draw_object(21302)])
     from group_tie_fixture_receipts where label='resolved');
  assert (select array_agg(entry_id order by position)=array[test_fixture.draw_object(21303),test_fixture.draw_object(21301),test_fixture.draw_object(21302)]
      and bool_and(not requires_manual_resolution) from public.draw_standings where group_id=test_fixture.draw_object(21201));
  assert (select payload=(select jsonb_agg(to_jsonb(s)-'updated_at' order by entry_id)
      from public.draw_standings s where s.group_id=test_fixture.draw_object(21202))
      from group_tie_fixture_receipts where label='other-group');
  assert (select payload=(select jsonb_agg(to_jsonb(s) order by s.match_id,s.set_number)
      from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id where m.draw_id=test_fixture.draw_object(21100))
      from group_tie_fixture_receipts where label='initial-scores');
end $$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
-- Correct the order of the sets. The same three pairs are still tied on all
-- metrics, but their exact score evidence changed and the previous order expires.
select pg_temp.group_tie_fixture_score(1,1,'[{"games":[6,3]},{"games":[6,4]}]','Set order corrected from the scorecard');
insert into group_tie_fixture_receipts values ('corrected-review',
  public.tm_review_group_ties(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101)));
do $$ begin
  assert (select jsonb_array_length(after.payload->'groups')=1
    and after.payload#>>'{groups,0,token}' is distinct from before.payload#>>'{groups,0,token}'
    from group_tie_fixture_receipts after,group_tie_fixture_receipts before
    where after.label='corrected-review' and before.label='initial-review');
end $$;
select test_fixture.expect_state($q$
  select public.tm_resolve_group_tie(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101),test_fixture.draw_object(21201),
    payload#>>'{groups,0,token}',array[test_fixture.draw_object(21303),test_fixture.draw_object(21301),test_fixture.draw_object(21302)],'Stale review')
  from group_tie_fixture_receipts where label='initial-review'
$q$,'40001');
select test_fixture.claims(5,5) as claims \gset
insert into group_tie_fixture_receipts values ('corrections-review',
  public.tm_review_group_ties(940053,test_fixture.draw_object(21100),null));
select public.tm_resolve_group_tie(940053,test_fixture.draw_object(21100),null,test_fixture.draw_object(21201),
  payload#>>'{groups,0,token}',array[test_fixture.draw_object(21303),test_fixture.draw_object(21302),test_fixture.draw_object(21301)],
  'Fictional tie order reviewed after the score correction')
from group_tie_fixture_receipts where label='corrections-review';
select test_fixture.claims(1,1) as claims \gset
select pg_temp.group_tie_fixture_qualify();
select test_fixture.expect_state($q$
  select public.tm_review_group_ties(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101))
$q$,'42501');
select test_fixture.expect_state($q$
  select public.tm_resolve_group_tie(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101),test_fixture.draw_object(21201),
    payload#>>'{groups,0,token}',array[test_fixture.draw_object(21301),test_fixture.draw_object(21302),test_fixture.draw_object(21303)],
    'Do not change the entrants of an existing elimination bracket')
  from group_tie_fixture_receipts where label='corrected-review'
$q$,'42501');
reset role;

do $$ begin
  assert (select stage='knockout' and entry_one_id=test_fixture.draw_object(21303)
      and entry_two_id=test_fixture.draw_object(21304) from public.draw_matches where id=test_fixture.draw_object(21407));
  assert (select array_agg(entry_id order by position)=array[test_fixture.draw_object(21303),test_fixture.draw_object(21302),test_fixture.draw_object(21301)]
      and bool_and(not requires_manual_resolution) from public.draw_standings where group_id=test_fixture.draw_object(21201));
  assert (select payload=(select jsonb_agg(to_jsonb(s)-'updated_at' order by entry_id)
      from public.draw_standings s where s.group_id=test_fixture.draw_object(21202))
      from group_tie_fixture_receipts where label='other-group');
end $$;

\ir reviewed-group-reopening.sql

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $finish_tied_event$
declare
  organisation constant uuid:=test_fixture.draw_object(101);
  division constant uuid:=test_fixture.draw_object(253);
  final_result jsonb;
  review jsonb;
  receipt jsonb;
begin
  final_result:=pg_temp.group_tie_fixture_score(7,3,'[{"games":[6,4]},{"games":[7,5]}]');
  assert final_result->>'status'='completed' and final_result->>'winner_entry_id'=test_fixture.draw_object(21303)::text;
  review:=public.tm_host_division_finalisation(organisation,940053,division);
  assert nullif(review->>'fingerprint','') is not null;
  receipt:=public.tm_host_division_finalisation(organisation,940053,division,review->>'fingerprint');
  assert receipt=review;
  review:=public.tm_review_tournament_finish(940053,organisation);
  assert review->>'state'='ready';
  receipt:=public.tm_finish_reviewed_tournament(940053,organisation,review->>'reviewToken');
  assert receipt->>'state'='finished' and receipt->>'eventId'='940053';
end
$finish_tied_event$;
reset role;

set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
  assert public.get_event_points_sheet(940053) is null;
end $$;
reset role;

set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
do $award_tied_event$
declare
  division constant uuid:=test_fixture.draw_object(253);
  draw_id constant uuid:=test_fixture.draw_object(21100);
  review jsonb;
  receipt jsonb;
begin
  review:=public.review_admin_native_ranking_awards(940053,division,draw_id);
  assert review->>'state'='ready', review::text;
  receipt:=public.confirm_admin_native_ranking_awards(940053,division,draw_id,(review->>'reviewToken')::uuid);
  assert receipt->>'awardCount'='4' and receipt->>'eventId'='940053';
end
$award_tied_event$;
reset role;

set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $published_tied_event$
declare
  sheet jsonb:=public.get_event_points_sheet(940053);
begin
  assert jsonb_array_length(sheet->'divisions')=1 and sheet#>>'{divisions,0,name}'='Fixture Open';
  assert (select array_agg(rows#>>'{players,0}' order by rows#>>'{players,0}')
           from jsonb_array_elements(sheet#>'{divisions,0,rows}') rows)
      = array['Tie player 4005','Tie player 4006','Tie player 4007','Tie player 4008'];
  assert (select array_agg((rows->>'points')::integer order by rows#>>'{players,0}')
           from jsonb_array_elements(sheet#>'{divisions,0,rows}') rows)=array[1000,1000,600,600];
  assert sheet::text not like '%example.invalid%';
end
$published_tied_event$;
reset role;
\echo Reviewed group tie resolution, official qualification, tournament finish, and exact signed-out points passed.
