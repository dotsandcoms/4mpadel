\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_sapa_main_rankings_test'
    or exists(select from pg_tables where schemaname in ('public','private','auth')) then
    raise exception 'Use the empty disposable fourm_native_sapa_main_rankings_test database';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create extension dblink;
create schema auth;
create schema private;
create function auth.jwt() returns jsonb language sql stable as $$
  select nullif(current_setting('request.jwt.claims',true),'')::jsonb
$$;
create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
create function auth.email() returns text language sql stable as $$select auth.jwt()->>'email'$$;
create table auth.users(id uuid primary key,email text,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);
create function private.permission_actor_active() returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=auth.uid() and u.deleted_at is null and (u.banned_until is null or u.banned_until<now())
      and not coalesce(u.is_anonymous,false) and lower(u.email)=lower(auth.jwt()->>'email')
      and s.id::text=auth.jwt()->>'session_id' and (s.not_after is null or s.not_after>now())
  )
$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email in ('admin-a@fixture.invalid','admin-b@fixture.invalid','expired@fixture.invalid')
$$;
insert into auth.users(id,email) values
  ('00000000-0000-0000-0000-000000000001','admin-a@fixture.invalid'),
  ('00000000-0000-0000-0000-000000000002','admin-b@fixture.invalid'),
  ('00000000-0000-0000-0000-000000000003','host@fixture.invalid'),
  ('00000000-0000-0000-0000-000000000004','expired@fixture.invalid');
insert into auth.sessions(id,user_id,not_after)
select ('10000000-0000-0000-0000-00000000000'||right(id::text,1))::uuid,id,
  case when email like 'expired%' then now()-interval '1 day' end from auth.users;
create table public.players(id bigint primary key,name text,approved boolean,account_type text,publicly_visible boolean,email text);
create view public.players_public as
  select id,name,approved,account_type from public.players where approved and publicly_visible;
insert into public.players values
  (9223372036854775807,' Fixture Alpha ',true,'player',true,'alpha@fixture.invalid'),
  (2,'Fixture Bravo',true,'player',true,'bravo@fixture.invalid'),
  (3,'Fixture Charlie',true,'player',true,'charlie@fixture.invalid'),
  (4,'Fixture Hidden',true,'player',false,'hidden@fixture.invalid'),
  (5,'Fixture Organisation',true,'organisation',true,'org@fixture.invalid'),
  (6,'Fixture Pending',false,'player',true,'pending@fixture.invalid');
insert into public.players select id,'Fixture Player '||id,true,'player',true,id||'@fixture.invalid'
  from generate_series(101,2100) id;
\ir ../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../supabase/migrations/20261203072346_native_sapa_main_rankings.sql

create function pg_temp.actor(p_index integer,p_email text) returns text language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object(
    'sub','00000000-0000-0000-0000-00000000000'||p_index,'email',p_email||'@fixture.invalid',
    'session_id','10000000-0000-0000-0000-00000000000'||p_index)::text,false)
$$;
create function pg_temp.expect_error(p_query text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when others then if sqlstate=p_state then return; end if; raise;
  end;
  raise exception 'Expected % for %',p_state,p_query;
end $$;
create function pg_temp.initial_rows() returns jsonb language sql as $$ select '[
  {"playerId":"9223372036854775807","rank":1,"points":150.25},
  {"playerId":"2","rank":1,"points":150.25},
  {"playerId":"3","rank":7,"points":0}
]'::jsonb $$;
create function pg_temp.imported_rows() returns jsonb language sql as $$ select '[
  {"providerId":"R000000001","participantId":"1","name":"Imported Player","rank":1,"points":175,"change":null}
]'::jsonb $$;
create function pg_temp.full_rows() returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('playerId',id::text,'rank',id-100,'points',3000-id/4.0) order by id)
  from generate_series(101,2100) id
$$;

