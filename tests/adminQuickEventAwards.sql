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
  format text default 'Knockout',ranking_category smallint,is_active boolean default true,cancelled_at timestamptz);
create table public.draws(id uuid primary key,event_id bigint,division_id uuid,format text,draw_kind text default 'main',
  status text default 'completed',scoring_rules jsonb);
create table public.draw_matches(draw_id uuid,stage text,round_number int,winner_entry_id uuid,loser_entry_id uuid,
  status text default 'completed',americano_fixture_key text,round_code text);
create table public.draw_entries(draw_id uuid,id uuid,source_registration_id uuid);
create table public.draw_standings(draw_id uuid,entry_id uuid,group_id uuid,position int,played int default 3,
  requires_manual_resolution boolean default false);
create table public.event_registrations(id uuid primary key,event_id bigint,division_id uuid,division text,email text,
  partner_email text,partner_name text,status text default 'registered',withdrawn_at timestamptz);
create table public.players(id bigint primary key,name text,email text,approved boolean default true,account_type text default 'player');
create table public.ranking_tiers(id uuid primary key,name text,code text default 'bronze',is_active boolean default true);
create table public.ranking_points_table(id uuid primary key,tier_id uuid,category smallint,round_code text,points int,round_label text);
create table public.player_ranking_points(player_id bigint,event_id bigint,division_id uuid,points_table_id uuid,
  round_code text,points int,event_date date,date_awarded date,config_snapshot jsonb,unique(event_id,division_id,player_id));

\ir ../supabase/migrations/20261214092120_reviewed_quick_event_standings.sql

grant usage on schema auth to authenticated;
grant select,insert,update on all tables in schema public to authenticated;
alter table public.player_ranking_points enable row level security;
create policy admin_awards on public.player_ranking_points for all to authenticated using (public.is_super_admin(auth.email()));

create function public.assert_blocked(ev int, places jsonb, expected_error text, token text default null)
returns void language plpgsql as $$
begin
  perform public.admin_quick_event_standings(ev,places,token);
  raise exception 'unexpected acceptance';
exception when others then
  if position(expected_error in sqlerrm)=0 then raise; end if;
end;
$$;
set local role authenticated;
do $$
declare
  tier uuid:=gen_random_uuid();
  div_id uuid;
  bracket uuid;
  reg uuid[];
  order_map jsonb;
  receipt jsonb;
  token text;
  fixtures jsonb;
