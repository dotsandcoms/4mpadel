\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_club_league_calendar_delete_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_club_league_calendar_delete_test database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create schema auth;
create schema private;
grant usage on schema auth to authenticated;
create function auth.email() returns text language sql stable as $$
  select nullif(current_setting('club_delete_test.email',true),'')
$$;
create function private.permission_actor_active() returns boolean language sql stable as $$ select auth.email() is not null $$;
create function private.admin_module(text) returns boolean language sql stable as $$
  select $1='calendar' and auth.email()='platform@example.invalid'
$$;
create table public.organisations(id uuid primary key,status text);
create table public.organisation_members(organisation_id uuid,user_email text,role text);
create table public.calendar(
  id bigint primary key,event_name text not null,organisation_id uuid,is_manual boolean default true,is_league boolean default true,
  is_weekly boolean default false,is_quick_event boolean default false,rankedin_id text,rankedin_url text,
  event_status text default 'active',is_visible boolean default true,sanction_status text default 'approved',
  registration_access text default 'public',start_date date default current_date,end_date date default current_date+10
);
create table public.players(id bigint primary key,name text,approved boolean,account_type text);
create table public.draws(event_id bigint,status text);
create table private.related_calendar_records(event_id bigint primary key references public.calendar(id) on delete cascade);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201160000_native_team_league.sql
create function public.get_public_native_team_league_with_pools(p_event bigint) returns jsonb language sql stable as $$
  select public.get_public_native_team_league(p_event)
$$;
\ir ../supabase/migrations/20261202100500_native_team_league_time_blocks.sql
create function private.public_fixture_timestamp(p_date text) returns timestamptz language sql stable as $$ select p_date::timestamptz $$;
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202230000_native_club_league_rules.sql
\ir ../supabase/migrations/20261203000000_native_club_league.sql
\ir ../supabase/migrations/20261203040000_protect_released_club_league_calendar.sql

alter table public.calendar enable row level security;
grant select,delete,update on public.calendar to authenticated;
create policy fixture_calendar_select on public.calendar for select to authenticated using (true);
create policy fixture_calendar_delete on public.calendar for delete to authenticated using (auth.email()='platform@example.invalid');
create policy fixture_calendar_update on public.calendar for update to authenticated using (auth.email()='platform@example.invalid');

insert into public.players values (1,'Player One',true,'player'),(2,'Player Two',true,'player');
insert into public.calendar(id,event_name,is_league) select id,'Event '||id,id<>6 from generate_series(1,8) id;
insert into private.related_calendar_records select id from public.calendar;
create function public.fixture_delete_calendar(p_id bigint,p_name text)
returns text language plpgsql as $$
declare affected int;
begin
  delete from public.calendar where id=p_id and event_name=p_name;
  get diagnostics affected=row_count;
  return affected::text;
exception when others then return sqlstate;
end $$;
create function public.fixture_release_round(p_id bigint)
returns text language plpgsql as $$
begin
  perform public.manage_native_club_league(p_id,2,'publish');
  return 'published';
exception when others then return sqlstate;
end $$;

