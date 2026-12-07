-- Use the released league publications and the actual lineup recorded with a result.
create function private.public_league_result_names(p_roster jsonb,p_ids jsonb)
returns text[] language sql stable set search_path='' as $$
  select array_agg(player.value->>'name' order by participant.position)
  from jsonb_array_elements_text(p_ids) with ordinality participant(id,position)
  join jsonb_array_elements(p_roster) player(value) on player.value->>'id'=participant.id
  where nullif(btrim(player.value->>'name'),'') is not null
$$;

create function public.get_public_player_league_results(p_player_id bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  with identity as materialized (
    select p.id::text id,jsonb_build_array(jsonb_build_object('id',p.id::text)) player
    from public.players_public p where p.id=p_player_id and p_player_id>0
  ), team_seasons as materialized (
    select c.id,c.event_name,public.get_public_native_team_league_with_pools(c.id) season
    from identity i join private.native_team_leagues l on l.state in ('published','completed')
      and l.teams @> jsonb_build_array(jsonb_build_object('players',i.player))
    join public.calendar c on c.id=l.event_id
    where lower(coalesce(c.event_status,'')) not in ('draft','pending','private','withdrawn','canceled','cancelled')
  ), team_games as (
    select (f.value->>'id')||':'||g.position id, 'team-league' kind,f.value->>'id' fixture_id,
      l.id event_id,l.event_name,coalesce(pool.value->>'name','Team League') division,
      format('Round %s · Game %s',f.value->>'round',g.position) round_label,
      private.public_fixture_timestamp(f.value->>'startsAt') match_date,
      private.public_league_result_names(home.value->'players',g.value->'homePlayerIds') team_one,
      private.public_league_result_names(away.value->'players',g.value->'awayPlayerIds') team_two,
      case when g.value->'homePlayerIds' ? i.id then 1 else 2 end player_side,
      g.value->'sets' sets
    from team_seasons l cross join identity i
    cross join lateral jsonb_array_elements(l.season->'fixtures') f(value)
    cross join lateral jsonb_array_elements(f.value->'games') with ordinality g(value,position)
    join lateral jsonb_array_elements(l.season->'teams') home(value) on home.value->>'id'=f.value->>'homeTeamId'
    join lateral jsonb_array_elements(l.season->'teams') away(value) on away.value->>'id'=f.value->>'awayTeamId'
    left join lateral jsonb_array_elements(l.season->'pools') pool(value) on pool.value->>'id'=f.value->>'poolId'
    where (g.value->'homePlayerIds' ? i.id)<>(g.value->'awayPlayerIds' ? i.id)
      and jsonb_array_length(f.value->'games')=(l.season#>>'{rules,gamesPerFixture}')::integer
  ), cancelled_club as materialized (
    select l.event_id,public.get_public_cancelled_native_club_league(l.event_id) season
    from identity i join private.native_club_leagues l on l.rounds @> jsonb_build_array(jsonb_build_object('pools',
      jsonb_build_array(jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('players',i.player))))))
    join public.calendar c on c.id=l.event_id and c.event_status='cancelled'
  ), club_entries as (
    select member.* from identity i cross join lateral private.native_club_league_player_rounds(p_player_id) member
    union all
    select l.event_id,r.value,p.value,e.value
    from cancelled_club l cross join identity i
    cross join lateral jsonb_array_elements(l.season->'rounds') r(value)
    cross join lateral jsonb_array_elements(r.value->'pools') p(value)
    cross join lateral jsonb_array_elements(p.value->'entries') e(value)
    where e.value->'players' @> i.player
  ), club_games as (
    select f.value->>'id' id,'club-league' kind,f.value->>'id' fixture_id,
      c.id event_id,c.event_name,m.pool->>'name' division,format('Round %s',m.round_data->>'number') round_label,
      private.public_fixture_timestamp(f.value->>'startsAt') match_date,
      array(select p.value->>'name' from jsonb_array_elements(home.value->'players') with ordinality p(value,position) order by p.position) team_one,
      array(select p.value->>'name' from jsonb_array_elements(away.value->'players') with ordinality p(value,position) order by p.position) team_two,
      case when m.entry->>'id'=f.value->>'homeId' then 1 else 2 end player_side,
      (select jsonb_agg(jsonb_build_array(s.value->'home',s.value->'away') order by s.position)
        from jsonb_array_elements(f.value->'sets') with ordinality s(value,position)) sets
    from club_entries m join public.calendar c on c.id=m.event_id cross join identity i
    cross join lateral jsonb_array_elements(m.pool->'fixtures') f(value)
    join lateral jsonb_array_elements(m.pool->'entries') home(value) on home.value->>'id'=f.value->>'homeId'
    join lateral jsonb_array_elements(m.pool->'entries') away(value) on away.value->>'id'=f.value->>'awayId'
    where m.entry->>'id' in (f.value->>'homeId',f.value->>'awayId') and f.value->>'status'='played'
      and (home.value->'players' @> i.player)<>(away.value->'players' @> i.player)
      and lower(coalesce(c.event_status,'')) not in ('draft','pending','private','withdrawn','canceled')
  ), games as (
    select * from team_games where cardinality(team_one)=2 and cardinality(team_two)=2
    union all
    select * from club_games where cardinality(team_one) between 1 and 2 and cardinality(team_two)=cardinality(team_one)
  ), released as (
    select g.*,case when score.home=2 then 1 else 2 end winner
    from games g cross join lateral (
      select count(*) filter(where (s.value->>0)::integer>(s.value->>1)::integer) home,
        count(*) filter(where (s.value->>0)::integer<(s.value->>1)::integer) away
      from jsonb_array_elements(g.sets) s(value)
    ) score
    where greatest(score.home,score.away)=2 and score.home+score.away between 2 and 3
      and nullif(btrim(g.event_name),'') is not null and nullif(btrim(g.division),'') is not null
    order by match_date desc nulls last,id limit 20
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'fixtureId',r.fixture_id,'eventId',r.event_id::text,
    'eventName',r.event_name,'divisionName',r.division,'roundLabel',r.round_label,
    'playedAt',case when isfinite(r.match_date) then r.match_date end,'teamOne',r.team_one,'teamTwo',r.team_two,
    'playerTeam',r.player_side,'winnerTeam',r.winner,'retired',false,'sets',r.sets,'resultSummary',null)
    order by r.match_date desc nulls last,r.id),'[]'::jsonb) from released r
$$;

-- Keep earlier apps on the tournament-only contract. Keep tournament RLS active in the combined reader.
create function public.get_public_player_competition_results(p_player_id bigint)
returns jsonb language sql stable security invoker set search_path='' as $$
  with tournament as materialized (
    select public.get_public_player_completed_matches(p_player_id) receipt
  ), all_results as (
    select jsonb_array_elements(t.receipt->'matches') result from tournament t where t.receipt is not null
    union all
    select jsonb_array_elements(public.get_public_player_league_results(p_player_id)) from tournament t where t.receipt is not null
  ), latest as (
    select r.result,(r.result->>'playedAt')::timestamptz played_at,r.result->>'id' id
    from all_results r order by played_at desc nulls last,id limit 20
  )
  select jsonb_build_object('playerId',p_player_id::text,'matches',coalesce((
    select jsonb_agg(result order by played_at desc nulls last,id) from latest
  ),'[]'::jsonb)) from tournament t where t.receipt is not null
$$;

revoke all on function private.public_league_result_names(jsonb,jsonb),
  public.get_public_player_league_results(bigint),public.get_public_player_competition_results(bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.get_public_player_league_results(bigint),public.get_public_player_competition_results(bigint)
  to anon,authenticated;
notify pgrst,'reload schema';
