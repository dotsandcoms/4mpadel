-- A Club League round is a set of independent round-robin pools. The persisted
-- roster, results and standings are server-normalized before publication.
create function private.native_club_league_with_standings(p_pool jsonb)
returns jsonb language sql immutable set search_path='' as $$
  with completed as (
    select f->>'homeId' home,f->>'awayId' away,score.*
    from jsonb_array_elements(p_pool->'fixtures') f
    cross join lateral (
      select count(*) filter(where s.home>s.away) home_sets,count(*) filter(where s.home<s.away) away_sets,
        sum(case when greatest(s.home,s.away)>=10 then (s.home>s.away)::integer else s.home end) home_games,
        sum(case when greatest(s.home,s.away)>=10 then (s.away>s.home)::integer else s.away end) away_games
      from (
        select (value->>'home')::integer home,(value->>'away')::integer away
        from jsonb_array_elements(f->'sets')
      ) s
    ) score where f->>'status'='played'
  ), sides as (
    select home entry_id,home_sets>away_sets won,home_sets sets_for,away_sets sets_against,
      home_games games_for,away_games games_against from completed
    union all
    select away,away_sets>home_sets,away_sets,home_sets,away_games,home_games from completed
  ), totals as (
    select e.value->>'id' entry_id,e.ordinality seed,count(s.entry_id) played,
      count(*) filter(where s.won) wins,count(*) filter(where not s.won) losses,
      coalesce(sum(s.sets_for),0) sets_for,coalesce(sum(s.sets_against),0) sets_against,
      coalesce(sum(s.games_for),0) games_for,coalesce(sum(s.games_against),0) games_against
    from jsonb_array_elements(p_pool->'entries') with ordinality e(value,ordinality)
    left join sides s on s.entry_id=e.value->>'id'
    group by e.value->>'id',e.ordinality
  ), ranked as (
    select t.*,row_number() over(order by wins desc,played desc,sets_for-sets_against desc,
      games_for-games_against desc,seed) position from totals t
  )
  select p_pool||jsonb_build_object('standings',coalesce(jsonb_agg(jsonb_build_object(
    'entryId',entry_id,'position',position,'played',played,'wins',wins,'losses',losses,
    'setsFor',sets_for,'setsAgainst',sets_against,'gamesFor',games_for,'gamesAgainst',games_against
  ) order by position),'[]'::jsonb)) from ranked
$$;

