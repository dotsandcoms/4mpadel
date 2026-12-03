\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_native_circuit_ranking_editions_test'
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') then
    raise exception 'Use the empty disposable fourm_native_circuit_ranking_editions_test database.';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create extension dblink;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.actor',true),'')::uuid$$;
create function auth.email() returns text language sql stable as $$select current_setting('fixture.email',true)$$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() in ('admin-a@fixture.invalid','admin-b@fixture.invalid','host@fixture.invalid')
$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email in ('admin-a@fixture.invalid','admin-b@fixture.invalid','expired@fixture.invalid')
$$;
create table public.players(id bigint primary key,name text,approved boolean,account_type text,publicly_visible boolean,email text);
create view public.players_public as select id,name,approved,account_type from public.players where approved and publicly_visible;
create table public.rankedin_cache(url text primary key,payload jsonb,updated_at timestamptz default now());
insert into public.rankedin_cache(url,payload) values('fixture:legacy-circuit-cache','{"Payload":[{"Name":"Fixture Imported Profile"}]}');
insert into public.players values
  (9223372036854775807,'Exact Alpha',true,'player',true,'alpha@fixture.invalid'),
  (2,'Exact Bravo',true,'player',true,'bravo@fixture.invalid'),
  (3,'Exact Charlie',true,'player',true,'charlie@fixture.invalid'),
  (4,'Hidden Player',true,'player',false,'hidden@fixture.invalid');

\ir ../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../supabase/migrations/20261203072346_native_sapa_main_rankings.sql

create function pg_temp.actor(p_index integer,p_email text) returns void language plpgsql as $$
begin
  perform set_config('fixture.actor',coalesce('93000000-0000-4000-8000-00000000000'||p_index,''),false);
  perform set_config('fixture.email',p_email||'@fixture.invalid',false);
end $$;
create function pg_temp.categories() returns text[] language sql immutable as $$
  select array['broll-men','broll-women','grand-tour-men-35','grand-tour-men-40','grand-tour-men-45','grand-tour-men-50','grand-tour-men-55']
$$;
create function pg_temp.rows() returns jsonb language sql immutable as $$select '[
  {"playerId":"9223372036854775807","rank":1,"points":150.23456},
  {"playerId":"2","rank":1,"points":150.23456},
  {"playerId":"3","rank":3,"points":40}
]'::jsonb$$;
create function pg_temp.imported() returns jsonb language sql immutable as $$select '[
  {"providerId":"R000000001","participantId":"99","name":"Imported Snapshot","rank":1,"points":170,"change":null}
]'::jsonb$$;
create function pg_temp.expect_error(p_query text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when others then if sqlstate=p_state then return; end if; raise;
  end;
  raise exception 'Expected % from %',p_state,p_query;
end $$;

set role service_role;
select public.publish_sapa_main_ranking_edition('men',current_date-4,1,pg_temp.imported());
select public.publish_sapa_main_ranking_edition('women',current_date-2,1,pg_temp.imported());
reset role;
set role authenticated;
select pg_temp.actor(1,'admin-a');
do $$declare review jsonb;
begin
  review:=public.review_native_sapa_main_ranking_edition('men',current_date-3,'SAPA native fixture',pg_temp.rows());
  perform public.publish_native_sapa_main_ranking_edition('men',current_date-3,'SAPA native fixture',pg_temp.rows(),review->>'reviewKey');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('broll-men',current_date-2,'No circuit support yet',pg_temp.rows())$q$,'22023');
end $$;
reset role;
create temporary table prior_native as select * from private.native_sapa_main_ranking_editions;
create temporary table prior_source as select * from private.sapa_main_ranking_editions;
create temporary table prior_cache as select * from public.rankedin_cache;

\ir ../supabase/migrations/20261203082646_native_circuit_ranking_editions.sql

do $$declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert has_function_privilege(role_name,'public.get_public_native_circuit_ranking_edition(text,integer)','EXECUTE')=(role_name<>'service_role');
    assert has_function_privilege(role_name,'public.get_public_native_circuit_ranking_player(text)','EXECUTE')=(role_name<>'service_role');
    assert not has_function_privilege(role_name,'private.native_ranking_player_editions(text,text[])','EXECUTE');
    assert not has_table_privilege(role_name,'private.native_sapa_main_ranking_editions','SELECT, INSERT, UPDATE, DELETE');
    assert not has_table_privilege(role_name,'private.native_sapa_main_ranking_rows','SELECT, INSERT, UPDATE, DELETE');
  end loop;