begin
  assert not has_function_privilege('anon','public.admin_quick_event_standings(bigint,jsonb,text)','execute');
  insert into public.ranking_tiers(id,name) values(tier,'Bronze');
  insert into public.ranking_points_table values
    (gen_random_uuid(),tier,2,'winner',120,'Winner'),(gen_random_uuid(),tier,2,'finalist',72,'Finalist'),
    (gen_random_uuid(),tier,2,'semifinal',43,'Semis'),(gen_random_uuid(),tier,2,'quarterfinal',22,'Quarters'),
    (gen_random_uuid(),tier,2,'r16',11,'R16'),(gen_random_uuid(),tier,2,'r32',5,'R32');
  insert into public.players(id,name,email)
    select n,'Player '||n,'p'||n||'@example.invalid' from generate_series(1,33) n;

  for ev in 1..7 loop
    div_id:=gen_random_uuid();
    insert into public.calendar(id,event_name,partner_requirement)
      values(ev,'Fictional '||ev,case when ev in (1,7) then 'Required' else 'Not required' end);
    insert into public.tournament_divisions(id,event_id,name,ranking_tier_id,ranking_category,format)
      values(div_id,ev,'Open',tier,2,(array['Knockout','Mexicano','Round Robin','Knockout','Americano','King of the Court','Americano'])[ev]);
    reg:='{}';
    for n in 1..(case when ev=6 then 33 else 4 end) loop
      reg[n]:=('00000000-0000-4000-'||lpad(ev::text,4,'0')||'-'||lpad(n::text,12,'0'))::uuid;
      insert into public.event_registrations(id,event_id,division_id,email,partner_email)
        values(reg[n],ev,div_id,'P'||n||'@example.invalid',
          case when ev in (1,7) then 'p'||(case when n%2=1 then n+1 else n-1 end)||'@example.invalid' end);
    end loop;
    if ev=1 then
      perform public.assert_blocked(1,null,'active platform');
      perform set_config('fixture.calendar_actor','organiser@example.invalid',true);
      perform public.assert_blocked(1,null,'active platform');
      perform set_config('fixture.calendar_actor','inactive@example.invalid',true);
      perform public.assert_blocked(1,null,'active platform');
      perform set_config('fixture.calendar_actor','platform@example.invalid',true);
      update public.calendar set end_date=current_date+2 where id=1;
      perform public.assert_blocked(1,null,'final event day');
      update public.calendar set end_date=current_date-1,is_quick_event=false where id=1;
      perform public.assert_blocked(1,null,'Quick Event');
      update public.calendar set is_quick_event=true,cancelled_at=now() where id=1;
      perform public.assert_blocked(1,null,'Quick Event');
      update public.calendar set cancelled_at=null where id=1;
      update public.event_registrations set withdrawn_at=now() where id=reg[2];
      perform public.assert_blocked(1,null,'both partners');
      update public.event_registrations set withdrawn_at=null where id=reg[2];
      update public.players set approved=false where id=2;
      perform public.assert_blocked(1,null,'approved player');
      update public.players set approved=true where id=2;
      update public.tournament_divisions set ranking_category=4 where id=div_id;
      perform public.assert_blocked(1,null,'SAPA');
      update public.tournament_divisions set ranking_category=2 where id=div_id;
      receipt:=public.admin_quick_event_standings(1);
      assert receipt->>'state'='ready' and jsonb_array_length(receipt->'entries')=2;
      order_map:=jsonb_build_object(reg[1],1,reg[3],2);
      perform public.assert_blocked(1,jsonb_build_object(reg[1],1),'complete official');
      perform public.assert_blocked(1,jsonb_build_object(reg[1],1,reg[3],1),'ties');
      perform public.assert_blocked(1,jsonb_build_object(reg[1],1,gen_random_uuid(),2),'valid final');
      receipt:=public.admin_quick_event_standings(1,order_map);
      assert receipt->>'state'='review' and jsonb_array_length(receipt->'awards')=4;
      token:=receipt->>'version';
      assert token is not null and not exists(select from public.player_ranking_points);
      perform public.assert_blocked(1,jsonb_build_object(reg[1],2,reg[3],1),'changed',token);
      update public.ranking_points_table set points=73 where round_code='finalist';
      perform public.assert_blocked(1,order_map,'changed',token);
      update public.ranking_points_table set points=72 where round_code='finalist';
    elsif ev in (2,6) then
      select jsonb_object_agg(reg[n]::text,n) into order_map from generate_series(1,array_length(reg,1)) n;
      token:=public.admin_quick_event_standings(ev,order_map)->>'version';
    else
      order_map:=null;
      bracket:=gen_random_uuid();
      insert into public.draws(id,event_id,division_id,format)
        values(bracket,ev,div_id,case ev when 3 then 'group_only' when 4 then 'knockout' else 'americano' end);
      insert into public.draw_entries select bracket,r,r from unnest(reg) r;
      if ev=3 then
        insert into public.draw_matches(draw_id,stage) values(bracket,'group');
        insert into public.draw_standings(draw_id,entry_id,position) select bracket,reg[n],5-n from generate_series(1,4) n;
        update public.draw_standings set requires_manual_resolution=true where draw_id=bracket;
        perform public.assert_blocked(ev,null,'tiebreaks');
        update public.draw_standings set requires_manual_resolution=false where draw_id=bracket;
      elsif ev=4 then
        insert into public.draw_matches(draw_id,stage,round_number,winner_entry_id,loser_entry_id) values
          (bracket,'knockout',1,reg[1],reg[3]),(bracket,'knockout',1,reg[2],reg[4]),(bracket,'knockout',2,reg[1],reg[2]);
      else
        fixtures:=jsonb_build_array(jsonb_build_object('id','a','one',array[reg[1],reg[2]],'two',array[reg[3],reg[4]],'score',array[16,8]));
        insert into public.draw_matches(draw_id,americano_fixture_key) values(bracket,'a');
        if ev=5 then
          fixtures:=fixtures||jsonb_build_object('id','b','one',array[reg[1],reg[3]],'two',array[reg[2],reg[4]],'score',array[13,11]);
          insert into public.draw_matches(draw_id,americano_fixture_key) values(bracket,'b');
        end if;
        update public.draws set scoring_rules=jsonb_build_object('americano',jsonb_build_object(
          'fixtures',fixtures,'points',24,'variant',case when ev=7 then 'team' else 'solo' end)) where id=bracket;
      end if;
      update public.draws set status='published' where id=bracket;
      perform public.assert_blocked(ev,null,'Complete the draw');
      update public.draws set status='completed' where id=bracket;
      perform public.assert_blocked(ev,'{}','saved draw');
      token:=public.admin_quick_event_standings(ev)->>'version';
    end if;
    assert token is not null;
    receipt:=public.admin_quick_event_standings(ev,order_map,token);
    assert receipt->>'state'='awarded';
    perform public.assert_blocked(ev,order_map,'already',token);
    assert public.admin_quick_event_standings(ev)->>'state'='awarded';
    assert (select array_agg(points order by player_id) from public.player_ranking_points where event_id=ev and player_id<=4)=
      (case when ev in (1,7) then array[120,120,72,72] when ev=3 then array[43,43,72,120] else array[120,72,43,43] end);
  end loop;
  assert (select count(*) from public.player_ranking_points where event_id=6)=32;
  assert (select array_agg(points order by player_id) from public.player_ranking_points
    where event_id=6 and player_id in (5,8,9,16,17,32))=array[22,22,11,11,5,5];
  -- Major uses four distinct R16 playoff outcomes.
  tier:=gen_random_uuid();
  div_id:=gen_random_uuid();
  insert into public.ranking_tiers(id,name,code) values(tier,'Major','major');
  insert into public.calendar(id,event_name,partner_requirement,sapa_status,points) values(8,'Major','Not required','Major',2600);
  insert into public.tournament_divisions(id,event_id,name,ranking_tier_id,ranking_category,format)
    values(div_id,8,'Open',tier,1,'Round Robin');
  insert into public.ranking_points_table
    select gen_random_uuid(),tier,1,code,points,code from (values
      ('winner',2600),('finalist',1560),('semifinal',936),('quarterfinal_5_8',468),
      ('r16_9',410),('r16_10',351),('r16_11_12',293),('r16_13_16',234),('r32_17',211)
    ) rules(code,points);
  insert into public.event_registrations(id,event_id,division_id,email)
    select gen_random_uuid(),8,div_id,email from public.players where id<=17;
  select jsonb_object_agg(r.id,p.id) into order_map from public.event_registrations r
    join public.players p on p.email=r.email where event_id=8;
  receipt:=public.admin_quick_event_standings(8,order_map);
  assert (select array_agg((row->>'points')::int order by (row->>'place')::int)
    from jsonb_array_elements(receipt->'awards') row where (row->>'place')::int>=8)
    =array[468,410,351,293,293,234,234,234,234,211];
  assert not exists(select from public.player_ranking_points where event_id=8);
end $$;
rollback;
