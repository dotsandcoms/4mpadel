\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_player_ranking_breakdowns_test'
    or exists(select from pg_tables where schemaname in ('public','private','auth')) then
    raise exception 'Use the empty disposable fourm_native_player_ranking_breakdowns_test database';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;
create extension dblink;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('fixture.uid',true),'')::uuid
$$;
create function auth.email() returns text language sql stable as $$
  select nullif(current_setting('fixture.email',true),'')
$$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.uid() is not null and current_setting('fixture.active',true)='true'
$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email in ('one@fixture.invalid','two@fixture.invalid')
$$;

create table public.players (
  id bigint primary key,name text,approved boolean,account_type text,visible boolean,rankedin_id text
);
create view public.players_public as
  select id,name,approved,account_type from public.players where approved and visible;
insert into public.players values
  (9223372036854775807,'Exact Public Player',true,'player',true,null),
  (2,'Other Public Player',true,'player',true,null),
  (3,'Public Player Without Breakdown',true,'player',true,null),
  (4,'Hidden Player',true,'player',false,null),
  (5,'Public Unranked Player',true,'player',true,null);

create table public.calendar (
  id bigint primary key,event_name text,start_date date,end_date date,rankedin_id text,rankedin_url text,
  is_manual boolean,is_league boolean default false,is_weekly boolean default false,is_quick_event boolean default false,
  is_visible boolean default true,event_status text default 'completed',registration_access text default 'public',
  sanction_status text default 'approved',sapa_status text,cancelled_at timestamptz
);
create table public.tournament_divisions (
  id uuid primary key,event_id bigint not null,name text,is_active boolean default true,cancelled_at timestamptz
);
create table public.draws(id uuid primary key,event_id bigint,division_id uuid,draw_kind text,status text);
create table public.draw_entries(draw_id uuid,player_one_id bigint,player_two_id bigint);
create table public.tournament_finalisations(
  division_id uuid primary key,event_id bigint,fingerprint text,finalised_at timestamptz default now()
);
create table private.native_team_leagues(event_id bigint primary key,state text,pools jsonb,teams jsonb,revision integer default 1);
-- The existing results fingerprint is exercised by the tournament workflow
-- fixture. Here a changed source fingerprint reproduces a reopened result.
create function public.tm_result_fingerprint(p_division uuid) returns text language sql stable as $$
  select case when exists(select from public.draws d where d.division_id=p_division and d.status='completed')
    then 'current' else 'stale' end;
$$;
create function private.public_fixture_timestamp(p_value text)
returns timestamptz language sql immutable strict set search_path='' as $$ select p_value::timestamptz $$;

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../supabase/migrations/20261201153834_serve_verified_team_league_publication.sql
\ir ../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261203072346_native_sapa_main_rankings.sql
\ir ../supabase/migrations/20261203082646_native_circuit_ranking_editions.sql
\ir ../supabase/migrations/20261203104104_native_player_ranking_breakdowns.sql
\ir ../supabase/migrations/20261207065200_preserve_unedited_ranking_breakdowns.sql

insert into public.calendar(id,event_name,start_date,end_date,rankedin_id,is_manual,is_league,sapa_status) values
  (9223372036854775806,'Native Cup',current_date-7,current_date-5,null,true,false,'Gold'),
  (20,'Archived Cup',current_date-8,current_date-6,'3001',false,false,'Major'),
  (30,'Team League',current_date-10,current_date-4,null,true,true,'None'),
  (40,'Future Event',current_date+1,current_date+2,null,true,false,'Bronze'),
  (50,'Wrong Event',current_date-6,current_date-5,null,true,false,'Silver');
insert into public.tournament_divisions(id,event_id,name) values
  ('10000000-0000-0000-0000-000000000001',9223372036854775806,'Open'),
  ('10000000-0000-0000-0000-000000000002',50,'Wrong Class');
insert into public.draws values
  ('20000000-0000-0000-0000-000000000001',9223372036854775806,'10000000-0000-0000-0000-000000000001','main','completed');
insert into public.draw_entries values ('20000000-0000-0000-0000-000000000001',9223372036854775807,null);
insert into public.tournament_finalisations values
  ('10000000-0000-0000-0000-000000000001',9223372036854775806,'current');
insert into private.native_team_leagues values (30,'completed','[]',
  '[{"id":"team-a","players":[{"id":"9223372036854775807","name":"Exact Public Player"}]}]');

