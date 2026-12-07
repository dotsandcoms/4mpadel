\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_verified_player_ranking_results_test'
    or exists(select 1 from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use the empty disposable fourm_verified_player_ranking_results_test database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create table public.players(id bigint primary key,approved boolean,account_type text,rankedin_id text,listed boolean);
create view public.players_public as select id, approved, account_type, 'Player ' || id as name from public.players where approved and listed;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid
$$;
create function auth.email() returns text language sql stable as $$ select 'operator@example.invalid'::text $$;
create function public.is_super_admin(text) returns boolean language sql stable as $$
  select $1 = 'operator@example.invalid' and current_setting('fixture.admin', true) = 'true'
$$;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
create function private.permission_actor_active() returns boolean language sql stable as $$
  select current_setting('fixture.active', true) = 'true'
$$;
\ir ../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../supabase/migrations/20261202140000_serve_verified_player_ranking_results.sql
\ir ../supabase/migrations/20261203072346_native_sapa_main_rankings.sql
\ir ../supabase/migrations/20261207064043_admin_sapa_ranking_archive_coverage.sql

insert into public.players values
  (1,true,'player',' r000000001 ',true),
  (2,false,'player','R000000001',false),
  (3,true,'player','R000000003',false),
  (4,true,'player','R000000004',true),
  (5,true,'player',' r000000004 ',false),
  (6,true,'player','R000000006',true),
  (7,true,'coach','R000000007',true);

create function pg_temp.ranking_history(
  p_provider text,p_person text,p_date text,p_rank integer default 1,p_points numeric default 120.75,
  p_org text default '15809',p_age integer default 82,p_type integer default 3
) returns jsonb language sql as $$
  select jsonb_build_object('publication',jsonb_build_object(
    'version',1,'coverage','complete-provider-feed','providerId',p_provider,'participantId',p_person,
    'organisationId',p_org,'ageGroup',p_age,'rankingType',p_type,'edition',p_date,'rank',p_rank,'points',p_points,
    'bestCount',1,'allCount',3,'privateMemo','synthetic-only',
    'best8',jsonb_set('[{"date":"2026-10-07","name":"Autumn Open","class":"Men Open","place":"2","event_type":"tournament",
      "points":120.75,"eventId":"920","internal":"synthetic-only"}]'::jsonb,'{0,points}',to_jsonb(p_points)),
    'allResults',jsonb_set('[{"date":"2026-10-07","name":"Autumn Open","class":"Men Open","place":"2","event_type":"tournament","points":120.75,"eventId":"920"},
      {"date":"2026-09-01","name":"Autumn League","class":"","place":"","event_type":"team league","points":0,"privateCode":"synthetic-only"},
      {"date":"2026-09-01","name":"Autumn League","class":"","place":"","event_type":"team league","points":0}]'::jsonb,'{0,points}',to_jsonb(p_points))
  ))
$$;

insert into private.rankedin_history_records(kind,record_key,data,last_seen_at) values
  ('ranking','published-player-points:R000000001:9223372036854775807:82:2026-11-23',
    pg_temp.ranking_history('R000000001','9223372036854775807','2026-11-23'),now()+interval '1 day'),
  ('ranking','published-player-points:R000000001:9223372036854775807:82:2026-11-30',
    pg_temp.ranking_history('R000000001','9223372036854775807','2026-11-30',2,130.5),now()),
  ('ranking','published-player-points:R000000001:9223372036854775807:82:9999-12-31',
    pg_temp.ranking_history('R000000001','9223372036854775807','9999-12-31'),now()),
  ('ranking','published-player-points:R000000002:2:82:2026-11-23',
    pg_temp.ranking_history('R000000002','2','2026-11-23',2),now()),
  ('ranking','published-player-points:R000000003:3:82:2026-11-23',
    pg_temp.ranking_history('R000000003','3','2026-11-23',3),now()),
  ('ranking','published-player-points:R000000004:4:82:2026-11-23',
    pg_temp.ranking_history('R000000004','4','2026-11-23',4),now()),
  ('ranking','published-player-points:R000000006:6:82:2026-11-23',
    pg_temp.ranking_history('R000000006','6','2026-11-23',1,2,'16317'),now()),
  ('ranking','published-player-points:R000000007:7:82:2026-11-23',
    pg_temp.ranking_history('R000000007','7','2026-11-23'),now()),
  ('ranking_result','published-player-points:R000000008:8:82:2026-11-23',
    pg_temp.ranking_history('R000000008','8','2026-11-23',5),now()),
  ('ranking','published-player-points:R000000009:9:82:2026-11-23',
    pg_temp.ranking_history('R000000009','9','2026-11-23',6,999.5),now()),
  ('ranking','published-player-points:R000000012:12:83:2026-11-23',
    pg_temp.ranking_history('R000000012','12','2026-11-23',1,120.75,'15809',83,4),now());

