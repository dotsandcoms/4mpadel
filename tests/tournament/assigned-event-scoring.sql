-- Run inside reviewed-tournament-finish.sql's disposable composed transaction.
do $$ begin
  assert current_database()='fourm_prod_finish_fixture' and to_regnamespace('test_fixture') is not null;
end $$;

create temporary table assigned_existing_score_paths as
select oid,prosrc,proacl,proconfig from pg_proc where oid in (
  'public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)'::regprocedure,
  'public.native_record_reviewed_plate_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)'::regprocedure,
  'public.native_manage_organisation_draw(uuid,bigint,uuid,timestamptz,text,uuid,timestamptz,jsonb)'::regprocedure,
  'public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)'::regprocedure,
  'private.tm_score_store_fixed_pair(public.draws,public.draw_matches,jsonb)'::regprocedure
);
\ir ../../supabase/migrations/20261209115148_reviewed_assigned_event_draw_operations.sql

do $$ declare signature text;
begin
  assert (select count(*)=5 from assigned_existing_score_paths);
  assert not exists (select from assigned_existing_score_paths b left join pg_proc p using (oid)
    where (p.prosrc,p.proacl,p.proconfig) is distinct from (b.prosrc,b.proacl,b.proconfig));
  foreach signature in array array[
    'public.can_record_assigned_draw_result(bigint)',
    'public.native_record_assigned_draw_result(bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean)'
  ] loop
    assert has_function_privilege('authenticated',signature,'EXECUTE');
    assert not has_function_privilege('anon',signature,'EXECUTE');
    assert not has_function_privilege('service_role',signature,'EXECUTE');
  end loop;
  foreach signature in array array[
    'private.tm_assigned_draw_score_allowed(bigint)',
    'private.tm_lock_assigned_draw_score_event(bigint)',
    'private.tm_lock_native_fixed_pair_draw(uuid,bigint,uuid,timestamptz,boolean)',
    'private.tm_record_native_fixed_pair_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean,boolean)'
  ] loop
    assert not has_function_privilege('authenticated',signature,'EXECUTE');
    assert not has_function_privilege('anon',signature,'EXECUTE');
    assert not has_function_privilege('service_role',signature,'EXECUTE');
  end loop;
end $$;

\ir ../../supabase/migrations/20261210064531_prevent_completed_match_retirement.sql

savepoint assigned_event_score_fixture;

create function test_fixture.score_object(p_value integer) returns uuid language sql immutable as $$
  select test_fixture.draw_object(20000+p_value)
$$;

insert into public.calendar(id,event_name,start_date,end_date,is_manual,organisation_id)
select 942000+n,'Fictional assigned scorer event '||n,current_date,current_date,n<>4,test_fixture.draw_object(101)
from generate_series(1,5) n;
insert into public.tournament_divisions(id,event_id,name,format)
select test_fixture.score_object(210+n),942000+n,'Fictional scoring division '||n,'doubles'
from generate_series(1,5) n;
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules)
select test_fixture.score_object(310+n),942000+n,test_fixture.score_object(210+n),'main','knockout',
  case n when 3 then 'draft' when 5 then 'completed' else 'published' end,'{"sets_to_win":2}'
from generate_series(1,5) n;
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules)
values(test_fixture.score_object(316),942001,test_fixture.score_object(211),'silver','knockout','published','{"sets_to_win":2}');
insert into public.draw_entries(id,draw_id,team_name,player_one_name,player_two_name)
select test_fixture.score_object(400+2*n+side),test_fixture.score_object(310+n),
  'Pair '||n||'-'||side,'Fictional A '||n||'-'||side,'Fictional B '||n||'-'||side
from generate_series(1,6) n cross join generate_series(1,2) side;
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,status,court_name)
select test_fixture.score_object(500+n),test_fixture.score_object(310+n),'knockout','final','Final',1,1,
  test_fixture.score_object(401+2*n),test_fixture.score_object(402+2*n),'scheduled','Court '||n
from generate_series(1,6) n;