with classes as (
  select jsonb_agg(jsonb_build_object('Id',(4000+i)::text,'Name','Archive class '||i,'IsPublished',true,
    'TournamentDraws',jsonb_build_array(jsonb_build_object('Stage',1,'Strength',0)))) classes
  from generate_series(1,9) i
)
insert into private.rankedin_history_records(kind,record_key,event_key,data)
select 'event','published-tournament:3001','tournament:3001',
  jsonb_build_object('version',1,'providerId','3001','classes',classes,
    'winners','[{}]'::jsonb,'draws','[{}]'::jsonb,'matches','[]'::jsonb) from classes;

create function pg_temp.actor(p_id integer,p_active boolean default true)
returns void language plpgsql as $$
begin
  perform set_config('fixture.uid','00000000-0000-0000-0000-00000000000'||p_id,false);
  perform set_config('fixture.email',(array['one','two','host'])[p_id]||'@fixture.invalid',false);
  perform set_config('fixture.active',p_active::text,false);
end $$;
create function pg_temp.expect_error(p_query text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when others then if sqlstate=p_state then return; end if; raise;
  end;
  raise exception 'Expected % for %',p_state,p_query;
end $$;
create function pg_temp.board() returns jsonb language sql as $$
  select '[{"playerId":"9223372036854775807","rank":1,"points":150.25},
    {"playerId":"2","rank":2,"points":13},{"playerId":"3","rank":3,"points":0}]'::jsonb
$$;
create function pg_temp.results() returns jsonb language sql as $$
  select '[
    {"playerId":"9223372036854775807","eventId":"9223372036854775806","divisionId":"10000000-0000-0000-0000-000000000001",
      "points":100.125,"position":" 1st ","counted":true},
    {"playerId":"9223372036854775807","eventId":"20","divisionId":"archive:4001","points":50.125,"position":"9th–16th","counted":true},
    {"playerId":"9223372036854775807","eventId":"30","divisionId":"team:season","points":8,"position":"1","counted":false},
    {"playerId":"2","eventId":"20","divisionId":"archive:4001","points":13,"position":"4th","counted":true}
  ]'::jsonb
$$;
create function pg_temp.review_query(p_rows jsonb,p_category text default 'men') returns text language sql as $$
  select format('select public.review_native_ranking_breakdown(%L,1,%L,%L)',p_category,'Approved source',p_rows)
$$;
create function pg_temp.publish_ranking(p_category text,p_reference text) returns jsonb language plpgsql as $$
declare review jsonb;
begin
  review:=public.review_native_sapa_main_ranking_edition(p_category,current_date-1,p_reference,pg_temp.board());
  return public.publish_native_sapa_main_ranking_edition(p_category,current_date-1,p_reference,pg_temp.board(),review->>'reviewKey');
end $$;

do $$declare actor text; relation text;
begin
  foreach relation in array array['private.native_ranking_breakdown_publications','private.native_ranking_breakdown_rows'] loop
    assert (select relrowsecurity from pg_class where oid=relation::regclass);
    foreach actor in array array['anon','authenticated','service_role'] loop
      assert not has_table_privilege(actor,relation,'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER');
      assert has_function_privilege(actor,'public.get_public_native_ranking_breakdown(text,text,integer)','EXECUTE')=(actor<>'service_role');
      assert has_function_privilege(actor,'public.review_native_ranking_breakdown(text,integer,text,jsonb)','EXECUTE')=(actor='authenticated');
      assert has_function_privilege(actor,'public.publish_native_ranking_breakdown(text,integer,text,jsonb,text)','EXECUTE')=(actor='authenticated');
      assert has_function_privilege(actor,'public.review_native_ranking_breakdown_update(text,integer,text,jsonb)','EXECUTE')=(actor='authenticated');
      assert has_function_privilege(actor,'public.publish_native_ranking_breakdown_update(text,integer,text,jsonb,text)','EXECUTE')=(actor='authenticated');
      assert has_function_privilege(actor,'public.get_admin_native_ranking_breakdown_status(text,integer)','EXECUTE')=(actor='authenticated');
      assert not has_function_privilege(actor,'private.native_breakdown_event(bigint,text,date)','EXECUTE');
      assert not has_function_privilege(actor,'private.publish_native_ranking_breakdown(text,integer,text,jsonb,text,boolean)','EXECUTE');
    end loop;
  end loop;
end $$;

