\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_native_club_league_rules_test' or
    exists(select from pg_namespace where nspname in ('private','auth')) then
    raise exception 'Use the empty disposable fourm_native_club_league_rules_test database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema private;
create table public.calendar (id bigint primary key,is_manual boolean,is_league boolean,is_visible boolean,is_weekly boolean,
  is_quick_event boolean,sanction_status text,registration_access text,event_status text,
  start_date date,end_date date,rankedin_id text,rankedin_url text);
create table public.players(id bigint primary key,name text,approved boolean,account_type text);
create function public.get_public_native_team_league_with_pools(bigint) returns jsonb language sql stable as $$ select null::jsonb $$;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261202100500_native_team_league_time_blocks.sql
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202230000_native_club_league_rules.sql

insert into public.players select i,'Synthetic '||i,i<=48,'player' from generate_series(1,49) i;
create function pg_temp.entry_id(p_id integer) returns text language sql immutable as
$$ select '00000000-0000-4000-8000-'||lpad(p_id::text,12,'0') $$;
create function pg_temp.box_setup(p_pools integer,p_entries integer,p_moves integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('promoteCount',p_moves,'pools',jsonb_agg(jsonb_build_object(
    'id',pg_temp.entry_id(100+i),'name','Pool '||i,'entries',(
      select jsonb_agg(jsonb_build_object('id',pg_temp.entry_id(j),'playerIds',jsonb_build_array((j*2-1)::text,(j*2)::text)) order by j)
      from generate_series((i-1)*p_entries+1,i*p_entries) j
    )
  ) order by i))
  from generate_series(1,p_pools) i
$$;
do $$declare
  setup jsonb; round_one jsonb; round_two jsonb; stored jsonb; prior jsonb; p1 jsonb; p2 jsonb;
  f1 text; f2 text; f3 text; item jsonb; number integer;
  booking jsonb; scheduled jsonb; invalid jsonb;
begin
  setup:=private.native_club_league_setup(pg_temp.box_setup(4,6,1));
  perform private.native_club_league_check_roster(setup->'pools');
  update public.players set approved=false where id=48;
  begin
    perform private.native_club_league_check_roster(setup->'pools');
    raise exception using errcode='XX000', message='Revoked player stayed eligible for publication';
  exception when raise_exception then null; end;
  update public.players set approved=true where id=48;
  round_one:=private.native_club_league_generate(setup->'pools');
  assert (select count(*) from jsonb_array_elements(round_one) p cross join jsonb_array_elements(p->'fixtures') f)=60;
  assert (select count(distinct f->>'id') from jsonb_array_elements(round_one) p cross join jsonb_array_elements(p->'fixtures') f)=60;

  f1:=round_one#>>'{0,fixtures,0,id}';
  f2:=round_one#>>'{0,fixtures,1,id}';
  f3:=round_one#>>'{1,fixtures,0,id}';
  booking:=jsonb_build_array(jsonb_build_object('id',f1,'startsAt','2031-05-02T17:00:00+02:00','court','Court 1','durationMinutes',90));
  scheduled:=private.native_club_league_schedule(round_one,'[]',booking,'2031-05-01','2031-05-03');
  assert scheduled#>>'{0,fixtures,0,startsAt}'='2031-05-02T15:00:00.000000Z';
  assert not (scheduled#>'{0,fixtures,1}') ? 'court';
  for item in select value from jsonb_array_elements(jsonb_build_array(
    jsonb_build_object('id',f3,'startsAt','2031-05-02T17:30:00+02:00','court','court  1','durationMinutes',90),
    jsonb_build_object('id',f2,'startsAt','2031-05-02T17:30:00+02:00','court','Court 2','durationMinutes',90),
    jsonb_build_object('id',f3,'startsAt','2031-05-03T23:30:00+02:00','court','Court 2','durationMinutes',90)
  )) loop
    begin
      perform private.native_club_league_schedule(scheduled,'[]',jsonb_build_array(item),'2031-05-01','2031-05-03');
      raise exception using errcode='XX000', message='An overlapping or out-of-range booking was accepted';
    exception when raise_exception then null;
    end;
  end loop;
  scheduled:=private.native_club_league_schedule(scheduled,'[]',jsonb_build_array(
    jsonb_build_object('id',f3,'startsAt','2031-05-02T18:30:00+02:00','court','Court 1','durationMinutes',90)
  ),'2031-05-01','2031-05-03');
  assert scheduled#>>'{1,fixtures,0,startsAt}'='2031-05-02T16:30:00.000000Z';

  stored:=private.native_club_league_result(scheduled,f1,'[[4,6],[6,1],[10,7]]');
  assert stored#>'{0,fixtures,0,sets,2}'='{"home":10,"away":7}'::jsonb;
  assert stored#>'{0,standings,0}' @> jsonb_build_object('entryId',pg_temp.entry_id(1),'wins',1,'played',1,'setsFor',2,'gamesFor',11,'gamesAgainst',7);
  assert stored#>'{0,standings,1}' @> jsonb_build_object('entryId',pg_temp.entry_id(2),'losses',1,'played',1);
  begin
    perform private.native_club_league_schedule(stored,'[]',booking,'2031-05-01','2031-05-03');
    raise exception using errcode='XX000', message='A played fixture moved';
  exception when raise_exception then null; end;
  begin
    perform private.native_club_league_result(round_one,f1,'[[6,4],[6,3],[10,4]]');
    raise exception using errcode='XX000', message='An extra set was accepted after a straight sets win';
  exception when raise_exception then null; end;

  round_two:=private.native_club_league_promote(stored,1);
  assert round_two#>>'{0,entries,5,id}'=pg_temp.entry_id(7) and round_two#>>'{1,entries,0,id}'=pg_temp.entry_id(6);
  assert round_two#>>'{0,entries,0,id}'=pg_temp.entry_id(1);
  assert (select count(distinct e->>'id') from jsonb_array_elements(round_two) p cross join jsonb_array_elements(p->'entries') e)=24;
  assert (select bool_and(p->'fixtures'='[]'::jsonb) from jsonb_array_elements(round_two) p);
  assert round_two#>'{1,standings,0}' @> jsonb_build_object('entryId',pg_temp.entry_id(6),'position',1,'played',0);
  round_two:=private.native_club_league_generate(round_two);
  prior:=jsonb_build_array(jsonb_build_object('number',1,'state','completed','pools',stored));
  f2:=round_two#>>'{0,fixtures,0,id}';
  begin
    perform private.native_club_league_schedule(round_two,prior,jsonb_build_array(
      jsonb_build_object('id',f2,'startsAt','2031-05-02T17:30:00+02:00','court','Court 5','durationMinutes',60)
    ),'2031-05-01','2031-05-03');
    raise exception using errcode='XX000', message='A player was double-booked across rounds';
  exception when raise_exception then null; end;
  f3:=round_two#>>'{2,fixtures,0,id}';
  begin
    perform private.native_club_league_schedule(round_two,prior,jsonb_build_array(
      jsonb_build_object('id',f3,'startsAt','2031-05-02T17:30:00+02:00','court','COURT 1','durationMinutes',60)
    ),'2031-05-01','2031-05-03');
    raise exception using errcode='XX000', message='A court was double-booked across rounds';
  exception when raise_exception then null; end;

  foreach invalid in array array[
    jsonb_set(pg_temp.box_setup(4,6,1),'{pools,0,entries,1,playerIds}','["1","4"]'),
    jsonb_set(pg_temp.box_setup(4,6,1),'{pools,0,entries,1,playerIds}','["3","49"]'),
    jsonb_set(pg_temp.box_setup(4,6,1),'{pools,0,entries,1,playerIds}','["3"]'),
    pg_temp.box_setup(2,3,2)
  ] loop
    begin
      perform private.native_club_league_setup(invalid);
      raise exception using errcode='XX000', message='Invalid roster setup was accepted';
    exception when raise_exception then null; end;
  end loop;
end $$;
rollback;