-- The test driver reads the stored revisions even for private/draft rows so
-- the production RPC itself has to reject the mutation.
create function test_fixture.assigned_score(p_event bigint,p_draw integer,p_match integer,p_result jsonb,
  p_plate boolean default false,p_stale text default null,p_existing text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d public.draws; m public.draw_matches;
begin
  select * into strict d from public.draws where id=test_fixture.score_object(p_draw);
  select * into strict m from public.draw_matches where id=test_fixture.score_object(p_match);
  if p_stale='draw' then d.updated_at:=d.updated_at-interval '1 second'; end if;
  if p_stale='match' then m.updated_at:=m.updated_at-interval '1 second'; end if;
  if p_existing='platform' then
    return public.native_record_reviewed_main_result(null,p_event,d.id,d.updated_at,m.id,m.updated_at,p_result);
  end if;
  if p_existing='host' then
    return public.native_record_reviewed_plate_result(test_fixture.draw_object(101),p_event,d.id,d.updated_at,
      m.id,m.updated_at,p_result);
  end if;
  return public.native_record_assigned_draw_result(p_event,d.id,d.updated_at,m.id,m.updated_at,p_result,p_plate);
end $$;

create function test_fixture.assigned_played(p_winner integer) returns jsonb language sql as $$
  select jsonb_build_object('kind','played','winner',test_fixture.score_object(p_winner),'sets','[{"games":[6,3]},{"games":[6,4]}]'::jsonb)
$$;

insert into public.admin_sidebar_permissions(email,role,allowed_tabs,module_permissions) values
  ('operator-7@example.invalid','custom','{}',
    '{"event-mgmt":{"allowedEvents":[942001,"942002",942003,942004,942005]}}'),
  ('operator-3@example.invalid','custom','{event-mgmt}','{"event-mgmt":{"allowedEvents":[]}}');

set role authenticated;
select test_fixture.claims(7,7) as claims \gset
do $$ begin
  assert public.can_record_assigned_draw_result(942001) is true;
  assert public.can_record_assigned_draw_result(942002) is false;
  assert public.can_record_assigned_draw_result(942003) is false;
  assert public.can_record_assigned_draw_result(942004) is false;
  assert public.can_record_assigned_draw_result(942005) is false;
  assert public.can_record_assigned_draw_result(null) is false;
end $$;
select test_fixture.expect_state($$select test_fixture.assigned_score(942002,312,502,test_fixture.assigned_played(405))$$,'42501');
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,312,502,test_fixture.assigned_played(405))$$,'42501');
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,502,test_fixture.assigned_played(405))$$,'40001');
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403),true)$$,'42501');
select test_fixture.expect_state($$select test_fixture.assigned_score(942003,313,503,test_fixture.assigned_played(407))$$,'42501');
select test_fixture.expect_state($$select test_fixture.assigned_score(942004,314,504,test_fixture.assigned_played(409))$$,'42501');
select test_fixture.expect_state($$select test_fixture.assigned_score(942005,315,505,test_fixture.assigned_played(411))$$,'42501');
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403),false,'draw')$$,'40001');
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403),false,'match')$$,'40001');
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403),false,null,'platform')$$,'42501');
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,316,506,test_fixture.assigned_played(413),false,null,'host')$$,'42501');
select test_fixture.expect_state($$select public.native_manage_organisation_draw(test_fixture.draw_object(101),942001,
  test_fixture.score_object(311),null,'complete')$$,'42501');

select test_fixture.claims(7,5) as claims \gset
do $$ begin assert not public.can_record_assigned_draw_result(942001); end $$;
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403))$$,'42501');
select test_fixture.claims(3,3) as claims \gset
do $$ begin assert not public.can_record_assigned_draw_result(942001); end $$;
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403))$$,'42501');
reset role;

update auth.sessions set not_after=now()-interval '1 minute' where id=test_fixture.session(7);
set role authenticated;
select test_fixture.claims(7,7) as claims \gset
do $$ begin assert not public.can_record_assigned_draw_result(942001); end $$;
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403))$$,'42501');
reset role;
update auth.sessions set not_after=null where id=test_fixture.session(7);

update auth.users set banned_until=now()+interval '1 day' where id=test_fixture.actor(7);
set role authenticated;
do $$ begin assert not public.can_record_assigned_draw_result(942001); end $$;
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403))$$,'42501');
reset role;
update auth.users set banned_until=null where id=test_fixture.actor(7);

-- Exercise the Current Admin RPC without changing the later assigned fixture.
savepoint legacy_retirement_fixture;
do $$
declare
  match_id uuid:=test_fixture.score_object(502);
  match_version timestamptz;
  winner uuid:=test_fixture.score_object(406);
begin
  select updated_at into match_version from public.draw_matches where id=match_id;
  begin
    perform public.native_record_draw_result(match_id,match_version,
      jsonb_build_object('kind','retirement','winner',winner,'sets','[]'::jsonb,'summary','[2,0]'::jsonb));
    raise exception 'The Current Admin RPC accepted retirement after a decisive set total';
  exception when invalid_parameter_value then
    assert sqlerrm='These scores already decide the match. Choose Played to save the result.';
  end;
  assert (select status='scheduled' and winner_entry_id is null and updated_at=match_version
    from public.draw_matches where id=match_id);
  perform public.native_record_draw_result(match_id,match_version,
    jsonb_build_object('kind','retirement','winner',winner,'sets','[]'::jsonb));
  assert (select status='retired' and winner_entry_id=winner and result_summary is null
    from public.draw_matches where id=match_id);
end $$;
rollback to savepoint legacy_retirement_fixture;
release savepoint legacy_retirement_fixture;