set role authenticated;
select pg_temp.actor(3);
select pg_temp.expect_error(pg_temp.review_query(pg_temp.results()),'42501');
select pg_temp.expect_error('select public.review_native_ranking_breakdown_update(''men'',1,''New evidence'',''[]'')','42501');
select pg_temp.actor(1,false);
select pg_temp.expect_error('select public.get_admin_native_ranking_breakdown_status(''men'',1)','42501');
select pg_temp.actor(1);
select pg_temp.publish_ranking('men','Official national sheet') as national_ranking;
select pg_temp.publish_ranking('broll-men','Official circuit sheet') as circuit_ranking;

do $$
declare review jsonb; zero_rows jsonb;
begin
  assert public.get_admin_native_ranking_breakdown_status('men',1) is null;
  assert public.get_public_native_sapa_main_ranking_edition('men',5)->'revision'='1';
  assert public.get_public_native_circuit_ranking_edition('broll-men',5)->'revision'='1';
  assert public.get_public_native_sapa_main_ranking_player('2')#>'{men,revision}'='1';
  assert public.get_public_native_circuit_ranking_player('2')#>'{broll-men,revision}'='1';
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1) is null;
  review:=public.review_native_ranking_breakdown('men',1,'Approved source',pg_temp.results());
  assert review->'version'='1' and review->'revision'='1' and review->'editionRevision'='1';
  assert review->'playerCount'='2' and review->'rowCount'='4';
  assert review#>>'{rows,0,playerName}'='Exact Public Player';
  assert review#>>'{rows,0,eventName}'='Native Cup' and review#>>'{rows,0,position}'='1';
  assert review#>>'{rows,0,tier}'='Gold' and review#>>'{rows,0,eventType}'='tournament';
  assert review#>>'{rows,0,rankingPoints}'='150.25';
  assert review#>>'{rows,1,source}'='archive' and review#>>'{rows,1,divisionName}'='Archive class 1';
  assert review#>>'{rows,2,eventType}'='team_league' and review#>'{rows,2,tier}'='null';
  assert review#>>'{rows,2,divisionName}'='Season';
  assert not (review#>'{rows,0}' ? 'evidenceKey');

  perform pg_temp.expect_error(pg_temp.review_query(pg_temp.results()||jsonb_build_array(pg_temp.results()->0)),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{0,playerId}','9223372036854775807')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{0,playerId}','"09223372036854775807"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{0,playerId}','"9223372036854775808"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{0,playerId}','"3"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{3,playerId}','"4"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{3,playerId}','"5"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{0,eventId}','"40"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{0,divisionId}','"10000000-0000-0000-0000-000000000002"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{1,divisionId}','"archive:04001"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{1,divisionId}','"archive:9999"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{1,points}','49.5')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{2,counted}','"false"')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{1,points}','-1')),'22023');
  perform pg_temp.expect_error(pg_temp.review_query(jsonb_set(pg_temp.results(),'{0,eventName}','"Client supplied value"')),'22023');

  select jsonb_agg(jsonb_build_object('playerId','3','eventId','20','divisionId','archive:'||(4000+i),
    'points',0,'position','Official placement','counted',true)) into zero_rows from generate_series(1,9) i;
  perform pg_temp.expect_error(pg_temp.review_query(zero_rows),'22023');
  assert public.review_native_ranking_breakdown('broll-men',1,'Approved source',zero_rows)->'rowCount'='9';
end $$;