create function private.native_club_league_setup(p_data jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  setup jsonb:=p_data->'pools'; normalized jsonb:='[]'; pools_count integer; total integer:=0;
  moves integer; player_count integer; required_player_count integer;
  pool jsonb; entry jsonb; picked jsonb; players jsonb; entries jsonb;
  pool_id text; pool_name text; entry_id text; player_id text; player_name text; entry_name text;
  pool_ids text[]:='{}'; pool_names text[]:='{}'; entry_ids text[]:='{}'; player_ids text[]:='{}';
  uuid_pattern constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if jsonb_typeof(p_data) is distinct from 'object' or jsonb_typeof(setup) is distinct from 'array'
    then raise exception 'Add pools and entries to this Club League round'; end if;
  pools_count:=jsonb_array_length(setup);
  if pools_count not between 1 and 16 then raise exception 'Choose between 1 and 16 Club League pools'; end if;
  moves:=private.native_team_league_integer(p_data->'promoteCount',0,3);

  for pool in select value from jsonb_array_elements(setup) loop
    pool_id:=lower(pool->>'id');
    pool_name:=btrim(pool->>'name');
    if jsonb_typeof(pool->'id') is distinct from 'string' or pool_id !~ uuid_pattern or pool_id=any(pool_ids)
      or jsonb_typeof(pool->'name') is distinct from 'string' or char_length(pool_name) not between 1 and 120
      or pool_name ~ '[[:cntrl:]]' or lower(pool_name)=any(pool_names)
      or jsonb_typeof(pool->'entries') is distinct from 'array'
      then raise exception 'Give every pool a unique name and select its entries'; end if;
    if jsonb_array_length(pool->'entries') not between 2 and 24
      or (pools_count>1 and jsonb_array_length(pool->'entries')<moves*2)
      then raise exception 'Each pool needs 2 to 24 entries and enough places for promotion and relegation'; end if;

    total:=total+jsonb_array_length(pool->'entries');
    if total>128 then raise exception 'A Club League round supports up to 128 entries'; end if;
    pool_ids:=array_append(pool_ids,pool_id);
    pool_names:=array_append(pool_names,lower(pool_name));
    entries:='[]';

    for entry in select value from jsonb_array_elements(pool->'entries') loop
      entry_id:=lower(entry->>'id');
      if jsonb_typeof(entry->'id') is distinct from 'string' or entry_id !~ uuid_pattern or entry_id=any(entry_ids)
        or jsonb_typeof(entry->'playerIds') is distinct from 'array'
        then raise exception 'Each entry needs its own identifier and approved 4M players'; end if;

      player_count:=jsonb_array_length(entry->'playerIds');
      required_player_count:=coalesce(required_player_count,player_count);
      if player_count not between 1 and 2 or player_count<>required_player_count then
        raise exception 'Use singles or fixed doubles throughout a round';
      end if;

      players:='[]';
      entry_name:='';
      entry_ids:=array_append(entry_ids,entry_id);
      for picked in select value from jsonb_array_elements(entry->'playerIds') loop
        player_id:=private.club_league_public_id(picked);
        if player_id is null or player_id=any(player_ids) then
          raise exception 'Select each approved player once per round';
        end if;
        select btrim(p.name) into player_name from public.players p where p.id=player_id::bigint
          and p.approved is true and p.account_type='player';
        if not found or player_name is null or char_length(player_name) not between 1 and 150 or player_name ~ '[[:cntrl:]]' then
          raise exception 'Select an approved 4M player with a current name';
        end if;
        player_ids:=array_append(player_ids,player_id);
        players:=players||jsonb_build_array(jsonb_build_object('id',player_id,'name',player_name));
        entry_name:=concat_ws(' / ',nullif(entry_name,''),player_name);
      end loop;
      entries:=entries||jsonb_build_array(jsonb_build_object('id',entry_id,'name',entry_name,'players',players));
    end loop;
    normalized:=normalized||jsonb_build_array(private.native_club_league_with_standings(
      jsonb_build_object('id',pool_id,'name',pool_name,'entries',entries,'fixtures','[]'::jsonb)));
  end loop;
  return jsonb_build_object('promoteCount',moves,'pools',normalized);
end $$;

create function private.native_club_league_check_roster(p_pools jsonb)
returns void language plpgsql set search_path='' as $$
declare expected bigint[]; approved_count integer;
begin
  select array_agg((m->>'id')::bigint) into expected
  from jsonb_array_elements(p_pools) p
  cross join lateral jsonb_array_elements(p->'entries') e
  cross join lateral jsonb_array_elements(e->'players') m;
  perform p.id from public.players p where p.id=any(expected) and p.approved is true and p.account_type='player'
    order by p.id for share;
  get diagnostics approved_count=row_count;
  if cardinality(expected) is distinct from approved_count then
    raise exception 'Review the roster. Every player must still have an approved 4M profile before publication';
  end if;
end $$;

create function private.native_club_league_generate(p_pools jsonb)
returns jsonb language sql volatile set search_path='' as $$
  select coalesce(jsonb_agg(p.value||jsonb_build_object('fixtures',(
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',gen_random_uuid(),'homeId',a.value->>'id','awayId',b.value->>'id','status','unplayed'
    ) order by a.ordinality,b.ordinality),'[]'::jsonb)
    from jsonb_array_elements(p.value->'entries') with ordinality a(value,ordinality)
    join jsonb_array_elements(p.value->'entries') with ordinality b(value,ordinality) on a.ordinality<b.ordinality
  )) order by p.ordinality),'[]'::jsonb)
  from jsonb_array_elements(p_pools) with ordinality p(value,ordinality)
$$;

