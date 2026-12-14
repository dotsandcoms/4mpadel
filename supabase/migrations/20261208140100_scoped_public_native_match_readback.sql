-- Expose saved published 4M tournament results on the existing profile clients.
-- Installed points sheets and RankedIn history remain independent.
create index if not exists draw_entries_player_one_lookup
  on public.draw_entries(player_one_id) where player_one_id is not null;
create index if not exists draw_entries_player_two_lookup
  on public.draw_entries(player_two_id) where player_two_id is not null;

-- Keep the installed-app signature and invoker policy checks. Inline the
-- public event and division scope before limiting matches so a staff caller
-- cannot read private results through their broader table access.
create function public.get_public_player_native_matches(p_player_id bigint)
returns table(
  match_id uuid, event_name text, division_name text, round_label text, match_date timestamptz,
  team_one text[], team_two text[], winner_slot integer, retired boolean, sets jsonb, result_summary smallint[]
)
language sql stable security invoker set search_path = '' as $$
  with latest as materialized (
    select m.id, c.event_name, v.name as division_name, m.round_label,
      coalesce(m.scheduled_start, c.start_date::timestamp at time zone 'Africa/Johannesburg') as match_date,
      array_remove(array[mine.player_one_name, mine.player_two_name], null) as my_team,
      array_remove(array[opponent.player_one_name, opponent.player_two_name], null) as opponent_team,
      m.entry_one_id = mine.id as mine_is_first,
      case when m.winner_entry_id = m.entry_one_id then 1 else 2 end as winner_slot,
      m.status = 'retired' or m.result_type is not distinct from 'retirement' as retired,
      m.result_summary
    from public.draw_entries mine
    join public.draw_matches m on m.draw_id = mine.draw_id and mine.id in (m.entry_one_id, m.entry_two_id)
    join public.draw_entries opponent on opponent.draw_id = m.draw_id
      and opponent.id = case when m.entry_one_id = mine.id then m.entry_two_id else m.entry_one_id end
    join public.draws d on d.id = m.draw_id
    join public.calendar c on c.id = d.event_id
    join public.tournament_divisions v on v.id = d.division_id and v.event_id = c.id
    where p_player_id > 0 and (mine.player_one_id = p_player_id or mine.player_two_id = p_player_id)
      and exists (select 1 from public.players_public p where p.id = p_player_id)
      and opponent.player_one_id is distinct from p_player_id and opponent.player_two_id is distinct from p_player_id
      and c.is_visible is distinct from false and c.cancelled_at is null
      and coalesce(nullif(btrim(c.registration_access),''),'public')='public'
      and coalesce(nullif(btrim(c.sanction_status),''),'approved')='approved'
      and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','withdrawn','cancelled','canceled')
      and v.cancelled_at is null
      and d.status in ('published','in_progress','completed') and d.format in ('knockout','group_knockout','group_only')
      and m.status in ('completed','retired') and (m.result_type is null or m.result_type in ('played','retirement'))
      and m.winner_entry_id in (m.entry_one_id,m.entry_two_id)
    order by match_date desc nulls last, m.id
    limit 20
  )
  select l.id, l.event_name, l.division_name, l.round_label, l.match_date,
    case when l.mine_is_first then l.my_team else l.opponent_team end,
    case when l.mine_is_first then l.opponent_team else l.my_team end,
    l.winner_slot, l.retired, coalesce(scores.sets, '[]'::jsonb), l.result_summary
  from latest l
  cross join lateral (
    select jsonb_agg(jsonb_build_array(s.entry_one_games, s.entry_two_games) order by s.set_number) as sets
    from public.draw_match_sets s where s.match_id = l.id
  ) scores
  order by l.match_date desc nulls last, l.id
$$;

-- Extend the installed-app result reader with exact identity and the player's
-- side so web clients can open a published result and label it accurately.
create function public.get_public_player_completed_matches(p_player_id bigint)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('playerId',p_player_id::text,'matches',coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',result.match_id,'eventId',d.event_id::text,
      'eventName',result.event_name,'divisionName',result.division_name,'roundLabel',result.round_label,
      'playedAt',case when isfinite(result.match_date) then result.match_date end,
      'teamOne',result.team_one,'teamTwo',result.team_two,
      'playerTeam',case when p_player_id in (first_side.player_one_id,first_side.player_two_id) then 1 else 2 end,
      'winnerTeam',result.winner_slot,'retired',result.retired,'sets',result.sets,'resultSummary',result.result_summary
    ) order by (case when isfinite(result.match_date) then result.match_date end) desc nulls last,result.match_id)
    from public.get_public_player_native_matches(p_player_id) result
    join public.draw_matches m on m.id=result.match_id
    join public.draw_entries first_side on first_side.id=m.entry_one_id and first_side.draw_id=m.draw_id
    join public.draws d on d.id=m.draw_id
  ),'[]'::jsonb))
  where p_player_id>0 and exists(select from public.players_public p where p.id=p_player_id)
$$;

revoke all on function public.get_public_player_native_matches(bigint),public.get_public_player_completed_matches(bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.get_public_player_native_matches(bigint),public.get_public_player_completed_matches(bigint)
  to anon,authenticated;

notify pgrst,'reload schema';
