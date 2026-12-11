-- Include inside the #105 disposable Stage transaction, after both bridges.
\set ON_ERROR_STOP on
do $$begin
  assert current_database()='fourm_rehearsal_finish_tournament_test';
  assert inet_server_addr() is null;
  assert current_setting('fourm.rehearsal_target',true)='isolated-staging';
  assert to_regprocedure('pg_temp.forward_claims(integer,text,integer)') is not null;
  assert not exists(select from public.calendar where id in (9952,9953));
end $$;

create temp table stage_tie_baseline as
select p.oid,p.proowner,p.proacl,p.proconfig,pg_temp.forward_existing_evidence() evidence
from pg_proc p where p.oid='public.tm_refresh_standings(uuid)'::regprocedure;

\i :staging_group_ties_migration

do $$begin
  assert (select b.evidence=pg_temp.forward_existing_evidence() from stage_tie_baseline b);
  assert (select (b.proowner,b.proacl,b.proconfig) is not distinct from (p.proowner,p.proacl,p.proconfig)
      from stage_tie_baseline b join pg_proc p using(oid));
  assert has_function_privilege('authenticated','public.tm_review_group_ties(bigint,uuid,uuid)','execute');
  assert has_function_privilege('authenticated','public.tm_resolve_group_tie(bigint,uuid,uuid,uuid,text,uuid[],text)','execute');
  assert not has_function_privilege('anon','public.tm_review_group_ties(bigint,uuid,uuid)','execute');
  assert not has_function_privilege('service_role','public.tm_resolve_group_tie(bigint,uuid,uuid,uuid,text,uuid[],text)','execute');
  assert not has_table_privilege('authenticated','private.tournament_group_tie_decisions','select');
end $$;

insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,is_visible)
select event_id,'Fictional 4M Stage group tie',current_date,current_date,'Fixture courts',
  'fictional-tied-stage-group-'||event_id,true,pg_temp.actor_id(101),true
from (values(9952),(9953)) event(event_id);

insert into private.staging_fixed_pair_forward_events values(9952,pg_temp.actor_id(101));
insert into public.tournament_divisions(id,event_id,name,format,is_active)
select pg_temp.actor_id(event_id*100),event_id,'Fictional group Open','doubles',true
from (values(9952),(9953)) event(event_id);

insert into public.draws(id,event_id,division_id,format,status,group_count,advancers_per_group,scoring_rules,published_at)
select pg_temp.actor_id(event_id*100+1),event_id,pg_temp.actor_id(event_id*100),
  'group_knockout','published',1,2,'{"sets_to_win":2,"qualification":{"mode":"fixed"}}',now()
from (values(9952),(9953)) event(event_id);

insert into public.draw_groups(id,draw_id,name,display_order)
select pg_temp.actor_id(event_id*100+2),pg_temp.actor_id(event_id*100+1),'Group A',1
from (values(9952),(9953)) event(event_id);

insert into public.draw_entries(id,draw_id,group_id,team_name,player_one_name,player_two_name,seed_number)
select pg_temp.actor_id(event_id*100+10+team),pg_temp.actor_id(event_id*100+1),pg_temp.actor_id(event_id*100+2),
  'Fixture pair '||team,'Fictional '||team||' A','Fictional '||team||' B',team
from (values(9952),(9953)) event(event_id) cross join generate_series(1,3) teams(team);

insert into public.draw_matches(id,draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,status,result_type,result_summary)
select pg_temp.actor_id(event_id*100+20+fixture),pg_temp.actor_id(event_id*100+1),pg_temp.actor_id(event_id*100+2),
  'group','group','Group A',1,fixture,pg_temp.actor_id(event_id*100+10+winner),pg_temp.actor_id(event_id*100+10+loser),
  pg_temp.actor_id(event_id*100+10+winner),pg_temp.actor_id(event_id*100+10+loser),'completed','played','{2,0}'::smallint[]
from (values(9952),(9953)) event(event_id) cross join (values(1,1,2),(2,2,3),(3,3,1)) pair(fixture,winner,loser);

insert into public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games,is_match_tiebreak)
select pg_temp.actor_id(event_id*100+20+fixture),set_number,6,3,false
from (values(9952),(9953)) event(event_id) cross join generate_series(1,3) fixtures(fixture)
cross join generate_series(1,2) sets(set_number);

do $$begin
  perform public.tm_refresh_standings(pg_temp.actor_id(995201));
  perform public.tm_refresh_standings(pg_temp.actor_id(995301));
  assert (select count(*)=3 and bool_and(requires_manual_resolution) from public.draw_standings where draw_id=pg_temp.actor_id(995201));
  assert (select count(*)=3 and bool_and(requires_manual_resolution) from public.draw_standings where draw_id=pg_temp.actor_id(995301));
end $$;

