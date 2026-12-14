-- Unlisted social games. Only these RPCs can expose roster names or change scores.
create table public.quick_americano_games (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  club_name text,
  points integer not null check (points between 1 and 99),
  courts integer not null check (courts between 1 and 16),
  rounds integer not null check (rounds between 1 and 63),
  roster jsonb not null,
  fixtures jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.quick_americano_games enable row level security;
revoke all on table public.quick_americano_games from public, anon, authenticated, service_role;
-- There are no direct row policies. The RPCs enforce link, owner and player access.
create index quick_americano_owner_date_idx on public.quick_americano_games (owner_id, created_at desc);
create index quick_americano_roster_idx on public.quick_americano_games using gin (roster jsonb_path_ops);

create function private.quick_americano_player() returns bigint
language sql stable security invoker set search_path = '' as $$
  select p.id from public.players p
  where (select auth.uid()) is not null and lower(btrim(p.email)) = lower(btrim((select auth.email())))
  order by p.id limit 1
$$;

create function public.start_quick_americano(
  p_id uuid, p_name text, p_points integer, p_courts integer, p_rounds integer,
  p_club uuid, p_players jsonb, p_matches jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.own_profile_actor();
  v_count integer;
  v_club text;
  v_roster jsonb;
  v_fixtures jsonb;
  v_game uuid;
begin
  if p_id is null or p_id::text !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then
    raise exception 'A valid game identifier is required.' using errcode = '22023';
  end if;
  if exists (select 1 from public.quick_americano_games where id = p_id and owner_id = v_actor) then return p_id; end if;
  if coalesce(char_length(btrim(p_name)), 0) not between 1 and 80
     or p_points is null or p_points not between 1 and 99 then
    raise exception 'Enter a game name and points between 1 and 99.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_players) is distinct from 'array' or jsonb_typeof(p_matches) is distinct from 'array'
     or octet_length(p_players::text) > 16000 or octet_length(p_matches::text) > 160000 then
    raise exception 'The player list or schedule is invalid.' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_players);
  if v_count not between 4 and 64 or v_count % 4 <> 0
     or p_courts is null or p_courts not between 1 and v_count / 4
     or p_rounds is null or p_rounds not between 1 and v_count - 1
     or jsonb_array_length(p_matches) <> v_count / 4 * p_rounds then
    raise exception 'Use groups of four players and a valid court and round count.' using errcode = '22023';
  end if;
  if p_club is not null then
    select name into v_club from public.clubs where id = p_club and status not in ('pending', 'rejected', 'in_review');
    if not found then raise exception 'Choose an available club.' using errcode = '22023'; end if;
  end if;

  select jsonb_agg(jsonb_build_object('id', r.slot::text, 'name', btrim(coalesce(p.name, r.item->>'name')),
                                    'profile_id', p.id) order by r.slot)
  into v_roster
  from jsonb_array_elements(p_players) with ordinality as r(item, slot)
  left join public.players p on p.id = nullif(r.item->>'profile_id', '')::bigint and p.approved is true
  where (p.id is not null or r.item->>'profile_id' is null)
    and char_length(btrim(coalesce(p.name, r.item->>'name'))) between 1 and 80;
  if coalesce(jsonb_array_length(v_roster), 0) <> v_count
     or exists (select 1 from jsonb_array_elements(v_roster) as r(item)
                where r.item->>'profile_id' is not null group by r.item->>'profile_id' having count(*) > 1) then
    raise exception 'Choose each available player once and enter a name for every guest.' using errcode = '22023';
  end if;

  -- Rebuild the fixture projection. Client-provided scores and extra keys are discarded.
  with matches as (
    select * from jsonb_to_recordset(p_matches) as m(round integer, court integer, wave integer, one int[], two int[])
  ), valid as (
    select * from matches where round between 1 and p_rounds and court between 1 and p_courts
      and wave between 1 and (v_count / 4 + p_courts - 1) / p_courts
      and cardinality(one) = 2 and cardinality(two) = 2
      and (select count(distinct slot) from unnest(one || two) as s(slot) where slot between 1 and v_count) = 4
  )
  select jsonb_agg(jsonb_build_object(
    'id', 'r' || round || '-m' || ((wave - 1) * p_courts + court), 'round', round, 'court', court, 'wave', wave,
    'one', array[one[1]::text, one[2]::text], 'two', array[two[1]::text, two[2]::text],
    'score', null, 'version', 0) order by round, wave, court)
  into v_fixtures
  from valid where (wave - 1) * p_courts + court <= v_count / 4;

  if coalesce(jsonb_array_length(v_fixtures), 0) <> v_count / 4 * p_rounds
     or exists (select 1 from jsonb_array_elements(v_fixtures) f group by f->>'id' having count(*) > 1)
     or exists (select 1 from jsonb_array_elements(v_fixtures) f
                cross join lateral jsonb_array_elements_text((f->'one') || (f->'two')) s(slot)
                group by f->>'round', s.slot having count(*) > 1)
     or exists (select 1 from jsonb_array_elements(v_fixtures) f
                cross join lateral (values (f->'one'), (f->'two')) pair(slots)
                group by least(pair.slots->>0, pair.slots->>1), greatest(pair.slots->>0, pair.slots->>1) having count(*) > 1) then
    raise exception 'The draw must use each player once per round with a new partner each time.' using errcode = '22023';
  end if;

  insert into public.quick_americano_games (id, owner_id, name, club_name, points, courts, rounds, roster, fixtures)
  values (p_id, v_actor, btrim(p_name), v_club, p_points, p_courts, p_rounds, v_roster, v_fixtures)
  on conflict (id) do nothing returning id into v_game;
  if v_game is null then
    select id into v_game from public.quick_americano_games where id = p_id and owner_id = v_actor;
    if not found then raise exception 'The game could not be started. Try starting again.' using errcode = '22023'; end if;
  end if;
  return v_game;
end $$;

create function public.get_quick_americano(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', g.id, 'name', g.name, 'club', g.club_name, 'points', g.points, 'courts', g.courts, 'rounds', g.rounds,
    'players', (select jsonb_agg(r.item - 'profile_id' order by r.slot)
                from jsonb_array_elements(g.roster) with ordinality r(item, slot)),
    'fixtures', g.fixtures, 'host', coalesce(g.owner_id = (select auth.uid()), false),
    'my_slot', (select r->>'id' from jsonb_array_elements(g.roster) r
                where r->>'profile_id' = (select private.quick_americano_player())::text))
  from public.quick_americano_games g where g.id = p_id
$$;

create function public.list_quick_americanos() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', g.id, 'name', g.name, 'club', g.club_name, 'players', jsonb_array_length(g.roster),
    'host', g.owner_id = (select auth.uid()), 'created_at', g.created_at) order by g.created_at desc), '[]'::jsonb)
  from (
    select * from public.quick_americano_games q
    where q.owner_id = (select auth.uid())
       or q.roster @> jsonb_build_array(jsonb_build_object('profile_id', (select private.quick_americano_player())))
       and (select private.quick_americano_player()) is not null
    order by q.created_at desc limit 60
  ) g