set role authenticated;
select set_config('club_delete_test.email','platform@example.invalid',false);
do $$declare event_id bigint;
begin
  foreach event_id in array array[1,2,3,4,5,7,8] loop
    perform public.manage_native_club_league(event_id,0,'save_setup','{"promoteCount":0,"pools":[
      {"id":"00000000-0000-4000-8000-000000000001","name":"Pool A","entries":[
        {"id":"00000000-0000-4000-8000-000000000002","playerIds":["1"]},
        {"id":"00000000-0000-4000-8000-000000000003","playerIds":["2"]}
      ]}
    ]}');
    if event_id<>4 then perform public.manage_native_club_league(event_id,1,'generate'); end if;
  end loop;
  assert public.fixture_release_round(1)='published';
  assert public.fixture_release_round(2)='published';
  perform public.manage_native_club_league(2,3,'save_result',jsonb_build_object(
    'fixtureId',public.get_native_club_league(2)#>>'{rounds,0,pools,0,fixtures,0,id}', 'sets','[[6,1],[6,2]]'::jsonb));
  perform public.manage_native_club_league(2,4,'complete','{"allowUnplayed":false}');
  perform public.manage_native_club_league(2,5,'next_round');
  assert public.fixture_release_round(3)='published';
  update public.calendar set is_visible=false where id=3;
  assert public.get_public_native_club_league(3) is null;
  assert public.fixture_delete_calendar(1,'Event 1')='PCL01';
  assert public.fixture_delete_calendar(2,'Event 2')='PCL01';
  assert public.fixture_delete_calendar(3,'Event 3')='PCL01';
  begin
    delete from public.calendar where id in (1,4);
    raise exception 'A mixed delete should roll back';
  exception when sqlstate 'PCL01' then
    assert sqlerrm like 'This event has a published Club League round.%';
  end;
  assert public.get_native_club_league(4)#>>'{rounds,0,state}'='draft';
  assert public.get_public_native_club_league(2)#>>'{rounds,0,pools,0,standings,0,wins}'='1';
  assert public.get_native_club_league(2)#>>'{rounds,1,state}'='draft';
  assert public.fixture_delete_calendar(4,'Stale event name')='0';
  perform set_config('club_delete_test.email','another@example.invalid',false);
  assert public.fixture_delete_calendar(4,'Event 4')='0';
  perform set_config('club_delete_test.email','platform@example.invalid',false);
  assert public.fixture_delete_calendar(4,'Event 4')='1';
  assert public.fixture_delete_calendar(5,'Event 5')='1';
  assert public.fixture_delete_calendar(6,'Event 6')='1';
end $$;
reset role;

do $$begin
  assert (select array_agg(event_id order by event_id) from private.related_calendar_records)=array[1,2,3,7,8]::bigint[];
  assert (select array_agg(event_id order by event_id) from private.native_club_leagues)=array[1,2,3,7,8]::bigint[];
  assert not has_function_privilege('anon','private.protect_released_club_league_delete()','EXECUTE');
  assert not has_function_privilege('authenticated','private.protect_released_club_league_delete()','EXECUTE');
  assert not has_function_privilege('service_role','private.protect_released_club_league_delete()','EXECUTE');
end $$;

-- The Calendar row lock orders release and deletion. The cascade checks the
-- released record after waiting for a concurrent publication to commit.
create extension dblink;
select dblink_connect('club_delete_peer',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select set_config('club_delete_test.peer_pid',pid::text,false) from dblink('club_delete_peer','select pg_backend_pid()') as peer(pid int);
select dblink_exec('club_delete_peer','set statement_timeout = ''10s''');
select dblink_exec('club_delete_peer','set role authenticated');
select dblink_exec('club_delete_peer','set club_delete_test.email = ''platform@example.invalid''');

create function pg_temp.await_delete_peer() returns void language plpgsql as $$
declare peer int:=current_setting('club_delete_test.peer_pid')::int; deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    if pg_backend_pid()=any(pg_blocking_pids(peer)) then return; end if;
    if dblink_is_busy('club_delete_peer')=0 or clock_timestamp()>=deadline then
      raise exception 'Expected the competing writer to wait for the Calendar row lock';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;
create function pg_temp.expect_delete_peer(p_expected text) returns void language plpgsql as $$
declare actual text;
begin
  select result into actual from dblink_get_result('club_delete_peer') as reply(result text);
  assert actual=p_expected,format('Concurrent write returned %s instead of %s',actual,p_expected);
  perform * from dblink_get_result('club_delete_peer') as remainder(result text);
end $$;

begin;
set local role authenticated;
do $$begin assert public.fixture_release_round(7)='published'; end $$;
reset role;
select dblink_send_query('club_delete_peer','select public.fixture_delete_calendar(7,''Event 7'')');
select pg_temp.await_delete_peer();
commit;
select pg_temp.expect_delete_peer('PCL01');

begin;
set local role authenticated;
do $$begin assert public.fixture_delete_calendar(8,'Event 8')='1'; end $$;
reset role;
select dblink_send_query('club_delete_peer','select public.fixture_release_round(8)');
select pg_temp.await_delete_peer();
commit;
select pg_temp.expect_delete_peer('42501');
select dblink_disconnect('club_delete_peer');

do $$begin
  assert public.get_public_native_club_league(7)#>>'{rounds,0,state}'='published';
  assert exists(select 1 from private.related_calendar_records where event_id=7);
  assert not exists(select 1 from private.related_calendar_records where event_id=8);
  assert not exists(select 1 from private.native_club_leagues where event_id=8);
end $$;