create function private.native_club_league_schedule(p_pools jsonb,p_previous_rounds jsonb,p_edits jsonb,p_first date,p_last date)
returns jsonb language plpgsql stable set search_path='' as $$
declare edit jsonb; fixture jsonb; fixture_id text; stamp text; court text; duration jsonb;
  current_fixtures jsonb; review_edits jsonb:='{}'; complete_review jsonb; scheduled jsonb; next_pools jsonb;
  scheduled_by_id jsonb; conflict_kind text;
begin
  if jsonb_typeof(p_edits) is distinct from 'array' then raise exception 'Review the Club League fixture bookings'; end if;
  select coalesce(jsonb_agg(f.value||jsonb_build_object('homeTeamId',f.value->>'homeId','awayTeamId',f.value->>'awayId')
    order by p.ordinality,f.ordinality),'[]'::jsonb) into current_fixtures
  from jsonb_array_elements(p_pools) with ordinality p(value,ordinality)
  cross join lateral jsonb_array_elements(p.value->'fixtures') with ordinality f(value,ordinality);
  if jsonb_array_length(current_fixtures)=0 then raise exception 'Generate the round fixtures before setting bookings'; end if;

  for edit in select value from jsonb_array_elements(p_edits) loop
    fixture_id:=edit->>'id';
    select value into fixture from jsonb_array_elements(current_fixtures) where value->>'id'=fixture_id;
    if not found or jsonb_typeof(edit->'id') is distinct from 'string' or review_edits ? fixture_id
      then raise exception 'Choose each affected fixture from this Club League round once'; end if;
    if fixture->>'status'='played' then raise exception 'A recorded result keeps its fixture booking'; end if;
    stamp:=edit->>'startsAt';
    court:=btrim(edit->>'court');
    duration:=edit->'durationMinutes';
    if coalesce(jsonb_typeof(edit->'startsAt'),'missing') not in ('string','null')
      or coalesce(jsonb_typeof(edit->'court'),'missing') not in ('string','null')
      or (stamp is null)<>(court is null) or coalesce(court,'') ~ '[[:cntrl:]]' then
      raise exception 'Set both the start time and the named court, or clear both';
    end if;
    if stamp is not null then
      perform private.native_team_league_integer(duration,1,1440);
      if p_first is null or p_last is null then raise exception 'Set the Calendar event dates before booking fixtures'; end if;
    elsif duration is not null and duration<>'null'::jsonb then
      raise exception 'Clear the duration with the start time and court';
    end if;
    review_edits:=review_edits||jsonb_build_object(fixture_id,jsonb_build_object(
      'id',fixture_id,'startsAt',stamp,'court',court,'durationMinutes',duration));
  end loop;

  select jsonb_agg(coalesce(review_edits->(f.value->>'id'),jsonb_build_object(
    'id',f.value->>'id','startsAt',f.value->'startsAt','court',f.value->'court','durationMinutes',f.value->'durationMinutes'
  )) order by f.ordinality) into complete_review from jsonb_array_elements(current_fixtures) with ordinality f(value,ordinality);
  scheduled:=private.native_team_league_schedule(current_fixtures,complete_review,p_first,p_last);
  select jsonb_object_agg(f->>'id',jsonb_strip_nulls(f-'homeTeamId'-'awayTeamId')) into scheduled_by_id
    from jsonb_array_elements(scheduled) f;
  select jsonb_agg(p.value||jsonb_build_object('fixtures',coalesce((
    select jsonb_agg(scheduled_by_id->(f.value->>'id') order by f.ordinality)
    from jsonb_array_elements(p.value->'fixtures') with ordinality f(value,ordinality)
  ),'[]'::jsonb)) order by p.ordinality) into next_pools
    from jsonb_array_elements(p_pools) with ordinality p(value,ordinality);

  with pools as (
    select value pool from jsonb_array_elements(next_pools)
    union all
    select p.value from jsonb_array_elements(p_previous_rounds) r
    cross join lateral jsonb_array_elements(r->'pools') p
  ), slots as (
    select f->>'id' id,(f->>'startsAt')::timestamptz starts,
      (f->>'startsAt')::timestamptz+make_interval(mins=>(f->>'durationMinutes')::integer) ends,
      lower(regexp_replace(f->>'court','[[:space:]]+',' ','g')) court,p.pool,f
    from pools p cross join lateral jsonb_array_elements(p.pool->'fixtures') f
    where f->>'startsAt' is not null
  ), resources as (
    select s.id,s.starts,s.ends,'court' kind,s.court resource from slots s
    union all
    select s.id,s.starts,s.ends,'player',player.value->>'id'
    from slots s
    cross join lateral jsonb_array_elements(s.pool->'entries') entry
    cross join lateral jsonb_array_elements(entry->'players') player
    where entry->>'id' in (s.f->>'homeId',s.f->>'awayId')
  ), checked as (
    select r.kind,r.starts,max(r.ends) over (
      partition by r.kind,r.resource order by r.starts,r.id rows between unbounded preceding and 1 preceding
    ) previous_end from resources r
  )
  select kind into conflict_kind from checked where starts<previous_end order by kind limit 1;
  if found then raise exception 'A % has overlapping Club League bookings',conflict_kind; end if;

  return next_pools;
