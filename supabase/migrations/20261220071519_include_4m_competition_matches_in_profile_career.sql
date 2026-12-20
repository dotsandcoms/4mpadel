set local lock_timeout='3s';

-- Keep the recent list contract. Compute the career subtotal independently
-- of its limit and include only native tournaments without a provider link.
create or replace function public.get_public_player_competition_results(p_player_id bigint)
returns jsonb language sql stable security invoker set search_path='' as $$
  with results as materialized (
    select m.id, d.event_id, c.event_name, v.name as division_name, m.round_label,
      coalesce(m.actual_finish, m.actual_start, m.scheduled_start, c.start_date::timestamp at time zone 'Africa/Johannesburg') as played_at,
      array_remove(array[a.player_one_name,a.player_two_name],null) as first_team,
      array_remove(array[b.player_one_name,b.player_two_name],null) as second_team,
      case when mine.id=a.id then 1 else 2 end as player_team,
      case when m.winner_entry_id=a.id then 1 else 2 end as winner_team,
      m.status='retired' or m.result_type is not distinct from 'retirement' as retired, m.result_summary,
      nullif(btrim(c.rankedin_id),'') is null and nullif(btrim(c.rankedin_url),'') is null as native_only
    from public.draw_entries mine
    join public.draw_matches m on m.draw_id=mine.draw_id and mine.id in (m.entry_one_id,m.entry_two_id)
    join public.draw_entries a on a.id=m.entry_one_id and a.draw_id=m.draw_id
    join public.draw_entries b on b.id=m.entry_two_id and b.draw_id=m.draw_id
    join public.draws d on d.id=m.draw_id
    join public.calendar c on c.id=d.event_id
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=c.id
    where (mine.player_one_id=p_player_id or mine.player_two_id=p_player_id)
      and not coalesce(p_player_id in (case when mine.id=a.id then b.player_one_id else a.player_one_id end,
                                      case when mine.id=a.id then b.player_two_id else a.player_two_id end),false)
      and c.is_visible is true and c.cancelled_at is null and c.is_manual is true
      and c.is_league is not true and c.is_weekly is not true
      and coalesce(nullif(btrim(c.registration_access),''),'public')='public'
      and coalesce(nullif(btrim(c.sanction_status),''),'approved')='approved'
      and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','withdrawn','cancelled','canceled','archived')
      and v.cancelled_at is null and v.is_active is distinct from false
      and d.published_at is not null and d.status in ('published','in_progress','completed')
      and d.format in ('knockout','group_knockout','group_only')
      and m.status in ('completed','retired') and (m.result_type is null or m.result_type in ('played','retirement'))
      and m.winner_entry_id in (a.id,b.id)
  ), recent_results as (
    select * from results order by played_at desc nulls last,id limit 20
  ), career_results as (
    select id,played_at,player_team=winner_team as won from results where native_only
  ), recent_career_results as (
    select * from career_results order by played_at desc nulls last,id limit 5
  )
  select jsonb_build_object('playerId',p_player_id::text,'matches',coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',r.id,'eventId',r.event_id::text,'eventName',r.event_name,'divisionName',r.division_name,
      'roundLabel',nullif(trim(r.round_label),''),'playedAt',r.played_at,
      'teamOne',r.first_team,'teamTwo',r.second_team,'playerTeam',r.player_team,'winnerTeam',r.winner_team,
      'retired',r.retired,'resultSummary',r.result_summary,'sets',coalesce((
        select jsonb_agg(jsonb_build_array(s.entry_one_games,s.entry_two_games) order by s.set_number)
        from public.draw_match_sets s where s.match_id=r.id
      ),'[]'::jsonb)
    ) order by r.played_at desc nulls last,r.id) from recent_results r
  ),'[]'::jsonb),'career',(
    select jsonb_build_object(
      'wins',count(*) filter (where won),
      'losses',count(*) filter (where not won),
      'playedAt',max(played_at),
      'oldestRecentAt',(select case when count(played_at)=count(*) then min(played_at) end from recent_career_results),
      'lastFive',array(select case when won then 'W' else 'L' end from recent_career_results
        order by played_at desc nulls last,id)
    ) from career_results
  ))
  where p_player_id>0 and exists(select from public.players_public p where p.id=p_player_id)
$$;

notify pgrst,'reload schema';
