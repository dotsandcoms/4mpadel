-- Recorded participation comes from official scored games in the frozen season.
-- This review does not calculate ranking awards or read private captain proposals.
create function public.get_native_team_league_participation(
  p_event bigint,p_expected_revision integer,p_offset integer,p_limit integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  season_revision integer; season_state text; fixtures jsonb; games_per_fixture integer;
  fixture_count integer; total_games integer; page_size integer;
  first_fixture integer; last_fixture integer; games jsonb:='[]';
begin
  perform private.native_team_league_event(p_event,false);
  if p_expected_revision is null or p_expected_revision<0 or p_offset is null or p_offset<0
    or p_limit is null or p_limit not between 1 and 500 then
    raise exception 'Choose a league revision, a nonnegative offset and a limit between 1 and 500';
  end if;

  select s.revision,s.state,s.fixtures,(s.rules->>'gamesPerFixture')::integer
    into season_revision,season_state,fixtures,games_per_fixture
  from private.native_team_leagues s where s.event_id=p_event;
  if season_state is distinct from 'completed' then
    raise exception 'Complete the league before reviewing its recorded participation';
  end if;
  if season_revision<>p_expected_revision then
    raise exception 'The league changed. Reload it before reviewing participation' using errcode='40001';
  end if;

  -- Completion already requires a full set of games for each fixture. Use that
  -- fixed length to select just the fixture indexes that intersect the page.
  fixture_count:=jsonb_array_length(fixtures);
  total_games:=fixture_count*games_per_fixture;
  if p_offset<total_games then
    page_size:=least(p_limit,total_games-p_offset);
    first_fixture:=p_offset/games_per_fixture;
    last_fixture:=(p_offset+page_size-1)/games_per_fixture;
    select coalesce(jsonb_agg(jsonb_build_object(
      'fixtureId',f.value->'id','poolId',f.value->'poolId','round',f.value->'round','gameNumber',g.position,
      'homePlayerIds',g.value->'homePlayerIds','awayPlayerIds',g.value->'awayPlayerIds','sets',g.value->'sets'
    ) order by f.position,g.position),'[]'::jsonb) into games
    from jsonb_path_query(fixtures,'$[$first to $last]',jsonb_build_object('first',first_fixture,'last',last_fixture))
      with ordinality f(value,position)
    cross join lateral jsonb_array_elements(f.value->'games') with ordinality g(value,position)
    where (first_fixture+f.position-1)*games_per_fixture+g.position-1>=p_offset
      and (first_fixture+f.position-1)*games_per_fixture+g.position-1<p_offset+page_size;
    if jsonb_array_length(games)<>page_size then raise exception 'The completed league has incomplete recorded games'; end if;
  end if;

  return jsonb_build_object('eventId',p_event,'seasonRevision',season_revision,'fixtureCount',fixture_count,
    'gamesPerFixture',games_per_fixture,'totalGames',total_games,'offset',p_offset,'games',games);
end $$;

revoke all on function public.get_native_team_league_participation(bigint,integer,integer,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_native_team_league_participation(bigint,integer,integer,integer) to authenticated;
notify pgrst,'reload schema';