end $$;

create function private.native_club_league_result(p_pools jsonb,p_fixture text,p_sets jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare sets jsonb; result jsonb;
begin
  if p_fixture is null or not exists (
    select 1 from jsonb_array_elements(p_pools) p cross join lateral jsonb_array_elements(p->'fixtures') f where f->>'id'=p_fixture
  ) then raise exception 'Choose a fixture from the current Club League round'; end if;
  select jsonb_agg(jsonb_build_object('home',s.value->0,'away',s.value->1) order by s.ordinality) into sets
    from jsonb_array_elements(private.native_team_league_sets(p_sets)) with ordinality s(value,ordinality);
  select jsonb_agg(case when exists(select 1 from jsonb_array_elements(p.value->'fixtures') f where f->>'id'=p_fixture)
    then private.native_club_league_with_standings(p.value||jsonb_build_object('fixtures',(
      select jsonb_agg(case when f.value->>'id'=p_fixture then f.value||jsonb_build_object('status','played','sets',sets)
        else f.value end order by f.ordinality)
      from jsonb_array_elements(p.value->'fixtures') with ordinality f(value,ordinality)
    ))) else p.value end order by p.ordinality) into result
  from jsonb_array_elements(p_pools) with ordinality p(value,ordinality);
  return result;
end $$;

create function private.native_club_league_promote(p_pools jsonb,p_count integer)
returns jsonb language sql immutable set search_path='' as $$
  with seeds as (
    select p.ordinality pool_index,p.value,
      jsonb_array_length(p.value->'entries') pool_size,jsonb_array_length(p_pools) pools
    from jsonb_array_elements(p_pools) with ordinality p(value,ordinality)
  ), placements as (
    select s.pool_index,e.value entry,(standing.value->>'position')::integer position,s.pool_size,s.pools
    from seeds s cross join lateral jsonb_array_elements(s.value->'standings') standing
    join lateral jsonb_array_elements(s.value->'entries') e on e.value->>'id'=standing.value->>'entryId'
  ), moves as (
    select p.*,case
      when pool_index>1 and position<=p_count then pool_index-1
      when pool_index<pools and position>pool_size-p_count then pool_index+1
      else pool_index end destination
    from placements p
  ), grouped as (
    select destination,jsonb_agg(entry order by pool_index,position) entries from moves group by destination
  )
  select coalesce(jsonb_agg(private.native_club_league_with_standings(
    s.value||jsonb_build_object('entries',g.entries,'fixtures','[]'::jsonb)
  ) order by s.pool_index),'[]'::jsonb)
  from seeds s join grouped g on g.destination=s.pool_index
$$;

revoke all on function private.native_club_league_with_standings(jsonb),private.native_club_league_setup(jsonb),
  private.native_club_league_check_roster(jsonb),
  private.native_club_league_generate(jsonb),private.native_club_league_schedule(jsonb,jsonb,jsonb,date,date),
  private.native_club_league_result(jsonb,text,jsonb),private.native_club_league_promote(jsonb,integer)
  from public,anon,authenticated,service_role;