end $$;
set role anon;
do $$begin
  assert public.get_public_native_circuit_ranking_edition('broll-men',40) is null;
  assert (select array_agg(key order by key) from jsonb_object_keys(public.get_public_native_circuit_ranking_player('2')) key)
    =(select array_agg(c order by c) from unnest(pg_temp.categories()) c);
  assert not exists(select from jsonb_each(public.get_public_native_circuit_ranking_player('2')) entry where entry.value<>'null');
  assert public.get_public_native_sapa_main_ranking_player('2')->'women'='null';
  assert public.get_public_native_sapa_main_ranking_player('2')#>'{men,row,points}'='150.23456';
  perform pg_temp.expect_error($q$select public.get_public_native_circuit_ranking_edition('women',1)$q$,'22023');
  perform pg_temp.expect_error($q$select public.get_public_native_circuit_ranking_edition('broll-women',0)$q$,'22023');
  perform pg_temp.expect_error($q$select public.get_public_native_circuit_ranking_edition('grand-tour-men-60',40)$q$,'22023');
  perform pg_temp.expect_error($q$select public.get_public_native_circuit_ranking_player('002')$q$,'22023');
  perform pg_temp.expect_error($q$select public.get_public_native_circuit_ranking_player('9223372036854775808')$q$,'22023');
end $$;
reset role;
set role authenticated;
select pg_temp.actor(3,'host');
select pg_temp.expect_error($q$select public.get_admin_native_sapa_main_status()$q$,'42501');
select pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('broll-men',current_date-1,'Fixture circuit',pg_temp.rows())$q$,'42501');
select pg_temp.actor(4,'expired');
select pg_temp.expect_error($q$select public.publish_native_sapa_main_ranking_edition('broll-men',current_date-1,'Fixture circuit',pg_temp.rows(),repeat('a',64))$q$,'42501');
select pg_temp.actor(null,'admin-a');
select pg_temp.expect_error($q$select public.get_admin_native_sapa_main_status()$q$,'42501');
select pg_temp.actor(1,'admin-a');

do $$declare category text; review jsonb; receipt jsonb; status jsonb;
begin
  status:=public.get_admin_native_sapa_main_status();
  assert (select count(*) from jsonb_object_keys(status))=9 and status->'women'='null' and status->'broll-men'='null';
  assert status#>'{men,revision}'='1' and status#>'{men,sourceCount}'='3';
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('women',current_date-3,'SAPA older than imported',pg_temp.rows())$q$,'40001');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('broll-women',current_date+2,'Future sheet',pg_temp.rows())$q$,'22023');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('broll-women','infinity','Infinite edition',pg_temp.rows())$q$,'22023');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('broll-women',current_date-2,'   ',pg_temp.rows())$q$,'22023');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('broll-women',current_date-2,'Exact IDs',
    jsonb_set(pg_temp.rows(),'{0,playerId}','"04"'))$q$,'22023');
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('broll-women',current_date-2,'Visible players',
    jsonb_set(pg_temp.rows(),'{0,playerId}','"4"'))$q$,'22023');
  review:=public.review_native_sapa_main_ranking_edition('broll-men',current_date-2,'Broll official fixture',pg_temp.rows());
  perform pg_temp.expect_error(format('select public.publish_native_sapa_main_ranking_edition(''broll-women'',current_date-2,''Broll official fixture'',pg_temp.rows(),%L)',
    review->>'reviewKey'),'40001');
  perform pg_temp.actor(2,'admin-b');
  perform pg_temp.expect_error(format('select public.publish_native_sapa_main_ranking_edition(''broll-men'',current_date-2,''Broll official fixture'',pg_temp.rows(),%L)',
    review->>'reviewKey'),'40001');
  perform pg_temp.actor(1,'admin-a');
  foreach category in array pg_temp.categories() loop
    -- Leave one valid category unpublished until the first-edition race below.
    continue when category='grand-tour-men-55';
    review:=public.review_native_sapa_main_ranking_edition(category,current_date-2,'Signed circuit sheet',pg_temp.rows());
    assert review->>'category'=category and review->'revision'='0' and review->'sourceCount'='3';
    assert review#>'{rows,0,change}'='null';
    receipt:=public.publish_native_sapa_main_ranking_edition(category,current_date-2,'Signed circuit sheet',pg_temp.rows(),review->>'reviewKey');
    assert receipt->'sourceCount'='3' and receipt->'revision'='1';
    assert receipt=public.publish_native_sapa_main_ranking_edition(category,current_date-2,'Signed circuit sheet',pg_temp.rows(),review->>'reviewKey');
    assert receipt=public.get_admin_native_sapa_main_status()->category;
  end loop;
  perform pg_temp.expect_error($q$select public.review_native_sapa_main_ranking_edition('broll-men',current_date-3,'Old circuit sheet',pg_temp.rows())$q$,'40001');
end $$;
reset role;