do $$declare actor text; relation text;
begin
  foreach relation in array array['private.native_sapa_main_ranking_editions','private.native_sapa_main_ranking_rows'] loop
    assert (select relrowsecurity from pg_class where oid=relation::regclass);
  end loop;
  foreach actor in array array['anon','authenticated','service_role'] loop
    foreach relation in array array['private.native_sapa_main_ranking_editions','private.native_sapa_main_ranking_rows',
        'private.native_sapa_main_public_players'] loop
      assert not has_table_privilege(actor,relation,'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER');
    end loop;
    assert has_function_privilege(actor,'public.get_admin_native_sapa_main_status()','EXECUTE')=(actor='authenticated');
    assert has_function_privilege(actor,'public.review_native_sapa_main_ranking_edition(text,date,text,jsonb)','EXECUTE')=(actor='authenticated');
    assert has_function_privilege(actor,'public.publish_native_sapa_main_ranking_edition(text,date,text,jsonb,text)','EXECUTE')=(actor='authenticated');
    assert has_function_privilege(actor,'public.get_public_native_sapa_main_ranking_edition(text,integer)','EXECUTE')=(actor<>'service_role');
    assert has_function_privilege(actor,'public.get_public_native_sapa_main_ranking_player(text)','EXECUTE')=(actor<>'service_role');
    assert not has_function_privilege(actor,'private.require_native_sapa_main_admin()','EXECUTE');
  end loop;
end $$;

set role service_role;
select public.publish_sapa_main_ranking_edition('men',current_date-5,1,pg_temp.imported_rows());
reset role;
set role anon;
do $$begin
  assert public.get_public_native_sapa_main_ranking_edition('men',40) is null;
  assert public.get_public_sapa_main_ranking_edition('men',40)->'sourceCount'='1';
  assert public.get_public_native_sapa_main_ranking_player('2')='{"men":null,"women":null}'::jsonb;
  perform pg_temp.expect_error($q$select public.get_admin_native_sapa_main_status()$q$,'42501');
  perform pg_temp.expect_error($q$select public.get_public_native_sapa_main_ranking_edition('men',10001)$q$,'22023');
  perform pg_temp.expect_error($q$select public.get_public_native_sapa_main_ranking_player('02')$q$,'22023');
  perform pg_temp.expect_error($q$select public.get_public_native_sapa_main_ranking_player('9223372036854775808')$q$,'22023');
end $$;
reset role;

set role authenticated;
do $$declare denied record;
begin
  for denied in select * from (values(3,'host'),(4,'expired'),(3,'admin-a')) as actors(id,email) loop
    perform pg_temp.actor(denied.id,denied.email);
    perform pg_temp.expect_error($q$select public.get_admin_native_sapa_main_status()$q$,'42501');
    perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('men',current_date-2,'Fixture',pg_temp.initial_rows())$q$,'42501');
    perform pg_temp.expect_error($q$select public.publish_native_sapa_main_ranking_edition('men',current_date-2,'Fixture',pg_temp.initial_rows(),repeat('a',64))$q$,'42501');
  end loop;