select public.review_native_ranking_breakdown('men',1,'Approved source',pg_temp.results())->>'reviewKey' first_key \gset
select set_config('fixture.first_key',:'first_key',false);
select pg_temp.actor(2);
select pg_temp.expect_error(
  format('select public.publish_native_ranking_breakdown(%L,1,%L,%L,%L)','men','Approved source',pg_temp.results(),:'first_key'),
  '40001'
);
select pg_temp.actor(1);
select pg_temp.expect_error(
  format('select public.publish_native_ranking_breakdown(%L,1,%L,%L,%L)','men','Changed reference',pg_temp.results(),:'first_key'),
  '40001'
);
reset role;
update public.calendar set event_name='Changed Archive Name' where id=20;
set role authenticated;
select pg_temp.expect_error(
  format('select public.publish_native_ranking_breakdown(%L,1,%L,%L,%L)','men','Approved source',pg_temp.results(),:'first_key'),
  '40001'
);
reset role;
update public.calendar set event_name='Archived Cup' where id=20;
set role authenticated;
do $$declare first_receipt jsonb; repeated jsonb; result jsonb;
begin
  first_receipt:=public.publish_native_ranking_breakdown('men',1,'Approved source',pg_temp.results(),current_setting('fixture.first_key'));
  repeated:=public.publish_native_ranking_breakdown('men',1,' Approved source ',pg_temp.results(),current_setting('fixture.first_key'));
  assert first_receipt=repeated and first_receipt=public.get_admin_native_ranking_breakdown_status('men',1);
  assert first_receipt->'revision'='1';
  result:=public.get_public_native_ranking_breakdown('men','9223372036854775807',1);
  assert result->>'playerId'='9223372036854775807';
  assert result->'rank'='1' and result->'points'='150.25' and jsonb_array_length(result->'rows')=3;
  assert result#>>'{rows,0,eventType}'='team_league';
  assert result#>>'{rows,1,eventId}'='9223372036854775806';
  assert result#>>'{rows,2,eventDate}'=to_char(current_date-6,'YYYY-MM-DD');
  assert not (result ? 'reference' or result#>'{rows,0}' ? 'playerName');
  assert not (result#>'{rows,0}' ? 'evidenceKey');
  assert public.get_public_native_ranking_breakdown('men','3',1) is null;
  assert public.get_public_native_ranking_breakdown('men','02',1) is null;
  assert public.get_public_native_ranking_breakdown('broll-men','9223372036854775807',1) is null;
end $$;
reset role;
update public.players set visible=false where id=9223372036854775807;
set role anon;
do $$begin
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1) is null;
  assert public.get_public_native_ranking_breakdown('men','2',1)->'points'='13';
end $$;
reset role;
update public.players set visible=true where id=9223372036854775807;
update public.calendar set registration_access='code' where id=20;
set role anon;
do $$begin
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1) is null;
  assert public.get_public_native_ranking_breakdown('men','2',1) is null;
end $$;
reset role;
update public.calendar set registration_access='public' where id=20;
update public.calendar set rankedin_id='3001' where id=50;
do $$begin
  assert public.get_public_native_ranking_breakdown('men','2',1) is null;
end $$;
update public.calendar set rankedin_id=null where id=50;
update private.rankedin_history_records set last_seen_at=last_seen_at+interval '1 minute'
  where record_key='published-tournament:3001';
do $$begin
  assert public.get_public_native_ranking_breakdown('men','2',1)->'points'='13';
end $$;
update public.tournament_finalisations set finalised_at=finalised_at+interval '1 minute'
  where event_id=9223372036854775806;
do $$begin
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1) is null;
  assert public.get_public_native_ranking_breakdown('men','2',1)->'points'='13';
end $$;
update public.tournament_finalisations set finalised_at=finalised_at-interval '1 minute'
  where event_id=9223372036854775806;

-- Correct one archived placement without changing the approved ranking total.
set role authenticated;
select public.review_native_ranking_breakdown('men',1,'Correction evidence',
  jsonb_set(pg_temp.results(),'{1,position}','"9th"'))->>'reviewKey' correction_key \gset
select public.review_native_ranking_breakdown('men',1,'Competing correction',pg_temp.results())->>'reviewKey' stale_key \gset
select public.publish_native_ranking_breakdown('men',1,'Correction evidence',
  jsonb_set(pg_temp.results(),'{1,position}','"9th"'),:'correction_key');
select pg_temp.expect_error(
  format('select public.publish_native_ranking_breakdown(%L,1,%L,%L,%L)','men','Competing correction',pg_temp.results(),:'stale_key'),
  '40001'
);
reset role;

-- Independent concurrent reviews share one transaction lock and only the first
-- confirmation can introduce the next version.
select dblink_connect('breakdown_race',format('dbname=%L user=%L port=%L host=%L',
  current_database(),current_user,current_setting('port'),
  trim(split_part(current_setting('unix_socket_directories'),',',1))));
select dblink_exec('breakdown_race','set statement_timeout=''10s''');
select dblink_exec('breakdown_race','set role authenticated');
select dblink_exec('breakdown_race',format('set fixture.uid=%L',current_setting('fixture.uid')));
select dblink_exec('breakdown_race',format('set fixture.email=%L',current_setting('fixture.email')));
select dblink_exec('breakdown_race','set fixture.active=''true''');
select set_config('fixture.race_pid',pid::text,false)
  from dblink('breakdown_race','select pg_backend_pid()') remote(pid integer);
set role authenticated;
select public.review_native_ranking_breakdown('broll-men',1,'First concurrent review',pg_temp.results())->>'reviewKey' first_race_key \gset
select public.review_native_ranking_breakdown('broll-men',1,'Second concurrent review',pg_temp.results())->>'reviewKey' second_race_key \gset
begin;
select public.publish_native_ranking_breakdown('broll-men',1,'First concurrent review',pg_temp.results(),:'first_race_key');
select dblink_send_query('breakdown_race',
  format('select public.publish_native_ranking_breakdown(%L,1,%L,%L,%L)',
    'broll-men','Second concurrent review',pg_temp.results(),:'second_race_key'));