select public.publish_sapa_main_ranking_edition('men',date '2026-11-23',6,'[
  {"providerId":"R000000001","participantId":"9223372036854775807","name":"One","rank":1,"points":120.75,"change":null},
  {"providerId":"R000000002","participantId":"2","name":"Two","rank":2,"points":120.75,"change":null},
  {"providerId":"R000000003","participantId":"3","name":"Three","rank":3,"points":120.75,"change":null},
  {"providerId":"R000000004","participantId":"4","name":"Four","rank":4,"points":120.75,"change":null},
  {"providerId":"R000000008","participantId":"8","name":"Eight","rank":5,"points":120.75,"change":null},
  {"providerId":"R000000009","participantId":"9","name":"Nine","rank":6,"points":120.75,"change":null}
]');
select public.publish_sapa_main_ranking_edition('women',date '2026-11-23',1,'[
  {"providerId":"R000000012","participantId":"12","name":"Twelve","rank":1,"points":120.75,"change":null}
]');

insert into private.rankedin_history_jobs(job_key,kind,args,completed_at,issue) values
  ('points:published-sapa:R000000008:8:82','points',
    '{"provider_id":"R000000008","participant_id":"8","age_group":82,"ranking_id":"15809","edition":"2026-11-23","rank":5,"points":120.75}',null,null),
  ('points:published-sapa:R000000009:9:82','points',
    '{"provider_id":"R000000009","participant_id":"9","age_group":82,"ranking_id":"15809","edition":"2026-11-23","rank":6,"points":120.75}',now(),'player_points_publication_unverified');

do $$begin
  assert not has_function_privilege('anon','public.review_admin_sapa_ranking_archive_coverage(text,text,integer,timestamptz)','execute');
  assert not has_function_privilege('service_role','public.review_admin_sapa_ranking_archive_coverage(text,text,integer,timestamptz)','execute');
  assert has_function_privilege('authenticated','public.review_admin_sapa_ranking_archive_coverage(text,text,integer,timestamptz)','execute');
end $$;
set local role authenticated;
do $$begin
  perform public.review_admin_sapa_ranking_archive_coverage('men');
  raise exception 'A signed-in account without current platform authority received the archive report';
exception when insufficient_privilege then null;
end $$;
set local fixture.admin = 'true';
set local fixture.active = 'true';
do $$
declare report jsonb; searched jsonb;
begin
  report := public.review_admin_sapa_ranking_archive_coverage('men');
  assert report->>'edition' = '2026-11-23' and report->'sourceCount' = '6'::jsonb;
  assert jsonb_path_query_array(report, '$.rows[*].status') =
    '["verified","verified","hidden_profile","shared_link","queued","needs_evidence"]'::jsonb;
  assert report#>'{rows,0,resultCount}' = '3'::jsonb and report#>'{rows,5,resultCount}' = 'null'::jsonb;
  assert not report::text like '%synthetic-only%' and not report::text like '%participantId%';
  searched := public.review_admin_sapa_ranking_archive_coverage('men', 'r000000009', 1, (report->>'verifiedAt')::timestamptz);
  assert searched->>'total' = '1' and searched#>>'{rows,0,providerId}' = 'R000000009';
  assert public.review_admin_sapa_ranking_archive_coverage('women', 'tWeLve')->>'total' = '1';
  assert public.review_admin_sapa_ranking_archive_coverage('men', null, 2)->'rows' = '[]'::jsonb;
  begin
    perform public.review_admin_sapa_ranking_archive_coverage('men', null, 1, '2026-01-01T10:00:00Z');
    raise exception 'An outdated edition was accepted';
  exception when serialization_failure then null;
  end;
end $$;
reset role;

do $$begin
  if has_table_privilege('anon','private.rankedin_history_records','SELECT')
    or has_table_privilege('authenticated','private.rankedin_history_records','SELECT')
    or has_function_privilege('anon','private.public_player_ranking_result_rows(jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.verified_rankedin_ranking_date(text)','EXECUTE')
    or has_function_privilege('service_role','public.get_public_player_ranking_results(text,text,text,integer,integer,bigint)','EXECUTE')
    or not has_function_privilege('anon','public.get_public_player_ranking_results(text,text,text,integer,integer,bigint)','EXECUTE')
    or not has_function_privilege('authenticated','public.get_public_player_ranking_results(text,text,text,integer,integer,bigint)','EXECUTE') then
    raise exception 'Ranking results API privilege regression';
  end if;
end $$;