end $$;
select pg_temp.actor(1,'admin-a');
do $$declare candidate jsonb; invalid jsonb; original jsonb:=pg_temp.initial_rows();
begin
  assert public.get_admin_native_sapa_main_status()='{"men":null,"women":null}'::jsonb;
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('men',current_date-6,'Fixture',pg_temp.initial_rows())$q$,'40001');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('men',current_date+2,'Fixture',pg_temp.initial_rows())$q$,'22023');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('men','infinity','Fixture',pg_temp.initial_rows())$q$,'22023');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('men',current_date-2,'  ',pg_temp.initial_rows())$q$,'22023');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('men',current_date-2,repeat('x',201),pg_temp.initial_rows())$q$,'22023');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('men',current_date-2,E'private\ntext',pg_temp.initial_rows())$q$,'22023');
  foreach invalid in array array['[]'::jsonb,'{}'::jsonb,'[null,3,{}]'::jsonb,
    original#-'{0,points}',jsonb_set(original,'{0,unexpected}','true'),jsonb_set(original,'{0,playerId}','"2"'),
    jsonb_set(original,'{0,playerId}','"4"'),jsonb_set(original,'{0,playerId}','"5"'),
    jsonb_set(original,'{0,playerId}','"6"'),jsonb_set(original,'{0,playerId}','"7"'),
    jsonb_set(original,'{0,playerId}','"02"'),jsonb_set(original,'{0,playerId}','2'),
    jsonb_set(original,'{0,playerId}','"9223372036854775808"'),jsonb_set(original,'{0,rank}','2'),
    jsonb_set(original,'{1,rank}','8'),jsonb_set(original,'{1,rank}','1.6'),jsonb_set(original,'{2,rank}','2147483648'),
    jsonb_set(original,'{2,points}','-0.1'),jsonb_set(original,'{2,points}','"0"'),jsonb_set(original,'{2,points}','1e309')
  ] loop
    perform pg_temp.expect_error(format('select public.review_native_sapa_main_ranking_edition(''men'',current_date-2,''Fixture'',%L)',invalid),'22023');
  end loop;
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('men',current_date-2,'Fixture',
    (select jsonb_agg(1) from generate_series(1,10001)))$q$,'22023');
  candidate:=public.review_native_sapa_main_ranking_edition('men',current_date-2,'  Signed SAPA sheet 001  ',original);
  assert candidate->>'revision'='0' and candidate->>'reference'='Signed SAPA sheet 001' and candidate->>'sourceCount'='3';
  assert candidate#>'{rows,0}'='{"playerId":"9223372036854775807","name":"Fixture Alpha","rank":1,"points":150.25,"change":null}'::jsonb;
  assert candidate#>'{rows,1,rank}'='1' and candidate#>'{rows,2,rank}'='7';
  assert public.get_public_native_sapa_main_ranking_edition('men',40) is null;
  perform set_config('fixture.first_review',candidate->>'reviewKey',false);
  perform pg_temp.expect_error(format('select public.publish_native_sapa_main_ranking_edition(''men'',current_date-2,''Other'',pg_temp.initial_rows(),%L)',
    candidate->>'reviewKey'),'40001');
  perform pg_temp.actor(2,'admin-b');
  perform pg_temp.expect_error(format('select public.publish_native_sapa_main_ranking_edition(''men'',current_date-2,''Signed SAPA sheet 001'',pg_temp.initial_rows(),%L)',
    candidate->>'reviewKey'),'40001');
end $$;
reset role;

update public.players set name='Fixture Alpha corrected' where id=9223372036854775807;
set role authenticated;
select pg_temp.actor(1,'admin-a');
do $$declare candidate jsonb; receipt jsonb; new_rows jsonb;
begin
  perform pg_temp.expect_error($q$select public.publish_native_sapa_main_ranking_edition('men',current_date-2,
    'Signed SAPA sheet 001',pg_temp.initial_rows(),current_setting('fixture.first_review'))$q$,'40001');
  candidate:=public.review_native_sapa_main_ranking_edition('men',current_date-2,'Signed SAPA sheet 001',pg_temp.initial_rows());
  receipt:=public.publish_native_sapa_main_ranking_edition('men',current_date-2,'Signed SAPA sheet 001',pg_temp.initial_rows(),candidate->>'reviewKey');
  assert receipt->>'revision'='1' and receipt->>'sourceCount'='3';
  assert receipt->>'publishedAt' ~ 'Z$';
  assert receipt=public.get_admin_native_sapa_main_status()->'men';
  assert receipt=public.publish_native_sapa_main_ranking_edition('men',current_date-2,'Signed SAPA sheet 001',pg_temp.initial_rows(),candidate->>'reviewKey');
  new_rows:='[{"playerId":"3","rank":1,"points":170.5},{"playerId":"101","rank":2,"points":165},
    {"playerId":"9223372036854775807","rank":3,"points":150.25}]';
  candidate:=public.review_native_sapa_main_ranking_edition('men',current_date-1,'Signed SAPA sheet 002',new_rows);
  assert candidate->>'revision'='1' and candidate#>'{rows,0,change}'='6' and candidate#>'{rows,1,change}'='null'
    and candidate#>'{rows,2,change}'='-2';
  receipt:=public.publish_native_sapa_main_ranking_edition('men',current_date-1,'Signed SAPA sheet 002',new_rows,candidate->>'reviewKey');
  assert receipt->>'revision'='2';
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('men',current_date-2,'old',pg_temp.initial_rows())$q$,'40001');
end $$;
reset role;