reset role;
do $$declare deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists(select from pg_locks where pid=current_setting('fixture.race_pid')::integer and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy('breakdown_race')=0 then
      raise exception 'The competing confirmation did not wait for the current publication';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;
commit;
select * from dblink_get_result('breakdown_race',false) as attempted(receipt jsonb);
do $$begin
  assert dblink_error_message('breakdown_race') like '%reviewed breakdown changed%';
  assert (select count(*) from private.native_ranking_breakdown_publications where category='broll-men')=1;
  assert public.get_public_native_ranking_breakdown('broll-men','2',1)->'points'='13';
end $$;
select dblink_disconnect('breakdown_race');
do $$begin
  assert (select count(*) from private.native_ranking_breakdown_publications where category='men' and edition_revision=1)=2;
  assert (select placement from private.native_ranking_breakdown_rows where category='men' and edition_revision=1
    and revision=1 and event_id=20 and player_id=9223372036854775807)='9th–16th';
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1)->'revision'='2';
end $$;

-- A partial correction replaces all rows for the listed player and preserves
-- the other player's exact prior evidence in the same edition.
set role authenticated;
do $$declare
  submitted jsonb:=jsonb_set(pg_temp.results()-3-2,'{1,position}','"8th"');
  review jsonb;
  receipt jsonb;
  legacy_review jsonb;
  stale_review jsonb;
begin
  review:=public.review_native_ranking_breakdown_update('men',1,'Player evidence correction',submitted);
  legacy_review:=public.review_native_ranking_breakdown('men',1,'Player evidence correction',submitted);
  stale_review:=public.review_native_ranking_breakdown_update('men',1,'Competing player update',pg_temp.results());
  assert review->'playerCount'='1' and review->'rowCount'='2';
  assert review->'retainedPlayerCount'='1' and review->'retainedRowCount'='1';
  assert review#>>'{rows,1,position}'='8th' and not (review#>'{rows,1}' ? 'evidenceKey');
  perform pg_temp.expect_error(format('select public.publish_native_ranking_breakdown_update(%L,1,%L,%L,%L)',
    'men','Player evidence correction',submitted,legacy_review->>'reviewKey'),'40001');
  receipt:=public.publish_native_ranking_breakdown_update('men',1,'Player evidence correction',submitted,review->>'reviewKey');
  assert receipt->'revision'='3' and receipt->'playerCount'='2' and receipt->'rowCount'='3';
  assert receipt=public.get_admin_native_ranking_breakdown_status('men',1);
  assert receipt=public.publish_native_ranking_breakdown_update('men',1,'Player evidence correction',submitted,review->>'reviewKey');
  perform pg_temp.expect_error(format('select public.publish_native_ranking_breakdown_update(%L,1,%L,%L,%L)',
    'men','Competing player update',pg_temp.results(),stale_review->>'reviewKey'),'40001');
end $$;
reset role;
do $$begin
  assert (select reviewed_event from private.native_ranking_breakdown_rows where category='men' and edition_revision=1
    and revision=2 and player_id=2)=(select reviewed_event from private.native_ranking_breakdown_rows
      where category='men' and edition_revision=1 and revision=3 and player_id=2);
end $$;
set role anon;
do $$declare corrected jsonb; retained jsonb;
begin
  corrected:=public.get_public_native_ranking_breakdown('men','9223372036854775807',1);
  retained:=public.get_public_native_ranking_breakdown('men','2',1);
  assert corrected->'revision'='3' and jsonb_array_length(corrected->'rows')=2;
  assert corrected#>>'{rows,1,position}'='8th';
  assert retained->'revision'='3' and retained->'points'='13' and retained#>>'{rows,0,position}'='4th';
end $$;
reset role;
update public.players set visible=false where id=2;
set role anon;
do $$begin
  assert public.get_public_native_ranking_breakdown('men','2',1) is null;
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1)->'revision'='3';
end $$;
reset role;
update public.players set visible=true where id=2;

set role authenticated;
select pg_temp.publish_ranking('men','New corrected official national sheet');
select pg_temp.expect_error('select public.get_admin_native_ranking_breakdown_status(''men'',1)','40001');
reset role;
set role anon;
do $$begin
  assert public.get_public_native_sapa_main_ranking_edition('men',5)->'revision'='2';
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1) is null;
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',2) is null;
end $$;
reset role;
