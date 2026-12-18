\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_sapa_main_saved_baseline_test'
    or inet_server_addr() is not null
    or exists(select from pg_class where relnamespace='public'::regnamespace)
    or to_regclass('private.sapa_main_ranking_editions') is not null then
    raise exception 'Use the empty disposable fourm_sapa_main_saved_baseline_test database';
  end if;
end $$;
begin;
do $$begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema private;
\i :saved_sapa_edition_migration

create function pg_temp.rank_rows() returns jsonb language sql as $$
  select '[
    {"providerId":"R000000001","participantId":"9223372036854775807","name":" Zebra ","rank":1,"points":150.25,"change":26,"privateNote":"fixture"},
    {"providerId":"R000000002","participantId":"2","name":"Alpha","rank":1,"points":150.25,"change":-12,"unpublished":true},
    {"providerId":"R000000003","participantId":"3","name":"Alpha","rank":7,"points":0,"change":null}
  ]'::jsonb
$$;
create function pg_temp.rank_scale(p_count integer,p_provider_offset integer) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('providerId','R'||lpad((n+p_provider_offset)::text,9,'0'),
    'participantId',(n+p_provider_offset)::text,'name','Fixture Athlete '||n,
    'rank',case when n=1001 then 1000 else n end,'points',2000-n/4.0,'change',null) order by n)
  from generate_series(1,p_count) n
$$;
create function pg_temp.expect_rank_error(command text,expected_state text)
returns void language plpgsql as $$
begin
  begin
    execute command;
  exception when others then
    if sqlstate=expected_state then return; end if;
    raise;
  end;
  raise exception 'Expected SQLSTATE % for %',expected_state,command;
end $$;

do $$
declare actor text; operation text;
begin
  if not (select relrowsecurity from pg_class where oid='private.sapa_main_ranking_editions'::regclass) then
    raise exception 'The private ranking store does not enforce row-level security';
  end if;
  foreach actor in array array['anon','authenticated','service_role'] loop
    foreach operation in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
      if has_table_privilege(actor,'private.sapa_main_ranking_editions',operation) then
        raise exception 'Direct ranking store access for role % and operation %',actor,operation;
      end if;
    end loop;
    if has_function_privilege(actor,'public.publish_sapa_main_ranking_edition(text,date,integer,jsonb)','EXECUTE')
      is distinct from (actor='service_role') then raise exception 'A non-publisher can access the publish RPC'; end if;
    if has_function_privilege(actor,'public.get_public_sapa_main_ranking_edition(text,integer)','EXECUTE')
      is distinct from (actor in ('anon','authenticated')) then raise exception 'Unexpected public ranking read permission'; end if;
    if has_function_privilege(actor,'public.get_public_sapa_main_ranking_player(text,text,text,text)','EXECUTE')
      is distinct from (actor in ('anon','authenticated')) then raise exception 'Unexpected public ranking player permission'; end if;
  end loop;
end $$;

set local role anon;
do $$begin
  if public.get_public_sapa_main_ranking_edition('men',1) is not null
    or public.get_public_sapa_main_ranking_edition('women',10000) is not null
    or public.get_public_sapa_main_ranking_player('men','2026-11-23','R000000001','9223372036854775807') is not null then
    raise exception 'An empty category returned an edition';
  end if;
  perform pg_temp.expect_rank_error('select public.get_public_sapa_main_ranking_edition(''juniors'',1)','22023');
  perform pg_temp.expect_rank_error('select public.get_public_sapa_main_ranking_edition(''men'',0)','22023');
  perform pg_temp.expect_rank_error('select public.get_public_sapa_main_ranking_edition(''men'',10001)','22023');
  perform pg_temp.expect_rank_error('select public.publish_sapa_main_ranking_edition(''men'',date ''2026-11-30'',3,pg_temp.rank_rows())','42501');
end $$;
reset role;

set local role service_role;
do $$
declare receipt jsonb;
begin
  receipt:=public.publish_sapa_main_ranking_edition('men',date '2026-11-23',3,pg_temp.rank_rows());
  if receipt is distinct from '{"category":"men","edition":"2026-11-23","sourceCount":3}'::jsonb then
    raise exception 'The service receipt did not prove the accepted category, edition and row count';
  end if;
end $$;
reset role;