$$;

create function public.score_quick_americano(p_id uuid, p_match text, p_version integer, p_score integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.own_profile_actor();
  v_game public.quick_americano_games%rowtype;
  v_slot text;
  v_match jsonb;
  v_index integer;
begin
  select * into v_game from public.quick_americano_games where id = p_id for update;
  if not found then raise exception 'This game is unavailable.' using errcode = '22023'; end if;
  select m.item, (m.slot - 1)::integer into v_match, v_index
    from jsonb_array_elements(v_game.fixtures) with ordinality m(item, slot) where m.item->>'id' = p_match;
  if not found then raise exception 'This match is unavailable.' using errcode = '22023'; end if;

  if v_actor <> v_game.owner_id then
    select r->>'id' into v_slot from jsonb_array_elements(v_game.roster) r
      where r->>'profile_id' = (select private.quick_americano_player())::text;
    if v_slot is null or not ((v_match->'one') ? v_slot or (v_match->'two') ? v_slot)
       or v_match->'score' <> 'null'::jsonb then
      raise exception 'Only players in this match can add a result. The host can make corrections.' using errcode = '42501';
    end if;
  end if;
  if p_version is distinct from (v_match->>'version')::integer then
    raise exception 'This score changed. Refresh the game and try again.' using errcode = '40001';
  end if;
  if p_score is null or p_score not between 0 and v_game.points then
    raise exception 'Enter a valid score for this match.' using errcode = '22023';
  end if;

  update public.quick_americano_games
  set fixtures = jsonb_set(fixtures, array[v_index::text], v_match || jsonb_build_object(
    'score', jsonb_build_array(p_score, v_game.points - p_score), 'version', p_version + 1))
  where id = p_id;
  return public.get_quick_americano(p_id);
end $$;

revoke all on function private.quick_americano_player(), public.start_quick_americano(uuid,text,integer,integer,integer,uuid,jsonb,jsonb),
  public.get_quick_americano(uuid), public.list_quick_americanos(), public.score_quick_americano(uuid,text,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.start_quick_americano(uuid,text,integer,integer,integer,uuid,jsonb,jsonb),
  public.list_quick_americanos(), public.score_quick_americano(uuid,text,integer,integer) to authenticated;
grant execute on function public.get_quick_americano(uuid) to anon, authenticated;
notify pgrst, 'reload schema';