create temp table stage_group_tie_packet as
select jsonb_build_object('p_draw',d.id,'p_expected',d.updated_at,
  'p_group_sets',(select jsonb_object_agg(m.id::text||':'||s.set_number,
    jsonb_build_array(s.entry_one_games,s.entry_two_games,s.is_match_tiebreak))
    from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id where m.draw_id=d.id),
  'p_group_versions',(select jsonb_object_agg(m.id,m.updated_at) from public.draw_matches m where m.draw_id=d.id),
  'p_matches',jsonb_build_array(jsonb_build_object('id',pg_temp.actor_id(995250),'key','r1-m1','stage','knockout',
    'round_number',1,'round_code','final','round_label','Final','bracket_position',1,'entry_one_id',pg_temp.actor_id(995213),
    'entry_two_id',pg_temp.actor_id(995212),'status','pending'))) qualify
from public.draws d where d.id=pg_temp.actor_id(995201);
grant select on stage_group_tie_packet to authenticated;

set local role authenticated;
select pg_temp.forward_claims(2,'foreign-owner@example.test',2) as tie_claims \gset
select pg_temp.schedule_error(
  $$select public.tm_review_group_ties(9952,pg_temp.actor_id(995201),pg_temp.actor_id(101))$$,'42501');
select pg_temp.forward_claims(1,'organiser@example.test',9999) as tie_claims \gset
select pg_temp.schedule_error(
  $$select public.tm_review_group_ties(9952,pg_temp.actor_id(995201),pg_temp.actor_id(101))$$,'42501');
select pg_temp.forward_claims(1,'organiser@example.test',1) as tie_claims \gset
select pg_temp.schedule_error(
  $$select public.tm_review_group_ties(9953,pg_temp.actor_id(995301),pg_temp.actor_id(101))$$,'42501');
select pg_temp.schedule_error(
  $$select public.tm_review_group_ties(9952,pg_temp.actor_id(995201),null)$$,'42501');

do $review$
declare
  org constant uuid:=pg_temp.actor_id(101);
  bracket constant uuid:=pg_temp.actor_id(995201);
  chosen constant uuid[]:=array[pg_temp.actor_id(995213),pg_temp.actor_id(995212),pg_temp.actor_id(995211)];
  packet jsonb;
  receipt jsonb;
begin
  packet:=public.tm_review_group_ties(9952,bracket,org);
  assert jsonb_array_length(packet->'groups')=1;
  assert (packet#>>'{groups,0,firstPlace}')::integer=1;
  assert jsonb_array_length(packet#>'{groups,0,entryIds}')=3;
  perform pg_temp.schedule_error($$select public.tm_resolve_group_tie(9952,pg_temp.actor_id(995201),
    pg_temp.actor_id(101),pg_temp.actor_id(995202),'stale',array[pg_temp.actor_id(995213),
    pg_temp.actor_id(995212),pg_temp.actor_id(995211)],'Reviewed match sheet')$$,'40001');
  receipt:=public.tm_resolve_group_tie(9952,bracket,org,pg_temp.actor_id(995202),
    packet#>>'{groups,0,token}',chosen,'Reviewed match sheet');
  assert receipt->'entryIds'=to_jsonb(chosen);
  assert public.tm_review_group_ties(9952,bracket,org)->'groups'='[]';
end;
$review$;
reset role;

do $$begin
  perform public.tm_refresh_standings(pg_temp.actor_id(995201));
  perform public.tm_refresh_standings(pg_temp.actor_id(995301));
  assert (select array_agg(entry_id order by position)=array[pg_temp.actor_id(995213),pg_temp.actor_id(995212),pg_temp.actor_id(995211)]
    and not bool_or(requires_manual_resolution) from public.draw_standings where draw_id=pg_temp.actor_id(995201));
  assert (select array_agg(entry_id order by position)=array[pg_temp.actor_id(995311),pg_temp.actor_id(995312),pg_temp.actor_id(995313)]
    and bool_and(requires_manual_resolution) from public.draw_standings where draw_id=pg_temp.actor_id(995301));
  assert (select count(*)=1 from private.tournament_group_tie_decisions);
  assert (select count(*)=1 from public.tournament_audit where event_id=9952 and action='group.tie_resolved');
end $$;

set local role authenticated;
select pg_temp.forward_claims(1,'organiser@example.test',1) as tie_claims \gset
do $$begin
  assert (select public.tm_host_group_qualification(pg_temp.actor_id(101),9952,'qualify',qualify)->>'action'='qualify'
    from stage_group_tie_packet);
end $$;
reset role;
do $$begin
  assert (select (entry_one_id,entry_two_id)=(pg_temp.actor_id(995213),pg_temp.actor_id(995212))
    from public.draw_matches where id=pg_temp.actor_id(995250));
  assert (select count(*)=6 from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
    where m.draw_id=pg_temp.actor_id(995201));
  assert (select count(*)=94 from public.player_ranking_points where event_id=9981);
end $$;
\echo 'PASS: enrolled Stage group tie review preserved the legacy referee, selected qualifier identities and existing Nationals points'