set role authenticated;
do $$ declare live jsonb; result jsonb; plate jsonb;
begin
  live:=test_fixture.assigned_score(942001,311,501,'{"kind":"live","winner":null,"sets":[{"games":[4,3]}]}');
  assert live @> jsonb_build_object('organisation_id',null,'event_id',942001,'draw_id',test_fixture.score_object(311),
    'match_id',test_fixture.score_object(501),'status','in_progress','winner_entry_id',null);
  begin
    perform test_fixture.assigned_score(942001,311,501,jsonb_build_object('kind','retirement',
      'winner',test_fixture.score_object(403),'sets','[{"games":[6,7]},{"games":[5,7]}]'::jsonb));
    raise exception 'An assigned scorer could advance the losing pair by retirement after a decisive score';
  exception when invalid_parameter_value then
    assert sqlerrm='These scores already decide the match. Choose Played to save the result.';
  end;
  result:=test_fixture.assigned_score(942001,311,501,jsonb_build_object('kind','retirement',
    'winner',test_fixture.score_object(403),'sets','[{"games":[1,6]},{"games":[2,3]}]'::jsonb));
  assert result @> jsonb_build_object('status','retired','winner_entry_id',test_fixture.score_object(403));
  begin
    perform test_fixture.assigned_score(942001,311,501,jsonb_build_object('kind','retirement',
      'winner',test_fixture.score_object(403),'sets','[{"games":[6,1]},{"games":[6,2]}]'::jsonb,
      'reason','Fictional correction with completed scores'));
    raise exception 'A correction kept Retirement even though its scores recorded a completed match';
  exception when invalid_parameter_value then
    assert sqlerrm='These scores already decide the match. Choose Played to save the result.';
  end;
  result:=test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403)
    || '{"reason":"Fictional score verified as played"}'::jsonb);
  assert result @> jsonb_build_object('organisation_id',null,'event_id',942001,'draw_id',test_fixture.score_object(311),
    'match_id',test_fixture.score_object(501),'status','completed','winner_entry_id',test_fixture.score_object(403));
  assert (result->>'updated_at')::timestamptz>(live->>'updated_at')::timestamptz;
  plate:=test_fixture.assigned_score(942001,316,506,
    jsonb_build_object('kind','walkover','winner',test_fixture.score_object(413),'sets','[]'::jsonb,'reason','Fictional team absent'),true);
  assert plate @> jsonb_build_object('organisation_id',null,'event_id',942001,'draw_id',test_fixture.score_object(316),
    'match_id',test_fixture.score_object(506),'status','walkover','winner_entry_id',test_fixture.score_object(413));
end $$;

-- Existing organiser and platform entry points remain operational after the wrapper change.
select test_fixture.claims(1,1) as claims \gset
do $$ begin
  assert test_fixture.assigned_score(942001,316,506,
    jsonb_build_object('kind','walkover','winner',test_fixture.score_object(413),'sets','[]'::jsonb,'reason','Host reviewed'),true,null,'host')->>'status'='walkover';
end $$;
select test_fixture.claims(6,6) as claims \gset
do $$ begin
  assert test_fixture.assigned_score(942002,312,502,test_fixture.assigned_played(405),false,null,'platform')->>'status'='completed';
end $$;
reset role;

do $$ begin
  assert (select count(*)=2 from public.draw_match_sets where match_id=test_fixture.score_object(501));
  assert (select count(*)=2 from public.tournament_audit where event_id=942001 and action='result.recorded'
    and actor=test_fixture.actor(7));
  assert (select count(*)=1 from public.tournament_audit where event_id=942001 and action='result.corrected'
    and actor=test_fixture.actor(7));
  assert (select count(*)=1 from public.tournament_audit where event_id=942001 and action='match.live_score'
    and actor=test_fixture.actor(7));
  assert (select count(*)=3 from public.draw_matches m where m.id between test_fixture.score_object(503)
    and test_fixture.score_object(505) and m.status='scheduled');
  assert (select count(*)=0 from private.tournament_finishes where event_id>=942001);
end $$;

insert into private.tournament_finishes(event_id,organisation_id,actor_id,session_id,review_token)
values (942001,test_fixture.draw_object(101),test_fixture.actor(1),test_fixture.session(1),repeat('a',64));
set role authenticated;
select test_fixture.claims(7,7) as claims \gset
do $$ begin assert not public.can_record_assigned_draw_result(942001); end $$;
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403))$$,'40001');
reset role;
delete from private.tournament_finishes where event_id=942001;

update public.admin_sidebar_permissions set module_permissions='{}' where email='operator-7@example.invalid';
set role authenticated;
do $$ begin assert not public.can_record_assigned_draw_result(942001); end $$;
select test_fixture.expect_state($$select test_fixture.assigned_score(942001,311,501,test_fixture.assigned_played(403))$$,'42501');
reset role;
rollback to savepoint assigned_event_score_fixture;
release savepoint assigned_event_score_fixture;

\echo Assigned tournament staff capability, individual scores, isolation, and existing paths passed.