set role anon;
do $$declare board jsonb:=public.get_public_native_circuit_ranking_edition('broll-men',1); status jsonb;
begin
  assert board->'sourceCount'='3' and jsonb_array_length(board->'rows')=1;
  assert board#>'{rows,0}'='{"playerId":"9223372036854775807","name":"Exact Alpha","rank":1,"points":150.23456,"change":null}';
  assert board=public.get_public_native_sapa_main_ranking_edition('broll-men',1);
  status:=public.get_public_native_circuit_ranking_player('9223372036854775807');
  assert status#>'{broll-men,row}'=board#>'{rows,0}' and status#>'{grand-tour-men-55}'='null';
  assert public.get_public_native_circuit_ranking_player('4')#>'{broll-men,row}'='null';
  assert not (public.get_public_native_sapa_main_ranking_player('2')?'broll-men');
end $$;
reset role;

update public.players set publicly_visible=false where id in (2,3,9223372036854775807);
set role anon;
do $$begin
  assert public.get_public_native_circuit_ranking_edition('grand-tour-men-50',40)->'sourceCount'='0';
  assert public.get_public_native_circuit_ranking_edition('grand-tour-men-50',40)->'rows'='[]';
  assert public.get_public_native_circuit_ranking_player('9223372036854775807')#>'{grand-tour-men-50,row}'='null';
end $$;
reset role;
update public.players set publicly_visible=true where id in (2,3,9223372036854775807);
update public.players set name='Bravo updated public name' where id=2;

set role authenticated;
do $$declare review jsonb; revised jsonb:='[{"playerId":"3","rank":1,"points":170},{"playerId":"2","rank":2,"points":150.23456},
    {"playerId":"9223372036854775807","rank":3,"points":150.23456}]';
begin
  review:=public.review_native_sapa_main_ranking_edition('grand-tour-men-50',current_date-1,'Second signed edition',revised);
  assert review->'revision'='1' and review#>'{rows,0,change}'='2' and review#>'{rows,1,change}'='-1';
  assert review#>>'{rows,1,name}'='Bravo updated public name';
  perform public.publish_native_sapa_main_ranking_edition('grand-tour-men-50',current_date-1,'Second signed edition',revised,review->>'reviewKey');
  assert public.get_public_native_circuit_ranking_player('2')#>'{grand-tour-men-50,row,change}'='-1';
  assert public.get_public_native_circuit_ranking_player('2')#>'{grand-tour-men-45,row,change}'='null';
  assert public.get_public_native_sapa_main_ranking_player('2')#>'{men,row,change}'='null';
end $$;
select set_config('fixture.race_a',public.review_native_sapa_main_ranking_edition('grand-tour-men-55',current_date-2,
  'First edition A',pg_temp.rows())->>'reviewKey',false);
select set_config('fixture.race_b',public.review_native_sapa_main_ranking_edition('grand-tour-men-55',current_date-2,
  'First edition B',pg_temp.rows())->>'reviewKey',false);
reset role;

create temporary table circuit_connections as select format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))) value;
select dblink_connect('circuit_race',(select value from circuit_connections));
select dblink_exec('circuit_race','set statement_timeout=''10s''');
select dblink_exec('circuit_race','set role authenticated');
select dblink_exec('circuit_race','set fixture.actor=''93000000-0000-4000-8000-000000000001''');
select dblink_exec('circuit_race','set fixture.email=''admin-a@fixture.invalid''');
select set_config('fixture.race_pid',pid::text,false) from dblink('circuit_race','select pg_backend_pid()') remote(pid integer);
begin;
set local role authenticated;
select public.publish_native_sapa_main_ranking_edition('grand-tour-men-55',current_date-2,'First edition A',pg_temp.rows(),current_setting('fixture.race_a'));
reset role;
select dblink_send_query('circuit_race',format($query$do $$begin
  perform public.publish_native_sapa_main_ranking_edition('grand-tour-men-55',current_date-2,'First edition B',%L,%L);
  raise exception 'Two reviews from the same circuit revision published';
exception when serialization_failure then null;
end $$;$query$,pg_temp.rows(),current_setting('fixture.race_b')));
do $$declare deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists(select from pg_locks where pid=current_setting('fixture.race_pid')::integer and locktype='advisory' and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy('circuit_race')=0 then raise exception 'The other circuit review did not wait'; end if;
    perform pg_sleep(0.01);
  end loop;
end $$;
commit;
select * from dblink_get_result('circuit_race') remote(value text);
select * from dblink_get_result('circuit_race') remote(value text);
select dblink_disconnect('circuit_race');

do $$begin
  assert (select count(*) from private.native_sapa_main_ranking_editions where category='grand-tour-men-55')=1;
  assert (select points from private.native_sapa_main_ranking_rows where category='grand-tour-men-50' and revision=1 and position=1)=150.23456;
  assert not exists(select * from prior_native except select * from private.native_sapa_main_ranking_editions where category='men');
  assert not exists(select * from private.sapa_main_ranking_editions except select * from prior_source);
  assert not exists(select * from public.rankedin_cache except select * from prior_cache);
end $$;
select 'Native circuit standings, profile privacy, compatibility and publication concurrency passed' as result;