set local role anon;
set local datestyle='SQL, DMY';
do $$
declare linked jsonb; raw jsonb;
begin
  linked:=public.get_public_player_ranking_results('R000000001','9223372036854775807','15809',82,3,1);
  raw:=public.get_public_player_ranking_results('R000000001','9223372036854775807','15809',82,3);
  if linked->>'edition' is distinct from '2026-11-30' or linked->'points' is distinct from '130.5'::jsonb
    or raw->>'edition' is distinct from '2026-11-23' or raw->'points' is distinct from '120.75'::jsonb
    or raw->'bestCount' is distinct from '1'::jsonb or raw->'allCount' is distinct from '3'::jsonb
    or raw#>'{allResults,1}' is distinct from '{"date":"2026-09-01","name":"Autumn League","class":"","place":"","event_type":"team league","points":0}'::jsonb
    or raw#>'{allResults,1}' is distinct from raw#>'{allResults,2}'
    or linked#>>'{best8,0,eventId}' is distinct from '920' or linked::text like '%synthetic-only%'
    or linked ? 'privateMemo' then
    raise exception 'Exact public profile or leaderboard lookup lost order, zero awards, scope or projection';
  end if;
  if public.get_public_player_ranking_results('R000000002','2','15809',82,3) is null
    or public.get_public_player_ranking_results('R000000012','12','15809',83,4) is null
    or public.get_public_player_ranking_results('R000000006','6','16317',82,3,6)->>'organisationId' is distinct from '16317'
    or public.get_public_player_ranking_results('R000000006','6','16317',82,3) is not null
    or public.get_public_player_ranking_results('R000000012','12','15809',83,3) is not null
    or public.get_public_player_ranking_results('R000000002','3','15809',82,3) is not null
    or public.get_public_player_ranking_results('R000000003','3','15809',82,3) is not null
    or public.get_public_player_ranking_results('R000000003','3','15809',82,3,3) is not null
    or public.get_public_player_ranking_results('R000000004','4','15809',82,3) is not null
    or public.get_public_player_ranking_results('R000000004','4','15809',82,3,4) is not null
    or public.get_public_player_ranking_results('R000000007','7','15809',82,3,7) is not null
    or public.get_public_player_ranking_results('R000000008','8','15809',82,3) is not null
    or public.get_public_player_ranking_results('R000000009','9','15809',82,3) is not null
    or public.get_public_player_ranking_results('R000000001','9223372036854775807','15809',82,3,2) is not null
    or public.get_public_player_ranking_results('R000000001','9223372036854775808','15809',82,3,1) is not null
    or public.get_public_player_ranking_results('R000000001','9223372036854775807','15809',82,0,1) is not null
    or public.get_public_player_ranking_results('r000000001','9223372036854775807','15809',82,3,1) is not null then
    raise exception 'Permission, exact scope, current cohort validation or source kind failed';
  end if;
end $$;
reset role;

do $$
declare valid jsonb:=pg_temp.ranking_history('R000000002','2','2026-11-23',2); bad jsonb;
begin
  foreach bad in array array[
    jsonb_set(valid,'{publication,allCount}','4'),jsonb_set(valid,'{publication,bestCount}','0'),
    jsonb_set(valid,'{publication,providerId}','"R000000003"'),jsonb_set(valid,'{publication,participantId}','2'),
    jsonb_set(valid,'{publication,organisationId}','"16317"'),jsonb_set(valid,'{publication,rankingType}','4'),
    jsonb_set(valid,'{publication,ageGroup}','83'),jsonb_set(valid,'{publication,edition}','"2026-11-24"'),
    jsonb_set(valid,'{publication,coverage}','"partially-captured"'),jsonb_set(valid,'{publication,version}','2'),
    jsonb_set(valid,'{publication,allResults,0,date}','"2026-02-30"'),
    jsonb_set(valid,'{publication,allResults,2,event_type}','"club league"'),
    jsonb_set(valid,'{publication,allResults,2,points}','"0"'),
    jsonb_set(valid,'{publication,allResults,0,eventId}','920'),
    jsonb_set(valid,'{publication,best8,0,place}','"3"'),
    jsonb_set(jsonb_set(valid,'{publication,best8,0,points}','119'),'{publication,allResults,0,points}','119'),
    jsonb_set(jsonb_set(valid,'{publication,bestCount}','2'),'{publication,best8}',
      jsonb_build_array(valid#>'{publication,best8,0}',valid#>'{publication,best8,0}'))
  ] loop
    update private.rankedin_history_records set data=bad
      where kind='ranking' and record_key='published-player-points:R000000002:2:82:2026-11-23';
    if public.get_public_player_ranking_results('R000000002','2','15809',82,3) is not null then
      raise exception 'Incomplete, foreign or malformed publication was disclosed: %',bad;
    end if;
  end loop;
  update private.rankedin_history_records set data=jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(valid,
    '{publication,bestCount}','0'),'{publication,allCount}','0'),'{publication,best8}','[]'),'{publication,allResults}','[]'),
    '{publication,points}','0')
    where kind='ranking' and record_key='published-player-points:R000000002:2:82:2026-11-23';
  perform public.publish_sapa_main_ranking_edition('men',date '2026-11-23',6,
    (select jsonb_set(ranking_rows,'{1,points}','0') from private.sapa_main_ranking_editions where category='men'));
  if public.get_public_player_ranking_results('R000000002','2','15809',82,3)->'allResults' is distinct from '[]'::jsonb then
    raise exception 'A completely verified empty history was lost';
  end if;
end $$;

update public.players set listed=false where id=1;
set local role authenticated;
do $$begin
  if public.get_public_player_ranking_results('R000000001','9223372036854775807','15809',82,3,1) is not null
    or public.get_public_player_ranking_results('R000000001','9223372036854775807','15809',82,3) is not null then
    raise exception 'Profile visibility change did not revoke linked and raw archived access';
  end if;
end $$;
rollback;
