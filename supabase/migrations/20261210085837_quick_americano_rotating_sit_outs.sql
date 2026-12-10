-- Allow complete doubles matches with rotating sit-outs in social games.
create or replace function public.start_quick_americano(
  p_id uuid, p_name text, p_points integer, p_courts integer, p_rounds integer,
  p_club uuid, p_players jsonb, p_matches jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.own_profile_actor();
  v_count integer;
  v_matches_per_round integer;
  v_round_limit integer;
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
  v_matches_per_round := v_count / 4;
  v_round_limit := case when v_count % 4 = 0 then v_count - 1 else v_count end;
  if v_count not between 4 and 64
     or p_courts is null or p_courts not between 1 and v_matches_per_round
     or p_rounds is null or p_rounds not between 1 and v_round_limit
     or jsonb_array_length(p_matches) <> v_matches_per_round * p_rounds then
    raise exception 'Use 4–64 players and a valid court and round count.' using errcode = '22023';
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
      and wave between 1 and (v_matches_per_round + p_courts - 1) / p_courts
      and cardinality(one) = 2 and cardinality(two) = 2
      and (select count(distinct slot) from unnest(one || two) as s(slot) where slot between 1 and v_count) = 4
  )
  select jsonb_agg(jsonb_build_object(
    'id', 'r' || round || '-m' || ((wave - 1) * p_courts + court), 'round', round, 'court', court, 'wave', wave,
    'one', array[one[1]::text, one[2]::text], 'two', array[two[1]::text, two[2]::text],
    'score', null, 'version', 0) order by round, wave, court)
  into v_fixtures
  from valid where (wave - 1) * p_courts + court <= v_matches_per_round;

  if coalesce(jsonb_array_length(v_fixtures), 0) <> v_matches_per_round * p_rounds
     or exists (select 1 from jsonb_array_elements(v_fixtures) f group by f->>'id' having count(*) > 1)
     or exists (select 1 from jsonb_array_elements(v_fixtures) f
                cross join lateral jsonb_array_elements_text((f->'one') || (f->'two')) s(slot)
                group by f->>'round', s.slot having count(*) > 1)
     or exists (select 1 from jsonb_array_elements(v_fixtures) f
                cross join lateral (values (f->'one'), (f->'two')) pair(slots)
                group by least(pair.slots->>0, pair.slots->>1), greatest(pair.slots->>0, pair.slots->>1) having count(*) > 1) then
    raise exception 'The draw must use each player at most once per round with a new partner each time.' using errcode = '22023';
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

revoke all on function public.start_quick_americano(uuid,text,integer,integer,integer,uuid,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.start_quick_americano(uuid,text,integer,integer,integer,uuid,jsonb,jsonb) to authenticated;
notify pgrst, 'reload schema';