set local role authenticated;
set local datestyle='SQL, DMY';
set local timezone='Africa/Johannesburg';
do $$
declare snapshot jsonb;
begin
  snapshot:=public.get_public_sapa_main_ranking_edition('men',2);
  if snapshot-'verifiedAt' is distinct from '{"category":"men","edition":"2026-11-23","sourceCount":3,"rows":[
      {"providerId":"R000000001","participantId":"9223372036854775807","name":"Zebra","rank":1,"points":150.25,"change":26},
      {"providerId":"R000000002","participantId":"2","name":"Alpha","rank":1,"points":150.25,"change":-12}
    ]}'::jsonb
    or snapshot->>'verifiedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$'
    or public.get_public_sapa_main_ranking_edition('men',10000)#>'{rows,2}' is distinct from
      '{"providerId":"R000000003","participantId":"3","name":"Alpha","rank":7,"points":0,"change":null}'::jsonb
    or public.get_public_sapa_main_ranking_edition('women',1) is not null then
    raise exception 'Reading the edition lost typed standings, tied order, date or public fields';
  end if;
  if public.get_public_sapa_main_ranking_player('men','2026-11-23','R000000001','9223372036854775807')
      is distinct from snapshot#>'{rows,0}'
    or public.get_public_sapa_main_ranking_player('men','2026-11-23','R000000002','9223372036854775807') is not null
    or public.get_public_sapa_main_ranking_player('men','2026-11-23','R000000001','2') is not null
    or public.get_public_sapa_main_ranking_player('men','2026-11-23','R000000009','9') is not null
    or public.get_public_sapa_main_ranking_player('men','2026-11-24','R000000001','9223372036854775807') is not null
    or public.get_public_sapa_main_ranking_player('women','2026-11-23','R000000001','9223372036854775807') is not null then
    raise exception 'Player lookup returned the wrong edition, category or identity pair';
  end if;
  perform pg_temp.expect_rank_error('select public.publish_sapa_main_ranking_edition(''women'',date ''2026-11-23'',3,pg_temp.rank_rows())','42501');
end $$;
reset role;
create temporary table initial_rank_read as select public.get_public_sapa_main_ranking_edition('men',10000) as receipt;

set local role service_role;
do $$
declare original jsonb:=pg_temp.rank_rows(); invalid jsonb;
begin
  foreach invalid in array array[
    '{}'::jsonb,original-0,'[null,{},{}]'::jsonb,original#-'{0,providerId}',
    jsonb_set(original,'{0,providerId}','null'),jsonb_set(original,'{0,providerId}','"r12345"'),
    jsonb_set(original,'{0,providerId}','"R000000002"'),jsonb_set(original,'{0,participantId}','"2"'),
    jsonb_set(original,'{0,participantId}','"9223372036854775808"'),jsonb_set(original,'{0,participantId}','"01"'),
    jsonb_set(original,'{1,participantId}','3'),jsonb_set(original,'{0,name}','"   "'),
    jsonb_set(original,'{0,rank}','2'),jsonb_set(original,'{0,rank}','"1"'),jsonb_set(original,'{1,rank}','2.5'),
    jsonb_set(original,'{1,rank}','12'),jsonb_set(original,'{0,points}','-0.25'),jsonb_set(original,'{0,points}','"150"'),
    original#-'{0,change}',jsonb_set(original,'{0,change}','3.5'),jsonb_set(original,'{0,change}','2147483648')
  ] loop
    perform pg_temp.expect_rank_error(format('select public.publish_sapa_main_ranking_edition(''men'',date ''2026-11-30'',3,%L)',invalid),'22023');
  end loop;
  perform pg_temp.expect_rank_error('select public.publish_sapa_main_ranking_edition(''men'',date ''infinity'',3,pg_temp.rank_rows())','22023');
  perform pg_temp.expect_rank_error('select public.publish_sapa_main_ranking_edition(''men'',date ''9999-12-31'',3,pg_temp.rank_rows())','22023');
  perform pg_temp.expect_rank_error('select public.publish_sapa_main_ranking_edition(''men'',date ''2026-11-30'',10001,pg_temp.rank_rows())','22023');
  perform pg_temp.expect_rank_error('select public.publish_sapa_main_ranking_edition(''men'',date ''2026-11-16'',3,pg_temp.rank_rows())','40001');
end $$;
reset role;
do $$begin
  if public.get_public_sapa_main_ranking_edition('men',10000) is distinct from (select receipt from initial_rank_read) then
    raise exception 'An older or invalid edition changed the published snapshot';
  end if;
end $$;