set role service_role;
select public.publish_sapa_main_ranking_edition('men',current_date,1,pg_temp.imported_rows());
reset role;
set role anon;
do $$declare result jsonb:=public.get_public_native_sapa_main_ranking_edition('men',1);
begin
  assert result->>'edition'=to_char(current_date-1,'YYYY-MM-DD') and result->>'sourceCount'='3'
    and result->>'verifiedAt' ~ 'Z$' and jsonb_array_length(result->'rows')=1;
  assert result#>'{rows,0}'='{"playerId":"3","name":"Fixture Charlie","rank":1,"points":170.5,"change":6}'::jsonb;
  assert public.get_public_native_sapa_main_ranking_player('3')#>'{men,row}'=result#>'{rows,0}';
  assert public.get_public_native_sapa_main_ranking_player('2')#>'{men,row}'='null';
  assert public.get_public_native_sapa_main_ranking_player('3')->'women'='null';
  assert public.get_public_sapa_main_ranking_edition('men',40)->>'edition'=to_char(current_date,'YYYY-MM-DD');
end $$;
reset role;
update public.players set publicly_visible=false where id=3;
update public.players set name='Fixture new public name' where id=101;
set role anon;
do $$declare result jsonb:=public.get_public_native_sapa_main_ranking_edition('men',1);
begin
  assert result->>'sourceCount'='2' and result#>'{rows,0,rank}'='2' and result#>>'{rows,0,name}'='Fixture new public name';
  assert public.get_public_native_sapa_main_ranking_player('3')#>'{men,row}'='null';
end $$;
reset role;
update public.players set publicly_visible=false where id in (101,9223372036854775807);
set role anon;
do $$declare result jsonb:=public.get_public_native_sapa_main_ranking_edition('men',40);
begin
  assert result->>'sourceCount'='0' and result->'rows'='[]';
  assert public.get_public_native_sapa_main_ranking_player('101')#>'{men,row}'='null';
end $$;
reset role;
do $$begin
  assert (select count(*) from private.native_sapa_main_ranking_editions where category='men')=2;
  assert (select reviewed_name from private.native_sapa_main_ranking_rows where category='men' and revision=1 and position=1)
    ='Fixture Alpha corrected';
end $$;
update public.players set publicly_visible=true where id in (3,101,9223372036854775807);

create temporary table native_sapa_race as
select format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,current_setting('port'),
  trim(split_part(current_setting('unix_socket_directories'),',',1))) connection;
