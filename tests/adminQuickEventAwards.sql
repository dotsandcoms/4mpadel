\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_quick_awards_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_quick_awards_test database';
  end if;
end $$;
begin;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
create schema auth;
create function auth.email() returns text language sql stable as $$
  select nullif(current_setting('fixture.calendar_actor', true), '')
$$;
create function auth.uid() returns uuid language sql stable as $$
  select case when auth.email() is not null then '10000000-1000-1000-1000-100000000000'::uuid end
$$;
create function public.account_is_active() returns boolean language sql stable as $$
  select auth.email() <> 'inactive@example.invalid'
$$;
create function public.is_super_admin(address text) returns boolean language sql stable as $$
  select address in ('platform@example.invalid','inactive@example.invalid')
$$;
create table public.calendar(
  id bigint primary key,event_name text,is_manual boolean default true,is_quick_event boolean default true,
  is_league boolean,is_weekly boolean,cancelled_at timestamptz,event_status text default 'active',
  sanction_status text default 'approved',rankedin_id text,rankedin_url text,start_date date default current_date-2,
  end_date date default current_date-1,sapa_status text default 'Bronze',points int default 120,partner_requirement text default 'Optional'
);
create table public.tournament_divisions(id uuid primary key,event_id bigint,name text,ranking_tier_id uuid,
  ranking_category smallint,is_active boolean default true,cancelled_at timestamptz);
create table public.draws(event_id bigint);
create table public.event_registrations(id uuid primary key,event_id bigint,division_id uuid,division text,email text,
  partner_email text,partner_name text,status text default 'registered',withdrawn_at timestamptz);
create table public.players(id bigint primary key,name text,email text,approved boolean default true,account_type text default 'player');
create table public.ranking_tiers(id uuid primary key,name text,is_active boolean default true);
create table public.ranking_points_table(id uuid primary key,tier_id uuid,category smallint,round_code text,points int);
create table public.player_ranking_points(player_id bigint,event_id bigint,division_id uuid,points_table_id uuid,
  round_code text,points int,event_date date,date_awarded date,config_snapshot jsonb,unique(event_id,division_id,player_id));

\ir ../supabase/migrations/20261214092120_reviewed_quick_event_winner_points.sql

grant usage on schema auth to authenticated;
grant select,insert,update on all tables in schema public to authenticated;
alter table public.player_ranking_points enable row level security;
create policy admin_awards on public.player_ranking_points for all to authenticated using (public.is_super_admin(auth.email()));

create function public.assert_blocked(reg uuid, expected_error text, token text default null)
returns void language plpgsql as $$
begin
  perform public.admin_quick_event_winner_points(1,reg,token);
  raise exception 'unexpected acceptance';
exception when others then
  if position(expected_error in sqlerrm)=0 then raise; end if;
end;
$$;
set local role authenticated;
do $$
declare
  div_id uuid:=gen_random_uuid();
  tier_id uuid:=gen_random_uuid();
  rule_id uuid:=gen_random_uuid();
  first_id uuid:=gen_random_uuid();
  second_id uuid:=gen_random_uuid();
  solo_id uuid:=gen_random_uuid();
  receipt jsonb;
  token text;
begin
  assert not has_function_privilege('anon','public.admin_quick_event_winner_points(bigint,uuid,text)','execute');
  insert into public.calendar(id,event_name) values(1,'Fictional pairs'),(2,'Fictional solo');
  insert into public.ranking_tiers(id,name) values(tier_id,'Bronze');
  insert into public.ranking_points_table values(rule_id,tier_id,2,'winner',120),(gen_random_uuid(),tier_id,1,'winner',300);
  insert into public.tournament_divisions(id,event_id,name,ranking_tier_id,ranking_category)
    values(div_id,1,'Open',tier_id,2),(gen_random_uuid(),2,'Open',tier_id,2);
  insert into public.players(id,name,email) values
    (101,'First','FIRST@example.invalid'),(102,'Second','second@example.invalid'),(103,'Solo','solo@example.invalid');
  insert into public.event_registrations(id,event_id,division_id,division,email,partner_email) values
    (first_id,1,div_id,'Open','first@example.invalid','second@example.invalid'),
    (second_id,1,div_id,'Open','second@example.invalid','first@example.invalid'),
    (solo_id,2,null,'Open','solo@example.invalid',null);

  perform public.assert_blocked(first_id,'active platform');
  perform set_config('fixture.calendar_actor','organiser@example.invalid',true);
  perform public.assert_blocked(first_id,'active platform');
  perform set_config('fixture.calendar_actor','inactive@example.invalid',true);
  perform public.assert_blocked(first_id,'active platform');
  perform set_config('fixture.calendar_actor','platform@example.invalid',true);
  perform public.assert_blocked(solo_id,'active registration');
  update public.calendar set end_date=current_date+2 where id=1;
  perform public.assert_blocked(first_id,'final event day');
  update public.calendar set end_date=current_date-1,is_quick_event=false where id=1;
  perform public.assert_blocked(first_id,'Quick Event');
  update public.calendar set is_quick_event=true,cancelled_at=now() where id=1;
  perform public.assert_blocked(first_id,'Quick Event');
  update public.calendar set cancelled_at=null where id=1;
  update public.event_registrations set withdrawn_at=now() where id=second_id;
  perform public.assert_blocked(first_id,'both partners');
  update public.event_registrations set withdrawn_at=null where id=second_id;
  update public.players set approved=false where id=102;
  perform public.assert_blocked(first_id,'approved player');
  update public.players set approved=true where id=102;
  update public.tournament_divisions set ranking_category=4 where id=div_id;
  perform public.assert_blocked(first_id,'SAPA');
  update public.tournament_divisions set ranking_category=2 where id=div_id;
  receipt:=public.admin_quick_event_winner_points(1,first_id);
  assert receipt->>'state'='review' and jsonb_array_length(receipt->'winners')=2;
  token:=receipt->>'version';
  assert token is not null and not exists(select from public.player_ranking_points);
  perform public.assert_blocked(second_id,'changed',token);
  update public.ranking_points_table set points=130 where id=rule_id;
  perform public.assert_blocked(first_id,'SAPA',token);
  update public.calendar set points=130 where id=1;
  perform public.assert_blocked(first_id,'changed',token);
  update public.calendar set points=120 where id=1;
  update public.ranking_points_table set points=120 where id=rule_id;
  receipt:=public.admin_quick_event_winner_points(1,first_id,token);
  assert receipt->>'state'='awarded';
  perform public.assert_blocked(second_id,'already',token);
  assert public.admin_quick_event_winner_points(1)->>'state'='awarded';
  assert (select count(*) from public.player_ranking_points where event_id=1 and player_id in (101,102)
    and points=120 and round_code='winner' and points_table_id=rule_id and config_snapshot->>'source'='quick_event_winner')=2;
  token:=public.admin_quick_event_winner_points(2,solo_id)->>'version';
  perform public.admin_quick_event_winner_points(2,solo_id,token);
  assert (select count(*) from public.player_ranking_points)=3;
  assert (select points from public.player_ranking_points where player_id=103)=120;
end $$;
rollback;