set local role service_role;
do $$begin
  perform public.publish_sapa_main_ranking_edition('men',date '2026-11-23',3,jsonb_set(pg_temp.rank_rows(),'{0,points}','150.75'));
  perform public.publish_sapa_main_ranking_edition('women',date '2026-11-30',469,pg_temp.rank_scale(469,4000));
end $$;
reset role;
do $$begin
  if public.get_public_sapa_main_ranking_edition('men',10000)#>'{rows,0,points}' is distinct from '150.75'::jsonb
    or public.get_public_sapa_main_ranking_edition('men',10000)->'edition' is distinct from '"2026-11-23"'::jsonb
    or public.get_public_sapa_main_ranking_edition('men',10000)->'verifiedAt' is not distinct from
      (select receipt->'verifiedAt' from initial_rank_read)
    or jsonb_array_length(public.get_public_sapa_main_ranking_edition('women',10000)->'rows')<>469 then
    raise exception 'A verified same-date correction failed or category publications interfered';
  end if;
end $$;

set local role service_role;
do $$begin
  perform public.publish_sapa_main_ranking_edition('men',date '2026-11-30',1451,pg_temp.rank_scale(1451,6000));
end $$;
reset role;
set local role anon;
do $$
declare snapshot jsonb; slice jsonb; bad_date text;
begin
  snapshot:=public.get_public_sapa_main_ranking_edition('men',10000);
  slice:=public.get_public_sapa_main_ranking_edition('men',1000);
  if snapshot-'rows' is distinct from slice-'rows' or snapshot->'edition' is distinct from '"2026-11-30"'::jsonb
    or snapshot->'sourceCount' is distinct from '1451'::jsonb or jsonb_array_length(snapshot->'rows')<>1451
    or jsonb_array_length(slice->'rows')<>1000 or slice#>'{rows,999}' is distinct from snapshot#>'{rows,999}'
    or snapshot#>'{rows,1000,rank}' is distinct from snapshot#>'{rows,999,rank}'
    or snapshot#>>'{rows,1450,participantId}' is distinct from '7451'
    or public.get_public_sapa_main_ranking_edition('women',1)->'sourceCount' is distinct from '469'::jsonb then
    raise exception 'The public reader dropped rows beyond 1000, reordered ties or changed source metadata';
  end if;
  if public.get_public_sapa_main_ranking_player('men','2026-11-30','R000007451','7451') is distinct from snapshot#>'{rows,1450}'
    or public.get_public_sapa_main_ranking_player('women','2026-11-30','R000004001','4001') is distinct from
      public.get_public_sapa_main_ranking_edition('women',1)#>'{rows,0}'
    or public.get_public_sapa_main_ranking_player('men','2026-11-30','R000004001','4001') is not null
    or public.get_public_sapa_main_ranking_player('men','2026-11-23','R000000001','9223372036854775807') is not null then
    raise exception 'Lookup missed the exact current edition or a player beyond the first thousand';
  end if;
  foreach bad_date in array array['2026-11-3','2026-02-30','0000-01-01','infinity','2026-11-30T00:00:00Z','30/11/2026'] loop
    perform pg_temp.expect_rank_error(format('select public.get_public_sapa_main_ranking_player(''men'',%L,''R000007451'',''7451'')',bad_date),'22023');
  end loop;
  perform pg_temp.expect_rank_error('select public.get_public_sapa_main_ranking_player(''juniors'',''2026-11-30'',''R000007451'',''7451'')','22023');
  perform pg_temp.expect_rank_error('select public.get_public_sapa_main_ranking_player(''men'',''2026-11-30'',''r000007451'',''7451'')','22023');
  perform pg_temp.expect_rank_error('select public.get_public_sapa_main_ranking_player(''men'',''2026-11-30'',''R000007451'',''07451'')','22023');
  perform pg_temp.expect_rank_error('select public.get_public_sapa_main_ranking_player(''men'',''2026-11-30'',''R000007451'',''9223372036854775808'')','22023');
  perform pg_temp.expect_rank_error('select public.get_public_sapa_main_ranking_player(''men'',''2026-11-30'',null,''7451'')','22023');
end $$;
reset role;
set local role service_role;
do $$begin
  perform pg_temp.expect_rank_error('select public.get_public_sapa_main_ranking_player(''men'',''2026-11-30'',''R000007451'',''7451'')','42501');
end $$;
reset role;
\if :{?saved_sapa_cache_fixture}
\i :saved_sapa_cache_fixture
\endif
rollback;
\echo PASS: private SAPA Main edition store, scoped import, and exact public fallback