select dblink_connect('native_sapa_race',(select connection from native_sapa_race));
select dblink_exec('native_sapa_race','set statement_timeout=''10s''');
select dblink_exec('native_sapa_race','set role authenticated');
select dblink_exec('native_sapa_race',format('set request.jwt.claims=%L',pg_temp.actor(1,'admin-a')));
select set_config('fixture.race_pid',pid::text,false) from dblink('native_sapa_race','select pg_backend_pid()') remote(pid integer);
create function pg_temp.wait_for_ranking_lock() returns void language plpgsql as $$
declare deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists (select from pg_locks where pid=current_setting('fixture.race_pid')::integer and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy('native_sapa_race')=0 then
      raise exception 'The competing ranking publication did not wait for the current write';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;

set role authenticated;
-- A first 4M edition may be historical when no newer source exists.
select set_config('fixture.import_review',public.review_native_sapa_main_ranking_edition('women',date '2000-01-01','Older first choice',
  pg_temp.initial_rows())->>'reviewKey',false);
reset role;
begin;
set local role service_role;
select public.publish_sapa_main_ranking_edition('women',date '2001-01-01',1,pg_temp.imported_rows());
reset role;
select dblink_send_query('native_sapa_race',format($query$
  do $$begin
    perform public.publish_native_sapa_main_ranking_edition('women',date '2000-01-01','Older first choice',%L,%L);
    raise exception 'An older first snapshot survived a competing imported edition';
  exception when serialization_failure then null;
  end $$;
$query$,pg_temp.initial_rows(),current_setting('fixture.import_review')));
select pg_temp.wait_for_ranking_lock();
commit;
select * from dblink_get_result('native_sapa_race') remote(result text);
select * from dblink_get_result('native_sapa_race') remote(result text);

set role authenticated;
select set_config('fixture.women_a',public.review_native_sapa_main_ranking_edition('women',date '2001-01-01','Full edition',
  pg_temp.full_rows())->>'reviewKey',false);
select set_config('fixture.women_b',public.review_native_sapa_main_ranking_edition('women',date '2001-01-01','Another review',
  pg_temp.initial_rows())->>'reviewKey',false);
reset role;
begin;
set local role authenticated;
select public.publish_native_sapa_main_ranking_edition('women',date '2001-01-01','Full edition',
  pg_temp.full_rows(),current_setting('fixture.women_a'));
reset role;
select dblink_send_query('native_sapa_race',format($query$
  do $$begin
    perform public.publish_native_sapa_main_ranking_edition('women',date '2001-01-01','Another review',%L,%L);
    raise exception 'Two incompatible reviews could publish from the same category revision';
  exception when serialization_failure then null;
  end $$;
$query$,pg_temp.initial_rows(),current_setting('fixture.women_b')));
select pg_temp.wait_for_ranking_lock();
commit;
select * from dblink_get_result('native_sapa_race') remote(result text);
select * from dblink_get_result('native_sapa_race') remote(result text);
select dblink_disconnect('native_sapa_race');

set role anon;
do $$declare result jsonb:=public.get_public_native_sapa_main_ranking_edition('women',40);
begin
  assert result->>'sourceCount'='2000' and result->>'edition'='2001-01-01';
  assert jsonb_array_length(result->'rows')=40 and result#>'{rows,39,rank}'='40';
  assert public.get_public_native_sapa_main_ranking_edition('women',10000)#>'{rows,1999,rank}'='2000';
  assert public.get_public_native_sapa_main_ranking_player('2100')#>'{women,row,rank}'='2000';
end $$;
reset role;
do $$begin
  assert (select count(*) from private.native_sapa_main_ranking_editions where category='women')=1;
  assert (select count(*) from private.native_sapa_main_ranking_rows where category='women')=2000;
end $$;

set role authenticated;
do $$declare candidate jsonb; receipt jsonb; corrected_rows jsonb:=jsonb_set(pg_temp.full_rows(),'{0,points}','3001.75');
begin
  candidate:=public.review_native_sapa_main_ranking_edition('women',date '2001-01-01','Signed SAPA correction',corrected_rows);
  assert candidate->>'revision'='1' and candidate#>'{rows,0,change}'='0';
  receipt:=public.publish_native_sapa_main_ranking_edition('women',date '2001-01-01','Signed SAPA correction',corrected_rows,candidate->>'reviewKey');
  assert receipt->>'revision'='2' and receipt->>'edition'='2001-01-01';
  candidate:=public.review_native_sapa_main_ranking_edition('women',date '2001-01-01','Signed SAPA correction',corrected_rows);
  assert public.publish_native_sapa_main_ranking_edition('women',date '2001-01-01','Signed SAPA correction',corrected_rows,candidate->>'reviewKey')=receipt;
end $$;
reset role;
do $$begin
  assert (select points from private.native_sapa_main_ranking_rows where category='women' and revision=1 and position=1)=2974.75;
  assert public.get_public_native_sapa_main_ranking_player('101')#>'{women,row,points}'='3001.75';
  assert (select count(*) from private.native_sapa_main_ranking_editions where category='women')=2;
end $$;
select 'Native SAPA Main review, publication, permissions, privacy and concurrency checks passed' as result;
